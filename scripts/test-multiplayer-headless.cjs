"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const path = require("node:path");
const WebSocket = require("../app/node_modules/ws");

test("headless Node host starts, serves its invite, and exits on SIGTERM", async t => {
  const child = spawn(process.execPath, [path.join(__dirname, "../app/multiplayer/server/run.cjs"), "--host", "127.0.0.1", "--port", "0"], { stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  });
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
  child.stdout.on("data", x => stdout += x); child.stderr.on("data", x => stderr += x);
  const info = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Headless startup timed out: " + stderr)), 20000);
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
  const exited = new Promise(resolve => child.once("exit", (code, signal) => resolve({ code, signal })));
  assert.equal(child.kill("SIGTERM"), true);
  // Node terminates the process directly on Windows. POSIX hosts run the shutdown handler.
  const expected = process.platform === "win32" ? { code: null, signal: "SIGTERM" } : { code: 0, signal: null };
  assert.deepEqual(await exited, expected, stderr);
});
