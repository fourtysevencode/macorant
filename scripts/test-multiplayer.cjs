"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");

const appDir = path.join(__dirname, "../app");
const arenaMath = require("../app/multiplayer/shared/arena.js");
const { Simulation, BUTTONS } = require("../app/multiplayer/shared/sim.js");
const { loadAscent } = require("../app/multiplayer/server/ascent-arena.cjs");

function fixtureArena() {
  const floor = arenaMath.makeTriangle([-40, 0.07, -40], [40, 0.07, -40], [-40, 0.07, 40], "fixture", 0);
  const floor2 = arenaMath.makeTriangle([40, 0.07, -40], [40, 0.07, 40], [-40, 0.07, 40], "fixture", 0);
  return new arenaMath.Arena({
    map: arenaMath.ASCENT_MAP,
    triangles: [], navTriangles: [floor, floor2],
    spawns: {
      A: [{ x: 0, y: 0, z: 4, yaw: 0 }, { x: 3, y: 0, z: 4, yaw: 0 }, { x: -3, y: 0, z: 4, yaw: 0 }],
      B: [{ x: 0, y: 0, z: 0, yaw: Math.PI }, { x: 3, y: 0, z: 0, yaw: Math.PI }, { x: -3, y: 0, z: 0, yaw: Math.PI }]
    }
  });
}

function makeSimulation(config) {
  return new Simulation({ arena: fixtureArena(), seed: 7, config: Object.assign({
    minPlayersPerTeam: 1, countdownTicks: 1, intermissionTicks: 2, baseSpread: 0, movingSpread: 0, airborneSpread: 0
  }, config) });
}

function beginTwoPlayer(sim) {
  const attacker = sim.addPlayer({ id: "attacker", name: "Attacker" });
  const defender = sim.addPlayer({ id: "defender", name: "Defender" });
  assert.equal(attacker.team, "A");
  assert.equal(defender.team, "B");
  sim.setReady("attacker", true);
  sim.setReady("defender", true);
  assert.equal(sim.phase, "countdown");
  sim.step();
  assert.equal(sim.phase, "live");
  return { attacker, defender };
}

function fire(sim, yaw, pitch, seq) {
  assert.ok(sim.setInput("attacker", { seq: seq || 1, yaw: yaw || 0, pitch: pitch || 0, buttons: BUTTONS.FIRE }));
}

test("arena and sim are usable as CommonJS and browser classic UMD scripts", () => {
  const sourceA = fs.readFileSync(path.join(appDir, "multiplayer/shared/arena.js"), "utf8");
  const sourceS = fs.readFileSync(path.join(appDir, "multiplayer/shared/sim.js"), "utf8");
  const context = { console };
  vm.runInNewContext(sourceA, context, { filename: "arena.js" });
  vm.runInNewContext(sourceS, context, { filename: "sim.js" });
  const namespace = context.OpenAimMultiplayer;
  assert.equal(namespace.arena.ASCENT_MAP.id, "ascent");
  assert.equal(namespace.arena.ASCENT_MAP.model, "/aim-maps/ascent.glb");
  assert.equal(namespace.sim.PROTOCOL_VERSION, 1);
  assert.equal(namespace.sim.TICK_RATE, 60);
  assert.equal(namespace.sim.SNAPSHOT_RATE, 30);
  assert.equal(typeof namespace.sim.Simulation, "function");
});

test("real Ascent adapter exposes six valid official-spawn positions", () => {
  const arena = loadAscent();
  assert.ok(arena.triangles.length > 0);
  assert.ok(arena.triangles.every(triangle => triangle.source === "pawn"));
  assert.ok(arena.shotTriangles.length > arena.triangles.length);
  assert.ok(arena.shotTriangles.some(triangle => triangle.source === "greybox"));
  assert.ok(arena.shotTriangles.some(triangle => triangle.source === "projectile"));
  assert.notEqual(arena.shotGrid, arena.grid);
  assert.equal(arena.navTriangles.length, 3648);
  assert.equal(arena.publicMap.space, "studio-m");
  assert.equal(arena.publicMap.spawnCallouts.A, "ascent:attacker-spawn");
  assert.equal(arena.publicMap.spawnCallouts.B, "ascent:defender-spawn");
  for (const team of ["A", "B"]) {
    assert.equal(arena.spawns[team].length, 3);
    for (const spawn of arena.spawns[team]) {
      assert.equal(arena.canOccupy(spawn.x, spawn.y, spawn.z), true);
      const floor = arena.groundHeight(spawn.x, spawn.z, spawn.y + 0.1, spawn.y - 0.1);
      assert.ok(floor !== null && Math.abs(floor - spawn.y) < 0.001);
    }
  }
});

