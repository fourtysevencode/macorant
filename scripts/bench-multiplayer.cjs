"use strict";
// CPU microbenchmark for the network parser and native peer bridge. No GPU or map.
const { createNativePeerBridge } = require("../app/multiplayer/worker/native-peer-bridge.cjs");
const { performance } = require("node:perf_hooks");
const state = {
  position: { x: 3, y: 2, z: -9 }, velocity: { x: 0, y: 0, z: 1 },
  yaw: .5, pitch: 0, alive: true, health: 100, grounded: true, running: true,
  crouch: false, weapon: "vandal", weaponSkin: "default", look: "phoenix", ammo: 25, lifeId: 1
};
function measure(label, count, run) {
  const samples = [];
  for (let i = 0; i < 9; ++i) {
    const start = performance.now();
    for (let j = 0; j < count; ++j) run();
    if (i >= 2) samples.push((performance.now() - start) * 1000 / count);
  }
  console.log(label, samples.sort((a,b) => a-b)[3].toFixed(2), "microseconds/op");
}
(async () => {
  const { NativeRoomClient } = await import("../app/multiplayer/public/net.js");
  const players = Array.from({ length: 6 }, (_, i) => ({
    id: "p" + i, team: i % 2 ? "A" : "B", connected: true, ready: true,
    native: state, nativeSeq: 1, hasNativeState: true
  }));
  const wire = JSON.stringify({ type: "snapshot", snapshot: { phase: "live", players } });
  let received = 0;
  const client = new NativeRoomClient({ onSnapshot(s) { received += s.players.length; } });
  measure("6-player snapshot", 4000, () => client.receive(wire));
  if (received !== 6 * 9 * 4000) throw Error("snapshot missing");
  const oldChannel = globalThis.BroadcastChannel;
  globalThis.BroadcastChannel = class { postMessage() {} close() {} };
  const templates = new Map();
  let installs = 0, applies = 0;
  const bridge = createNativePeerBridge({
    localState: () => state,
    ensurePeer(id, actor, key, template) { installs++; templates.set(key, template); return true; },
    applyPeerState() { applies++; return true; }, removePeer() {}
  });
  try {
    bridge.configure({ scope: "BENCH", playerId: "p0" });
    let frame = 0;
    measure("5 peers at 120 Hz with 30 Hz updates", 20000, () => {
      if (++frame % 4 === 0) for (let i = 1; i <= 5; ++i) {
        bridge.receive({ v: 1, scope: "BENCH", type: "peer-state", peerId: players[i].id, seq: frame, state });
      }
      bridge.frame({ tick: frame }, frame * 1000 / 120);
    });
    console.log({ installs, applies, models: templates.size });
  } finally { bridge.dispose(); globalThis.BroadcastChannel = oldChannel; }
})().catch(error => { console.error(error); process.exitCode = 1; });
