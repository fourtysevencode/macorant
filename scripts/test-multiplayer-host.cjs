"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const WebSocket = require("../app/node_modules/ws");
const host = require("../app/multiplayer/host.cjs");

function join(url, name) {
  const ws = new WebSocket(url);
  const welcome = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Host invite never produced a welcome")), 2000);
    ws.once("open", () => ws.send(JSON.stringify({ type: "hello", protocol: 1, name })));
    ws.on("message", raw => {
      const message = JSON.parse(String(raw));
      if (message.type === "welcome") { clearTimeout(timer); resolve(message); }
      if (message.type === "error") { clearTimeout(timer); reject(new Error(message.message)); }
    });
    ws.once("error", error => { clearTimeout(timer); reject(error); });
  });
  return { ws, welcome };
}

test("host rejects roomless and cross-origin browser sockets", async t => {
  const info = await host.create({ address: "127.0.0.1" });
  t.after(() => host.close());
  for (const attempt of [
    { url: `ws://127.0.0.1:${info.port}/ws` },
    { url: info.url, headers: { Origin: "https://evil.example" } },
  ]) {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(attempt.url, { headers: attempt.headers });
      const timer = setTimeout(() => { ws.terminate(); reject(new Error("Unsafe upgrade was accepted")); }, 2000);
      ws.once("open", () => { clearTimeout(timer); ws.terminate(); reject(new Error("Unsafe upgrade was accepted")); });
      ws.once("error", error => { clearTimeout(timer); assert.match(error.message, /400|403/); resolve(); });
    });
  }
});

test("native post-game leave can stop only the active local host's own room", async t => {
  await host.create({ address: "127.0.0.1" });
  t.after(() => host.close());
  const handlers = new Map();
  let url = "http://localhost:8000/aim";
  const webContents = { mainFrame: {}, getURL: () => url };
  const win = { webContents };
  host.register(
    { handle: (name, handler) => handlers.set(name, handler) },
    { on() {} },
    () => win,
    value => value.startsWith("http://localhost:8000/")
  );
  const event = { sender: webContents, senderFrame: webContents.mainFrame };
  const stop = handlers.get("aim:multiplayer:stop");
  assert.equal(typeof stop, "function");
  await assert.rejects(stop({ ...event, senderFrame: {} }), /only available in the multiplayer page/);
  url = "https://evil.example/aim";
  await assert.rejects(stop(event), /only available in the multiplayer page/);
  url = "http://localhost:8000/aim";
  await stop(event);
  assert.equal(host.status(), null, "the native /aim leave action stops the active host");
  await assert.rejects(stop(event), /only available in the multiplayer page/, "ordinary /aim has no host-control access");
});

test("Electron host returns a room-qualified reachable invite and cleans up", async t => {
  const info = await host.create({ address: "127.0.0.1" });
  const clients = [];
  t.after(async () => {
    for (const client of clients) client.ws.terminate();
    await host.close();
  });
  assert.equal(info.address, "127.0.0.1");
  assert.ok(info.room.length >= 6);
  assert.ok(info.url.includes("room=" + info.room));
  assert.equal(info.urls[0].url, info.url);
  assert.equal(host.isAllowedSocket(info.url), true);
  assert.equal(await host.create({ address: "127.0.0.1" }).then(x => x.port), info.port);
  for (let n = 0; n < 6; n++) {
    const client = join(info.url, "Host test " + n);
    clients.push(client);
    const welcome = await client.welcome;
    client.ws.send(JSON.stringify({ type: "ready", ready: true }));
    assert.equal(welcome.map.id, "ascent");
  }
  const welcomes = await Promise.all(clients.map(client => client.welcome));
  assert.equal(welcomes.filter(x => x.team === "A").length, 3);
  assert.equal(welcomes.filter(x => x.team === "B").length, 3);
  await host.close();
  assert.equal(host.isAllowedSocket(info.url), false);
  assert.equal(host.status(), null);
  await new Promise((resolve, reject) => {
    const socket = new WebSocket(info.url);
    const timer = setTimeout(() => reject(new Error("Closed host still accepts connections")), 2000);
    socket.once("open", () => { clearTimeout(timer); socket.terminate(); reject(new Error("Closed host still accepts connections")); });
    socket.once("error", () => { clearTimeout(timer); resolve(); });
  });
});
