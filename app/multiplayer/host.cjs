"use strict";

// The host server lives in Electron's Node process, not on the training HTTP server.
// Renderer clients (including the host player) still join with real WebSockets.
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");

const SOCKET_PATH = "/ws";
const allowedSockets = new Set();
let active = null;
let pending = null;

function socketUrl(address, port, room) {
  const host = address.includes(":") ? `[${address}]` : address;
  const url = new URL(`ws://${host}:${port}${SOCKET_PATH}`);
  if (room) url.searchParams.set("room", room);
  return url.href;
}

function networkAddresses() {
  const out = [{ address: "127.0.0.1", kind: "local" }];
  const seen = new Set(out.map(x => x.address));
  for (const [name, entries] of Object.entries(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family !== "IPv4" || entry.internal || seen.has(entry.address)) continue;
      const parts = entry.address.split(".").map(Number);
      const tailscale = parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
      const privateNetwork = parts[0] === 10 || (parts[0] === 192 && parts[1] === 168) ||
        (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31);
      if (!tailscale && !privateNetwork) continue;
      seen.add(entry.address);
      out.push({ address: entry.address, kind: tailscale ? "tailscale" : "lan", interface: name });
    }
  }
  return out.sort((a, b) => {
    const order = { tailscale: 0, lan: 1, local: 2 };
    return order[a.kind] - order[b.kind];
  });
}

function normalizeSocket(value) {
  if (typeof value !== "string" || value.length > 2048) throw new Error("Enter a valid multiplayer address.");
  const url = new URL(value);
  if (!(["ws:", "wss:"].includes(url.protocol)) || url.username || url.password || url.hash) {
    throw new Error("Multiplayer accepts WebSocket addresses only.");
  }
  const port = Number(url.port || (url.protocol === "wss:" ? 443 : 80));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid multiplayer port.");
  if (url.pathname.length > 128 || url.search.length > 128) throw new Error("Invalid multiplayer address.");
  return url.href;
}

function isAllowedSocket(value) {
  try { return allowedSockets.has(normalizeSocket(value)); } catch { return false; }
}

function mapPath() {
  const unpacked = path.join(__dirname, "..", "site", "aim-maps", "ascent.collision.json");
  if (fs.existsSync(unpacked)) return unpacked;
  // site/ is an extraResource in installed builds, outside app.asar.
  if (!process.resourcesPath) throw new Error("Ascent multiplayer collision is not available.");
  return path.join(process.resourcesPath, "site", "aim-maps", "ascent.collision.json");
}

async function close() {
  const old = active;
  active = null;
  for (const address of networkAddresses()) {
    if (old) allowedSockets.delete(socketUrl(address.address, old.port, old.room));
  }
  if (old) await old.close();
}

async function create(options = {}) {
  if (active) return active.info();
  if (pending) return pending;
  pending = (async () => {
    const online = options && options.online === true;
    const provided = typeof options === "string" ? options : options?.address;
    const addresses = networkAddresses();
    if (provided !== undefined && (typeof provided !== "string" || provided.length > 255)) throw new Error("Invalid host address.");
    if (online && provided && provided !== "127.0.0.1") throw new Error("An online Cloudflare room listens only on loopback.");
    const selected = online ? addresses.find(x => x.address === "127.0.0.1") : provided ? addresses.find(x => x.address === provided) : addresses[0];
    if (!selected) throw new Error("Choose a local or private-network address shown by your computer.");
    const { MatchServer } = require("./server/match-server.cjs");
    const server = new MatchServer({ host: selected.address, port: 0, mapPath: mapPath(), runtime: "native" });
    let tunnel = null;
    try {
      const listening = await server.listen();
      const port = Number(listening?.port ?? server.address()?.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Could not allocate a multiplayer port.");
      const room = listening?.room || server.info?.().room;
      const url = socketUrl(selected.address, port, room);
      let publicEntry = null;
      if (online) {
        const { CloudflareTunnel } = require("./tunnel.cjs");
        tunnel = new CloudflareTunnel({ log: line => console.log(`Multiplayer tunnel: ${line}`) });
        tunnel.on("exit", () => { if (active?.tunnel === tunnel) close().catch(() => {}); });
        publicEntry = await tunnel.start(port, room);
      }
      allowedSockets.add(url);
      active = {
        server, port, room, tunnel,
        async close() {
          allowedSockets.delete(url);
          await Promise.all([server.close(), tunnel?.close()]);
        },
        info() {
          const urls = addresses.filter(x => x.address === selected.address).map(x => ({
            ...x, port, room, url: socketUrl(x.address, port, room),
          }));
          if (publicEntry) urls.unshift(publicEntry);
          return { ...server.info?.(), address: selected.address, port, url, urls, map: "ascent", online: !!publicEntry, publicUrl: publicEntry?.url || null };
        },
      };
      return active.info();
    } catch (error) {
      await Promise.all([server.close().catch(() => {}), tunnel?.close()]);
      throw error;
    }
  })();
  try { return await pending; } finally { pending = null; }
}

function status() { return active ? active.info() : null; }

function register(ipcMain, app, getWindow, isLocal) {
  function permitted(event, stopActiveFromMatch = false) {
    const win = getWindow();
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return false;
    try {
      const page = new URL(win.webContents.getURL());
      if (page.protocol !== "http:" || !isLocal(page.href)) return false;
      if (page.pathname.startsWith("/multiplayer/")) return true;
      // Explicit post-game leave happens in the original /aim document. Only that
      // same local main frame may stop a host which is already active in this window.
      return stopActiveFromMatch && active !== null && /^\/aim\/?$/.test(page.pathname);
    } catch { return false; }
  }
  ipcMain.handle("aim:multiplayer:host", async (event, options) => {
    if (!permitted(event)) throw new Error("Multiplayer controls are only available in the multiplayer page.");
    return create(options && typeof options === "object" ? { address: options.address, online: options.online === true } : {});
  });
  ipcMain.handle("aim:multiplayer:status", event => permitted(event) ? status() : null);
  ipcMain.handle("aim:multiplayer:stop", async event => {
    if (!permitted(event, true)) throw new Error("Multiplayer controls are only available in the multiplayer page.");
    await close();
  });
  ipcMain.handle("aim:multiplayer:authorize", (event, value) => {
    if (!permitted(event)) throw new Error("Multiplayer controls are only available in the multiplayer page.");
    const url = normalizeSocket(value);
    allowedSockets.add(url);
    return { url };
  });

  // A host navigating back to training deliberately closes only that hosted room.
  // Hosting survives navigation in this window; leaving a page must not silently
  // disconnect other players. Stop is explicit, and quitting always closes the room.
  let quitting = false;
  app.on("before-quit", event => {
    if (!active || quitting) return;
    event.preventDefault();
    quitting = true;
    close().catch(() => {}).finally(() => app.quit());
  });
}

module.exports = { create, close, status, register, isAllowedSocket, networkAddresses, normalizeSocket };
