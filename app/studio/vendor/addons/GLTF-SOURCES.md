# Direct GLB loader sources

The loader, supporting JavaScript, `basis_transcoder.js`, and
`basis_transcoder.wasm` were copied from the official npm package
`three@0.186.0` (`https://registry.npmjs.org/three/-/three-0.186.0.tgz`,
SHA-1 `08f70ce80dffa9247a567b421165bec630e86f8d`).

The vendored module graph is:

- `loaders/GLTFLoader.js`
  - `utils/BufferGeometryUtils.js`
  - `utils/SkeletonUtils.js`
- `loaders/KTX2Loader.js`
  - `utils/WorkerPool.js`
  - `libs/ktx-parse.module.js` (MIT; Don McCurdy)
  - `libs/zstddec.module.js` (BSD; Meta Platforms)
  - `math/ColorSpaces.js`
  - `libs/basis/basis_transcoder.js` and `.wasm` (Apache-2.0; Binomial)
- `libs/meshopt_decoder.module.js` (MIT; Arseny Kapoulkine)

`three` uses MIT; the corresponding notices are in `licenses/` and
`libs/basis/`. Basis upstream identifies its project in `libs/basis/README.md`.
No dependency was added to `package.json` or `package-lock.json`.

Only bare module specifiers were changed from `three` to the correct relative
`../../three.module.js` path. The loader code, WASM, and bundled game scripts
are otherwise unchanged.
