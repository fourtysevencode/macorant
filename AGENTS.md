# Macorant multiplayer contributor notes

## Current state

This is a private-friends multiplayer fork in development, not a finished VALORANT server or an official release. Preserve the distinction between working native-runtime proof, transport tests, and a verified two-client match. Read `docs/multiplayer.md` before changing networking or runtime integration.

## Non-negotiable implementation rules

- Use the existing game renderer, simulation, character rigs, weapon models, skins, sound, effects, and maps. Do not recreate them with capsules, flat materials, substitute models, or a second graphics engine.
- Local movement, weapon timing, collision, recoil, and camera behavior must stay in the existing game controller. Do not duplicate them with a simplified Node simulation and then drive the original presentation with incompatible results.
- Multiplayer peers must use native humanoid templates and the actual spawner/actor lifecycle. Do not add actor records without attaching them to the native spawning and collision pipeline. Preserve stable peer identity across frames and scene preparation.
- Support the bundled Macorant map catalog, with one to three players per side. One connected, ready player on each team is enough to start. Agent abilities are deferred; using existing agent appearances does not imply that abilities are networked.
- Trusted-friends combat claims may be relayed, but do not claim that Node independently validates shots, damage, fog visibility, or anti-cheat. The NativeRoom state/event transport is not equivalent to the legacy authoritative simulation.
- Keep unsolicited internet access blocked. Only explicitly authorized multiplayer WSS addresses are allowed. Room links are bearer secrets, not accounts or authentication.
- Never evaluate network data, generate source from network payloads, or expose arbitrary RPC. Use typed, bounded state/event messages only.
- Do not replace or alter bundled textures, rigs, maps, sounds, or effects to make a screenshot look better. Scene/actor descriptor metadata and narrow runtime wiring are not permission to manufacture alternative assets.

## Runtime boundaries

- `app/worker-test-main.cjs` performs narrowly anchored local source transforms on the existing game modules. It must never transform or evaluate strings received from a peer.
- `app/multiplayer/worker/` holds the scoped worker adapter, not gameplay replacements.
- `app/multiplayer/public/native-room-worker.mjs` keeps the actual WebSocket alive across navigation from the menu into the original `/aim` application.
- Native multiplayer enters plain `/aim` and supplies the selected map as a private scene document through the original scene-importer lifecycle, then mounts the original TrainLayer/HUD. Never route multiplayer through `/aim#studio-play=...`, a workshop card, or a practice drill. Keep the roster panel as a small room-information companion, not a replacement game HUD.
- Ordinary training must remain functional without a multiplayer scope. Configuration must be scoped and explicit; normal trainer scenes should remain unchanged.
- Packaged testing uses `worker-test-main.cjs`. The ordinary source launcher does not provide the same worker factory exports used by that packaged path.

## Verification and honesty

Run focused transport/worker checks after related edits:

```sh
node --test scripts/test-native-client.cjs scripts/test-native-room.cjs scripts/test-native-room-worker.cjs app/multiplayer/worker/native-patch.test.cjs
```

Run broader multiplayer regression tests when shared infrastructure changes, plus a packaging check:

```sh
node --test scripts/test-multiplayer*.cjs
CSC_IDENTITY_AUTO_DISCOVERY=false npm --prefix app run build:mac
```

Check actual multiplayer behavior in two real Electron instances before claiming that it works: both teams present, native peer models visible and moving, real cross-client health/hit propagation, original controls and presentation, and clean startup/shutdown. Protocol mocks alone do not prove player-to-player combat or UI correctness.

Preserve test profile data and saved training settings. Do not commit `app/dist`, dependency folders, generated test profiles, or large `.app` bundles. The current macOS app packaging is an unsigned local Apple Silicon build, not a notarized release.

## Licensing

The upstream MIT license covers code and scenarios, not all bundled game files. Preserve its copyright/license text and the separate Riot and other asset-owner acknowledgements. Do not state that complete packaged game assets are licensed under MIT. Third-party loader and Cloudflare license/provenance files must remain present.

Do not commit, push, or publish a release without an explicit user request. When preparing a snapshot, accurately list unfinished behavior and failed/unrun checks.
