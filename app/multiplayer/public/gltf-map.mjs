/*
 * Direct, self-contained Ascent loader for the multiplayer renderer.
 *
 * Usage: const map = await loadAscentMap(renderer, { onProgress });
 * The returned THREE.Group retains the GLB's original studio-m coordinates and
 * raw PBR materials. Callers remain responsible for lights/environment, GPU
 * prewarming, and disposing the map when it is no longer used.
 */

import * as THREE from "../../studio/vendor/three.module.js";
import { GLTFLoader } from "../../studio/vendor/addons/loaders/GLTFLoader.js";
import { KTX2Loader } from "../../studio/vendor/addons/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "../../studio/vendor/addons/libs/meshopt_decoder.module.js";

const ASCENT_URL = "/aim-maps/ascent.glb";
const TRANSCODER_PATH = "/studio/vendor/addons/libs/basis/";

export async function loadAscentMap(renderer, { onProgress = () => {} } = {}) {
  if (!renderer || (typeof renderer.hasFeature !== "function" && !renderer.extensions)) {
    throw new TypeError("loadAscentMap requires an initialized Three renderer.");
  }
  const report = text => onProgress(text);
  const manager = new THREE.LoadingManager();
  manager.onProgress = (_url, loaded, total) => {
    if (total > 0) report(`Decoding Ascent assets (${loaded}/${total})…`);
  };

  const ktx2 = new KTX2Loader(manager)
    .setTranscoderPath(TRANSCODER_PATH)
    .setWorkerLimit(4)
    .detectSupport(renderer);
  const loader = new GLTFLoader(manager)
    .setKTX2Loader(ktx2)
    .setMeshoptDecoder(MeshoptDecoder);

  report("Loading Ascent geometry and raw PBR materials…");
  let lastPercent = -1;
  try {
    const gltf = await loader.loadAsync(ASCENT_URL, event => {
      if (!event.lengthComputable || !event.total) return;
      const percent = Math.min(100, Math.floor(event.loaded / event.total * 100));
      if (percent >= lastPercent + 10 || percent === 100) {
        lastPercent = percent;
        report(`Loading Ascent GLB (${percent}%)…`);
      }
    });
    const group = gltf.scene;
    if (!(group instanceof THREE.Group)) throw new Error("Ascent GLB did not contain a scene group.");

    let meshes = 0, materials = new Set(), vertices = 0;
    group.traverse(object => {
      if (!object.isMesh) return;
      meshes++;
      vertices += object.geometry?.attributes?.position?.count || 0;
      const list = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of list) if (material) materials.add(material);
    });
    group.name = "ascent-direct-glb";
    group.userData.ascentSource = ASCENT_URL;
    group.userData.ascentStats = { meshes, materials: materials.size, vertices };
    report(`Ascent ready (${meshes} meshes, ${materials.size} PBR materials).`);
    return group;
  } finally {
    // Decoded textures/geometries belong to the returned group; workers do not.
    ktx2.dispose();
  }
}
