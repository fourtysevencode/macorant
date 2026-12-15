# Legacy multiplayer prototype

For the Macorant native room and headless host, see the [multiplayer guide](../../../docs/multiplayer.md). This page describes the older standalone simulation.

## Start

```js
const MatchServer = require("./multiplayer/server/match-server.cjs");
const path = require("node:path");

const server = new MatchServer({
  host: "127.0.0.1",
  port: 8787,
  mapPath: path.join(__dirname, "../site/aim-maps/ascent.collision.json")
});
const address = await server.listen(); // { address, port, family, room, url }
// server.info() -> { room: address.room }
// Later: await server.close();
```

`ws` is a required runtime dependency of the host, but is loaded lazily. The test command is `node --test ../scripts/test-multiplayer.cjs` from `app`, or `node --test scripts/test-multiplayer.cjs` from the repository root.

Use the returned `address.url`: `ws://HOST:PORT/ws?room=ROOM_CODE`. Each process creates one random 48-bit room code (or accepts constructor `roomCode` for tests). `server.info()` exposes `{room}`. The room code is required; other codes, roomless connections, unexpected browser origins, and requests to another port are rejected. Codes are 1–24 ASCII letters, digits, `_`, or `-`. `GET /health` reports protocol and room count. Room state is in memory, with at most six player slots.

## Protocol version 1

Every client/server message is a UTF-8 JSON object with `type`. Binary messages, invalid JSON, oversized messages, stale sequence numbers, and non-finite angles are rejected without terminating the host. WebSocket payloads are limited to 16 KiB.

Client messages:

- `{type:"hello", protocol:1, name:"Player", resumeToken?}` must be first. Name is trimmed to 20 characters. The optional token is an opaque string of at most 256 characters.
- `{type:"ready", ready:true}` toggles readiness. Defaults require one connected, ready player on each team; every connected player must be ready. A 1v1 can start, with automatic balancing up to three per team. `minPlayersPerTeam:1` is the production default and can be increased for tests.
- `{type:"input", seq:1, yaw:0, pitch:0, buttons:1}` replaces the current input. `seq` is a non-negative safe integer and must increase; it resets at the next round. `yaw`/`pitch` are radians, pitch is clamped, and only the server moves or shoots.
- `{type:"ping", echo?}` receives `{type:"pong", time, echo}`.

Button bits: `1` forward/W, `2` back/S, `4` left/A, `8` right/D, `16` jump/Space, `32` fire/primary mouse, `64` reload/R, `128` walk/Shift. Normal movement is 6.75 m/s and walking is 3.3 m/s. Hold fire for the authoritative fire cadence. Yaw zero faces `-z`, positive yaw turns toward `+x`; positive pitch aims up. Do not send screen or mouse coordinates: translate mouse deltas into yaw/pitch on the client and send those angles.

Server messages:

- `welcome`: `playerId`, `team` (`A` = attackers, `B` = defenders), `host` boolean, `resumed`, `resumeToken`, root `lastProcessedSeq`, `map`, timing/rate limits, and public round config. On resume, continue input from this acknowledged sequence + 1 (or reset if the new round reset it).
- `snapshot`: `{type, roomId, serverTime, snapshot}`. The nested simulation snapshot has `phase` (`lobby`, `countdown`, `live`, `roundEnd`, `matchEnd`), remaining time, round/score/winners, `hostId`, and serialized `players`. Player positions and velocities are feet/world metres. It also includes health/alive/connection/readiness, aim, ammo/reload, kills/deaths, and both `lastProcessedSeq` and its UI alias `ack`.
- `event`: an authoritative `playerJoin`, `playerLeave`, `phase`, `roundStart`, `roundEnd`, `matchEnd`, `shot`, `hit`, `elimination`, `jump`, or reload event. Every event has a simulation `tick`. Eliminations also use canonical UI envelope `kind:"kill"` with `killerId`, `victimId`, names, and `weapon:"vandal"`; the complete event remains nested under `event`.
- `error`: a recoverable validation `code` and human-readable `message`. Some hello errors are followed by a socket close.

The host runs 60 fixed simulation ticks/second and sends snapshots every second tick (30 Hz). Elimination ends the round; the first team to 10 round wins takes the match. Tests may set `config:{roundWins:2, countdownTicks:30, intermissionTicks:30, minPlayersPerTeam:1}` (`roundsToWin` is an alias accepted by the simulation).

Native WebSocket heartbeats carry a nonce. Only received messages/pongs advance connection receive time; sending a ping does not keep an idle socket alive. A matching pong updates measured RTT. Before input, the shooter rewind is `presentationDelayMs` (default 100 ms) + RTT/2, clamped to `maxLagCompensationMs` (300 ms). The simulation stores 300 ms of per-tick alive/position history, rewinds enemy hitboxes only, and reports the selected `rewindTick` on shot/hit events. Clients never supply timestamps.

## Ascent data contract

The server reads the existing `ascent.collision.json` and sibling `ascent.minimap.json`; the GLB is not parsed by Node. Collision vertices are transformed exactly as documented by the JSON note and `app/studio/map-data.js`: local UE cm vertex -> each row-major 3x4 instance matrix -> app `studio-m`. Negative determinant reverses winding. Movement and ceilings use pawn/walk-set triangles only. Shots use a separate pawn + greybox + projectile grid. `Ascent_NavMesh_Targeting` in the gameplay set drives floor following. Test fixtures may omit `shotTriangles`, in which case shots share the movement grid.

`welcome.map` contains:

```js
{
  id: "ascent",
  name: "Ascent",
  space: "studio-m",
  model: "/aim-maps/ascent.glb",
  collision: "/aim-maps/ascent.collision.json",
  minimap: "/aim-maps/ascent.minimap.json",
  spawnCallouts: { A: "ascent:attacker-spawn", B: "ascent:defender-spawn" },
  spawns: {
    A: [{x, y, z, yaw}, ...], // three validated attacker-spawn positions
    B: [{x, y, z, yaw}, ...]  // three validated defender-spawn positions
  }
}
```

Render the existing GLB in the same `studio-m` coordinate system; do not reserialize 60k collision triangles into snapshots. The renderer can consume these resolved spawn positions and eye camera height `feet.y + 1.62`. `shared/arena.js` and `shared/sim.js` are UMD: Node gets `module.exports`; classic browser scripts expose `OpenAimMultiplayer.arena` and `.sim` (load arena first).

## Deliberate limits

- Movement/shooting and bounded enemy rewind are server-authoritative. The shared move function supports client prediction, but the server does not own client interpolation/reconciliation presentation. Replays and persistent accounts are out of scope.
- Resume tokens last 30 seconds after disconnect (configurable, including zero to disable). A resumed live player returns dead until the next round; an occupied player id moves to the new socket. Connections require hello within 10 seconds and have ping/idle expiry.
- Team assignment is automatic join-time balancing, not mid-match switching. Departures become empty slots after resume expiry. There is no player-to-player rigid-body collision.
- The navmesh expects normal walking/jumping; advanced parkour, crouching, moving doors, abilities, economy, spike, destructible maps, and official Valorant ballistics are intentionally absent.
- Room codes are bearer join secrets, not verified player accounts. Cloudflare supplies TLS for online invites; there is no public matchmaking, durable room state, or production rate-limit infrastructure. Keep the simulation bound to loopback and use the selected controlled relay.
