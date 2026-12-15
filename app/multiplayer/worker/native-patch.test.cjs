"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { patchController, patchSimulation } = require("./native-patch.cjs");
const { createNativePeerBridge } = require("./native-peer-bridge.cjs");

const root = path.resolve(__dirname, "../../..");
const read = relative => fs.readFileSync(path.join(root, relative), "utf8");

function parseScenario(relative) {
  const outer = JSON.parse(read(relative));
  return typeof outer.scene.doc === "string" ? JSON.parse(outer.scene.doc) : outer.scene.doc;
}

const vector = (x, y, z) => ({ x, y, z });
const native = overrides => ({
  position: vector(.5, 2, -.6), velocity: vector(0, 0, 0), yaw: .25, pitch: -.1,
  alive: true, health: 150, grounded: true, crouch: 0, running: false,
  weapon: "vandal", weaponSkin: "default-vandal", look: "chamber", ammo: 25, lifeId: 1,
  ...overrides
});

function harness(options = {}) {
  const sent = [];
  const templates = new Map(), actors = new Map();
  let localHealth = 100, sceneReady = options.sceneReady !== false;
  class Broadcast {
    constructor(name) { this.name = name; }
    postMessage(message) { sent.push(structuredClone(message)); }
    close() {}
  }
  const oldBroadcast = globalThis.BroadcastChannel;
  globalThis.BroadcastChannel = Broadcast;
  const bridge = createNativePeerBridge({
    localState: () => native({ alive: localHealth > 0, health: localHealth, velocity: vector(1, 0, 2) }),
    ensurePeer(_peerId, actorId, templateId, template) {
      if (!sceneReady) return false;
      templates.set(templateId, template);
      if (!actors.has(actorId)) actors.set(actorId, { id: actorId, health: template.health });
      return true;
    },
    applyPeerState(actorId, templateId, state) {
      Object.assign(actors.get(actorId), { templateId, ...structuredClone(state) });
      return true;
    },
    removePeer(actorId) { if (actors.has(actorId)) actors.get(actorId).alive = false; },
    applyLocalHealth(health) { localHealth = health; },
  });
  return { bridge, sent, templates, actors, setSceneReady: value => { sceneReady = value; },
    restore: () => { globalThis.BroadcastChannel = oldBroadcast; } };
}

