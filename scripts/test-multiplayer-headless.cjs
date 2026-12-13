"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const path = require("node:path");
const WebSocket = require("../app/node_modules/ws");

test("headless Node host starts, serves its invite, and exits on SIGTERM", async () => {
  const child = spawn(process.execPath, [path.join(__dirname, "../app/multiplayer/server/run.cjs"), "--host", "127.0.0.1", "--port", "0"], { stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
  child.stdout.on("data", x => stdout += x); child.stderr.on("data", x => stderr += x);
  const info = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Headless startup timed out: " + stderr)), 5000);
    child.stdout.on("data", () => {
      if (!stdout.includes('"invite":') || !stdout.trimEnd().endsWith("}")) return;
      try { clearTimeout(timer); resolve(JSON.parse(stdout)); } catch {}
    });
    child.once("exit", code => { clearTimeout(timer); reject(new Error("Headless exited early: " + code + " " + stderr)); });
  });
  assert(info.listen.port > 0);
  const ws = new WebSocket(info.invite);
  await new Promise((resolve, reject) => {
    ws.once("open", () => ws.send(JSON.stringify({ type: "hello", protocol: 1, name: "Headless test" })));
    ws.on("message", raw => { const message = JSON.parse(String(raw)); if (message.type === "welcome") { assert.equal(message.map.id, "ascent"); resolve(); } });
    ws.once("error", reject);
  });
  ws.terminate();
  child.kill("SIGTERM");
  const code = await new Promise(resolve => child.once("exit", resolve));
  assert.equal(code, 0, stderr);
});