test("six players auto-balance 3v3 and all-ready enters countdown", () => {
  const sim = makeSimulation({ minPlayersPerTeam: 3 });
  for (let i = 0; i < 6; i++) sim.addPlayer({ id: String(i), name: "Player " + i });
  assert.deepEqual(sim.teamCounts(true), { A: 3, B: 3 });
  assert.throws(() => sim.addPlayer({ id: "seven" }), /full/);
  for (let i = 0; i < 5; i++) sim.setReady(String(i), true);
  assert.equal(sim.phase, "lobby");
  sim.setReady("5", true);
  assert.equal(sim.phase, "countdown");
  sim.step();
  assert.equal(sim.phase, "live");
  const state = sim.snapshot();
  assert.equal(state.players.length, 6);
  assert.equal(state.players.filter(p => p.alive).length, 6);
  assert.equal(state.players.filter(p => p.host).length, 1);
  assert.equal(state.round, 1);
});

test("default production rules start 1v1 with one ready connected player per team", () => {
  const sim = new Simulation({ arena: fixtureArena(), seed: 7, config: { countdownTicks: 1 } });
  const attacker = sim.addPlayer({ id: "solo-attacker", name: "Attacker" });
  sim.setReady(attacker.id, true);
  assert.equal(attacker.team, "A");
  assert.equal(sim.phase, "lobby", "one attacker alone cannot start");
  const defender = sim.addPlayer({ id: "solo-defender", name: "Defender" });
  assert.equal(defender.team, "B");
  assert.equal(sim.phase, "lobby", "defender must also be ready");
  sim.setReady(defender.id, true);
  assert.equal(sim.phase, "countdown", "one connected ready player per team is enough");
  sim.step();
  assert.equal(sim.phase, "live");
  assert.equal(sim.snapshot().players.filter(p => p.alive).length, 2);
  assert.equal(sim.teamCounts(true).A, 1);
  assert.equal(sim.teamCounts(true).B, 1);
});

test("server-owned WASD movement and jumping follow feet coordinates", () => {
  const sim = makeSimulation();
  const { attacker } = beginTwoPlayer(sim);
  const startZ = attacker.position.z;
  assert.ok(sim.setInput(attacker.id, { seq: 1, yaw: 0, pitch: 0, buttons: BUTTONS.FORWARD }));
  sim.step(10);
  assert.ok(attacker.position.z < startZ, "yaw zero W moves toward -z");
  assert.equal(attacker.position.y, 0);
  assert.ok(sim.setInput(attacker.id, { seq: 2, yaw: 0, pitch: 0, buttons: BUTTONS.FORWARD | BUTTONS.JUMP }));
  sim.step();
  assert.ok(attacker.position.y > 0.05);
  assert.equal(attacker.grounded, false);
  const oldSeq = attacker.lastProcessedSeq;
  assert.equal(sim.setInput(attacker.id, { seq: oldSeq, yaw: 0, pitch: 0, buttons: 0 }), false);
  assert.equal(sim.setInput(attacker.id, { seq: oldSeq + 1, yaw: NaN, pitch: 0, buttons: 0 }), false);
});

test("walk input lowers the authoritative movement speed", () => {
  const sim = makeSimulation();
  const { attacker } = beginTwoPlayer(sim);
  assert.ok(sim.setInput(attacker.id, { seq: 1, yaw: 0, pitch: 0, buttons: BUTTONS.FORWARD }));
  sim.step(20);
  assert.ok(Math.abs(attacker.velocity.z + sim.config.moveSpeed) < 1e-9);
  assert.ok(sim.setInput(attacker.id, { seq: 2, yaw: 0, pitch: 0, buttons: BUTTONS.FORWARD | BUTTONS.WALK }));
  sim.step(20);
  assert.ok(Math.abs(attacker.velocity.z + sim.config.walkSpeed) < 1e-9);
  assert.equal(BUTTONS.FIRE, 32);
  assert.equal(BUTTONS.RELOAD, 64);
  assert.equal(BUTTONS.WALK, 128);
});

