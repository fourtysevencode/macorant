"use strict";

const assert = require("node:assert/strict");
const WebSocket = require("../app/node_modules/ws");
const host = require("../app/multiplayer/host.cjs");

(async () => {
  const info = await host.create({ online: true });
  assert.equal(info.address, "127.0.0.1");
  assert.equal(info.online, true);
  assert.match(info.publicUrl, /^wss:\/\/[a-z0-9-]+\.trycloudflare\.com\/ws\?room=/);
  const healthUrl = new URL(info.publicUrl);
  healthUrl.protocol = "https:"; healthUrl.pathname = "/health"; healthUrl.search = "";
  let health;
  let readinessError;
  for (let attempt = 0; attempt < 90; attempt++) {
    try {
      health = await fetch(healthUrl, { signal: AbortSignal.timeout(10000) });
      if (health.status === 200) break;
      readinessError = new Error(`Public health returned ${health.status}`);
    } catch (error) { readinessError = error; }
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  if (health?.status !== 200) throw readinessError || new Error("Public tunnel did not become ready");
  assert.equal(health.status, 200);
  const url = info.publicUrl;
  const socket = new WebSocket(url, { headers: { Origin: "http://localhost:8000" } });
  const welcome = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Public Cloudflare WebSocket timed out")), 15000);
    socket.once("open", () => socket.send(JSON.stringify({ type: "hello", protocol: 1, name: "Online smoke test" })));
    socket.once("error", reject);
    socket.on("message", raw => {
      const message = JSON.parse(String(raw));
      if (message.type === "welcome") { clearTimeout(timer); resolve(message); }
      if (message.type === "error") { clearTimeout(timer); reject(new Error(message.message)); }
    });
  });
  assert.equal(welcome.map.id, "ascent");
  assert.equal(welcome.roomId, info.room);
  socket.send(JSON.stringify({ type: "ping", echo: "online-test" }));
  const pong = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Public pong timeout")), 15000);
    socket.on("message", raw => {
      const message = JSON.parse(String(raw));
      if (message.type === "pong" && message.echo === "online-test") { clearTimeout(timer); resolve(message); }
    });
    socket.on("error", reject);
  });
  assert.equal(pong.echo, "online-test");
  console.log(JSON.stringify({ invite: url, healthStatus: health.status, team: welcome.team, protocol: welcome.protocol, map: welcome.map.id, hostRssMB: +(process.memoryUsage.rss() / 1048576).toFixed(1), triangles: "60242 + projectile", pong: true }, null, 2));
  socket.terminate();
  await host.close();
})().catch(async error => { console.error(error); await host.close().catch(() => {}); process.exitCode = 1; });
