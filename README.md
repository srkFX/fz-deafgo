# FZ-Deafgo

FZ-Deafgo is a mobile-friendly video meeting demo with a browser-based handshape helper, English voice captions, and text-to-speech. Calls use peer-to-peer WebRTC; the Node.js signaling service exchanges room membership, connection setup, and optional caption text, but does not relay video or audio.

## Run locally

Use Node.js 20 or newer:

```sh
npm install
npm start
```

Open <http://localhost:8080>, create a room, and share its invite link. Camera and microphone permissions are requested when you join. Rooms support up to four people.

## Hosting

Run `npm start` on a host that supports Node.js and WebSocket upgrades. Put it behind HTTPS/TLS so browsers can access the camera and microphone; make sure the `/ws` WebSocket route is forwarded to the Node process. Set `ALLOWED_ORIGINS` to a comma-separated list of the exact web app origins that may connect, for example:

```sh
ALLOWED_ORIGINS=https://your-site.example npm start
```

The included GitHub Pages workflow serves the static page only; Pages cannot run the signaling server. If you host the page separately, add the signaling server URL to the invite/page URL as `?signal=wss%3A%2F%2Fyour-server.example%2Fws`. The app will preserve that setting when creating invite links. If the signaling server is on the same origin as the page, no `signal` parameter is needed.

The demo uses a public STUN server for WebRTC. Some networks require a TURN relay; configure one in `index.html`'s `iceServers` list for broader connectivity. Without TURN, calls may not connect across restrictive networks.

## Features and limitations

- Works in current Android and iOS browsers that support camera/microphone access and WebRTC; use HTTPS except for local development.
- English captions rely on the browser's speech-recognition API and may be unavailable in some browsers. The browser's speech provider may process microphone audio.
- The hand helper uses MediaPipe in the browser and only guesses a few static shapes. It is not a complete ISL translator and does not recognize signing sentences, motion, or facial expressions.
- Signaling rooms are temporary and do not require accounts. Do not use this demo for confidential meetings.

Run the signaling server tests with `npm test`.
