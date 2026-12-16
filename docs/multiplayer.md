# Private 1v1–3v3 multiplayer — work in progress

This fork is being moved to the **actual open-aim renderer and gameplay controller**, for private games between friends. It is not a finished multiplayer release, an official VALORANT server, or a production anti-cheat system.

## Current status

- [macOS preview setup and test results](macos-mp2.md). Two local Electron processes reached the same live room with distinct players. Each received the other player’s updated position. Focus changes can pause a local window.
- The native room supports up to three players per team. Loading needs at least one connected player on each team and readiness from every active client. Only the host requests a start. Network latency and local rendering can shift the first visible frame.
- The match HUD shows health, a top-center round countdown and a death transition. Everyone on the winning team sees a small **You won** banner after a round win and a fullscreen result after a match win. Use Tab to see the scoreboard. A real internet match and 3v3 sessions still need coverage.

## Settings

Native multiplayer uses Macorant's settings and input mapping. Change personal preferences in Macorant before joining. The host can set the number of rounds needed to win (1–15 or infinite), the round duration and the map. Defaults are first to five, 60 seconds per round, a three-second countdown and a five-second break. Use **End match** while loading or in the pause menu to send everyone back to the same lobby. When a match finishes, everyone sees the result for three seconds and automatically returns to that lobby. The invitation and seats carry over, and the host can choose the next map there.

Choose **Multiplayer** on the launch screen to host or join a room. In the lobby, the host can move or kick players and enable **Infinite abilities**. With that setting off, supported abilities use each agent's round charges and recharge rules. Light, Regen and Heavy shields are equipped through the buy menu.

The packaged app uses the standard AimTrainer profile and localhost port 8000. Alternate ports have separate origin storage. Temporary profiles, source launches and second-instance tests can therefore display different defaults. Do not copy the entire profile between players or overwrite training history to synchronize preferences.

### Available maps

Ascent, Split, Haven, Summit, Lotus, Abyss, Corrode, Bind, Sunset, Pearl, Icebox, Fracture, both Aim Rush layouts, Aim Reflex, and Boxyard. The game loads each map from its installed assets. Boxyard uses the geometry from the bundled Boxyard scene. Use current client builds on both sides when choosing a map other than Ascent.

## Recovery and diagnostics

| Symptom | What to check |
| --- | --- |
| No connected native room | Return to Multiplayer and rejoin the active invite with the same name. The client checks the room and seat before loading the map. If the host quit, create a fresh room. |
| Waiting for a reconnect | A disconnected seat is reserved for 30 seconds by default. The server checks readiness again when the seat expires. A returning guest with a new ID counts toward the connected team balance. |
| Everyone loaded but the match has not started | Check for a connected player on each side. The client retries unacknowledged readiness every two seconds and waits for the server's countdown and live phase. After four minutes the loading gate reports a timeout. |
| No opponent in view | Check the roster with Tab and confirm the other client is active. The two teams start far apart. If testing both windows on one Mac, resume the focused window. |
| Local invite fails on another machine | A loopback address only works on the host. Use a reachable LAN interface or the full public tunnel invite. |

### Runtime boundaries

- The repository retains an older legacy multiplayer prototype with a separate simplified simulation. That model is not a substitute for the native game controller. Focus new work on the native path in `app/multiplayer/worker/` and the shared transport.
- Multiplayer runs the playable Jett, Neon, Chamber, Reyna, Iso and Raze kits through the native game controller. Use the in-game agent picker to switch kits. A choice takes effect when the controller can finish the current ability action, or at the next spawn if eliminated. The room relays bounded ability state and gameplay claims. Existing third-person playback presents shared effects such as Cloudburst, High Gear, Dismiss and Showstopper. Third-person coverage depends on the bundled presentation for each action.

## Native runtime architecture

The intended path is original game → native state/events → private relay → original game:

```text
Original local movement, weapon timing, recoil, skins, audio and effects
                                ⇓ typed native state/event
                           Private room relay
                                ⇓
                Original native humanoid actor/spawner system
```

- Node's `NativeRoom` handles membership, readiness, sequencing, round deadlines, health and scoring. It does not run the simplified movement/capsule/fire simulation.
- Each client uses its native runtime for movement and hit detection. The room applies the reported damage once, rejects stale and duplicate claims, and shares the resulting health and scores. Hit reports rely on trust between friends. Elimination ends the round, or the timeout compares survivors and then total remaining health. A tie scores no point.
- The client reports enemies visible in its camera through the native line-of-sight checks. The room shares each spot with the reporting player's team. The minimap holds that position for one second and removes it sooner if the enemy dies or disconnects. Visibility reports rely on the reporting client.
- `app/multiplayer/worker/native-peer-bridge.cjs` handles scoped, bounded state/event messages. It does not evaluate message strings or dispatch arbitrary RPC.
- `native-patch.cjs` installs narrowly anchored local source hooks into the existing game modules during loading. It does not modify network assets or manufacture another renderer.
- `public/native-room-worker.mjs` is a SharedWorker retaining the real WebSocket across navigation. `public/native-session.mjs` provides the typed client attachment API.
- The lobby opens the original `/aim` page. It verifies the shared room and player identity before importing the selected map. Each client reports ready when its local map and controller are prepared. The host starts loading for everyone, and the room releases all clients together once every participant is ready.
- Changes to `threaded-game-bridge.mjs` and `worker-game-entry.mjs` expose narrowly typed bridge operations only.

### Important limits

