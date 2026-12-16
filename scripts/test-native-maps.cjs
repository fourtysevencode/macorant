"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const maps = require("../app/multiplayer/shared/native-maps.json");
const { Arena, extractTriangles } = require("../app/multiplayer/shared/arena.js");

const root = path.join(__dirname, "..");
function read(file) { return JSON.parse(fs.readFileSync(path.join(root, file), "utf8")); }
function asset(map, suffix) {
  const file = `aim-maps/${map}.${suffix}`;
  return ["app/site", "base"].map(dir => path.join(root, dir, file)).find(file => fs.existsSync(file));
}

test("native catalog covers all bundled maps and uses six separated, unblocked spawns", () => {
  const catalog = read("app/site/local-api/maps").maps;
  assert.deepEqual(new Set(Object.keys(maps)), new Set([...catalog.map(map => map.id), "boxyard"]));
  for (const { id, label } of catalog) {
    const entry = maps[id];
    assert.equal(entry.name, label);
    assert(asset(id, "glb"), `${label} model`);
    assert(asset(id, "minimap.json"), `${label} minimap`);
    const collision = JSON.parse(fs.readFileSync(asset(id, "collision.json"), "utf8"));
    const triangles = extractTriangles(collision, collision.walkSets || ["pawn"]);
    const navigation = extractTriangles(collision, ["gameplay"], primitive => /navmesh/i.test(primitive.name));
    const floors = new Arena({ triangles, navTriangles: triangles.filter(triangle => Math.abs(triangle.normalY) > .68) });
    const nav = new Arena({ navTriangles: navigation });
    assert.equal(entry.spawns.A.length, 3, label);
    assert.equal(entry.spawns.B.length, 3, label);
    const used = [];
    for (const spawn of [...entry.spawns.A, ...entry.spawns.B]) {
      const nearbyFloors = [...floors.floorCandidates(spawn.x, spawn.z), ...nav.floorCandidates(spawn.x, spawn.z)];
      assert(nearbyFloors.some(y => Math.abs(y - spawn.y) < .2), `${label} has a floor at ${JSON.stringify(spawn)}`);
      if (id === "bonsai") {
        assert(nav.floorCandidates(spawn.x, spawn.z).some(y => Math.abs(y - spawn.y) < .2),
          `${label} spawn is on the playable level at ${JSON.stringify(spawn)}`);
      }
      assert(floors.canOccupy(spawn.x, spawn.y, spawn.z), `${label} spawn has space to stand`);
      assert(used.every(prev => Math.hypot(spawn.x - prev.x, spawn.z - prev.z) >= 1.95), `${label} keeps spawns apart`);
      used.push(spawn);
    }
  }
});

test("every map imports through the native scene with its actual map ID or Boxyard geometry", async () => {
  const { createNativeMapScene, nativeMapSceneSource } = await import("../app/multiplayer/shared/native-map-scene.mjs");
  const template = read("app/multiplayer/public/native/ascent-a-main-attack-pre-aim-easy.json").scene.doc;
  const boxyard = read("scenarios/aim-rush-boxyard.json").scene.doc;
  for (const [id, map] of Object.entries(maps)) {
    const { x, y, z, yaw } = map.spawns.A[0];
    const spawn = { position: { x, y, z }, yaw };
    const scene = createNativeMapScene(id === "boxyard" ? boxyard : template, id, spawn);
    assert.equal(scene.meta.name, `${map.name} · Multiplayer`);
    assert.deepEqual(scene.playerSpawn, spawn);
    assert.equal(scene.environment.map, id === "boxyard" ? undefined : id);
    assert.equal(scene.blocks.length, id === "boxyard" ? boxyard.blocks.length : id === "ascent" ? template.blocks.length : 0);
    assert.equal(scene.playerSpawns, undefined);
    assert.equal(scene.waves, undefined);
    assert.deepEqual([scene.actors, scene.spawners, scene.dispatchers], [[], [], []]);
  }
  for (const { x, y, z } of Object.values(maps.boxyard.spawns).flat()) {
    assert(Math.abs(x) < 17 && Math.abs(z) < 19 && y === 0);
    assert(boxyard.blocks.every(block => block.position.y + block.size.y / 2 <= 0 ||
      Math.abs(x - block.position.x) > block.size.x / 2 + .34 ||
      Math.abs(z - block.position.z) > block.size.z / 2 + .34), "Boxyard spawn avoids cover");
  }
  assert.throws(() => nativeMapSceneSource("../boxyard"), /unavailable/);
});
