"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const native = (x = 1) => ({
  position: { x, y: 1, z: -3 }, velocity: { x: 0, y: 0, z: 0 },
  yaw: 0.2, pitch: 0, alive: true, health: 100, grounded: true, crouch: false,
  running: false, weapon: "vandal", weaponSkin: "prime-vandal", look: "jett", ammo: 25, lifeId: 1
});

class FakeChannel {
  constructor() { this.messages = []; this.onmessage = null; this.closed = false; }
  postMessage(message) { this.messages.push(message); }
  receive(message) { this.onmessage?.({ data: message }); }
  close() { this.closed = true; }
}
class FakePort {
  constructor() { this.messages = []; this.onmessage = null; this.started = false; }
  start() { this.started = true; }
  postMessage(message) { this.messages.push(message); }
  command(message) { this.onmessage?.({ data: message }); }
  close() { this.onmessage = null; }
}

async function waitFor(port, predicate, description) {
  const deadline = Date.now() + 500;
  while (Date.now() < deadline) {
    const found = port.messages.find(predicate);
    if (found) return found;
    await sleep(5);
  }
  throw new Error("Timed out waiting for " + description + ": " + JSON.stringify(port.messages));
}

test("SharedWorker reuses one real NativeRoomClient across navigation and forwards typed data", async () => {
  const originalWebSocket = globalThis.WebSocket;
  const sockets = [];
  class FakeWebSocket {
    static OPEN = 1;
    static CLOSING = 2;
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.frames = [];
      this.hellos = [];
      sockets.push(this);
      queueMicrotask(() => {
        this.readyState = 1;
        this.onopen?.();
      });
    }
    send(data) {
      const frame = JSON.parse(data);
      this.frames.push(frame);
      if (frame.type !== "hello") return;
      this.hellos.push(frame);
      queueMicrotask(() => this.message({
        type: "welcome", protocol: 1, roomId: "NATIVE", runtime: "native",
        playerId: "self-player", team: "A", host: true, nativeSeq: 0,
        resumeToken: "resume-old", map: { id: "ascent" }
      }));
    }
    message(data) { this.onmessage?.({ data: JSON.stringify(data) }); }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.onclose?.({ code: 1000, reason: "closed", wasClean: true });
    }
  }
  globalThis.WebSocket = FakeWebSocket;
  const moduleURL = pathToFileURL(path.join(__dirname, "../app/multiplayer/public/native-room-worker.mjs")).href;
  const { createNativeRoomWorker, NATIVE_ROOM_CHANNEL } = await import(moduleURL);
  const channel = new FakeChannel();
  const controller = createNativeRoomWorker({ channel });
  const configure = {
    type: "configure", invite: "ws://127.0.0.1:8787/ws?room=native", name: "Real Friend"
  };
  const config = JSON.stringify(configure);
  const port = new FakePort();
  try {
    controller.attach(port);
    port.command(configure);
    const welcome = await waitFor(port, message => message.type === "welcome", "initial welcome");
    assert.equal(sockets.length, 1);
    assert.equal(port.started, true);
    assert.equal(welcome.name, "Real Friend");
    assert.equal(welcome.playerId, "self-player");
    assert.equal(welcome.runtime, "native");
    assert.equal(welcome.scope, "NATIVE");
    assert.equal(NATIVE_ROOM_CHANNEL, "aim-native-peer-v1");
    assert.equal(sockets[0].hellos[0].name, "Real Friend");

    port.command({ type: "start" });
    assert.ok(sockets[0].frames.some(frame => frame.type === "ready" && frame.ready === true));
    port.command({ type: "set-ready", ready: false });
    assert.ok(sockets[0].frames.some(frame => frame.type === "ready" && frame.ready === false));
    port.command({ type: "start-match" });
    assert.deepEqual(sockets[0].frames.at(-1), { type: "start" });

    const serverSnapshot = (peerSeq, connected = true, includePeer = true) => ({
      type: "snapshot", roomId: "NATIVE", runtime: "native", serverTime: 123,
      snapshot: {
        runtime: "native", phase: "live", round: 1, tick: 44,
        players: [
          { id: "self-player", name: "Real Friend", connected: true, hasNativeState: true, nativeSeq: 4, native: native(0) },
          ...(includePeer ? [{ id: "friend-peer", name: "Other", connected, hasNativeState: true, nativeSeq: peerSeq, native: native(peerSeq) }] : [])
        ]
      }
    });
    sockets[0].message(serverSnapshot(2));
    await sleep(0);
    let peerStates = channel.messages.filter(message => message.type === "peer-state");
    assert.equal(peerStates.length, 1);
    assert.deepEqual({ seq: peerStates[0].seq, sequence: peerStates[0].sequence, tick: peerStates[0].tick }, { seq: 2, sequence: 2, tick: 44 });
    assert.equal(peerStates[0].peerId, "friend-peer");
    assert.equal(peerStates[0].state.position.x, 2);
    assert.equal(peerStates[0].scope, "NATIVE");
    assert.equal(peerStates[0].state.weaponSkin, "prime-vandal");
    assert.equal(channel.messages.some(message => message.type === "peer-state" && message.peerId === "self-player"), false);
    assert.ok(port.messages.some(message => message.type === "snapshot" && message.snapshot.tick === 44));

    sockets[0].message(serverSnapshot(2));
    await sleep(0);
    assert.equal(channel.messages.filter(message => message.type === "peer-state").length, 1, "stale sequences are skipped");

    channel.receive({ v: 1, scope: "NATIVE", type: "local-state", playerId: "self-player", seq: 1, state: native(7) });
    assert.ok(sockets[0].frames.some(frame => frame.type === "native-state" && frame.seq === 1 && frame.state.position.x === 7));
    channel.receive({ v: 1, scope: "OTHER", type: "local-state", playerId: "self-player", seq: 2, state: native(8) });
    channel.receive({ v: 1, scope: "NATIVE", type: "local-state", playerId: "wrong-player", seq: 2, state: native(8) });
    channel.receive({ v: 1, scope: "NATIVE", type: "local-state", playerId: "self-player", seq: 2, state: native(Number.NaN) });
    assert.equal(sockets[0].frames.filter(frame => frame.type === "native-state").length, 1, "wrong scope/player/invalid state is not forwarded");

    const combat = {
      v: 1, scope: "NATIVE", type: "combat-event", playerId: "self-player", eventSeq: 1,
      event: { kind: "native-shot", targetId: "friend-peer", healthAfter: 37,
        origin: { x: 1, y: 1.6, z: 2 }, direction: { x: 0, y: 0, z: -1 } }
    };
    channel.receive(combat);
    assert.ok(sockets[0].frames.some(frame => frame.type === "native-event" && frame.event.kind === "native-shot"));
    channel.receive({ ...combat, scope: "OTHER" });
    const localCombat = channel.messages.filter(message => message.type === "local-combat");
    assert.equal(localCombat.length, 0, "combat feedback comes from authoritative snapshots");

    sockets[0].message({ type: "native-event", playerId: "friend-peer", event: { kind: "native-melee", round: 1 } });
    assert.ok(channel.messages.some(message => message.type === "peer-action" && message.peerId === "friend-peer" && message.kind === "native-melee"));

    sockets[0].message(serverSnapshot(2, false));
    await sleep(0);
    assert.equal(channel.messages.filter(message => message.type === "peer-remove" && message.peerId === "friend-peer").length, 1);
    sockets[0].message(serverSnapshot(2, false, false));
    await sleep(0);
    assert.equal(channel.messages.filter(message => message.type === "peer-remove" && message.peerId === "friend-peer").length, 1, "absent peer removal is idempotent");
    sockets[0].message(serverSnapshot(3));
    await sleep(0);

    const attached = new FakePort();
    controller.attach(attached);
    attached.command(JSON.parse(config));
    await waitFor(attached, message => message.type === "welcome", "navigation welcome replay");
    assert.ok(attached.messages.some(message => message.type === "snapshot"), "cached roster replays");
    assert.equal(sockets.length, 1, "ordinary navigation does not create another WebSocket");
    assert.ok(channel.messages.filter(message => message.type === "peer-state").some(message => message.seq === 3), "new page repaint republishes known peers");
    attached.close();
    assert.equal(sockets[0].readyState, FakeWebSocket.OPEN);

    port.command({ type: "leave" });
    assert.equal(sockets[0].readyState, 3, "only explicit leave closes the socket");

    const resumed = new FakePort();
    controller.attach(resumed);
    resumed.command(JSON.parse(config));
    await waitFor(resumed, message => message.type === "welcome", "resumed welcome");
    assert.equal(sockets.length, 2);
    assert.equal(sockets[1].hellos[0].resumeToken, "resume-old", "persisted token is reused after explicit leave");
  } finally {
    controller.dispose();
    if (sockets[1] && sockets[1].readyState !== 3) sockets[1].close();
    globalThis.WebSocket = originalWebSocket;
  }
});

