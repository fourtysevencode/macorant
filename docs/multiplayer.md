# Private 1v1–3v3 multiplayer — work in progress

This fork is being moved to the **actual open-aim renderer and gameplay controller**, on Ascent, for private games between friends. It is not a finished multiplayer release, an official VALORANT server, or a production anti-cheat system.

## Current status

- Native Ascent rendering, world materials, sky, weapon models/skins, and local keyboard/mouse controls have been exercised in a packaged native-runtime proof. This is a local presentation/control proof, not evidence of complete multiplayer.
- Private NativeRoom transport supports room membership, one to three players per side, readiness checks, resume tokens, heartbeat, bounded native state/events, and public or local WebSocket invitations. A connected, ready attacker and defender are sufficient for 1v1.
- Native-to-native peer presentation, spawner/actor lifecycle, health propagation, original UI launch, and two-client live combat are the active integration work. These must not be described as complete or validated until they pass two real Electron clients.
- The repository retains an older legacy multiplayer prototype with a separate simplified simulation. That model is not a substitute for the native game controller. Focus new work on the native path in `app/multiplayer/worker/` and the shared transport.
- Agent abilities are deferred. Existing agent appearances can be rendered; that does not mean abilities, effects, and state machines are already synchronized between players.

## Native runtime architecture

The intended path is original game → native state/events → private relay → original game:

```text
Original local movement, weapon timing, recoil, skins, audio and effects
                                ⇓ typed native state/event
                           Private room relay
                                ⇓
                Original native humanoid actor/spawner system
```

- Node's `NativeRoom` handles membership, readiness, sequencing and transport. It does not run the simplified movement/capsule/fire simulation.
- For this private-friends design, each client derives movement and combat outcomes using its own original native runtime. The relay accepts trusted position/health/outcome claims rather than independently validating fog, rays, damage, or anti-cheat.
- `app/multiplayer/worker/native-peer-bridge.cjs` handles scoped, bounded state/event messages. It does not evaluate message strings or dispatch arbitrary RPC.
- `native-patch.cjs` installs narrowly anchored local source hooks into the existing game modules during loading. It does not modify network assets or manufacture another renderer.
- `public/native-room-worker.mjs` is a SharedWorker retaining the real WebSocket across navigation. `public/native-session.mjs` provides the typed client attachment API.
- The original `/aim#studio-play=8bc169307d5a99cd` launch uses the existing Ascent workshop card and the complete original game UI. Do not construct imitation HUD elements to replace it.
- Changes to `threaded-game-bridge.mjs` and `worker-game-entry.mjs` expose narrowly typed bridge operations only.

### Important limits

- Normal training must still work without a multiplayer scope. Training bots are not multiplayer stand-ins.
- Remote peer models use native humanoid templates. Their native spawning and collision setup are required, not just a body appearance.
- Per-peer weapon-skin names are carried as metadata. A supported per-peer third-person weapon-skin override is not currently exposed by the existing actor presentation path. Local weapon skins/viewmodels remain the original implementation; expose a supported peer path rather than fabricating default variants.
- Economy, Spike games, abilities, persistent accounts, matchmaking, moderation, and host migration are not part of the current integration scope.
- The shared transport relies on SharedWorker/BroadcastChannel and the existing packaged worker launcher. It is targeted at the revised Electron client, not direct loading of unpatched source files.

## Host online without port forwarding

1. Open the multiplayer menu in the revised application.
2. Choose **Online · Cloudflare invite**, enter a display name, and create a room.
3. The match server listens on `127.0.0.1`. `cloudflared` makes an outbound Quick Tunnel; no public router listening port is required.
4. Send friends the complete `wss://...trycloudflare.com/ws?room=...` invitation, not the loopback/LAN address.
5. Friends use the same revised client and choose **Join match**.

The room URL is a bearer secret. Anyone who obtains it might be able to join while the room remains open. Cloudflare relays traffic; it does not run the game. Quick Tunnels are temporary development infrastructure with no uptime guarantee, a changing hostname, and current request limits. Give DNS/relay propagation time before retrying. A persistent service should use a named tunnel or another managed relay.

The bundle includes cloudflared 2026.12.0 for macOS arm64. Its release hash, signature check, and license are recorded in `app/multiplayer/vendor/`. Other host platforms need a matching binary via `OPENAIM_CLOUDFLARED` or the expected vendor path. Joining from an already revised client does not require the host's cloudflared binary.

For a private LAN, choose **Local network** instead. Internet play then needs a VPN or explicit router configuration; it is not equivalent to Quick Tunnel hosting.

## Headless cloud host

The headless process now selects the native transport room. It needs Node.js 20+, the `ws` runtime dependency, the multiplayer server code, and Ascent's map metadata. It does not need Electron or a GPU because presentation and native gameplay remain on friends' clients.

A small single-room starting point is **1 vCPU/512 MB RAM**, but that is a starting allocation rather than an advertised capacity. Measure latency, memory and room bandwidth before scaling.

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

The output is `app/dist/mac-arm64/openVaim.app`: an unsigned Apple Silicon `.app`, not a signed/notarized release or an automatic updater. The generated 1024 px icon is solely to satisfy macOS packaging.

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

See `LICENSE` and the upstream acknowledgements. MIT applies to the project's code/scenarios, not automatically to bundled VALORANT models, maps, textures, sounds, or third-party game files. Those retain their respective owners' rights. This fork must not imply that the full game bundle is MIT-licensed or that redistribution rights have been established.

Original training settings and records are not intentionally migrated or replaced by multiplayer development. Keep generated test profiles, dependency folders, packaged apps and build output out of commits. Respect Cloudflare's role as relay and the temporary nature of its public Quick Tunnel links.
