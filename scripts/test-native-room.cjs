"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const appDir = path.join(__dirname, "../app");
const MatchServer = require("../app/multiplayer/server/match-server.cjs");

function resolveWs() {
  try { return require.resolve("ws", { paths: [appDir, __dirname] }); }
  catch (_) { return null; }
}
const wsPath = resolveWs();
const sleepTicks = ticks => new Promise(resolve => setTimeout(resolve, Math.ceil(ticks * 1000 / 60)));

function socketClient(url, WebSocket) {
  const socket = new WebSocket(url);
  const messages = [];
  const waiters = new Set();
  socket.on("message", data => {
    messages.push(JSON.parse(String(data)));
    for (const waiter of waiters) waiter();
  });
  const opened = new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  function waitFor(predicate, timeoutMs = 4000) {
    const found = messages.find(predicate);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(check);
        reject(new Error("Timed out: " + JSON.stringify(messages.slice(-5))));
      }, timeoutMs);
      function check() {
        const message = messages.find(predicate);
        if (!message) return;
        clearTimeout(timer);
        waiters.delete(check);
        resolve(message);
      }
      waiters.add(check);
    });
  }
  return { socket, messages, opened, waitFor };
}

function nativeState(overrides = {}) {
  return Object.assign({
    position: { x: -3, y: 0, z: 5 }, velocity: { x: 0.25, y: 0, z: -1.5 },
    yaw: 0.75, pitch: -0.08, alive: true, health: 100,
    grounded: true, crouch: 0.25, running: false,
    weapon: "vandal", weaponSkin: "prime-vandal", look: "jett", ammo: 25,
    lifeId: 1
  }, overrides);
}

async function hello(client, name) {
  await client.opened;
  client.socket.send(JSON.stringify({ type: "hello", protocol: 1, name }));
  const welcome = await client.waitFor(message => message.type === "welcome");
  assert.equal(welcome.runtime, "native");
  assert.equal(welcome.nativeSeq, 0);
  return welcome;
}

test("native runtime is opt-in and legacy constructor remains unchanged", () => {
  assert.equal(new MatchServer().runtime, "legacy");
  assert.equal(new MatchServer({ runtime: "native" }).runtime, "native");
  assert.deepEqual(new MatchServer().info().runtime, undefined);
  assert.throws(() => new MatchServer({ runtime: "other" }), /runtime must be/);
});

