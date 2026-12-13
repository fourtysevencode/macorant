# Multiplayer performance

The shared Electron worker and WebSocket client use the same code on macOS, Windows and Linux. Measurements below were taken on an Apple A18 Pro Mac with Node 26.10.0. Windows and Linux have not been benchmarked.

## What changed after preview 1

- Native room messages go through one JSON parse. The client copies the position and velocity vectors directly instead of serializing each state again.
- The game worker registers a player model once per appearance and stage. It still applies updated poses every frame. A scene rebuild, changed model or missing actor triggers a fresh binding.
- The simulation reads pre-step actor health directly when peers exist. Ordinary training skips that multiplayer snapshot work.
- The shared network update limit stays at 30 Hz. Graphics quality, frame caps and player preferences are unchanged.

## Reproduce the CPU benchmark

Run `node scripts/bench-multiplayer.cjs` in the repository root. To compare with the release, run the same script with the worker and network files from `v1.5.4-mp.1`. The benchmark warms up twice and reports the median of seven samples. Two runs of each version, in baseline, optimized, optimized, baseline order, produced these ranges.

| Operation | Preview 1 | Optimized |
| --- | ---: | ---: |
| Decode one six-player snapshot | 22.10–25.33 µs | 9.15–9.25 µs |
| Process one frame with five peers, 120 Hz rendering and 30 Hz inputs | 1.55 µs | 0.35–0.37 µs |
| Model registrations over 180,000 frames in one stable scene | 1,124,985 | 5 |
| Pose applications over the same frames | 1,124,985 | 1,124,985 |

The benchmark uses lightweight hooks and synthetic packets. It measures CPU costs in the bridge and parser. It cannot predict the GPU cost of drawing the map or the FPS gain on another computer.

## Frame timing

Use separate clean profiles for the two builds, identical graphics settings, the same map and a stationary remote peer. Wait until the controller is running and the peer is visible. Record frame completion timestamps for at least 10 seconds, then compare FPS and the 95th percentile of consecutive frame intervals. Repeat with an uncapped display before claiming higher peak FPS.

On the test Mac, a single 10-second sample per build with one visible stationary network peer measured 50.9 FPS before and 59.4 FPS after, with 95th-percentile frame intervals of 30.7 ms and 22.0 ms respectively. These short samples were taken in the packaged Ascent scene with the default 60 Hz pacing. Machine load, shader warmup and scheduling varied. The results do not isolate a causal FPS gain. An earlier run without a visible peer reached about 60 FPS in both builds and was excluded from the visible-peer comparison.