test("a still rifle headshot eliminates and the next round respawns both teams", () => {
  const sim = makeSimulation({ roundWins: 2 });
  const { attacker, defender } = beginTwoPlayer(sim);
  fire(sim);
  sim.step();
  assert.equal(defender.alive, false);
  assert.equal(attacker.kills, 1);
  assert.equal(defender.deaths, 1);
  const elimination = sim.events.find(event => event.type === "elimination");
  assert.equal(elimination.victimId, "defender");
  assert.equal(elimination.killerName, "Attacker");
  assert.equal(elimination.victimName, "Defender");
  assert.equal(sim.score.A, 1);
  assert.equal(sim.phase, "roundEnd");
  sim.step(2);
  assert.equal(sim.phase, "countdown");
  sim.step();
  assert.equal(sim.phase, "live");
  assert.equal(sim.getPlayer("attacker").alive, true);
  assert.equal(sim.getPlayer("defender").health, 100);
  assert.equal(sim.round, 2);
  fire(sim, 0, 0, 2);
  sim.step();
  assert.equal(sim.phase, "matchEnd");
  assert.equal(sim.matchWinner, "A");
  assert.equal(sim.score.A, 2);
});

test("body shots require three hits and obey the configured fire cadence", () => {
  const sim = makeSimulation();
  const { defender } = beginTwoPlayer(sim);
  const pitch = Math.atan2(0.7 - sim.config.eyeHeight, 4);
  fire(sim, 0, pitch);
  sim.step();
  assert.equal(defender.health, 66);
  sim.step(7);
  assert.equal(defender.health, 66);
  sim.step();
  assert.equal(defender.health, 32);
  sim.step(8);
  assert.equal(defender.health, 0);
  assert.equal(sim.score.A, 1);
});

test("bounded lag compensation hits a moving target at history, not its current position", () => {
  function run(delayMs) {
    const sim = makeSimulation();
    const { defender } = beginTwoPlayer(sim);
    sim.setPresentationDelay("attacker", delayMs);
    sim.setInput(defender.id, { seq: 1, yaw: 0, pitch: 0, buttons: BUTTONS.RIGHT });
    sim.step(10);
    assert.ok(defender.position.x > 0.5);
    fire(sim);
    sim.step();
    return { sim, defender };
  }
  const current = run(0);
  assert.equal(current.defender.health, 100, "without rewind the aim line is behind the target");
  const historical = run(100);
  assert.equal(historical.defender.health, 0, "100 ms rewind matches the target's previous aim-line crossing");
  const hit = historical.sim.events.find(event => event.type === "hit");
  assert.ok(hit && hit.rewindTick < historical.sim.tick);
  assert.equal(historical.sim.setPresentationDelay("attacker", 99999), 300);
  assert.ok(historical.sim.history.length <= 19);
  assert.ok(historical.sim.tick - historical.sim.history[0].tick <= 18);
});

test("shot-only collision blocks bullets without blocking pawn movement", () => {
  const base = fixtureArena();
  const wallA = arenaMath.makeTriangle([-2, 0, 2], [-2, 4, 2], [2, 4, 2], "projectile", 0);
  const wallB = arenaMath.makeTriangle([-2, 0, 2], [2, 4, 2], [2, 0, 2], "projectile", 0);
  const arena = new arenaMath.Arena({
    triangles: [], shotTriangles: [wallA, wallB], navTriangles: base.navTriangles, spawns: base.spawns
  });
  const sim = new Simulation({ arena, seed: 7, config: {
    minPlayersPerTeam: 1, countdownTicks: 1, baseSpread: 0, movingSpread: 0, airborneSpread: 0
  } });
  const { attacker, defender } = beginTwoPlayer(sim);
  fire(sim);
  sim.step();
  assert.equal(defender.health, 100, "projectile triangle occludes the shot grid");
  sim.setInput(attacker.id, { seq: 2, yaw: 0, pitch: 0, buttons: BUTTONS.FORWARD });
  sim.step(45);
  assert.ok(attacker.position.z < 2, "pawn movement is not blocked by shot-only geometry");
});

