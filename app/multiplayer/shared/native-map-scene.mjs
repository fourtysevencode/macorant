import maps from "./native-maps.json" with { type: "json" };

const TEMPLATE = "/multiplayer/native/ascent-a-main-attack-pre-aim-easy.json";

export function nativeMapSceneSource(mapId) {
  if (!Object.hasOwn(maps, mapId)) throw new Error("This map is unavailable in your build of Macorant.");
  return mapId === "boxyard" ? "/multiplayer/native/boxyard-scene.json" : TEMPLATE;
}

export function createNativeMapScene(doc, mapId, spawn) {
  nativeMapSceneSource(mapId);
  if (!doc?.environment || !Array.isArray(doc.blocks) || !spawn?.position ||
      ![spawn.position.x, spawn.position.y, spawn.position.z, spawn.yaw].every(Number.isFinite)) {
    throw new Error("The room did not supply a valid map and spawn.");
  }
  const { playerSpawns, waves, ...scene } = doc;
  const environment = { ...scene.environment };
  if (mapId !== "boxyard") environment.map = mapId;
  return {
    ...scene,
    meta: { ...scene.meta, id: `multiplayer-${mapId}`, name: `${maps[mapId].name} · Multiplayer` },
    environment,
    playerSpawn: spawn,
    blocks: mapId === "ascent" || mapId === "boxyard" ? scene.blocks : [],
    rules: { ...scene.rules, duration: 60 },
    actors: [], spawners: [], dispatchers: [],
  };
}

export function nativeMapLabel(mapId) {
  return Object.hasOwn(maps, mapId) ? maps[mapId].name : "";
}