test("native 1v1 forwards trusted state/events without simulation and host closes cleanly", { skip: !wsPath }, async t => {
  const WebSocket = require(wsPath);
  const server = new MatchServer({ host: "127.0.0.1", port: 0, roomCode: "native-room", runtime: "native", config: { countdownMs: 60, intermissionMs: 350, roundWins: 2 } });
  const address = await server.listen();
  assert.equal(address.room, "NATIVE-ROOM");
  const clients = [];
  t.after(async () => {
    for (const client of clients) { try { client.socket.terminate(); } catch (_) {} }
    if (server.httpServer) await server.close();
  });
  const url = `ws://127.0.0.1:${address.port}/ws?room=native-room`;
  const attacker = socketClient(url, WebSocket), defender = socketClient(url, WebSocket);
  clients.push(attacker, defender);
  const [attackerWelcome, defenderWelcome] = await Promise.all([hello(attacker, "Attacker"), hello(defender, "Defender")]);
  assert.equal(attackerWelcome.team, "A");
  assert.equal(defenderWelcome.team, "B");
  assert.equal(server.info().runtime, "native");
  const room = server.getRoom(address.room);
  assert.equal(room.runtime, "native");
  assert.equal(room.sim.step, undefined, "native roster has no legacy Simulation.step");
  assert.equal(room.sim._move, undefined, "native roster has no custom movement");
  let raycasts = 0;
  room.arena.raycast = () => { raycasts++; throw new Error("native transport called a fake ray"); };

  assert.notEqual(attackerWelcome.playerId, defenderWelcome.playerId, "two UI peers retain distinct identities");
  defender.socket.send(JSON.stringify({ type: "start" }));
  await defender.waitFor(message => message.type === "error" && message.code === "start_host_required");
  assert.equal(room.phase, "lobby", "a guest cannot start the match");
  defender.socket.send(JSON.stringify({ type: "ready", ready: true }));
  await defender.waitFor(m => m.type === "snapshot" && m.snapshot.players.some(p => p.id === defenderWelcome.playerId && p.ready));
  attacker.socket.send(JSON.stringify({ type: "start" }));
  const loading = await defender.waitFor(message => message.type === "snapshot" && message.snapshot.phase === "loading");
  assert.equal(loading.runtime, "native");
  assert.ok(loading.snapshot.players.every(p => !p.ready), "pre-load readiness cannot start the game");
  assert.equal(loading.snapshot.round, 0, "host start shares loading without starting another local round");
  attacker.socket.send(JSON.stringify({ type: "start" }));
  await sleepTicks(45);
  assert.equal(room.round, 0, "duplicate host start is idempotent while loading");
  attacker.socket.send(JSON.stringify({ type: "ready", ready: true }));
  await sleepTicks(45);
  assert.equal(room.phase, "loading", "native readiness from one team does not start the match alone");
  defender.socket.send(JSON.stringify({ type: "ready", ready: true }));
  const started = await defender.waitFor(message => message.type === "snapshot" && message.snapshot.phase === "live");
  assert.equal(started.runtime, "native");
  assert.equal(started.snapshot.round, 1, "host start plus both native-ready teams starts native round one for everyone");

  // Reproduce the original zero-actor proof: missing yaw/alive/grounded/etc. is not a full state.
  attacker.socket.send(JSON.stringify({ type: "native-state", seq: 1, state: {
    position: { ...attackerWelcome.nativeSpawn.position }, velocity: { x: 0, y: 0, z: 0 },
    view: { yaw: attackerWelcome.nativeSpawn.yaw, pitch: 0 }, health: 100, crouching: false, weapon: "vandal"
  } }));
  await attacker.waitFor(message => message.type === "error" && message.code === "invalid_native_state");
  assert.equal(room.sim.getPlayer(attackerWelcome.playerId).native.health, 100);
  assert.equal(room.sim.getPlayer(attackerWelcome.playerId).hasNativeState, false);

  attacker.socket.send(JSON.stringify({ type: "native-state", seq: 1, state: nativeState() }));
  defender.socket.send(JSON.stringify({ type: "native-state", seq: 1, state: nativeState({
    position: { x: -8, y: 1, z: -9 }, look: "reyna", weapon: "phantom", weaponSkin: "default", lifeId: 1
  }) }));
  const statePacket = await defender.waitFor(message => message.type === "snapshot" &&
    message.snapshot.players.some(player => player.id === attackerWelcome.playerId && player.nativeSeq === 1) &&
    message.snapshot.players.some(player => player.id === defenderWelcome.playerId && player.nativeSeq === 1));
  const nativeAttacker = statePacket.snapshot.players.find(player => player.id === attackerWelcome.playerId);
  assert.deepEqual(nativeAttacker.native.position, { x: -3, y: 0, z: 5 });
  assert.deepEqual(nativeAttacker.native.velocity, { x: 0.25, y: 0, z: -1.5 });
  assert.equal(nativeAttacker.native.crouch, 0.25);
  assert.equal(nativeAttacker.native.weaponSkin, "prime-vandal");
  assert.equal(nativeAttacker.native.look, "jett");
  assert.equal(nativeAttacker.native.lifeId, 1);

  const nativeEvent = {
    kind: "shot", targetId: defenderWelcome.playerId,
    origin: { x: -3, y: 1.62, z: 5 }, direction: { x: 0, y: 0, z: -1 },
    hitPoint: { x: -3, y: 1.6, z: -2 }, hitActorId: "peer-native-actor",
    claimedDamage: 160, fogSeenByFriend: false
  };
  attacker.socket.send(JSON.stringify({ type: "native-event", event: nativeEvent }));
  const forwarded = await defender.waitFor(message => message.type === "native-event");
  assert.equal(forwarded.runtime, "native");
  assert.equal(forwarded.playerId, attackerWelcome.playerId);
  assert.equal(forwarded.eventSeq, 1);
  assert.deepEqual(forwarded.origin, nativeEvent.origin);
  assert.deepEqual(forwarded.event, nativeEvent);
  assert.equal(forwarded.weapon, "vandal");
  assert.equal(forwarded.weaponSkin, "prime-vandal");
  assert.equal(forwarded.shooter.yaw, 0.75);
  assert.equal(forwarded.shooter.pitch, -0.08);
  assert.equal(forwarded.shooter.look, "jett");
  assert.equal(attacker.messages.some(message => message.type === "native-event"), false, "not echoed to sender");

  const invalidMessages = [
    { type: "native-state", seq: 1, state: nativeState() },
    { type: "native-state", seq: 2, state: nativeState({ position: { x: null, y: 0, z: 0 } }) },
    { type: "native-state", seq: 2, state: nativeState({ pitch: 99 }) },
    { type: "native-state", seq: 2, state: nativeState({ health: -1 }) },
    { type: "native-event", event: { kind: "rpc", method: "engine.call", args: ["shutdown"] } },
    { type: "native-event", event: { kind: "shot", direction: { x: null, y: 0, z: -1 } } }
  ];
  for (const message of invalidMessages) attacker.socket.send(JSON.stringify(message));
  const expectedErrors = ["invalid_native_sequence", "invalid_native_state", "invalid_native_state", "invalid_native_state", "invalid_native_event", "invalid_native_event"];
  for (const code of expectedErrors) {
    const error = await attacker.waitFor(message => message.type === "error" && message.code === code);
    attacker.messages.splice(attacker.messages.indexOf(error), 1);
  }
  attacker.socket.send("{bad json");
  await attacker.waitFor(message => message.type === "error" && message.code === "invalid_json");
  assert.equal(room.sim.getPlayer(attackerWelcome.playerId).nativeSeq, 1, "invalid packets do not advance accepted state");
  assert.equal(room.sim.getPlayer(defenderWelcome.playerId).native.health, 100, "forwarded damage claim never mutates health");
  assert.equal(raycasts, 0, "native state/events never raycast");

  const hit = (round, shotSeq, damage, kind = "native-shot") => attacker.socket.send(JSON.stringify({
    type: "native-event", event: { kind, targetId: defenderWelcome.playerId, round, shotSeq, damage, hitPoint: null }
  }));
  hit(1, 1, 35);
  hit(1, 1, 35);
  await defender.waitFor(m => m.type === "snapshot" && m.snapshot.players.some(p => p.id === defenderWelcome.playerId && p.health === 65));
  await sleepTicks(4);
  assert.equal(room.sim.getPlayer(defenderWelcome.playerId).native.health, 65, "duplicate claims cannot apply twice");
  defender.socket.send(JSON.stringify({ type: "native-state", seq: 2, state: nativeState() }));
  hit(1, 2, 65);
  const ended = await defender.waitFor(m => m.type === "snapshot" && m.snapshot.phase === "roundEnd");
  assert.equal(ended.snapshot.score.A, 1);
  assert.equal(ended.snapshot.players.find(p => p.id === attackerWelcome.playerId).kills, 1);
  assert.equal(ended.snapshot.players.find(p => p.id === defenderWelcome.playerId).alive, false);
  await defender.waitFor(m => m.type === "snapshot" && m.snapshot.phase === "live" && m.snapshot.round === 2);
  attacker.socket.send(JSON.stringify({ type: "native-state", seq: 2, state: nativeState({ lifeId: 2 }) }));
  hit(1, 3, 100);
  await sleepTicks(4);
  assert.equal(room.sim.getPlayer(defenderWelcome.playerId).native.health, 100, "stale claims cannot hit a respawned player");
  hit(2, 1, 100, "native-melee");
  const result = await defender.waitFor(m => m.type === "snapshot" && m.snapshot.phase === "matchEnd");
  assert.deepEqual(result.snapshot.score, { A: 2, B: 0 });
  assert.equal(result.snapshot.matchWinner, "A");
  assert.equal(result.snapshot.events.at(-1).weapon, "melee");
  assert.equal(result.snapshot.events.at(-1).melee, true);
  assert.equal(result.snapshot.events.at(-1).attackerId, attackerWelcome.playerId);
  assert.equal(result.snapshot.events.at(-1).victimId, defenderWelcome.playerId);
  attacker.socket.send(JSON.stringify({ type: "start" }));
  await defender.waitFor(m => m.type === "snapshot" && m.snapshot.phase === "loading" && m.snapshot.score.A === 0 && m.snapshot.tick > result.snapshot.tick);

  const closes = clients.map(client => new Promise(resolve => client.socket.once("close", resolve)));
  for (const client of clients) client.socket.close();
  await Promise.all(closes);
  await server.close();
  await server.close();
  assert.equal(server.httpServer, null);
});

