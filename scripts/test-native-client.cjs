"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const path = require("node:path");

(async () => {
  const clientModule = await import(pathToFileURL(path.join(__dirname, "../app/multiplayer/public/net.js")).href);
  const { NativeRoomClient, normalizePlayer, normalizeWelcome, normalizeSnapshot } = clientModule;
  test("native match rules and elimination metadata survive normalization", () => {
    const snapshot = normalizeSnapshot({ snapshot: {
      phase: "matchEnd", score: { A: 3, B: 1 }, roundsToWin: 0, roundMs: 90000,
      events: [{ id: 4, attacker: "A", victim: "B", weapon: "melee", melee: true }]
    } });
    assert.equal(snapshot.roundsToWin, 0);
    assert.equal(snapshot.roundMs, 90000);
    assert.deepEqual(snapshot.scores, { A: 3, B: 1 });
    assert.equal(snapshot.events[0].weapon, "melee");
  });
  test("native player state and resume sequence are retained", () => {
    const player = normalizePlayer({ id: "friend", name: "Friend", team: "B", nativeSeq: 7, hasNativeState: true, native: {
      position: { x: 2.5, y: 4, z: -9 }, velocity: { x: 0, y: 0, z: 2 },
      alive: true, health: 100, yaw: 0.3, pitch: 0.1,
      weapon: "vandal", weaponSkin: "prime-vandal", look: "jett", ammo: 25,
    } });
    assert.equal(player.native.position.x, 2.5);
    assert.equal(player.native.weapon, "vandal");
    assert.equal(player.native.weaponSkin, "prime-vandal");
    assert.equal(player.native.look, "jett");
    assert.equal(player.nativeSeq, 7);
    assert.equal(player.hasNativeState, true);
    const welcome = normalizeWelcome({ playerId: "friend", runtime: "native", nativeSeq: 9 });
    assert.equal(welcome.runtime, "native");
    assert.equal(welcome.nativeSeq, 9);
    assert.equal(welcome.lastProcessedSeq, 9);
  });

  test("native events are isolated from generic legacy/game RPC dispatch", async () => {
    let event = null, legacyEvent = null, unknown = null;
    const client = new NativeRoomClient({ onNativeEvent: value => { event = value; }, onEvent: value => { legacyEvent = value; }, onUnknown: value => { unknown = value; } });
    client.receive(JSON.stringify({ type: "native-event", playerId: "friend", runtime: "native", event: { kind: "shot", claimedDamage: 160, weapon: "vandal" } }));
    assert.equal(event.event.claimedDamage, 160);
    assert.equal(legacyEvent, null);
    assert.equal(unknown, null);
  });

  test("native state follows ready, sequencing and the 30 Hz transport limit", () => {
    const frames = [];
    const client = new NativeRoomClient();
    Object.assign(client, { connected: true, seq: 4, socket: { readyState: WebSocket.OPEN, send: value => frames.push(JSON.parse(value)) } });
    const state = { position: { x: 0, y: 4, z: -5 }, velocity: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, alive: true, health: 100, grounded: true, crouch: false, running: true, weapon: "phantom", weaponSkin: "default", look: "phoenix", ammo: 30, lifeId: 0 };
    assert.equal(client.sendState(state), 5);
    assert.equal(client.sendState(state), 0, "not a duplicate custom physics tick");
    assert.equal(client.sendNativeEvent({ kind: "shot", targetId: "friend", claimedDamage: 160 }), true);
    assert.equal(client.requestStart(), true);
    assert.deepEqual(frames.at(-1), { type: "start" });
    assert.equal(frames[0].type, "native-state");
    assert.equal(frames[0].seq, 5);
    assert.equal(frames[0].state.weapon, "phantom");
    assert.equal(frames[1].type, "native-event");
    assert.equal(frames[1].event.targetId, "friend");
  });
})().catch(error => { console.error(error); process.exit(1); });
