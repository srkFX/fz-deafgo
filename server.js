import { createServer as createHttpServer } from "node:http";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket, WebSocketServer } from "ws";

const projectRoot = fileURLToPath(new URL(".", import.meta.url));
const roomPattern = /^[a-zA-Z0-9_-]{6,40}$/;
const nameLimit = 32;
const captionLimit = 240;
const maxParticipants = 4;

function send(socket, message) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function cleanName(value) {
  return typeof value === "string"
    ? value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, nameLimit) || "Guest"
    : "Guest";
}

function parseAllowedOrigins(value) {
  return (value || "").split(",").map(origin => origin.trim()).filter(Boolean);
}

export function createAppServer({ staticRoot = projectRoot, allowedOrigins = parseAllowedOrigins(process.env.ALLOWED_ORIGINS) } = {}) {
  const rooms = new Map();
  const webSocketServer = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false });

  const httpServer = createHttpServer(async (request, response) => {
    const pathname = new URL(request.url || "/", "http://localhost").pathname;
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("Permissions-Policy", "camera=(self), microphone=(self), geolocation=()");
    if (request.method !== "GET") {
      response.writeHead(405, { Allow: "GET" }).end("Method not allowed");
      return;
    }
    if (pathname === "/healthz") {
      response.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      response.end(JSON.stringify({ status: "ok" }));
      return;
    }
    if (pathname !== "/" && pathname !== "/index.html") {
      response.writeHead(404).end("Not found");
      return;
    }
    try {
      const page = await readFile(`${staticRoot}/index.html`);
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      response.end(page);
    } catch (error) {
      console.error("Could not serve index.html:", error);
      response.writeHead(500).end("Unable to serve the application");
    }
  });

  httpServer.on("upgrade", (request, socket, head) => {
    const pathname = new URL(request.url || "/", "http://localhost").pathname;
    const origin = request.headers.origin;
    if (pathname !== "/ws" || (allowedOrigins.length && (!origin || !allowedOrigins.includes(origin)))) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    webSocketServer.handleUpgrade(request, socket, head, webSocket => {
      webSocketServer.emit("connection", webSocket, request);
    });
  });

  webSocketServer.on("connection", socket => {
    const client = { id: null, name: "Guest", roomId: null, messages: 0, windowStarted: Date.now() };
    const joinTimeout = setTimeout(() => {
      if (!client.roomId) socket.close(1008, "Join a room first");
    }, 10000);

    function removeFromRoom() {
      clearTimeout(joinTimeout);
      if (!client.roomId) return;
      const room = rooms.get(client.roomId);
      if (!room) return;
      room.delete(client.id);
      for (const member of room.values()) send(member.socket, { type: "peer-left", peerId: client.id });
      if (!room.size) rooms.delete(client.roomId);
      client.roomId = null;
    }

    socket.on("message", (raw, isBinary) => {
      if (isBinary) {
        send(socket, { type: "error", message: "Only text messages are supported" });
        socket.close(1003, "Text messages only");
        return;
      }
      const now = Date.now();
      if (now - client.windowStarted >= 10000) {
        client.windowStarted = now;
        client.messages = 0;
      }
      client.messages += 1;
      if (client.messages > 120) {
        socket.close(1008, "Too many messages");
        return;
      }
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        send(socket, { type: "error", message: "Invalid JSON message" });
        socket.close(1007, "Invalid JSON");
        return;
      }
      if (!message || typeof message !== "object" || Array.isArray(message) || typeof message.type !== "string") {
        send(socket, { type: "error", message: "Invalid message" });
        socket.close(1008, "Invalid message");
        return;
      }

      if (!client.roomId) {
        if (message.type !== "join" || typeof message.roomId !== "string" || !roomPattern.test(message.roomId)) {
          send(socket, { type: "error", message: "Enter a valid meeting code (6-40 letters, numbers, _ or -)" });
          socket.close(1008, "Invalid meeting code");
          return;
        }
        const roomId = message.roomId;
        let room = rooms.get(roomId);
        if (!room) {
          room = new Map();
          rooms.set(roomId, room);
        }
        if (room.size >= maxParticipants) {
          send(socket, { type: "error", message: "This room is full (maximum four people)" });
          socket.close(1008, "Room full");
          return;
        }
        client.id = randomUUID();
        client.name = cleanName(message.name);
        client.roomId = roomId;
        clearTimeout(joinTimeout);
        const existingPeers = [...room.values()].map(member => ({ id: member.id, name: member.name }));
        room.set(client.id, { id: client.id, name: client.name, socket });
        send(socket, { type: "joined", id: client.id, roomId, peers: existingPeers });
        for (const member of room.values()) {
          if (member.id !== client.id) {
            send(member.socket, { type: "peer-joined", peer: { id: client.id, name: client.name } });
          }
        }
        return;
      }

      if (message.type === "caption") {
        if (typeof message.text !== "string") return;
        const text = message.text.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, captionLimit);
        if (!text) return;
        const room = rooms.get(client.roomId);
        for (const member of room?.values() || []) {
          if (member.id !== client.id) {
            send(member.socket, { type: "caption", from: client.id, name: client.name, text, final: message.final === true });
          }
        }
        return;
      }

      if (!["offer", "answer", "ice-candidate"].includes(message.type) ||
          typeof message.to !== "string" || message.to === client.id) {
        send(socket, { type: "error", message: "Invalid meeting message" });
        return;
      }
      const room = rooms.get(client.roomId);
      const recipient = room?.get(message.to);
      if (!recipient) {
        send(socket, { type: "error", message: "That participant is no longer in the room" });
        return;
      }
      if (message.type === "ice-candidate") {
        if (!message.candidate || typeof message.candidate !== "object" ||
            typeof message.candidate.candidate !== "string" || message.candidate.candidate.length > 4096) return;
        send(recipient.socket, { type: message.type, from: client.id, name: client.name, candidate: message.candidate });
        return;
      }
      if (!message.sdp || typeof message.sdp !== "object" ||
          message.sdp.type !== message.type || typeof message.sdp.sdp !== "string" ||
          message.sdp.sdp.length > 48 * 1024) return;
      send(recipient.socket, { type: message.type, from: client.id, name: client.name, sdp: message.sdp });
    });

    socket.on("close", removeFromRoom);
    socket.on("error", error => console.error("Meeting WebSocket error:", error.message));
  });

  return { httpServer, webSocketServer, rooms };
}

function startServer() {
  const port = Number(process.env.PORT || 8080);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("PORT must be an integer from 0 to 65535");
  const { httpServer } = createAppServer();
  httpServer.listen(port, "0.0.0.0", () => {
    const address = httpServer.address();
    console.log(`FZ-Deafgo listening on port ${address.port}`);
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) startServer();