test("shared movement prevents a jumping player crossing a pawn ceiling", () => {
  const base = fixtureArena();
  const ceilingA = arenaMath.makeTriangle([-2, 2.2, -1], [-2, 2.2, 5], [2, 2.2, 5], "pawn", 0);
  const ceilingB = arenaMath.makeTriangle([-2, 2.2, -1], [2, 2.2, 5], [2, 2.2, -1], "pawn", 0);
  const arena = new arenaMath.Arena({
    triangles: [ceilingA, ceilingB], navTriangles: base.navTriangles, spawns: base.spawns
  });
  const sim = new Simulation({ arena, config: { minPlayersPerTeam: 1, countdownTicks: 1 } });
  const { attacker } = beginTwoPlayer(sim);
  sim.setInput(attacker.id, { seq: 1, yaw: 0, pitch: 0, buttons: BUTTONS.JUMP });
  let maximumFeetY = 0;
  for (let i = 0; i < 30; i++) {
    sim.step();
    maximumFeetY = Math.max(maximumFeetY, attacker.position.y);
    assert.ok(attacker.position.y + sim.config.playerHeight <= 2.20001, "head must remain below ceiling");
  }
  assert.ok(maximumFeetY > 0.1, "jump still leaves the floor");
  assert.ok(maximumFeetY <= 0.40001, "ceiling clamps feet to ceiling minus player height");
});

test("map triangle raycasts occlude targets before hit tests", () => {
  const arena = fixtureArena();
  const wallA = arenaMath.makeTriangle([-2, 0, 2], [-2, 4, 2], [2, 4, 2], "wall", 0);
  const wallB = arenaMath.makeTriangle([-2, 0, 2], [2, 4, 2], [2, 0, 2], "wall", 0);
  arena.triangles.push(wallA, wallB);
  arena.grid = new Map();
  // Rebuild through the public constructor for the ordinary production path.
  const blockedArena = new arenaMath.Arena({ triangles: [wallA, wallB], navTriangles: arena.navTriangles, spawns: arena.spawns });
  const sim = new Simulation({ arena: blockedArena, seed: 7, config: {
    minPlayersPerTeam: 1, countdownTicks: 1, baseSpread: 0, movingSpread: 0, airborneSpread: 0
  } });
  const { defender } = beginTwoPlayer(sim);
  fire(sim);
  sim.step();
  assert.equal(defender.health, 100);
  const events = [];
  // Events were retained since start; the last shot records a map hit.
  events.push(...sim.drainEvents());
  assert.ok(events.some(event => event.type === "shot" && event.hit && event.hit.type === "map"));
});

test("native ping measures RTT without preventing idle socket expiry", t => {
  const { Room } = require("../app/multiplayer/server/room.cjs");
  class FakeSocket extends EventEmitter {
    constructor() { super(); this.readyState = 1; this.sent = []; this.pings = []; this.terminated = false; }
    send(data) { this.sent.push(data); }
    ping(data) { this.pings.push(String(data)); }
    close() { this.readyState = 3; this.emit("close"); }
    terminate() { this.terminated = true; this.readyState = 3; this.emit("close"); }
  }
  let time = 0;
  const room = new Room({
    arena: fixtureArena(), now: () => time, pingIntervalMs: 100, idleTimeoutMs: 250,
    config: { minPlayersPerTeam: 1 }
  });
  t.after(() => room.close());
  const socket = new FakeSocket();
  room.attach(socket);
  socket.emit("message", JSON.stringify({ type: "hello", protocol: 1, name: "Idle" }), false);
  const state = room.socketState.get(socket);
  const player = room.sim.getPlayer(state.playerId);
  assert.equal(state.lastSeen, 0);
  time = 100;
  room._checkConnections();
  assert.deepEqual(socket.pings, ["1"]);
  assert.equal(state.lastPingAt, 100);
  assert.equal(state.lastSeen, 0, "sending ping is not receive activity");
  time = 150;
  socket.emit("pong", Buffer.from("1"));
  assert.equal(state.rttMs, 50);
  assert.equal(state.lastSeen, 150);
  assert.equal(player.presentationDelayMs, 125);
  time = 250;
  room._checkConnections();
  assert.deepEqual(socket.pings, ["1", "2"]);
  assert.equal(state.lastSeen, 150, "second ping also leaves receive time unchanged");
  assert.equal(socket.terminated, false);
  time = 400;
  room._checkConnections();
  assert.equal(socket.terminated, true, "open socket with no further pongs/messages expires");
});

function resolveWs() {
  try { return require.resolve("ws", { paths: [appDir, __dirname] }); }
  catch (_) { return null; }
}

const wsPath = resolveWs();

