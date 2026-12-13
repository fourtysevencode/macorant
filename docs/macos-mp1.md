# openVaim multiplayer preview 1 · macOS Apple Silicon

This unsigned, unnotarized arm64 build uses openVaim 1.5.4. The multiplayer preview tag distinguishes it from upstream builds. Windows, Linux and Intel Mac binaries are outside this release.

## Play a private match

1. Extract the archive and open the app on both Macs. Use the same build. If macOS blocks the unsigned app, follow your device's security policy.
2. In Multiplayer, have one player host. For LAN play select the private interface reachable by the other Mac. For internet play choose the Cloudflare option and wait for the public invite.
3. Share the complete invite privately. Other players select Join and paste the link. Leave the optional room code blank when the link already contains it.
4. Confirm both teams in Players. The host selects **Start for everyone** once. Everyone loads Ascent independently and enters on the same server signal. A slower device can take longer. The host must keep the game open.
5. Check Players with Tab. Opposing spawns can be about 100 meters apart. A background window may pause and require Resume when focused.

## Changes

- Kept the room socket alive across the lobby transition. The game checks the room and player identity before importing the map.
- Moved readiness to map preparation. The client listens for the live snapshot after loading instead of polling the engine until play begins.
- Fixed the 2/2 stall after reconnecting. Expired seats stop blocking the round. Fresh joins balance connected teams while preserving the three-player cap.
- Corrected outgoing state before the first health update and registered remote players with the native spawner when they arrive after scene setup.

## Verification and limits

Two local Electron clients entered the same live room and exchanged movement in both directions. Automated tests cover stale readiness, disconnect expiry and a returning guest with a fresh ID. The last team-balancing change was regression-tested separately. Internet play, a direct visual encounter, damage between real clients and full 3v3 play remain unverified. This preview relies on trusted clients. Keep invites secret.

See [the multiplayer guide](multiplayer.md) for setup, debugging, protocol boundaries and third-party notices. The MIT license applies to code and scenarios. Game assets remain subject to their respective owners' rights.
