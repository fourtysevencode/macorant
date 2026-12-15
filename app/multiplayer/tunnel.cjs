"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { EventEmitter } = require("node:events");
const { invite } = require("./server/run.cjs");

function executable(options = {}) {
  const platform = options.platform || process.platform;
  const arch = options.arch || process.arch;
  const filename = platform === "win32" ? "cloudflared.exe" : "cloudflared";
  const candidates = [
    options.executable,
    process.env.MACORANT_CLOUDFLARED || process.env.OPENAIM_CLOUDFLARED,
    path.join(__dirname, "vendor", `${platform}-${arch}`, filename),
    options.resourcesPath && path.join(options.resourcesPath, "multiplayer-vendor", `${platform}-${arch}`, filename),
    platform === "darwin" && path.join(path.dirname(process.execPath), "../Resources/multiplayer-vendor", `${platform}-${arch}`, filename),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK);
      return candidate;
    } catch {}
  }
  options.log?.(`cloudflared lookup failed: ${JSON.stringify({ candidates, platform, arch, resourcesPath: options.resourcesPath || process.resourcesPath, execPath: process.execPath })}`);
  return null;
}

class CloudflareTunnel extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = options;
    this.child = null;
    this.url = null;
    this.timer = null;
    this.log = [];
    this.closed = false;
  }

  _output(data) {
    const text = String(data);
    this.log.push(...text.split(/\r?\n/).filter(Boolean));
    if (this.log.length > 40) this.log.shift();
    this.options.log?.(text.trim());
    const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
    if (!match || this.url || this.closed) return;
    this.url = new URL(match[0]).href;
    this.emit("online", this.url);
  }

  start(localPort, room) {
    const executablePath = executable(this.options);
    if (!executablePath) return Promise.reject(new Error("The Cloudflare tunnel component is missing for this platform/architecture. A bundled or system cloudflared is required to host online."));
    if (this.child) return Promise.reject(new Error("Cloudflare tunnel is already running"));
    this.closed = false;
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = error => {
        if (settled) return;
        settled = true;
        clearTimeout(this.timer);
        const detail = this.log.slice(-4).join("\n");
        reject(new Error(`${error.message}${detail ? "\n" + detail : ""}`));
      };
      try {
        this.child = spawn(executablePath, [
          "tunnel", "--url", `http://127.0.0.1:${localPort}`,
          "--no-autoupdate", "--http-host-header", `127.0.0.1:${localPort}`,
        ], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      } catch (error) { fail(error); return; }
      this.child.once("error", fail);
      this.child.stdout.setEncoding("utf8");
      this.child.stderr.setEncoding("utf8");
      this.child.stdout.on("data", data => this._output(data));
      this.child.stderr.on("data", data => this._output(data));
      const onOnline = publicUrl => {
        if (settled) return;
        settled = true;
        clearTimeout(this.timer);
        try { resolve({ kind: "online", address: new URL(publicUrl).hostname, url: invite(publicUrl, room) }); }
        catch (error) { fail(error); }
      };
      this.once("online", onOnline);
      this.child.once("exit", (code, signal) => {
        clearTimeout(this.timer);
        const error = new Error(`Cloudflare tunnel closed (${signal || code || "unknown"})`);
        fail(error);
        this.emit("exit", { code, signal });
      });
      this.timer = setTimeout(() => {
        fail(new Error("Cloudflare tunnel did not become ready within 45 seconds"));
        this.close();
      }, 45000);
      this.timer.unref?.();
    });
  }

  async close() {
    this.closed = true;
    clearTimeout(this.timer);
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise(resolve => {
      let forced = null;
      const done = () => { if (forced) clearTimeout(forced); resolve(); };
      child.once("exit", done);
      try { child.kill("SIGTERM"); } catch { done(); return; }
      forced = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} done(); }, 2500);
      forced.unref?.();
    });
  }
}

module.exports = { CloudflareTunnel, executable };
