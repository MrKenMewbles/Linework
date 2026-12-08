# Linework — Agent Navigation Guide

> **STRICT AGENT RULE:** Always read `GEMINI.md` first. Open **ONLY** the files listed below for the requested feature. Do **not** scan the repository, and do **not** read `src/core/sim/*`, `src/core/economy/*`, or `scripts/selfTest.ts` for pure UI or 3D rendering tasks.

## 1. Environment & Commands

- **Git (Windows Sandbox):** System `git` is blocked. Use `isomorphic-git` from `C:\agy-bin\node_modules\isomorphic-git` with `isomorphic-git/http/node`.
  - Authenticate push via `onAuth: () => ({ username: process.env.GITHUB_TOKEN })`.
  - If `process.env.GITHUB_TOKEN` is unset in the shell, load it from Windows User env (`[Environment]::GetEnvironmentVariable('GITHUB_TOKEN', 'User')`) or `C:\Users\WDAGUtilityAccount\Desktop\project\.env`.
- **NPM Scripts:**
  - `npm run lint` — TypeScript typecheck (`tsc --noEmit`).
  - `npm test` — Simulation self-test suite (`tsx scripts/selfTest.ts`).
  - `npm run build` — Production Vite bundle (`vite build`).
  - `npm run dev` — Local dev server (`tsx server.ts`).
- **Sandbox note:** Executing native `.exe` binaries (`esbuild.exe`) inside mounted Desktop folders may fail in Windows Sandbox; `tsc --noEmit` works cleanly for typechecking.

## 2. Architecture Boundaries

| Path | Responsibility |
| --- | --- |
| `server.ts` | Express + WebSocket multiplayer server, static asset serving, MVT proxy. |
| `src/core/` | Deterministic headless simulation (`sim/`), economy (`economy/`), OSM/MVT parsing & road graph (`map/`), shared state/commands. Zero DOM/Three.js imports. |
| `src/scene/` | Standalone Three.js 3D renderer: `SceneManager` facade, camera rig, world overlays, transit lines, and geometry builders (`builders/`). |
| `src/ui/` | React + Tailwind HUD (`components/`, `components/hud/`), modals, and controller hooks (`hooks/`). Bridges user actions to `SceneManager` and `IGameTransport`. |
| `src/net/` | Transport abstraction (`transport.ts`) for singleplayer (`localTransport.ts`) and multiplayer (`wsTransport.ts` + `protocol.ts`). |
| `src/audio/` | Procedural Web Audio SFX (`SoundEngine.ts`). |

## 3. Where to Look (Feature → Exact Files)

| Feature | Primary Files |
| --- | --- |
| **3D demand arcs & stop preview** | `src/scene/WorldOverlaysLayer.ts`, `src/scene/SceneManager.ts` |
| **POI icons & label culling / LOD** | `src/scene/builders/buildPoiIcons.ts`, `src/scene/builders/buildTileGroup.ts` |
| **Street labels** | `src/scene/builders/buildStreetLabels.ts`, `src/scene/builders/buildTileGroup.ts` |
| **HUD layout & top bar / menu** | `src/ui/components/GameHUD.tsx`, `src/ui/components/hud/BottomContextBar.tsx` |
| **Search bar / search modal** | `src/ui/components/hud/MapSearchBar.tsx`, `src/core/map/mapSearch.ts` |
| **Line editor & blueprint planner** | `src/ui/hooks/useLineEditor.ts`, `src/ui/hooks/useBlueprintPlanner.ts` |
| **Camera controls & follow mode** | `src/scene/CameraRig.ts`, `src/scene/SceneManager.ts` |
| **Traffic, congestion & bus lanes** | `src/core/sim/traffic.ts`, `src/scene/builders/buildHeatmapOverlay.ts` |
| **Economy, fares, loans, contracts** | `src/core/economy/finance.ts`, `src/core/economy/contracts.ts` |
| **Multiplayer rooms & sync** | `src/server/roomManager.ts`, `src/net/wsTransport.ts` |
| **App state & UI↔Scene wiring** | `src/ui/hooks/useGameController.ts`, `src/App.tsx` |
| **Transit ribbons & vehicles** | `src/scene/TransitLineLayer.ts`, `src/scene/builders/buildBusModel.ts` |

## 4. Conventions

- **Keep layers decoupled:** Never import React inside `src/scene/` or `src/core/`, and never import Three.js inside `src/core/`.
- **Dispose GPU resources:** Every dynamic Three.js geometry, material, and `CanvasTexture` created in `src/scene/` must be registered for disposal.
- **Verify before committing:** Run `npm run lint` (and `npm test` if `src/core/` changed) before pushing via `isomorphic-git`.