test("infinite native rounds keep scoring without a match end", () => {
  const { NativeRoom } = require("../app/multiplayer/server/native-room.cjs");
  const { loadAscent } = require("../app/multiplayer/server/ascent-arena.cjs");
  const room = new NativeRoom({ arena: loadAscent() });
  try {
    for (const id of ["host", "guest"]) room.sim.addPlayer({ id, name: id });
    room._requestStart(null, "host", { roundWins: 0, roundSeconds: 90 });
    room.sim.setReady("host", true);
    room.sim.setReady("guest", true);
    assert.equal(room.sim.config.roundWins, 0);
    assert.equal(room.sim.config.roundMs, 90000);
    for (let round = 0; round < 17; round++) {
      room._beginRound();
      room._endRound("A");
    }
    assert.equal(room.phase, "roundEnd");
    assert.equal(room.matchWinner, null);
    assert.equal(room.score.A, 17);
    assert.equal(room._snapshot().roundsToWin, 0);
    assert.equal(room._snapshot().roundMs, 90000);
  } finally { room.close(); }
});

test("expired loading seat cannot strand a ready 1v1 at 2/2", () => {
  const { NativeRoom } = require("../app/multiplayer/server/native-room.cjs");
  const { loadAscent } = require("../app/multiplayer/server/ascent-arena.cjs");
  const room = new NativeRoom({ arena: loadAscent() });
  try {
    for (const id of ["host", "guest", "third"]) room.sim.addPlayer({ id, name: id });
    room._requestStart(null, "host");
    room.sim.setConnected("third", false);
    room.sim.setReady("host", true);
    room.sim.setReady("guest", true);
    assert.equal(room.phase, "loading", "retain the seat during reconnect grace");
    room._removeExpired("third");
    assert.equal(room.phase, "countdown");
    assert.equal(room.round, 1);
  } finally { room.close(); }
});

