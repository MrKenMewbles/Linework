# Linework — Agent Navigation Guide

> **Agent Rule:** Read `AGENTS.md` first and open **only** the files relevant to your task. Avoid scanning unrelated directories (e.g., do not read `src/core/sim/*`, `src/core/economy/*`, or `scripts/selfTest.ts` for pure UI or 3D rendering tasks).

## 1. Commands & Verification

| Command | Purpose |
| --- | --- |
| `npm run lint` | TypeScript typecheck (`tsc --noEmit`) — run after every change. |
| `npm test` | Headless simulation, routing & balance self-tests (`tsx scripts/selfTest.ts`) — run whenever `src/core/` changes. |
| `npm run build` | Production Vite client bundle (`vite build`) — verify before committing/pushing. |
| `npm run dev` | Local Express + Vite + WebSocket dev server (`tsx server.ts`, port `3000`). |

> **Environment note:** Standard `git` works on Linux/macOS/devbox. If running inside a restricted Windows Sandbox where system `git` is blocked, fall back to `isomorphic-git` with `GITHUB_TOKEN`.

## 2. Architecture Boundaries

| Path | Responsibility |
| --- | --- |
| `server.ts` | Express + WebSocket (`/ws`) multiplayer server, static asset serving, OpenFreeMap MVT proxy. |
| `src/core/` | Deterministic headless simulation (`sim/`), balance config (`config/balance.ts`), economy (`economy/`), OSM/MVT parsing & road graph (`map/`), shared state/commands (`state.ts`, `commands.ts`). **Zero DOM or Three.js imports.** |
| `src/scene/` | Standalone Three.js 3D renderer: `SceneManager` facade, `CameraRig`, `WorldOverlaysLayer`, `TransitLineLayer`, `FloatingPopupLayer`, tile/world builders (`builders/`), and modular vehicle system (`vehicles/`). **Zero React imports.** |
| `src/ui/` | React 19 + Tailwind v4 HUD (`components/`, `components/hud/`), modals, charts, and controller hooks (`hooks/`). Bridges UI actions to `SceneManager` and `IGameTransport`. |
| `src/net/` | Transport abstraction (`transport.ts`) for singleplayer (`localTransport.ts`) and multiplayer (`wsTransport.ts`, `protocol.ts`). |
| `src/server/` | Authoritative multiplayer room management (`roomManager.ts`). |
| `src/audio/` | Procedural Web Audio SFX (`SoundEngine.ts`). |

## 3. Feature → Exact Files Map

| Feature | Primary Files |
| --- | --- |
| **Modular 3D vehicles (builders & `.glb` assets)** | `src/scene/vehicles/registry.ts`, `src/scene/vehicles/types.ts`, `src/scene/vehicles/pool.ts`, `src/scene/vehicles/buildVehicleModel.ts`, `src/scene/vehicles/bakeUtils.ts`, `src/scene/vehicles/assetLoader.ts`, `src/scene/vehicles/models/*` |
| **Camera controls, follow mode & cabin view** | `src/scene/CameraRig.ts`, `src/scene/SceneManager.ts`, `src/ui/components/hud/BottomContextBar.tsx`, `src/ui/components/GameHUD.tsx` |
| **Vehicle suspension & articulated turns** | `src/scene/SceneManager.ts` (`updateBuses60Fps`), `src/core/sim/buses.ts`, `src/core/sim/lineGeometry.ts` |
| **OSM immersion (bridges, props, signs, labels)** | `src/scene/builders/buildTileGroup.ts`, `buildRoads.ts`, `buildBuildings.ts`, `buildRailwaysAndBridges.ts`, `buildUrbanProps.ts`, `buildRoadSigns.ts`, `buildPlaceLabels.ts`, `buildStreetLabels.ts`, `buildPoiIcons.ts` |
| **3D demand arcs, overlays & stop preview** | `src/scene/WorldOverlaysLayer.ts`, `src/scene/builders/buildHeatmapOverlay.ts`, `src/scene/SceneManager.ts` |
| **Transit ribbons & stops** | `src/scene/TransitLineLayer.ts`, `src/scene/builders/buildStopModel.ts` |
| **HUD layout, top bar, menus & keybinds** | `src/ui/components/GameHUD.tsx`, `src/ui/components/hud/BottomContextBar.tsx`, `src/ui/components/hud/MobileBottomSheet.tsx` |
| **Fleet management, depots & schedules** | `src/ui/components/hud/FleetPanel.tsx`, `src/ui/components/hud/DepotSection.tsx`, `src/ui/components/hud/LinesPanel.tsx`, `src/core/sim/depotUtils.ts`, `src/core/sim/handlers/fleetCommands.ts` |
| **Line editor & blueprint planner** | `src/ui/hooks/useLineEditor.ts`, `src/ui/hooks/useBlueprintPlanner.ts`, `src/ui/components/LineEditorPanel.tsx` |
| **Mode-split & line/stop analytics** | `src/ui/components/ModeSplitModal.tsx`, `src/ui/components/LineAnalyticsModal.tsx`, `src/ui/components/StopAnalyticsModal.tsx`, `src/core/sim/analytics.ts` |
| **Guidebook & tutorial** | `src/ui/components/GuidebookModal.tsx`, `src/ui/components/GuidebookDiagrams.tsx`, `src/ui/components/TutorialModal.tsx` |
| **Map search** | `src/ui/components/hud/MapSearchBar.tsx`, `src/core/map/mapSearch.ts` |
| **Traffic, congestion & bus lanes** | `src/core/sim/traffic.ts`, `src/scene/builders/buildHeatmapOverlay.ts` |
| **Economy, balance, fares, loans, contracts** | `src/core/config/balance.ts`, `src/core/economy/finance.ts`, `src/core/economy/loans.ts`, `src/core/economy/contracts.ts`, `src/core/economy/progression.ts` |
| **Demand, routing & passengers** | `src/core/sim/demand.ts`, `src/core/sim/transitGraph.ts`, `src/core/sim/passengers.ts`, `src/core/sim/engine.ts` |
| **Multiplayer rooms, sync & host privacy** | `src/server/roomManager.ts`, `src/net/wsTransport.ts`, `src/net/protocol.ts`, `src/ui/components/hud/MultiplayerPanel.tsx` |
| **App state & UI ↔ Scene wiring** | `src/ui/hooks/useGameController.ts`, `src/App.tsx` |

