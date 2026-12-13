"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { ASCENT_MAP, Arena, extractTriangles, publicMap } = require("../shared/arena.js");

function loadAscent(mapPath) {
  let defaultPath = path.join(__dirname, "../../site/aim-maps/ascent.collision.json");
  if (!mapPath && !fs.existsSync(defaultPath) && process.resourcesPath) {
    defaultPath = path.join(process.resourcesPath, "site", "aim-maps", "ascent.collision.json");
  }
  const collisionPath = path.resolve(mapPath || defaultPath);
  const minimapPath = collisionPath.replace(/\.collision\.json$/i, ".minimap.json");
  const collision = JSON.parse(fs.readFileSync(collisionPath, "utf8"));
  const minimap = JSON.parse(fs.readFileSync(minimapPath, "utf8"));
  if (collision.map !== "ascent" || collision.space !== "studio-m" || minimap.map !== "ascent") {
    throw new Error("Multiplayer expects Ascent collision/minimap data in studio-m coordinates");
  }
  const walkSets = collision.walkSets || ["pawn"];
  const shotSets = walkSets.concat(["greybox", "projectile"].filter(set => !walkSets.includes(set)));
  const triangles = extractTriangles(collision, walkSets, () => true);
  const shotTriangles = extractTriangles(collision, shotSets, () => true);
  const navTriangles = extractTriangles(collision, ["gameplay"], primitive => /navmesh/i.test(primitive.name));
  if (!triangles.length || !shotTriangles.length || !navTriangles.length) throw new Error("Ascent collision has no usable movement, shot, or navigation triangles");
  const arena = new Arena({ map: Object.assign({}, ASCENT_MAP, {
    collision: "/aim-maps/ascent.collision.json",
    minimap: "/aim-maps/ascent.minimap.json",
    model: "/aim-maps/ascent.glb"
  }), triangles, shotTriangles, navTriangles });
  arena.spawns = arena.resolveSpawns(minimap);
  arena.publicMap = publicMap(arena);
  arena.collisionPath = collisionPath;
  return arena;
}

module.exports = { loadAscent };