test("guest returning with a fresh ID during loading stays opposite the host", () => {
  const { NativeRoom } = require("../app/multiplayer/server/native-room.cjs");
  const { loadAscent } = require("../app/multiplayer/server/ascent-arena.cjs");
  const room = new NativeRoom({ arena: loadAscent() });
  try {
    for (const id of ["host", "old"]) room.sim.addPlayer({ id, name: id });
    room._requestStart(null, "host");
    room.sim.setConnected("old", false);
    const guest = room.sim.addPlayer({ id: "new", name: "guest" });
    assert.notEqual(guest.team, room.sim.getPlayer("host").team);
    room.sim.setReady("host", true);
    room.sim.setReady("new", true);
    assert.equal(room.phase, "loading");
    room._removeExpired("old");
    assert.equal(room.phase, "countdown");
    assert.equal(room.sim.players.size, 2);
  } finally { room.close(); }
});

test("only the host selects a bundled map, and both clients must load it before playing", { skip: !wsPath }, async t => {
  const WebSocket = require(wsPath);
  const server = new MatchServer({ host: "127.0.0.1", port: 0, roomCode: "map-room", runtime: "native", config: { countdownMs: 25 } });
  const address = await server.listen();
  const host = socketClient(address.url, WebSocket);
  const guest = socketClient(address.url, WebSocket);
  t.after(async () => {
    host.socket.terminate();
    guest.socket.terminate();
    await server.close();
  });
  const send = (client, type, payload = {}) => client.socket.send(JSON.stringify({ type, ...payload }));
  const hw = await hello(host, "Host");
  const gw = await hello(guest, "Guest");
  assert.equal(hw.maps.length, 16);
  assert.deepEqual(hw.maps, gw.maps);
  send(guest, "select-map", { map: "canyon" });
  await guest.waitFor(m => m.type === "error" && m.code === "map_host_required");
  send(host, "select-map", { map: "../base" });
  await host.waitFor(m => m.type === "error" && m.code === "invalid_map");
  send(host, "select-map", { map: "infinity" });
  for (const client of [host, guest]) {
    const selected = await client.waitFor(m => m.type === "snapshot" && m.snapshot.map === "infinity");
    assert.equal(selected.snapshot.mapName, "Abyss");
    assert.notDeepEqual(selected.snapshot.players.find(p => p.id === gw.playerId).nativeSpawn, gw.nativeSpawn);
    assert.notDeepEqual(selected.snapshot.players.find(p => p.id === hw.playerId).nativeSpawn, hw.nativeSpawn);
  }
  send(host, "start");
  await guest.waitFor(m => m.type === "snapshot" && m.snapshot.phase === "loading");
  send(host, "select-map", { map: "canyon" });
  await host.waitFor(m => m.type === "error" && m.code === "map_locked");
  send(host, "ready", { ready: true, map: "infinity" });
  send(guest, "ready", { ready: true, map: "ascent" });
  await guest.waitFor(m => m.type === "error" && m.code === "wrong_ready_map");
  assert.equal(server.getRoom(address.room).phase, "loading");
  send(guest, "ready", { ready: true, map: "infinity" });
  const live = await guest.waitFor(m => m.type === "snapshot" && m.snapshot.phase === "live");
  assert.equal(live.snapshot.map, "infinity");
});
