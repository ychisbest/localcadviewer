# LocalCADViewer

Free, 100% browser-local 3D CAD viewer, print pre-check utility, and STL editor built with Astro, Preact, Three.js, and WebAssembly. Files never leave your device.

- **Live App (STEP / IGES / STL / OBJ / GLB Viewer):** [https://localcadviewer.com/](https://localcadviewer.com/)
- **STL Viewer & Print Pre-Check:** [https://localcadviewer.com/stl-viewer/](https://localcadviewer.com/stl-viewer/)
- **STL Editor:** [https://localcadviewer.com/stl-editor/](https://localcadviewer.com/stl-editor/)

## Features

- **STEP Viewer & Converter (`/`)**: Open `.step`, `.stp`, `.iges`, `.stl`, `.obj`, and `.glb` files directly in the browser. Toggle assembly tree bodies, slice along X/Y/Z section planes, take two-point caliper measurements in `mm` or `in`, switch between solid/wireframe/X-Ray shading, and export `.stl`, `.obj`, or `.glb` files locally.
- **STL Viewer & Print Pre-Check (`/stl-viewer/`)**: Inspect STL meshes with bounding box dimensions, triangle count, volume, surface area, build-plate fit checks, and rough filament/print-time estimates.
- **STL Editor (`/stl-editor/`)**: Scale (by percentage or target width), rotate, mirror, drop flat to the build plate, and plane-cut STL meshes with undo history and instant STL download.
- **Local-First Architecture**: CAD parsing and mesh editing run client-side inside a Web Worker. No CAD files are uploaded to any server.

## Tech Stack

- [Astro 5](https://astro.build/) + [Preact](https://preactjs.com/) + TypeScript
- [Three.js](https://threejs.org/) (MIT)
- [occt-import-js](https://github.com/kovacsv/occt-import-js) / [Open CASCADE Technology](https://github.com/Open-Cascade-SAS/OCCT) (LGPL-2.1, loaded dynamically from `/vendor/occt/`)
- Cloudflare Workers + D1 (optional aggregate telemetry endpoint, configured via `wrangler.example.jsonc`)

## Local Development

```bash
npm install
npm test
npm run dev
```

To build for production:

```bash
npm run build
```

For deployment configuration, copy `wrangler.example.jsonc` to `wrangler.jsonc` and supply your own Cloudflare account and D1 database IDs.

## Ad / Telemetry Defaults

The public repository ships with `src/config/ads.json` disabled (`"enabled": false`). Local runtime overrides belong in gitignored `src/config/ads.local.json`.

## License & Third-Party Notices

- **Site frontend & application code:** Licensed under the [MIT License](./LICENSE).
- **Separately hosted CAD kernel (`public/vendor/occt/`):** `occt-import-js` and Open CASCADE Technology are **NOT** covered by the MIT License. They are dynamically loaded as standalone static assets under `public/vendor/occt/` and licensed under the **GNU Lesser General Public License v2.1 (LGPL-2.1)** (with the OCCT Exception for Open CASCADE Technology). See:
  - [`public/vendor/occt/THIRD-PARTY-NOTICES.txt`](./public/vendor/occt/THIRD-PARTY-NOTICES.txt)
  - [`public/vendor/occt/license.occt-import-js.txt`](./public/vendor/occt/license.occt-import-js.txt)
  - [`public/vendor/occt/license.occt.txt`](./public/vendor/occt/license.occt.txt)
