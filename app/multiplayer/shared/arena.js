(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else {
    var namespace = root.OpenAimMultiplayer = root.OpenAimMultiplayer || {};
    namespace.arena = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var GRID_SIZE = 4;
  var NAV_LIFT = 0.07;
  var ASCENT_MAP = {
    id: "ascent",
    name: "Ascent",
    space: "studio-m",
    coordinateSystem: "metres; y-up; feet positions; yaw 0 faces -z",
    model: "/aim-maps/ascent.glb",
    collision: "/aim-maps/ascent.collision.json",
    minimap: "/aim-maps/ascent.minimap.json",
    spawnCallouts: {
      A: "ascent:attacker-spawn",
      B: "ascent:defender-spawn"
    }
  };

  function determinant(m) {
    return m[0] * (m[5] * m[10] - m[6] * m[9]) -
      m[1] * (m[4] * m[10] - m[6] * m[8]) +
      m[2] * (m[4] * m[9] - m[5] * m[8]);
  }

  function worldVertex(m, p, index) {
    var i = index * 3;
    var x = p[i], y = p[i + 1], z = p[i + 2];
    return [
      m[0] * x + m[1] * y + m[2] * z + m[3],
      m[4] * x + m[5] * y + m[6] * z + m[7],
      m[8] * x + m[9] * y + m[10] * z + m[11]
    ];
  }

  function makeTriangle(a, b, c, source, sourceIndex) {
    var ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    var vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    var nx = uy * vz - uz * vy;
    var ny = uz * vx - ux * vz;
    var nz = ux * vy - uy * vx;
    var normalLength = Math.hypot(nx, ny, nz) || 1;
    return {
      a: a, b: b, c: c,
      minX: Math.min(a[0], b[0], c[0]), maxX: Math.max(a[0], b[0], c[0]),
      minY: Math.min(a[1], b[1], c[1]), maxY: Math.max(a[1], b[1], c[1]),
      minZ: Math.min(a[2], b[2], c[2]), maxZ: Math.max(a[2], b[2], c[2]),
      normalY: ny / normalLength,
      source: source,
      sourceIndex: sourceIndex
    };
  }

  // Geometry overrides tests tiny test-only maps. Production collision uses only pawn + greybox.
  function extractTriangles(collision, setNames, predicate, target) {
    var output = target || [];
    if (!collision || !collision.sets || !collision.prims) return output;
    for (var s = 0; s < setNames.length; s++) {
      var set = collision.sets[setNames[s]];
      if (!set) continue;
      for (var n = 0; n < set.count; n++) {
        var primitiveIndex = set.prim[n];
        var primitive = collision.prims[primitiveIndex];
        if (!primitive || (predicate && !predicate(primitive))) continue;
        var m = set.m.slice(n * 12, n * 12 + 12);
        var reverse = determinant(m) < 0;
        var indices = primitive.idx;
        if (!indices) {
          indices = [];
          for (var v = 0; v < primitive.verts; v++) indices.push(v);
        }
        var cache = Object.create(null);
        function vertex(index) {
          if (!cache[index]) cache[index] = worldVertex(m, primitive.pos, index);
          return cache[index];
        }
        for (var t = 0; t + 2 < indices.length; t += 3) {
          var a = vertex(indices[t]);
          var b = vertex(indices[t + 1]);
          var c = vertex(indices[t + 2]);
          output.push(makeTriangle(a, b, c, setNames[s], primitiveIndex));
          // Keep the winding correction explicit, matching app/studio/map-data.js.
          if (reverse) output[output.length - 1] = makeTriangle(a, c, b, setNames[s], primitiveIndex);
        }
      }
    }
    return output;
  }

  function gridKey(x, z) { return x * 100003 + z; }

  function insert(grid, triangle, cellSize) {
    var x0 = Math.floor(triangle.minX / cellSize);
    var x1 = Math.floor(triangle.maxX / cellSize);
    var z0 = Math.floor(triangle.minZ / cellSize);
    var z1 = Math.floor(triangle.maxZ / cellSize);
    // Collision tooling occasionally contains map-sized caps. Keep them for rays, but do
    // not replicate them into thousands of movement cells.
    if ((x1 - x0 + 1) * (z1 - z0 + 1) > 4096) {
      if (!grid.oversized) grid.oversized = [];
      grid.oversized.push(triangle);
      return;
    }
    for (var x = x0; x <= x1; x++) for (var z = z0; z <= z1; z++) {
      var key = gridKey(x, z);
      var list = grid.get(key);
      if (!list) grid.set(key, list = []);
      list.push(triangle);
    }
  }

  function buildGrid(triangles, cellSize) {
    var grid = new Map();
    grid.oversized = [];
    for (var i = 0; i < triangles.length; i++) insert(grid, triangles[i], cellSize || GRID_SIZE);
    return grid;
  }

  function queryCell(grid, x, z) { return grid.get(gridKey(Math.floor(x / GRID_SIZE), Math.floor(z / GRID_SIZE))); }

  function rayTriangle(origin, direction, triangle, maxDistance) {
    var a = triangle.a, b = triangle.b, c = triangle.c;
    var e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
    var e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
    var px = direction.y * e2z - direction.z * e2y;
    var py = direction.z * e2x - direction.x * e2z;
    var pz = direction.x * e2y - direction.y * e2x;
    var det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-9) return -1;
    var inverse = 1 / det;
    var tx = origin.x - a[0], ty = origin.y - a[1], tz = origin.z - a[2];
    var u = (tx * px + ty * py + tz * pz) * inverse;
    if (u < -1e-7 || u > 1.0000001) return -1;
    var qx = ty * e1z - tz * e1y;
    var qy = tz * e1x - tx * e1z;
    var qz = tx * e1y - ty * e1x;
    var v = (direction.x * qx + direction.y * qy + direction.z * qz) * inverse;
    if (v < -1e-7 || u + v > 1.0000001) return -1;
    var distance = (e2x * qx + e2y * qy + e2z * qz) * inverse;
    return distance >= 1e-5 && distance <= maxDistance ? distance : -1;
  }

  function rayBox(origin, direction, min, max, maxDistance) {
    var near = 0, far = maxDistance;
    var axes = ["x", "y", "z"];
    for (var i = 0; i < 3; i++) {
      var axis = axes[i], d = direction[axis];
      if (Math.abs(d) < 1e-12) {
        if (origin[axis] < min[axis] || origin[axis] > max[axis]) return -1;
        continue;
      }
      var a = (min[axis] - origin[axis]) / d;
      var b = (max[axis] - origin[axis]) / d;
      if (a > b) { var swap = a; a = b; b = swap; }
      near = Math.max(near, a);
      far = Math.min(far, b);
      if (near > far) return -1;
    }
    return near >= 0 && near <= maxDistance ? near : -1;
  }

  function raySphere(origin, direction, center, radius, maxDistance) {
    var ox = origin.x - center.x, oy = origin.y - center.y, oz = origin.z - center.z;
    var b = ox * direction.x + oy * direction.y + oz * direction.z;
    var c = ox * ox + oy * oy + oz * oz - radius * radius;
    var discriminant = b * b - c;
    if (discriminant < 0) return -1;
    var root = Math.sqrt(discriminant);
    var near = -b - root;
    if (near < 1e-5) near = -b + root;
    return near >= 1e-5 && near <= maxDistance ? near : -1;
  }

  function pointSegmentDistanceSquared(x, z, a, b) {
    var dx = b[0] - a[0], dz = b[2] - a[2];
    var length = dx * dx + dz * dz;
    var fraction = length ? ((x - a[0]) * dx + (z - a[2]) * dz) / length : 0;
    fraction = Math.max(0, Math.min(1, fraction));
    var px = a[0] + dx * fraction - x;
    var pz = a[2] + dz * fraction - z;
    return px * px + pz * pz;
  }

  function triangleHeightAt(triangle, x, z) {
    var a = triangle.a, b = triangle.b, c = triangle.c;
    var det = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
    if (Math.abs(det) < 1e-9) return null;
    var u = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / det;
    var v = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / det;
    var w = 1 - u - v;
    if (u < -1e-6 || v < -1e-6 || w < -1e-6) return null;
    return a[1] * u + b[1] * v + c[1] * w;
  }

  function triangleFloorAt(triangle, x, z) {
    var height = triangleHeightAt(triangle, x, z);
    return height === null ? null : height - NAV_LIFT;
  }

  function Arena(options) {
    options = options || {};
    this.map = options.map || ASCENT_MAP;
    this.triangles = options.triangles || [];
    this.shotTriangles = options.shotTriangles || this.triangles;
    this.navTriangles = options.navTriangles || [];
    this.cellSize = GRID_SIZE;
    this.grid = buildGrid(this.triangles, GRID_SIZE);
    this.shotGrid = options.shotGrid || (options.shotTriangles ? buildGrid(this.shotTriangles, GRID_SIZE) : this.grid);
    this.navGrid = buildGrid(this.navTriangles, GRID_SIZE);
    this.spawns = options.spawns || { A: [], B: [] };
  }

  Arena.prototype.nearby = function (x, z, navigation) {
    var grid = navigation ? this.navGrid : this.grid;
    var output = [];
    var seen = new Set();
    var cx = Math.floor(x / GRID_SIZE), cz = Math.floor(z / GRID_SIZE);
    // Two cells cover the player radius plus a triangle crossing an adjacent bucket.
    for (var dx = -1; dx <= 1; dx++) for (var dz = -1; dz <= 1; dz++) {
      var list = grid.get(gridKey(cx + dx, cz + dz)) || [];
      for (var i = 0; i < list.length; i++) if (!seen.has(list[i])) {
        seen.add(list[i]); output.push(list[i]);
      }
    }
    return output;
  };

  Arena.prototype.floorCandidates = function (x, z) {
    var cell = queryCell(this.navGrid, x, z) || [];
    var output = [];
    for (var i = 0; i < cell.length; i++) {
      var y = triangleFloorAt(cell[i], x, z);
      if (y !== null) output.push(y);
    }
    return output;
  };

  Arena.prototype.groundHeight = function (x, z, maximumY, minimumY) {
    maximumY = maximumY === undefined ? Infinity : maximumY;
    minimumY = minimumY === undefined ? -Infinity : minimumY;
    var floors = this.floorCandidates(x, z);
    var best = null;
    for (var i = 0; i < floors.length; i++) {
      var y = floors[i];
      if (y <= maximumY + 0.025 && y >= minimumY - 0.025 && (best === null || y > best)) best = y;
    }
    return best;
  };

  Arena.prototype.ceilingHeight = function (x, z, minimumY, maximumY) {
    var cell = queryCell(this.grid, x, z) || [];
    var best = null;
    for (var i = 0; i < cell.length; i++) {
      var height = triangleHeightAt(cell[i], x, z);
      if (height !== null && height >= minimumY - 0.025 && height <= maximumY + 0.025 &&
          (best === null || height < best)) best = height;
    }
    return best;
  };

  Arena.prototype.canOccupy = function (x, feetY, z, radius, height, stepHeight) {
    radius = radius === undefined ? 0.34 : radius;
    height = height === undefined ? 1.8 : height;
    stepHeight = stepHeight === undefined ? 0.55 : stepHeight;
    var triangles = this.nearby(x, z, false);
    var radiusSquared = radius * radius;
    for (var i = 0; i < triangles.length; i++) {
      var triangle = triangles[i];
      // Walkable slopes are handled by the navmesh; steep walls/props block the capsule.
      if (Math.abs(triangle.normalY) > 0.68) continue;
      if (triangle.maxY <= feetY + stepHeight || triangle.minY >= feetY + height) continue;
      if (x < triangle.minX - radius || x > triangle.maxX + radius ||
          z < triangle.minZ - radius || z > triangle.maxZ + radius) continue;
      if (pointSegmentDistanceSquared(x, z, triangle.a, triangle.b) <= radiusSquared ||
          pointSegmentDistanceSquared(x, z, triangle.b, triangle.c) <= radiusSquared ||
          pointSegmentDistanceSquared(x, z, triangle.c, triangle.a) <= radiusSquared) return false;
    }
    return this.ceilingHeight(x, z, feetY + stepHeight, feetY + height) === null;
  };

  Arena.prototype.raycast = function (origin, direction, maxDistance) {
    maxDistance = maxDistance === undefined ? 200 : maxDistance;
    var length = Math.hypot(direction.x, direction.y, direction.z);
    if (!length || !Number.isFinite(length) || maxDistance <= 0) return null;
    var d = { x: direction.x / length, y: direction.y / length, z: direction.z / length };
    // Three-dimensional DDA over the x/z broadphase. Vertical bounds are tested by the
    // exact triangle intersection, so roofs, arches and multi-level lanes still work.
    var x = Math.floor(origin.x / GRID_SIZE), z = Math.floor(origin.z / GRID_SIZE);
    var stepX = d.x > 0 ? 1 : d.x < 0 ? -1 : 0;
    var stepZ = d.z > 0 ? 1 : d.z < 0 ? -1 : 0;
    var deltaX = stepX ? GRID_SIZE / Math.abs(d.x) : Infinity;
    var deltaZ = stepZ ? GRID_SIZE / Math.abs(d.z) : Infinity;
    var boundaryX = (x + (stepX > 0 ? 1 : 0)) * GRID_SIZE;
    var boundaryZ = (z + (stepZ > 0 ? 1 : 0)) * GRID_SIZE;
    var nextX = stepX ? (boundaryX - origin.x) / d.x : Infinity;
    var nextZ = stepZ ? (boundaryZ - origin.z) / d.z : Infinity;
    var travelled = 0, nearest = null, seen = new Set();
    for (var iterations = 0; iterations < 1024 && travelled <= maxDistance; iterations++) {
      var list = this.shotGrid.get(gridKey(x, z)) || [];
      for (var i = 0; i < list.length; i++) {
        var triangle = list[i];
        if (seen.has(triangle)) continue;
        seen.add(triangle);
        var distance = rayTriangle(origin, d, triangle, nearest ? nearest.distance : maxDistance);
        if (distance >= 0) nearest = { distance: distance, triangle: triangle, point: {
          x: origin.x + d.x * distance, y: origin.y + d.y * distance, z: origin.z + d.z * distance
        } };
      }
      if (nearest && nearest.distance <= Math.max(nextX, nextZ)) break;
      if (nextX < nextZ) { x += stepX; travelled = nextX; nextX += deltaX; }
      else { z += stepZ; travelled = nextZ; nextZ += deltaZ; }
    }
    return nearest;
  };

  function findSpawn(arena, base, offsets, yaw) {
    for (var i = 0; i < offsets.length; i++) {
      var x = base.x + offsets[i][0], z = base.z + offsets[i][1];
      var floor = arena.groundHeight(x, z, Infinity, -Infinity);
      if (floor !== null && arena.canOccupy(x, floor, z)) return { x: x, y: floor, z: z, yaw: yaw };
    }
    // A visible error is safer than silently placing a player in collision geometry.
    throw new Error("No valid Ascent spawn near " + base.x + ", " + base.z);
  }

  Arena.prototype.resolveSpawns = function (minimap) {
    var callouts = minimap && minimap.callouts || [];
    function callout(id) {
      for (var i = 0; i < callouts.length; i++) if (callouts[i].id === id) return callouts[i];
      throw new Error("Missing Ascent spawn callout " + id);
    }
    var attacker = callout(this.map.spawnCallouts.A);
    var defender = callout(this.map.spawnCallouts.B);
    // Offsets spread players across each official spawn courtyard, not across the sites.
    var offsets = [[0, 0], [-2, 0], [2, 0], [0, -2], [0, 2], [-2, -2], [2, 2], [-4, 0], [4, 0]];
    var attackerYaw = Math.atan2(-45 - attacker.x, -(-12 - attacker.z));
    var defenderYaw = Math.atan2(-60 - defender.x, -(-12 - defender.z));
    return {
      A: [findSpawn(this, attacker, offsets, attackerYaw), findSpawn(this, attacker, offsets.slice(1), attackerYaw), findSpawn(this, attacker, offsets.slice(2), attackerYaw)],
      B: [findSpawn(this, defender, offsets, defenderYaw), findSpawn(this, defender, offsets.slice(1), defenderYaw), findSpawn(this, defender, offsets.slice(2), defenderYaw)]
    };
  };

  function publicMap(arena) {
    return {
      id: arena.map.id, name: arena.map.name, space: arena.map.space,
      coordinateSystem: arena.map.coordinateSystem,
      model: arena.map.model, collision: arena.map.collision, minimap: arena.map.minimap,
      spawnCallouts: arena.map.spawnCallouts, spawns: arena.spawns
    };
  }

  return {
    ASCENT_MAP: ASCENT_MAP,
    NAV_LIFT: NAV_LIFT,
    Arena: Arena,
    extractTriangles: extractTriangles,
    makeTriangle: makeTriangle,
    rayTriangle: rayTriangle,
    rayAABB: rayBox,
    raySphere: raySphere,
    publicMap: publicMap
  };
});
