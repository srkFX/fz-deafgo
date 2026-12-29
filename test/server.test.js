import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import WebSocket from "ws";
import { createAppServer } from "../server.js";

const activeServers = new Set();
const activeSockets = new Set();

async function startTestServer() {
  const app = createAppServer({ allowedOrigins: [] });
  await new Promise(resolve => app.httpServer.listen(0, "127.0.0.1", resolve));
  activeServers.add(app);
  return `ws://127.0.0.1:${app.httpServer.address().port}`;
}

function connect(url) {
  const socket = new WebSocket(`${url}/ws`);
  activeSockets.add(socket);
  return new Promise((resolve, reject) => {
    socket.once("open", () => resolve(socket));
    socket.once("error", reject);
  });
}

function nextMessage(socket, predicate = () => true) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("message", onMessage);
      reject(new Error("Timed out waiting for WebSocket message"));
    }, 2000);
    function onMessage(raw) {
      const message = JSON.parse(raw.toString());
      if (!predicate(message)) return;
      clearTimeout(timer);
      socket.off("message", onMessage);
      resolve(message);
    }
    socket.on("message", onMessage);
  });
}

afterEach(async () => {
  for (const socket of activeSockets) socket.terminate();
  activeSockets.clear();
  for (const app of activeServers) {
    await new Promise(resolve => app.webSocketServer.close(resolve));
    await new Promise(resolve => app.httpServer.close(resolve));
  }
  activeServers.clear();
});

test("serves the app health check", async () => {
  const url = await startTestServer();
  const response = await fetch(`${url.replace("ws://", "http://")}/healthz`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok" });
});

test("joins rooms and relays WebRTC offers only to room participants", async () => {
  const url = await startTestServer();
  const first = await connect(url);
  const firstJoined = nextMessage(first, message => message.type === "joined");
  first.send(JSON.stringify({ type: "join", roomId: "sign-room", name: "Asha" }));
  const firstRoom = await firstJoined;

  const peerJoined = nextMessage(first, message => message.type === "peer-joined");
  const second = await connect(url);
  const secondJoined = nextMessage(second, message => message.type === "joined");
  second.send(JSON.stringify({ type: "join", roomId: "sign-room", name: "Devi" }));
  const secondRoom = await secondJoined;
  await peerJoined;
  assert.equal(secondRoom.peers.length, 1);

  const offerReceived = nextMessage(first, message => message.type === "offer");
  second.send(JSON.stringify({
    type: "offer",
    to: firstRoom.id,
    sdp: { type: "offer", sdp: "test-session-description" }
  }));
  const offer = await offerReceived;
  assert.equal(offer.from, secondRoom.id);
  assert.equal(offer.name, "Devi");
  assert.equal(offer.sdp.sdp, "test-session-description");
});

test("rejects invalid room codes", async () => {
  const url = await startTestServer();
  const socket = await connect(url);
  const error = nextMessage(socket, message => message.type === "error");
  socket.send(JSON.stringify({ type: "join", roomId: "bad", name: "Guest" }));
  assert.match((await error).message, /valid meeting code/);
});

test("caps rooms at four participants", async () => {
  const url = await startTestServer();
  const sockets = [];
  for (let index = 0; index < 4; index += 1) {
    const socket = await connect(url);
    sockets.push(socket);
    const joined = nextMessage(socket, message => message.type === "joined");
    socket.send(JSON.stringify({ type: "join", roomId: "full-room", name: `Guest ${index}` }));
    await joined;
  }
  const fifth = await connect(url);
  const rejected = nextMessage(fifth, message => message.type === "error");
  fifth.send(JSON.stringify({ type: "join", roomId: "full-room", name: "Guest 5" }));
  assert.match((await rejected).message, /room is full/);
});