test("native-session welcome callback preserves the lobby's normalized and raw arguments", async () => {
  const originalSharedWorker = globalThis.SharedWorker;
  let port;
  class Port {
    constructor() { this.commands = []; }
    start() { this.started = true; }
    postMessage(message) { this.commands.push(message); }
    emit(message) { this.onmessage?.({ data: message }); }
    close() {}
  }
  globalThis.SharedWorker = class {
    constructor(url, options) {
      assert.equal(options.extendedLifetime, true, "keep the socket owner alive across navigation");
      this.port = port = new Port();
    }
  };
  try {
    const { connectNativeRoom } = await import(pathToFileURL(path.join(__dirname, "../app/multiplayer/public/native-session.mjs")).href);
    let callback = null;
    const ready = connectNativeRoom({
      invite: "ws://127.0.0.1:8787/ws?room=DEBUG", name: "Friend",
      onWelcome(value, raw) {
        // Exact access pattern used by the production lobby before connectNativeRoom resolves.
        callback = { playerId: value.playerId, room: value.room ?? raw.roomId, resumeToken: raw.resumeToken };
        lastConnectionContract(value, raw);
      }
    });
    function lastConnectionContract(value, raw) {
      assert.equal(value.runtime, "native");
      assert.ok(raw && typeof raw.roomId === "string");
    }
    await sleep(0);
    port.emit({
      type: "welcome", runtime: "native", playerId: "friend-id", roomId: "DEBUG",
      resumeToken: "resume-value", room: "DEBUG"
    });
    const session = await Promise.race([
      ready,
      sleep(100).then(() => { throw new Error("welcome callback did not allow native-session to resolve"); })
    ]);
    assert.deepEqual(callback, { playerId: "friend-id", room: "DEBUG", resumeToken: "resume-value" });
    assert.equal(session.getWelcome().playerId, "friend-id");
    assert.equal(port.commands[0].type, "configure");
    session.close();
  } finally {
    globalThis.SharedWorker = originalSharedWorker;
  }
});

