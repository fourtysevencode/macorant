# openVaim multiplayer preview 2 · Apple Silicon

This release includes the [shared-room fixes from preview 1](https://github.com/fourtysevencode/openVaim-but-multiplayer/blob/v1.5.4-mp.2/docs/macos-mp1.md), plus a fix for missing players when a spawn point already exists. It reduces CPU work by reusing player models and decoding each network message once. Graphics settings and the network update rate are unchanged.

## Install and play

1. Download the macOS arm64 disk image. Check its SHA-256 against the release checksum before opening it. The app is unsigned and unnotarized. Follow your Mac’s security policy.
2. Drag openVaim to Applications. Use this same preview on both devices. The underlying app version is 1.5.4.
3. In Multiplayer, create a private room and share the full invite privately. Guests should paste the complete link into Join. The host selects **Start for everyone** once both teams are present.
4. Wait for everyone to load. The server starts the match automatically. A disconnected seat is reserved for up to 30 seconds by default. Press Tab for the roster. A background window may pause and need Resume.

## Your settings

Multiplayer uses the local openVaim profile for controls, sensitivity, crosshair, audio, video and other game preferences. Configure them in the main game before joining. Each player keeps their own settings. The host controls match loading, not other players’ preferences. The separate lobby sensitivity slider has been removed. The old slider value is ignored.

## Scope and limits

- Private Ascent games, with up to three players per side. Teammates and opponents can start far apart.
- The relay trusts the clients. Use this with people you know. Cloudflare invitations are temporary and send traffic through Cloudflare.
- Two local clients exchanged movement in testing. Internet play, full 3v3 sessions and damage between real clients still need verification. Agent abilities are outside this preview.
- Shared performance changes apply to the desktop code for macOS, Windows and Linux. Only macOS Apple Silicon was tested and packaged. No FPS increase is guaranteed.
- MIT covers code and scenarios. Game assets and third-party components remain subject to their respective owners’ rights.

[Multiplayer guide](https://github.com/fourtysevencode/openVaim-but-multiplayer/blob/v1.5.4-mp.2/docs/multiplayer.md) · [Performance measurements](https://github.com/fourtysevencode/openVaim-but-multiplayer/blob/v1.5.4-mp.2/docs/multiplayer-performance.md)
