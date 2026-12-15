<p align="center"><img src="app/build/icon.png" width="112" alt="Macorant app icon"></p>

# Macorant

Macorant is an unofficial desktop aim trainer and private multiplayer fork of openVaim. Run offline drills, build your own scenarios in Studio, or invite friends to a 1v1–3v3 room. Macorant uses the bundled renderer, maps, character rigs, weapon models, sounds and effects inherited from openVaim.

**Development preview.** Two local Electron clients previously joined an Ascent room and exchanged movement. End-to-end combat, internet matches and full 3v3 sessions still need verification. [Preview results](docs/macos-mp2.md) · [Multiplayer guide](docs/multiplayer.md)

## Build and run

Use Node.js 24 (the version used by CI) and npm. Clone the full repository so the bundled game files in `base/` and `app/site/` are available.

### macOS on Apple Silicon

```sh
npm --prefix app ci
CSC_IDENTITY_AUTO_DISCOVERY=false npm --prefix app run build:mac
```

Open `app/dist/mac-arm64/Macorant.app`. This is an unsigned local development build. Use the packaged build to test native multiplayer because it starts through the worker-enabled launcher.

### Windows and Linux

On Windows, `npm --prefix app run build` builds `app/dist/Macorant.exe` and `app/dist/Macorant-Setup.exe` after dependencies are installed. The repository also has CI configurations for Windows x64 and Linux x64 preview packages. [Packaging guide](docs/releasing.md)

For local trainer development, run `npm --prefix app start`. The source launcher uses port 8137 and the `test-data/` profile. Packaged builds default to port 8000 and keep the existing `AimTrainer` profile so settings, scores and custom drills carry over. Close any previous installation before launching Macorant. Changing ports changes the browser storage origin. [Settings and storage](docs/multiplayer.md#settings)

## Offline training

- Use the training lobby for bundled drills, bot scenarios and playlists.
- Use **Creator** to open Studio, build scenarios and play them locally.
- Configure sensitivity, controls, crosshair, video and audio in the main game. Private matches use the same preferences.

The bundled workshop catalog is available locally. A deployment can opt into a Workshop service by setting `AIM_WORKSHOP_API`. Checks for Macorant updates are player-initiated.

[Scenario format](docs/scenario-format.md) · [VALORANT settings import](docs/valorant-settings-import.md)

## Private multiplayer

1. Open **Multiplayer → Host match**. Select **Local network** for players on the same LAN or **Online · Cloudflare invite** to create a temporary public relay.
2. Create a room, then share the complete invite address privately. Friends use **Multiplayer → Join match** and paste it into **Server address**.
3. Select the map and round rules. Put at least one player on each team and have every active player ready up. The host starts loading, and the round begins once all players have loaded.
4. Press **Tab** in a match to view the scoreboard. After a finite match, the host can start a rematch. Create a new room to change maps.

The bundled rotation includes Ascent, Split, Haven, Summit, Lotus, Abyss, Corrode, Bind, Sunset, Pearl, Icebox, Fracture, both Aim Rush layouts, Aim Reflex and Boxyard. Matches default to first to five with 60-second rounds. The host can change the win target, choose infinite rounds and adjust round duration.

The native game controller handles local movement, weapon timing and hit detection. The room relays movement and trusted combat claims and keeps score, health and round timing in sync. Independent shot validation, anti-cheat, agent abilities, Spike modes, matchmaking and persistent accounts are outside the current scope. Anyone with the room invite can attempt to join while the room is open. Cloudflare relays online traffic, and Quick Tunnel addresses expire.

### Headless host

From the repository root, install the server dependency and start the native room on loopback.

```sh
npm --prefix app ci --omit=dev
node app/multiplayer/server/run.cjs --host 127.0.0.1 --port 8787
```

Share the full invite from the server output. A loopback address works only on the host. See the [headless hosting guide](docs/multiplayer.md#headless-cloud-host) for reachable WSS setup. Rooms live in memory and reset when the host process exits.

## Development and checks

| Path | What lives there |
| --- | --- |
| `app/main.js` | Electron shell and local HTTP server |
| `app/worker-test-main.cjs` | Packaged launcher with native worker hooks |
| `app/multiplayer/` | Room UI, native worker adapter, shared protocol and server |
| `app/studio/` and `scenarios/` | Studio and bundled drill source |
| `app/site/` and `base/` | Bundled trainer runtime and game files |
| `upstream/openVaim/` | Original README, license and supporting documentation |

```sh
npm --prefix app test
node --test scripts/test-native-client.cjs scripts/test-native-room.cjs scripts/test-native-room-worker.cjs app/multiplayer/worker/native-patch.test.cjs
node --test scripts/test-multiplayer*.cjs
```

The automated checks cover scenario data, transport and worker integration. To verify a match, use two packaged Electron clients and check native peer models, movement, cross-client hit and health changes, the original controls and HUD, and clean shutdown.

[Contributor notes](AGENTS.md) · [Architecture](docs/architecture.md) · [Release tooling](docs/release-updates.md) · [Game file provenance](docs/game-files.md)

## Upstream and license

Macorant is based on [unkwsr/open-aim](https://github.com/unkwsr/open-aim) at commit `368edd290d9913ae87c09ab152fa4363a8072d91`. The [original openVaim README](upstream/openVaim/README.md) and [MIT license](upstream/openVaim/LICENSE) are preserved verbatim. Upstream download links in the archive refer to openVaim builds.

The MIT license covers the code and scenarios. VALORANT and its related maps, art, models and sounds belong to Riot Games and the respective asset owners. Macorant is an unaffiliated fan project. The original trainer credits ishoutu for the original idea and map compression methods. Third-party notices for the [Studio loaders](app/studio/vendor/addons/) and [cloudflared](app/multiplayer/vendor/) are retained.