- Normal training must still work without a multiplayer scope. Training bots are not multiplayer stand-ins.
- Remote peer models use native humanoid templates. Their native spawning and collision setup are required, not just a body appearance.
- Per-peer weapon-skin names are carried as metadata. A supported per-peer third-person weapon-skin override is not currently exposed by the existing actor presentation path. Local weapon skins/viewmodels remain the original implementation; expose a supported peer path rather than fabricating default variants.
- Economy, Spike games, persistent accounts, matchmaking, moderation, and transferring the Electron host server are outside the current integration scope.
- The shared transport relies on SharedWorker/BroadcastChannel and the existing packaged worker launcher. It is targeted at the revised Electron client, not direct loading of unpatched source files.

## Host online without port forwarding

1. Open the multiplayer menu in the revised application.
2. Choose **Online · Cloudflare invite**, enter a display name, and create a room.
3. The match server listens on `127.0.0.1`. `cloudflared` makes an outbound Quick Tunnel; no public router listening port is required.
4. Send friends the complete `wss://...trycloudflare.com/ws?room=...` invitation, not the loopback/LAN address.
5. Friends use the same revised client and choose **Join match**.

The room URL is a bearer secret. Anyone who obtains it might be able to join while the room remains open. Cloudflare relays traffic; it does not run the game. Quick Tunnels are temporary development infrastructure with no uptime guarantee, a changing hostname, and current request limits. Give DNS/relay propagation time before retrying. A persistent service should use a named tunnel or another managed relay.

The bundle includes cloudflared 2026.12.0 for macOS arm64. Its release hash, signature check, and license are recorded in `app/multiplayer/vendor/`. Other host platforms need a matching binary via `MACORANT_CLOUDFLARED` or the expected vendor path. Joining from an already revised client does not require the host's cloudflared binary.

For a private LAN, choose **Local network** instead. Internet play then needs a VPN or explicit router configuration; it is not equivalent to Quick Tunnel hosting.

## Headless cloud host

The headless process now selects the native transport room. It needs Node.js 20+, the `ws` runtime dependency, the multiplayer server code, and bundled map metadata. It does not need Electron or a GPU because presentation and native gameplay remain on friends' clients.

A small single-room starting point is **1 vCPU/512 MB RAM**, but that is a starting allocation rather than an advertised capacity. Measure latency, memory and room bandwidth before scaling.

The minimal `macorant-headless` archive includes `scripts/install-headless.sh` and `scripts/start-headless-tunnel.sh`. From the extracted archive root, install the Node.js dependency with `bash scripts/install-headless.sh`, then start the room server and a Cloudflare Quick Tunnel together with `bash scripts/start-headless-tunnel.sh`. The combined script prints the private WSS invite and stops both processes when you press Ctrl+C. It uses an installed `cloudflared`, the bundled macOS arm64 binary when available, or the executable path in `MACORANT_CLOUDFLARED`; install Cloudflare Tunnel separately on other systems.

```bash
cd app
npm ci --omit=dev
node multiplayer/server/run.cjs --host 127.0.0.1 --port 8787
```

A Cloudflare tunnel can expose it without opening a router port:

```bash
cloudflared tunnel --url http://127.0.0.1:8787 --no-autoupdate --http-host-header 127.0.0.1:8787
```

For a stable public hostname:

```bash
node multiplayer/server/run.cjs --host 127.0.0.1 --port 8787 --public-url https://play.example.com
```

The reverse proxy must preserve `/ws`, the `room` query parameter and WebSocket upgrades. Desktop clients use their local HTTP origin; other origins are rejected. That is supplementary to protecting the invite secret, not authentication.

Rooms and their state are in memory and are not restored across process restarts. No cloud service is deployed or paid for by this source tree.

## Build and verification

Dependencies and the macOS build:

```bash
npm --prefix app ci
CSC_IDENTITY_AUTO_DISCOVERY=false npm --prefix app run build:mac
```

The output is `app/dist/mac-arm64/Macorant.app`: an unsigned Apple Silicon `.app`, not a signed/notarized release or an automatic updater. The build includes the Macorant app icon.

Focused native transport and narrow worker-hook checks:

```bash
node --test \
  scripts/test-native-client.cjs \
  scripts/test-native-room.cjs \
  scripts/test-native-room-worker.cjs \
  app/multiplayer/worker/native-patch.test.cjs
```

Legacy/server compatibility and host checks:

```bash
node --test scripts/test-multiplayer*.cjs
```

A passing transport test proves protocol and lifecycle behavior only. Before calling the multiplayer integration playable, verify **two separate Electron clients** with real WebSockets and original game presentation: one attacker and one defender, peer model creation and movement, real hit/health propagation, stable camera/controls, and a clean disconnect/exit.

For an intentional external-network test, run `node scripts/smoke-multiplayer-online.cjs`. It creates a temporary Cloudflare tunnel and performs real DNS/HTTPS/WSS checks. Do not run it when outbound development-tunnel traffic is unwanted.

## Licensing and privacy

See the [upstream license](../upstream/openVaim/LICENSE) and [acknowledgements](../upstream/openVaim/README.md). MIT applies to the project's code/scenarios, not automatically to bundled VALORANT models, maps, textures, sounds, or third-party game files. Those retain their respective owners' rights. This fork must not imply that the full game bundle is MIT-licensed or that redistribution rights have been established.

Original training settings and records are not intentionally migrated or replaced by multiplayer development. Keep generated test profiles, dependency folders, packaged apps and build output out of commits. Respect Cloudflare's role as relay and the temporary nature of its public Quick Tunnel links.
