"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

class Element {
  constructor(tag) {
    this.tagName = tag.toUpperCase(); this.children = []; this.dataset = {};
    this.attributes = {}; this.listeners = {}; this.style = {}; this.id = "";
    this.hidden = false; this.disabled = false; this.className = ""; this._text = "";
    this.parentNode = null;
    this.classList = {
      add: (...names) => { this.className = [...new Set([...this.className.split(" ").filter(Boolean), ...names])].join(" "); },
      toggle: (name, active) => {
        const names = new Set(this.className.split(" ").filter(Boolean));
        if (active) names.add(name); else names.delete(name);
        this.className = [...names].join(" ");
      }
    };
  }
  set textContent(value) { this._text = String(value ?? ""); this.children = []; }
  get textContent() { return this._text + this.children.map(child => child.textContent).join(""); }
  append(...children) { for (const child of children) { child.parentNode = this; this.children.push(child); } }
  replaceChildren(...children) { this.children = []; this.append(...children); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
  focus() {}
  closest() { return null; }
  querySelector(selector) { return find(this, selector); }
  click() { return Promise.all((this.listeners.click || []).map(listener => listener({ target: this }))); }
}
function find(root, selector) {
  const match = element => selector.startsWith(".") ? element.className.split(" ").includes(selector.slice(1))
    : selector.startsWith("#") ? element.id === selector.slice(1) : element.tagName === selector.toUpperCase();
  for (const child of root.children) {
    if (match(child)) return child;
    const nested = find(child, selector);
    if (nested) return nested;
  }
  return null;
}
function matchSnapshot(selfId) {
  return {
    phase: "playing", roundPhase: "matchend", round: 4, roundsToWin: 3, timeLeft: 2.9,
    scores: { A: 3, B: 1 }, matchWinner: "A",
    players: [
      { id: "host01", name: "Host", team: "A", host: true, connected: true, kills: 4, deaths: 1, assists: 0, alive: true },
      { id: "guest02", name: "Guest", team: "B", connected: true, kills: 1, deaths: 4, assists: 1, alive: false }
    ],
    events: [
      { id: 1, attacker: "Host", victim: "Guest", weapon: "vandal" },
      { id: 2, attacker: "Guest", victim: "Host", weapon: "melee", melee: true }
    ]
  };
}

test("native HUD separates small round wins from automatic fullscreen match results", async t => {
  const saved = { document: globalThis.document, window: globalThis.window,
    MutationObserver: globalThis.MutationObserver };
  globalThis.window = { addEventListener() {} };
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  const savedNow = Date.now;
  let now = 10000;
  Date.now = () => now;
  globalThis.document = {
    body: new Element("body"), head: new Element("head"), activeElement: null,
    hasFocus: () => true, exitPointerLockCalls: 0,
    createElement: tag => new Element(tag),
    exitPointerLock() { this.exitPointerLockCalls++; }
  };
  t.after(() => { Date.now = savedNow; for (const [key, value] of Object.entries(saved)) globalThis[key] = value; });
  const { mountNativePlayers } = await import(pathToFileURL(path.join(__dirname, "../app/multiplayer/public/native-players.mjs")).href);
  const room = {
    welcome: { playerId: "host01", room: "TEST" }, snapshot: matchSnapshot("host01"),
  };
  const parent = new Element("main");
  const panel = mountNativePlayers(room, parent);
  const postgame = find(panel, ".native-postgame");
  assert.equal(postgame.hidden, false);
  assert.equal(find(postgame, "#native-result-title").textContent, "You won");
  assert.equal(find(postgame, ".native-result-eyebrow").textContent, "Attackers win");
  assert.equal(find(postgame, ".native-final-score").textContent, "3 — 1");
  assert.equal(find(postgame, ".native-result-players").children.length, 2);
  assert.equal(document.exitPointerLockCalls, 1);
  assert.equal(find(postgame, "button"), null);
  assert.equal(find(postgame, ".native-result-connection").textContent, "Returning to lobby in 3 seconds");

  const firstGuest = room.snapshot.players[1];
  room.welcome = { playerId: firstGuest.id, room: "TEST" };
  panel.paintPlayers();
  assert.equal(find(postgame, "#native-result-title").textContent, "Attackers win", "both clients render the same server result");
  assert.equal(find(postgame, "button"), null);
  room.snapshot = { ...room.snapshot, players: room.snapshot.players.map(player =>
    player.id === firstGuest.id ? { ...player, team: "A", alive: false } : player) };
  panel.paintPlayers();
  assert.equal(find(postgame, "#native-result-title").textContent, "You won", "an eliminated teammate shares the victory");
  room.snapshot = { ...room.snapshot, roundPhase: "roundend", roundWinner: "A", matchWinner: null };
  panel.paintPlayers();
  assert.equal(postgame.hidden, true);
  const roundWin = find(panel, ".native-round-win");
  assert.equal(roundWin.hidden, false, "an eliminated teammate shares the round win");
  assert.equal(roundWin.textContent, "You won");
  room.snapshot = { ...room.snapshot, roundWinner: "B" };
  panel.paintPlayers();
  assert.equal(roundWin.hidden, true);
  room.snapshot = matchSnapshot(firstGuest.id);
  panel.paintPlayers();
  const feed = find(panel, ".native-match-feed");
  assert.equal(feed.children.length, 2);
  assert.match(feed.children[0].textContent, /KNIFE/);
  panel.paintPlayers();
  assert.equal(feed.children.length, 2, "snapshot repeats do not duplicate kills");
  now += 7000;
  panel.paintPlayers();
  assert.equal(feed.children.length, 0, "expired kills do not return from retained room events");
  room.snapshot = { ...room.snapshot, roundPhase: "live", players: room.snapshot.players.map(player => player.id === firstGuest.id ? { ...player, alive: true } : player) };
  panel.paintPlayers();
  assert.equal(postgame.hidden, true);
  const health = find(panel, ".native-health");
  const death = find(panel, ".native-death");
  room.snapshot.players[1] = { ...room.snapshot.players[1], health: 65 };
  panel.paintPlayers();
  assert.equal(health.children[0].textContent, "65");
  room.snapshot.players[1] = { ...room.snapshot.players[1], alive: false, health: 0, deaths: firstGuest.deaths + 1 };
  panel.paintPlayers();
  assert.equal(death.hidden, false);
  assert.equal(death.textContent, "You died");
  room.snapshot = { ...room.snapshot, round: 5, roundPhase: "countdown", timeLeft: 2.7 };
  room.snapshot.players[1] = { ...room.snapshot.players[1], alive: true, health: 100 };
  panel.paintPlayers();
  assert.equal(death.hidden, true);
  assert.equal(find(panel, ".native-countdown-beat").textContent, "3");
});
