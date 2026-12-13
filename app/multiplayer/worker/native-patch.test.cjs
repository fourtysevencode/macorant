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

function harness() {
  const sent = [];
  const templates = new Map(), actors = new Map();
  let localHealth = 100;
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
  return { bridge, sent, templates, actors, restore: () => { globalThis.BroadcastChannel = oldBroadcast; } };
}

test("real OkAdunfX and CnrSARj bundles accept every exact native patch", () => {
  const controller = patchController(read("app/site/_assets/r20261021-1/next/js/OkAdunfX.js"));
  const simulation = patchSimulation(read("app/site/_assets/r20261021-1/next/js/CnrSARj_.js"));
  for (const [name, source] of [["controller", controller], ["simulation", simulation]]) {
    const result = spawnSync(process.execPath, ["--input-type=module", "--check"], { input: source, encoding: "utf8" });
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
  }
  assert.match(controller, /__aimNativePeer\.beforeStep\(hs\(de\)\)/);
  assert.match(controller, /__aimNativePeer\.afterStep\(Ae,Ze\)/);
  assert.match(controller, /__aimNativePeer\.frame\(ce\);\$\.apply/);
  assert.match(simulation, /actor\.verticalVelocity=state\.velocity\.y/);
  assert.match(simulation, /sD\.set\(node\.id,fork\);cD\.set\(node\.id,uE\(node,fork\)\)/);
  assert.doesNotMatch(simulation, /cD\.set\(node\.id,XE/);
  assert.match(simulation, /actor\.__nativePeerId=id;actor\.templateId=templateId/);
  assert.match(simulation, /I\.set\(template\.id,_Q\(template,D,Q\)\)/);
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
  h.bridge.beforeStep({ actors: [{ id: "actor-runtime-77", __nativePeerId: "remote02", health: 150 }] });
  h.bridge.afterStep({ actors: [{ id: "actor-runtime-77", __nativePeerId: "remote02", health: 10, alive: true }] }, [
    { kind: "shot", hitActorId: "actor-runtime-77", origin: vector(1, 2, 3), direction: vector(0, 0, -1), hitPart: "body", hitPoint: vector(1, 2, 4) }
  ]);
  h.bridge.flush();
  const event = h.sent.find(message => message.type === "combat-event");
  assert.equal(event.event.targetId, "remote02");
  assert.equal(event.event.healthAfter, 10);
  assert.equal(event.event.damage, 140);
  assert.equal(h.actors.get("native-peer-remote02").health, 10);
  h.bridge.receive({ v: 1, scope: "ROOM01", type: "local-combat", playerId: "local01", healthAfter: 66 });
  assert.equal(h.bridge === null, false);
  h.bridge.dispose();
});