## 4. Extending Vehicles (`src/scene/vehicles/`)

All 3D vehicles are registered in `src/scene/vehicles/registry.ts` and baked once per model ID into shared `BufferGeometry` templates with automatic interior LOD (`0` interior draw calls when far from the camera, translucent glass + full interior when close or in cabin view):

- **Procedural builder (`source: 'builder'`):** Add a file in `src/scene/vehicles/models/` implementing `buildExterior` and optional `buildInterior` + `cabinCamera.position`. Use `LIVERY_SENTINEL` for dynamic line-colored panels and `GLASS_SENTINEL` for LOD-switchable windows.
- **External 3D asset (`source: 'asset'`):** Point `url` to a `.glb` / `.gltf` file with optional `scale`, `offset`, `rotationY`, `liveryMaterialNames`, `glassMaterialNames`, `interiorNodeNames`, `cabinCamera`, and `fallbackBuilder`. Loaded asynchronously via `GLTFLoader` and upgraded seamlessly in place.

## 5. Conventions & Reference Docs

- **Strict layer decoupling:** Never import React in `src/scene/` or `src/core/`; never import Three.js or DOM APIs in `src/core/`.
- **Dispose GPU resources:** Every dynamic Three.js geometry, material, and `CanvasTexture` created in `src/scene/` must be registered for disposal.
- **Zero-allocation hot loops:** Avoid `new THREE.Vector3()` / `new THREE.Quaternion()` / object allocations inside per-frame loops (`SceneManager.loop`, `updateBuses60Fps`, `CameraRig.update`).
- **Single source of truth for docs:**
  - `README.md` — player & developer overview, quick start, controls, architecture.
  - `docs/ECONOMY_DESIGN.md` — authoritative economic & simulation balance math (all constants live in `src/core/config/balance.ts`).
  - `docs/TODO_BACKLOG.md` — unified backlog of planned features and improvements.

## 6. Visual Verification (Browser)

- **When required:** Run a browser visual check after any visual or rendering change in `src/scene/` (3D scene, lighting, materials, camera), `src/scene/vehicles/` (vehicle models, doors, lights, suspension, cabin view), `src/ui/` (layout, HUD, modals, styling), or when debugging visual issues. Not required for pure headless logic/simulation changes in `src/core/` or automated tests.
- **How to verify (when browser tools are available in the session):**
  1. Ensure the local dev server is running (`npm run dev` on port `3000`; use daemon/background mode so it stays alive).
  2. Open the target view via the built-in `browser` subagent (`invoke_subagent` with `TypeName: "browser"`) and/or Chrome DevTools MCP (`chrome-devtools-plugin`: `new_page`, `navigate_page`, `list_console_messages`, `take_screenshot`):
     - Main app / HUD / 3D city: `http://localhost:3000`
     - All 3D vehicle models, doors, signals, LOD & cabin view: `http://localhost:3000/?showroom=1` (when showroom is present)
  3. Inspect browser console logs for runtime/WebGL errors and review screenshots before marking a visual task complete.
- **When browser tools are unavailable (or `/browser` is required):**
  - Agents cannot invoke the `/browser` slash command directly. Never claim a visual change "looks good" blindly; instead, explicitly ask the user to run `/browser`, providing the exact URL (`http://localhost:3000` or `http://localhost:3000/?showroom=1`) and a short checklist of what to verify on screen.
- **Honest fallback:** If the dev server cannot be started or browser inspection is unavailable, explicitly report in the final response that visual verification was not performed.

