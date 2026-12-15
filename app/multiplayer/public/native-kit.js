"use strict";

function createNativeKitCodec() {
  const agents = ["jett", "neon", "chamber", "reyna", "iso", "raze"];
  const guns = ["vandal", "phantom", "bulldog", "classic", "sheriff", "headhunter", "tourdeforce",
    "operator", "ares", "spectre", "stinger", "odin", "frenzy", "ghost", "guardian", "warden",
    "bandit", "marshal", "outlaw", "shorty", "bucky", "judge", "melee", "bladestorm", "bucky-alt"];
  const motionFor = { 1: "neon", 2: "neon", 3: "jett", 4: "jett", 5: "jett", 6: "raze",
    8: "reyna", 9: "reyna", 10: "iso" };
  const finite = (x, bound) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= bound;
  const stamp = x => Number.isSafeInteger(x) && x >= 0 && x <= 1e8;
  const row = (x, bounds) => Array.isArray(x) && x.length === bounds.length &&
    bounds.every((bound, i) => finite(x[i], bound)) ? x.slice() : null;
  const list = (x, max, bounds) => Array.isArray(x) && x.length <= max
    ? x.map(item => row(item, bounds)).filter(Boolean) : [];
  function read(kit, agent) {
    if (!kit || !agents.includes(agent)) return undefined;
    const ms = Number.isInteger(kit.ms) && (kit.ms === 7 || motionFor[kit.ms] === agent) ? kit.ms : 0;
    const result = { ms, mst: finite(kit.mst, 360) && kit.mst >= 0 ? kit.mst : 0,
      smokes: list(kit.smokes, 3, [2048, 2048, 2048, 320]).filter(s => s[3] > 0) };
    if (agent === "jett") {
      result.cloud = row(kit.cloud, [2048, 2048, 2048]);
      result.knives = kit.knives === true;
    }
    if (agent === "iso") result.shield = stamp(kit.shield) ? kit.shield : null;
    if (agent === "reyna") {
      result.devour = stamp(kit.devour) ? kit.devour : null;
      result.heal = row(kit.heal, [2048, 2048, 2048, 384]);
    }
    // These can finish after Raze has put her launcher away or switched kits.
    result.raze = kit.raze && typeof kit.raze === "object" ? {
      launcher: agent === "raze" && Array.isArray(kit.raze.launcher) && ["equip", "idle", "fire"].includes(kit.raze.launcher[0]) &&
        finite(kit.raze.launcher[1], 12) ? kit.raze.launcher.slice(0, 2) : null,
      pack: row(kit.raze.pack, [1e8, 2048, 2048, 2048, 1, 1, 1, 1, 1]),
      rocket: row(kit.raze.rocket, [1e8, 2048, 2048, 2048, 1, 1, 1]),
      blasts: list(kit.raze.blasts, 3, [2048, 2048, 2048, 60, 1, 1e8]),
      impact: row(kit.raze.impact, [2048, 2048, 2048, 60, 1e8])
    } : null;
    return result;
  }
  return { read, gun: weapon => guns.includes(weapon) ? weapon : null };
}

if (typeof module !== "undefined" && module.exports) module.exports = createNativeKitCodec;
else globalThis.createNativeKitCodec = createNativeKitCodec;