test("real NativeRoom delivers full peer state and roster to a persisted session port", async () => {
  if (typeof globalThis.WebSocket !== "function") return;
  const { default: MatchServer } = await import(pathToFileURL(path.join(__dirname, "../app/multiplayer/server/match-server.cjs")).href);
  const { createNativeRoomWorker } = await import(pathToFileURL(path.join(__dirname, "../app/multiplayer/public/native-room-worker.mjs")).href);
  const { NativeRoomClient } = await import(pathToFileURL(path.join(__dirname, "../app/multiplayer/public/net.js")).href);
  const server = new MatchServer({ runtime: "native", host: "127.0.0.1", port: 0, roomCode: "loopback", config: { countdownMs: 25 } });
  const address = await server.listen();
  const url = `ws://127.0.0.1:${address.port}/ws?room=loopback`;
  const channel = new FakeChannel();
  const controller = createNativeRoomWorker({ channel });
  const hostPort = new FakePort();
  const guest = new NativeRoomClient();
  try {
    const name = "Host UI";
    controller.attach(hostPort);
    hostPort.command({ type: "configure", invite: url, name });
    const hostWelcome = await waitFor(hostPort, message => message.type === "welcome", "real host welcome");
    let guestWelcome, guestRaw;
    guest.handlers.onWelcome = (value, raw) => { guestWelcome = value; guestRaw = raw; };
    await guest.connect({ url, name: "Guest UI" });
    const deadline = Date.now() + 500;
    while (!guestWelcome && Date.now() < deadline) await sleep(5);
    assert.ok(guestWelcome, "guest receives native welcome");
    assert.notEqual(hostWelcome.playerId, guestWelcome.playerId);
    assert.equal(hostWelcome.team, "A");
    assert.equal(guestWelcome.team, "B");
    const guestId = guestWelcome.playerId;

    hostPort.command({ type: "start-match" });
    await waitFor(hostPort, message => message.type === "snapshot" && message.snapshot.phase === "loading", "shared loading");
    guest.setReady(true);
    hostPort.command({ type: "start" }); // Original host controller is now running/ready.
    await waitFor(hostPort, message => message.type === "snapshot" && message.snapshot.phase === "playing" && message.snapshot.roundPhase === "live", "shared live");

    const position = { ...guestRaw.nativeSpawn.position };
    const sent = guest.sendState({
      position, velocity: { x: 0, y: 0, z: 0 }, yaw: guestRaw.nativeSpawn.yaw, pitch: 0,
      alive: true, health: 100, grounded: true, crouch: false, running: false,
      weapon: "vandal", weaponSkin: "prime-vandal", look: "jett", ammo: 25, lifeId: 1
    });
    assert.equal(sent == 0, false);
    const snapshot = await waitFor(hostPort, message => message.type === "snapshot" && message.snapshot.players.some(
      player => player.id === guestId && player.hasNativeState && player.nativeSeq === sent
    ), "complete guest state");
    const guestRecord = snapshot.snapshot.players.find(player => player.id === guestId);
    assert.equal(guestRecord.health, 100);
    assert.equal(guestRecord.alive, true);
    assert.deepEqual(guestRecord.native.position, position);
    const peer = channel.messages.find(message => message.type === "peer-state" && message.peerId === guestId && message.seq === sent);
    assert.equal(peer.state.health, 100);
    assert.equal(peer.state.alive, true);
    assert.deepEqual(peer.state.position, position);

    const attached = new FakePort();
    controller.attach(attached);
    attached.command({ type: "configure", invite: url, name });
    const cachedWelcome = await waitFor(attached, message => message.type === "welcome", "persisted UI welcome");
    assert.equal(cachedWelcome.playerId, hostWelcome.playerId);
    const cached = await waitFor(attached, message => message.type === "snapshot" && message.snapshot.players.some(
      player => player.id === guestId && player.nativeSeq === sent
    ), "persisted UI roster");
    assert.equal(cached.snapshot.players.length, 2);
    assert.notEqual(cached.snapshot.players[0].id, cached.snapshot.players[1].id);
  } finally {
    controller.dispose();
    guest.close();
    await server.close();
  }
});