test("real OkAdunfX and CnrSARj bundles accept every exact native patch", () => {
  const controller = patchController(read("app/site/_assets/r20261021-1/next/js/OkAdunfX.js"));
  const simulation = patchSimulation(read("app/site/_assets/r20261021-1/next/js/CnrSARj_.js"));
  for (const [name, source] of [["controller", controller], ["simulation", simulation]]) {
    const result = spawnSync(process.execPath, ["--input-type=module", "--check"], { input: source, encoding: "utf8" });
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
  }
  assert.ok(controller.includes("de.nativeBeforeStep(__aimNativePeer)"));
  assert.ok(simulation.includes("bridge.beforeStep({actors:iA},n.health??JB)"));
  assert.match(controller, /__aimNativePeer\.afterStep\(Ae,Ze\)/);
  assert.match(controller, /__aimNativePeer\.frame\(ce,undefined,false\);\$\.apply/);
  assert.ok(controller.includes("health:p.health??Cs,alive:(p.health??Cs)>0"), "use native health before the first update");
  assert.ok(simulation.includes("bA.set(id,{...template,id})"), "register the stable spawn template");
  assert.ok(simulation.includes("const spawned=jE(") && simulation.includes("iA.push(...spawned)"), "late peers use the native spawner");
  assert.match(simulation, /actor\.verticalVelocity=state\.velocity\.y/);
  assert.match(simulation, /sD\.set\(node\.id,fork\);cD\.set\(node\.id,uE\(node,fork\)\)/);
  assert.doesNotMatch(simulation, /cD\.set\(node\.id,XE/);
  assert.match(simulation, /pg\.find\(c=>c\.id==='native-spawn-'\+id\)/);
  assert.match(simulation, /actor\.__nativePeerId=id;actor\.templateId=templateId/);
  assert.match(simulation, /actor\.offset=\{x:0,y:0,z:0\}/);
  assert.match(simulation, /actor\.alive=state\.alive&&state\.health>0;actor\.visible=true/, "keep the original death animation visible");
  assert.match(simulation, /I\.set\(template\.id,_Q\(template,D,Q\)\)/);
  assert.match(simulation, /import \{chamberRules,chamberFields,chamberSnapshot,chamberAmmoKey\}/);
});

test("real Ascent source supplies the native humanoid model template fields", () => {
  const doc = parseScenario("scenarios/creator-ascent-drill.json");
  const actor = doc.actors.find(item => item.body?.shape === "humanoid");
  assert.ok(actor);
  assert.equal(actor.body.look, "chamber");
  assert.equal(actor.body.weapon, "phantom");
  assert.equal(doc.environment.map, "ascent");
  assert.equal(doc.rules.playerMovable, true);
});

test("real Ascent fixed-spawn records retain peer identity and unscoped scenes are untouched", t => {
  const h = harness(); t.after(h.restore);
  const scene = parseScenario("scenarios/ascent-a-main-attack-pre-aim-easy.json");
  assert.equal(h.bridge.prepareScene(scene), scene);
  h.bridge.configure({ scope: "ROOM01", playerId: "local01" });
  h.bridge.receive({ v: 1, scope: "ROOM01", type: "peer-state", peerId: "remote02", seq: 1, state: native(), tick: 0 });
  const prepared = h.bridge.prepareScene(scene);
  const spawn = prepared.spawners.find(item => item.id === "native-spawn-native-peer-remote02");
  assert.equal(spawn.kind, "fixed");
  assert.equal(spawn.actorTemplateId, "native-peer-remote02");
  assert.equal(prepared.actors[0].body.shape, "humanoid");
  h.bridge.dispose();
});

test("private Ascent needs spawns only from native peers and accepts its original UI spawn binding", t => {
  const h = harness(); t.after(h.restore);
  const original = parseScenario("scenarios/creator-ascent-drill.json");
  const privateDoc = { ...original, playerSpawn: undefined, spawners: [], dispatchers: [] };
  const nativeSpawn = { position: vector(-.381, 4.000027, -39.079), yaw: .149 };
  h.bridge.configure({ scope: "ABCD", playerId: "host01" });
  // Matches controllerPrelude's validated playerSpawn override shape.
  const scene = { ...privateDoc, playerSpawn: { position: nativeSpawn.position, yaw: nativeSpawn.yaw } };
  h.bridge.receive({ v: 1, scope: "ABCD", type: "peer-state", peerId: "guest02", seq: 1,
    state: native({ position: vector(-.872, 4.000013, -36.95), look: "chamber", weapon: "vandal" }), tick: 1 });
  const prepared = h.bridge.prepareScene(scene);
  assert.equal(privateDoc.spawners.length, 0);
  assert.equal(prepared.spawners.length, 1);
  assert.equal(prepared.dispatchers.length, 0);
  assert.deepEqual(prepared.spawners[0], { id: "native-spawn-native-peer-guest02", kind: "fixed",
    actorTemplateId: "native-peer-guest02", position: vector(-.872, 4.000013, -36.95),
    size: vector(0, 0, 0), faceTarget: false, maxAlive: 1, spawnDelay: [0, 0], name: "Multiplayer peer" });
  assert.equal(prepared.actors[0].body.shape, "humanoid");
  assert.equal(prepared.playerSpawn.position, nativeSpawn.position);
  assert.equal(prepared.playerSpawn.yaw, nativeSpawn.yaw);
  assert.doesNotMatch(h.bridge.prepareScene.toString(), /scene\.spawners|\.\.\.reference/);
  h.bridge.dispose();
});

test("exact shared-worker peer packet survives Jy setup and reaches native actor updates", t => {
  const h = harness({ sceneReady: false }); t.after(h.restore);
  h.bridge.receive({ v: 1, scope: "ABCD", type: "configure", playerId: "host01", runtime: "native" });
  const envelope = { v: 1, scope: "ABCD", type: "peer-state", peerId: "guest02", seq: 17, sequence: 17,
    tick: 884, state: native({ health: 100, position: vector(-.872, 4.000013, -36.95) }) };
  const before = h.bridge.receive(envelope);
  assert.equal(before, undefined);
  assert.equal(h.bridge.peerCount, 1);
  assert.equal(h.actors.size, 0); // de/stage still do not exist during Jy initialization.
  let peer = h.bridge.inspect().peers[0];
  assert.equal(peer.templateReady, false);
  assert.equal(peer.seq, 17);
  assert.equal(peer.tick, 884);
  assert.equal(h.bridge.inspect().rejectedPeerStates, 0);
  const source = parseScenario("scenarios/creator-ascent-drill.json");
  const prepared = h.bridge.prepareScene({ ...source, spawners: [], dispatchers: [] });
  assert.equal(prepared.actors.length, 1);
  assert.equal(prepared.spawners.length, 1);
  h.setSceneReady(true);
  h.bridge.flush();
  assert.equal(h.actors.get("native-peer-guest02").health, 100);
  assert.equal(h.templates.get("native-peer-guest02:chamber:vandal").body.shape, "humanoid");
  peer = h.bridge.inspect().peers[0];
  assert.equal(peer.templateReady, true);
  assert.equal(peer.applied, true);
  assert.equal(peer.health, 100);
  assert.equal(h.bridge.inspect().rejectedPeerStates, 0);
  h.bridge.receive({ ...envelope, seq: 18, state: null });
  assert.equal(h.bridge.peerCount, 1);
  assert.equal(h.bridge.inspect().rejectedPeerStates, 1);
  h.bridge.dispose();
});

test("typed peer states create only humanoid templates and reject stale/invalid data", t => {
  const h = harness(); t.after(h.restore);
  // First contact uses the same eager control channel available to the page.
  h.bridge.receive({ v: 1, scope: "ROOM01", type: "configure", playerId: "local01" });
  assert.equal(h.bridge.scope, "ROOM01");
  h.bridge.receive({ v: 1, scope: "ROOM01", type: "peer-state", peerId: "remote02", seq: 1, state: native(), tick: 40 });
  assert.equal(h.actors.get("native-peer-remote02").health, 150);
  assert.equal(h.templates.get("native-peer-remote02:chamber:vandal").body.shape, "humanoid");
  const scene = h.bridge.prepareScene({ actors: [] });
  assert.deepEqual(scene.actors.map(actor => actor.id), ["native-peer-remote02"]);
  assert.equal(scene.actors[0].body.look, "chamber");
  h.bridge.receive({ v: 1, scope: "ROOM01", type: "peer-state", peerId: "remote02", seq: 1, state: native({ health: 1 }), tick: 41 });
  assert.equal(h.actors.get("native-peer-remote02").health, 150);
  h.bridge.receive({ v: 1, scope: "ROOM01", type: "peer-state", peerId: "remote02", seq: 2, state: { eval: "globalThis.pwned=1" } });
  assert.equal(globalThis.pwned, undefined);
  h.bridge.receive({ v: 1, scope: "ROOM01", type: "peer-state", peerId: "remote02", seq: 3,
    state: native({ look: "reyna", weapon: "phantom" }) });
  assert.equal(h.actors.get("native-peer-remote02").templateId, "native-peer-remote02:reyna:phantom");
  h.bridge.dispose();
});

test("native shot events use actual post-hit health and no cached-state resurrection", t => {
  const h = harness(); t.after(h.restore);
  h.bridge.configure({ scope: "ROOM01", playerId: "local01" });
  h.bridge.receive({ v: 1, scope: "ROOM01", type: "peer-state", peerId: "remote02", seq: 1, state: native(), tick: 40 });
  h.bridge.receive({ v: 1, scope: "ROOM01", type: "match-state", round: 2, health: 100, phase: "live", seconds: 55 });
  h.bridge.syncRound(() => {});
  h.bridge.beforeStep({ actors: [{ id: "actor-runtime-77", __nativePeerId: "native-peer-remote02", health: 150 }] });
  h.bridge.afterStep({ actors: [{ id: "actor-runtime-77", __nativePeerId: "native-peer-remote02", health: 10, alive: true }] }, [
    { kind: "shot", hitActorId: "actor-runtime-77", origin: vector(1, 2, 3), direction: vector(0, 0, -1), hitPart: "body", hitPoint: vector(1, 2, 4) }
  ]);
  h.bridge.flush();
  const event = h.sent.find(message => message.type === "combat-event");
  assert.equal(event.event.targetId, "remote02");
  assert.equal(event.event.round, 2);
  assert.equal(event.event.damage, 140);
  assert.equal(h.actors.get("native-peer-remote02").health, 10);

  h.bridge.dispose();
});

test("native melee events forward actual knife damage and hit metadata", t => {
  const h = harness(); t.after(h.restore);
  h.bridge.configure({ scope: "ROOM01", playerId: "local01" });
  h.bridge.receive({ v: 1, scope: "ROOM01", type: "peer-state", peerId: "remote02", seq: 1, state: native(), tick: 40 });
  h.bridge.receive({ v: 1, scope: "ROOM01", type: "match-state", round: 3, health: 100, phase: "live", seconds: 45 });
  h.bridge.syncRound(() => {});
  h.bridge.beforeStep({ actors: [{ id: "actor-runtime-77", __nativePeerId: "native-peer-remote02", health: 150 }] });
  h.bridge.afterStep({ actors: [{ id: "actor-runtime-77", __nativePeerId: "native-peer-remote02", health: 0, alive: false }] }, [
    { kind: "melee", hitActorId: "actor-runtime-77", hitPoint: vector(1, 1, 4), damage: 150, heavy: 1, backstab: 1 }
  ]);
  const event = h.sent.find(message => message.type === "combat-event")?.event;
  assert.equal(event.kind, "native-melee");
  assert.equal(event.targetId, "remote02");
  assert.equal(event.damage, 150);
  assert.equal(event.heavy, true);
  assert.equal(event.backstab, true);
  h.bridge.dispose();
});

test("reuse the peer model across frames and rebuild it for a new stage or appearance", t => {
  const h = harness();
  t.after(() => { h.bridge.dispose(); h.restore(); });
  h.bridge.configure({ scope: "PRIVATE", playerId: "local" });
  const packet = { v: 1, scope: "PRIVATE", type: "peer-state", peerId: "other", seq: 1, state: native() };
  h.bridge.receive(packet);
  const attempts = () => h.bridge.inspect().peers[0].ensureAttempts;
  for (let frame = 0; frame < 240; frame++) h.bridge.frame({ tick: frame }, frame * 8);
  h.bridge.receive({ ...packet, seq: 2, state: native({ position: vector(3, 2, 1) }) });
  assert.equal(attempts(), 1);
  assert.deepEqual(h.actors.get("native-peer-other").position, vector(3, 2, 1));
  h.bridge.receive({ ...packet, seq: 3, state: native({ look: "reyna" }) });
  assert.equal(attempts(), 2);
  h.bridge.prepareScene({});
  h.bridge.flush();
  assert.equal(attempts(), 3);
});
