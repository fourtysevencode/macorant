# Native multiplayer worker adapter

`native-patch.cjs` contains the only runtime wiring. It transforms the two known
local bundle strings; it never transforms a message received from a peer.

## Installation (main process, later integration)

In the existing `fs.readFileSync` hooks in `worker-test-main.cjs`:

```js
const nativePeer = require("./multiplayer/worker/native-patch.cjs");
// OkAdunfX.js: s = nativePeer.patchController(s);
// CnrSARj_.js: s = nativePeer.patchSimulation(s);
```

Apply only when the native multiplayer proof is wanted. The generated adapter
adds no peer or geometry without typed peer traffic. No installed build is changed
by these source files.

## Verified source boundaries

- `nf` gets `nativeEnsurePeerActor`, `nativeApplyPeerState`,
  `nativeRemovePeerActor`, and `nativeApplyLocalHealth` immediately before its
  existing `saveState(){aimLoadout.store(zg(),Cg);...}` method. The methods operate
  on native `iA`, `bA`, and `n`; they never use whole-state restore. Dynamic actors
  use a fixed `pg` spawner with `sD.set(id, fork)` and `cD.set(id, uE(node, fork))`.
  Dispatcher/rng families are not substituted for spawner records.
- Early and late spawner IDs both use `native-spawn-` plus the stable peer actor ID.
  The actor retains `__nativePeerId` while `templateId` changes with look/weapon,
  so native runtime `actor-...` identities and combat attribution cannot detach.
- `Yf` gets `nativeEnsureActor` beside `actorTemplates`, using its existing `_Q`
  factory. Humanoids, skins, rigs, and native colliders remain original resources.
- `Jy` gets one scoped bridge and calls it at:
  - `To`: add already-known humanoid descriptors before the native stage/simulation;
  - immediately before `de.step(je)`: preserve target health for combat deltas;
  - after `hs(de)` and that step's events: publish accepted native shot outcomes;
  - before `Uf.apply`: flush peer state and publish the actual local native state;
  - `Yu`: remove peer actors and close the channel.

There is deliberately no replacement `$.apply`: the existing
`$.apply(ce,Cn,fe,$u(ce),previousPhysicsSnapshot)` continues to render the
network-updated native `iA` actors. That gives both live hit targets and retained
presentation. `nf.snapshot()` supplies `player.position`, `velocity`,
`verticalVelocity`, `grounded`, `yaw`, `pitch`, recoil, health, and native actor
position/health/alive/visible/bornTick/behavior. Outgoing transport velocity is
mapped from native horizontal `x/y` to world `x/z`, with `verticalVelocity` as y.

## Typed BroadcastChannel

Channel name: `aim-native-peer-v1`; every message has `v:1` and a room `scope`.
Only the message kinds below are accepted. Invalid/unknown messages are discarded;
no kind is interpreted as a method, expression, URL, or RPC.

Initial configuration:

```js
channel.postMessage({
  v: 1, scope: room.toUpperCase(), type: "configure", playerId
});
```

Incoming states:

```js
{ v: 1, scope, type: "peer-state", peerId, seq, tick, state: {
  position, velocity, yaw, pitch, health, alive, weapon, weaponSkin, look,
  grounded, crouch, running, ammo, lifeId
} }
```

Other incoming kinds:

- `peer-remove {peerId}`: hides the actor without inventing a health value.
- `local-combat {playerId, healthAfter}`: applies the reported resulting local
  health for that player. Hit validation/dedup belongs to the typed page transport.

Worker output:

- `worker-ready {playerId}` after configuration.
- `local-state {playerId, seq, tick, state}` at at most 30 Hz.
- `combat-event {playerId, eventSeq, event}` for original local shots that hit a
  peer. `event.kind` is `native-shot`; it contains `targetId`, original
  `origin/direction/hitPart/hitPoint`, and observed `healthAfter`/`damage`.

## Important limits

- Peer templates use native `body.look` and `body.weapon`; changing either changes
  `templateId`, so `Uf` recycles its original model. A remote `weaponSkin` is sent as
  metadata but there is no exposed per-bot third-person skin field in this runtime;
  it is not faked. The local original viewmodel/skins/effects/audio stay unchanged.
- Native drill targets are damageable enemies; team arbitration, friendly-fire
  policy, scoring, and round transitions remain the native room/page owner's job.
  This adapter does not invent those mechanics.
- The friends relay explicitly trusts native combat claims. This adapter reports
  original hit results; it does not add lag compensation or authoritative anticheat.