function socketClient(url, WebSocket) {
  const socket = new WebSocket(url);
  const messages = [];
  const waiters = new Set();
  socket.on("message", data => {
    const message = JSON.parse(String(data));
    messages.push(message);
    for (const waiter of waiters) waiter();
  });
  function notify() { for (const waiter of waiters) waiter(); }
  function waitFor(predicate, timeoutMs) {
    const existing = messages.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { waiters.delete(check); socket.off("close", notify); reject(new Error("Timed out waiting for socket message: " + JSON.stringify(messages.slice(-4)))); }, timeoutMs || 4000);
      function check() {
        const found = messages.find(predicate);
        if (found) {
          clearTimeout(timer); waiters.delete(check); socket.off("close", notify); resolve(found);
        }
      }
      waiters.add(check);
      socket.once("close", notify);
    });
  }
  const opened = new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  return { socket, messages, opened, waitFor };
}

test("live ws host accepts six, survives malformed input, and resumes a player", { skip: !wsPath }, async t => {
  const WebSocket = require(wsPath);
  const MatchServer = require("../app/multiplayer/server/match-server.cjs");
  const server = new MatchServer({ host: "127.0.0.1", port: 0, roomCode: "private-test", config: { countdownTicks: 30, intermissionTicks: 2 } });
  const address = await server.listen();
  const clients = [];
  t.after(async () => {
    for (const client of clients) { try { client.socket.terminate(); } catch (_) {} }
    await server.close();
  });
  assert.equal(address.room, "PRIVATE-TEST");
  assert.ok(address.url.endsWith("/ws?room=PRIVATE-TEST"));
  assert.deepEqual(server.info(), { room: "PRIVATE-TEST" });
  const url = `ws://127.0.0.1:${address.port}/ws?room=private-test`;
  const wrongRoom = socketClient(`ws://127.0.0.1:${address.port}/ws?room=default`, WebSocket);
  await assert.rejects(wrongRoom.opened);
  wrongRoom.socket.terminate();
  for (let i = 0; i < 6; i++) {
    const client = socketClient(url, WebSocket);
    clients.push(client);
    await client.opened;
    client.socket.send(JSON.stringify({ type: "hello", protocol: 1, name: "Player " + i }));
    const welcome = await client.waitFor(message => message.type === "welcome");
    assert.equal(welcome.map.id, "ascent");
    assert.equal(welcome.map.spawns[welcome.team].length, 3);
    assert.equal(welcome.protocol, 1);
    assert.equal(welcome.lastProcessedSeq, -1);
  }
  const welcomes = clients.map(client => client.messages.find(message => message.type === "welcome"));
  assert.equal(welcomes.filter(welcome => welcome.team === "A").length, 3);
  assert.equal(welcomes.filter(welcome => welcome.team === "B").length, 3);
  assert.equal(welcomes.filter(welcome => welcome.host).length, 1);
  clients[0].socket.send("{not json");
  const error = await clients[0].waitFor(message => message.type === "error" && message.code === "invalid_json");
  assert.equal(error.type, "error");
  for (const client of clients) client.socket.send(JSON.stringify({ type: "ready", ready: true }));
  await clients[5].waitFor(message => message.type === "snapshot" && message.snapshot.phase === "countdown");

  const seventh = socketClient(url, WebSocket);
  clients.push(seventh);
  await seventh.opened;
  seventh.socket.send(JSON.stringify({ type: "hello", protocol: 1, name: "Seven" }));
  await seventh.waitFor(message => message.type === "error" && message.code === "room_full");

  const leaving = clients[2];
  const resumedId = welcomes[2].playerId;
  const resumeToken = welcomes[2].resumeToken;
  leaving.socket.send(JSON.stringify({ type: "input", seq: 7, yaw: 0, pitch: 0, buttons: 0 }));
  await leaving.waitFor(message => message.type === "snapshot" &&
    message.snapshot.players.some(player => player.id === resumedId && player.lastProcessedSeq === 7));
  const closed = new Promise(resolve => leaving.socket.once("close", resolve));
  leaving.socket.close();
  await closed;
  const resumed = socketClient(url, WebSocket);
  clients.push(resumed);
  await resumed.opened;
  resumed.socket.send(JSON.stringify({ type: "hello", protocol: 1, name: "Resumed", resumeToken }));
  const welcome = await resumed.waitFor(message => message.type === "welcome");
  assert.equal(welcome.playerId, resumedId);
  assert.equal(welcome.resumed, true);
  assert.equal(welcome.lastProcessedSeq, 7);
  assert.equal(welcome.team, welcomes[2].team);
});
