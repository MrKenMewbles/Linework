# Web Transit Management Game — Master Architecture & Design Context

> Single drop-in context file for **Google AI Studio Build**.
> **Vision:** A clean, stylized 3D web transit-management game inspired by *City Transport Manager* using real-world OpenStreetMap / Overture map data.
> **Key Differentiators:**
> 1. **Readable, stylized 3D at 60 FPS** — no clutter, no simulated 3D cars/pedestrians, crisp architectural map.
> 2. **Meaningful strategic challenge** — rush-hour surges, bus bunching/headway control, fleet & energy economics, district expansion, dynamic city events, and loan risk (without tedious hyper-realism).
> 3. **Single-player first, Multiplayer-ready from Day 1** — pure deterministic TypeScript core + Command Bus + multi-company state so the exact same engine runs locally in the browser or on an authoritative Node.js multiplayer server (multiple players operating competing or cooperative transit companies in the same real-world city).

---

## 1. Tech Stack & Module Boundaries

| Layer | Directory | Tech | Strict Rule |
| --- | --- | --- | --- |
| **Core Simulation** | `src/core/` | Pure TypeScript (ESM) | **ZERO imports** from `three`, `react`, `window`, `document`. Runs identically in browser & Node.js server. |
| **Transport / Net** | `src/net/` | TypeScript (`LocalBus` / `WebSocket`) | All player mutations go through typed `GameCommand`s. Single-player uses `LocalGameTransport`; multiplayer swaps in `WsGameTransport`. |
| **3D Renderer** | `src/scene/` | Three.js (pure TS module) | Reads `NormalizedTileData` + interpolated bus poses. Per-tile batched meshes (`mergeGeometries`) + baked landcover `CanvasTexture`. |
| **UI / HUD** | `src/ui/` | React 19 + Tailwind CSS | Minimal top status bar + collapsible bottom panel (`H` hotkey). Subscribes to throttled `GameHudSnapshot` (4–5 Hz). |
| **Map Proxy (Optional)** | `server/` | Node.js / Cloudflare Worker | Caches vector tiles (MVT/PMTiles) or multi-mirror Overpass responses so clients never hit CORS/429 limits. |

### Clean Directory Structure
```text
src/
├── core/
│   ├── index.ts                 # Public Engine API + GameHudSnapshot
│   ├── commands.ts              # Serializable GameCommand union + validator
│   ├── state.ts                 # WorldState, CompanyState (supports 1..N companies)
│   ├── types/map.ts             # Vec2, TileId, RoadSegment, BuildingFootprint, POI
│   ├── map/
│   │   ├── projection.ts        # latLonToLocalMeters, TileId Web Mercator math
│   │   ├── provider.ts          # MapTileProvider interface (MVT/PMTiles + Overpass adapter)
│   │   └── roadGraph.ts         # RoadGraph, intersection splitting, border stitching, smoothing
│   ├── sim/
│   │   ├── engine.ts            # Fixed-timestep loop (dt = 0.25s, speeds 0x/1x/2x/5x/10x)
│   │   ├── demand.ts            # DemandCell grid, DemandHeatmap, rush-hour curve, ramp-up
│   │   ├── transitGraph.ts      # Cached stop-to-stop Dijkstra with transfers (rebuilt on edit)
│   │   ├── passengers.ts        # Fractional OD DemandReservoirs, stop queues, patience
│   │   ├── buses.ts             # Bus movement, boarding/alighting, dwell time, headway tracking
│   │   └── events.ts            # Dynamic city events (concert/stadium surge, roadwork, weather)
│   └── economy/
│       ├── finance.ts           # Integer-cent FinanceManager, 14-day ledger, OperatingSurplus
│       ├── loans.ts             # CompanyLoan tiers, daily auto-repayment, credit checks
│       └── progression.ts       # Progressive tile expansion costs, milestones & star rating
├── net/
│   ├── transport.ts             # IGameTransport (sendCommand, onSnapshot, onDelta)
│   └── localTransport.ts        # Single-player in-browser host wrapping core/sim/engine
├── scene/
│   ├── SceneManager.ts          # Three.js renderer, camera, lights, 60 FPS bus interpolation
│   ├── materials.ts             # Shared material library (facades, roofs, roads, buses)
│   └── builders/
│       ├── buildTileGroup.ts    # Orchestrates 1 THREE.Group per tile + clean dispose()
│       ├── buildLandcover.ts    # Offscreen CanvasTexture baking for water/parks/landuse
│       ├── buildRoads.ts        # Miter-clamped ribbons, dark casing, junction caps, bridges
│       ├── buildBuildings.ts    # Per-tile batched walls + roofs + courtyard holes
│       └── buildBuses.ts        # Composite 3D bus models + line-colored liveries
└── ui/
    ├── App.tsx                  # Minimal HUD + collapsible bottom panel (hotkey H)
    └── panels/                  # Lines, Fleet, Finance/Loans, Tile Expansion, City Picker
```

---

## 2. Multiplayer-Ready Architecture (Single-Player First, Zero Rewrite Later)

To keep single-player effortless while making future multiplayer trivial:
1. **Everything is owned by a `companyId`:**
   - `WorldState` holds shared map tiles, `RoadGraph`, `DemandCell`s, and `companies: Record<CompanyId, CompanyState>`.
   - Each `CompanyState` owns its `cashCents`, `ledger`, `loans`, `stops`, `lines`, `buses`, `depots`, and `unlockedTiles`.
   - In single-player there is simply 1 company (`'player-1'`).
2. **Command-Bus Pattern (No Direct State Mutation from UI):**
   ```ts
   export type GameCommand =
     | { type: 'BUILD_STOP'; companyId: string; roadEdgeId: string; t: number; name: string }
     | { type: 'CREATE_LINE'; companyId: string; name: string; color: string; stopIds: string[]; fareCents: number }
     | { type: 'BUY_BUS'; companyId: string; modelId: string; depotId: string }
     | { type: 'ASSIGN_BUS'; companyId: string; busId: string; lineId: string | null }
     | { type: 'UNLOCK_TILE'; companyId: string; tileId: TileId }
     | { type: 'TAKE_LOAN'; companyId: string; offerId: string }
     | { type: 'SET_SPEED'; companyId: string; speed: 0 | 1 | 2 | 5 | 10 };
   ```
   - `engine.applyCommand(cmd)` validates ownership, funds, and rules, returning `{ ok: true } | { ok: false; reason: string }`.
3. **Natural Multiplayer Mechanics (Emergent, Not Bolted On):**
   - **Shared passenger market:** `TransitGraph` indexes lines from *all* companies. Passengers pick the best route by generalized cost (`travelTime + waitTime + farePenalty + transferPenalty`). If Company B runs faster or cheaper buses on a corridor, passengers naturally shift to Company B!
   - **Co-op or Competitive modes:** Configurable flag `allowInterCompanyTransfers` (players can either compete head-to-head or earn transfer bonuses by connecting to each other's hubs).
   - **Deterministic PRNG:** Use a seeded PRNG (`mulberry32`) in `src/core` — never `Math.random()` — so server and client stay reproducible.

---

## 3. Real-World Map Pipeline & 3D Rendering

### 3.1 Local Metric Origin & Tile Streaming
- Pick city center `(originLat, originLon)` and project all coordinates to **local meters** `(x, y)` (where `y -> Three.js Z`):
  ```ts
  const R = 6378137;
  const cosLat0 = Math.cos((originLat * Math.PI) / 180);
  export const latLonToLocalMeters = (lat: number, lon: number, oLat: number, oLon: number): Vec2 => ({
    x: ((lon - oLon) * Math.PI / 180) * R * cosLat0,
    y: -((lat - oLat) * Math.PI / 180) * R,
  });
  ```
- **Prefer Vector Tiles (MVT / PMTiles)** (OpenFreeMap / Protomaps / Overture Maps) parsed with `@mapbox/vector-tile` + `pbf` (~50–150 ms per tile, pre-split into `transportation`, `building`, `water`, `landuse`, `poi`). Keep Overpass / OSM v0.6 behind `MapTileProvider` only as a fallback.
- **Chunk by tile (`z = 14` or `15`):** Each tile builds its own `THREE.Group` (~12–16 draw calls total) and disposes all geometries/textures on unload.

### 3.2 Road Graph & Visual Geometry
- **Routing (`RoadGraph`):** Quantize endpoints to `0.5 m` to merge intersections and stitch across tile borders. Split polylines at shared junctions. Store `roadClass`, `widthMeters`, `speedKmh`, `oneWay`, `busAccess`, `layer` (`>0` bridge, `<0` tunnel).
- **Smoothing:** Drop points `< 0.35 m` apart; apply 1–2 corner-rounding passes (`cornerRadiusMeters = 2.5..4.0 m`) on interior vertices (keep junctions fixed).
- **Ribbon Meshes (`buildRoads.ts`):**
  - Clamp miter joins to `<= 2.2 * halfWidth` (fall back to bevel on sharp turns) to prevent spikes.
  - Render wider dark **casing** below road fill, plus **flat circular junction caps** (`radius = halfWidth`) at every node of degree ≥ 2 to eliminate intersection gaps.
  - Use vertex colors on road fills so all road classes merge into **1 draw call per tile**.

### 3.3 Strict Y-Layering (Zero Z-Fighting)
| Layer | Y (meters) | Details |
| --- | --- | --- |
| Ground / Landcover Tile | `0.00` | Single `PlaneGeometry` per tile with baked `512×512` `CanvasTexture` (water, parks, forests, zones — `ctx.fill('evenodd')` for holes, 1 draw call!) |
| Tunnel Overlay | `0.03` | Dashed translucent ribbon |
| Road Casing | `0.05` | `width + 1.4 m`, dark outline |
| Road Surface | `0.07–0.11` | Minor `0.07`, secondary `0.09`, primary/motorway `0.11` |
| Junction Caps | Match max road `Y` | 8–12 segment disk per intersection |
| Bridges (`layer > 0`) | `0.15 + layer * 0.4` | Raised ribbon + casing |
| Buildings | `0.00 → height` | Per-tile `mergeGeometries` (up to 8 draw calls across 4 `BuildingKind`s) |
| Buses | Road `Y + 0.02` | Composite 3D models interpolated at 60 FPS |

### 3.4 Buildings (`buildBuildings.ts`)
- Keep per-kind batched walls + roofs (`commercial`, `residential`, `civic`, `generic`) with outward normals and world-scale meter UVs.
- Add **`holes?: Vec2[][]`** support for OSM multipolygon courtyards (`shape.holes.push(holePath)` for roofs, reversed winding for inner courtyard walls).
- Use **deterministic hash fallback heights** by `building.id` + `BuildingKind` when OSM lacks `height` / `building:levels` (avoid uniform flat 4.5 m blocks).

---

## 4. Passenger Simulation & Strategic Challenge (`src/core/sim`)

### 4.1 Demand Grid, Heatmap & Time-of-Day
- Partition map into `120 m × 120 m` `DemandCell`s weighted by OSM building floor area (`residential` vs `work`/`commercial`) and POIs (`station`, `hospital`, `school`, `fun`, `work`).
- Classify cells into `low | medium | high` for a toggleable **Demand Heatmap** overlay when placing stops.
- **24-hour commute curve:** Morning rush (`06:30–09:30` residential → work/school/station), midday (`10:00–15:30` bidirectional leisure/commercial), evening rush (`16:30–19:30` work → residential), night (`22:00–05:30` `0.2x` baseline).
- **Demand Ramp-Up:** Newly served cells start at `utilization = 0.25` and grow toward `1.0` over ~12 sim-hours while served with good headway (`<= 8 min`) and journey time (`<= 25 min`).

### 4.2 Cached Transit Routing & Fractional Reservoirs
- Maintain a `TransitGraph` over stops (ride edges with `travelTime + headway/2` + walk-transfer edges `<= 150 m`). Rebuild via Dijkstra **only** when stops/lines/bus counts change (`< 2 ms`).
- For each reachable `(originStopId, destStopId)` pair, maintain a `DemandReservoir`:
  - Each tick: `accumulated += (ratePerHour / 3600) * dtSec`.
  - When `>= 1`, push a `WaitingPassenger` into `originStop.queue` (capped at 60) with `maxWaitSec` (patience).
  - If wait exceeds `maxWaitSec`, passenger abandons → hurts line satisfaction & cell demand growth.

### 4.3 Buses, Dwell Time & Headway
- On stop arrival:
  1. **Alight** passengers at destination (or transfer them to next leg's queue).
  2. **Board** matching passengers up to `bus.capacity`, charging fare (`fareCents`).
  3. **Dwell:** `3.0 + (alighted + boarded) * 0.45` sim-seconds.
  4. **Anti-bunching / Headway:** Track `lastDepartureByLine[lineId]` at each stop; optional simple "spacing hold" at terminus stops so buses don't clump together.

### 4.4 Fun Challenge Loops (Without Hyper-Realism)
1. **Rush-Hour Crunch:** A line that works fine at noon overflows at 08:00 — forces players to buy larger buses, add express lines, or adjust frequency.
2. **Fleet Trade-offs (3–4 bus tiers):**
   - *Minibus* (cheap, low capacity 20, fast on narrow streets)
   - *Standard Diesel* (balanced capacity 55, medium fuel cost)
   - *Articulated* (high capacity 100, high upkeep, slower acceleration)
   - *Electric* (high upfront cost, very low per-km energy cost, bonus city eco-rating)
3. **Dynamic City Events (`src/core/sim/events.ts`):**
   - *Concert / Stadium Match:* 3x demand spike at a POI for 3 sim-hours with bonus fare payout.
   - *Roadwork:* temporary speed drop (`0.4x`) on a road segment → tests line resilience.
   - *Rain / Snow:* slight bus slowdown + 1.25x transit demand (people leave cars at home).
4. **Milestones & Star Rating:** Clear goals (e.g. "Serve 500 daily riders", "Keep satisfaction > 80%", "Reach 3 districts") unlocking higher loan tiers and new bus models.

---

## 5. Economy & Finance (`src/core/economy`)

- **Integer cents (`cashCents`)** everywhere.
- **Categorized 14-day Ledger (`FinanceManager`):**
  - Income: `ticket_sales`, `event_bonus`, `subsidies`, `loan_disbursement`.
  - Expenses: `fuel`, `electricity`, `maintenance`, `driver_wages`, `infrastructure`, `bus_purchase`, `tile_expansion`, `loan_principal`, `loan_interest`.
- **Key Metrics:**
  - `operatingSurplusCents` = operating revenue − operating costs (excludes one-time purchases/loans).
  - Per-line rolling 1-day & 7-day `LinePerformance`: `revenueCents`, `costCents`, `profitCents`, `boardings`, `abandoned`, `avgOccupancyPct`, `avgHeadwayMin`.
- **Loans (`CompanyLoan`):** 3 tiers with daily auto-repayment; gated by `operatingSurplusCents` so players can leverage debt to expand but can go bankrupt if over-leveraged.
- **Progressive Tile Expansion:**
  `tileCostCents = Math.round(BASE_COST * Math.pow(1.28, tilesBought) * densityFactor)` (quiet suburbs cheaper, dense downtown expensive).

---

## 6. Recommended Build Order (Step-by-Step for AI Studio Build)

1. **Milestone 1 — Pure Core + Map Loader:** `src/core/types/map.ts`, `projection.ts`, `MapTileProvider` (MVT/PMTiles or Overpass adapter), `RoadGraph`.
2. **Milestone 2 — Crisp 3D Tile Renderer:** `buildLandcover.ts` (`CanvasTexture`), `buildRoads.ts` (ribbons + casing + junction caps + Y-layers), `buildBuildings.ts` (per-tile batching + holes), camera controls.
3. **Milestone 3 — Command Bus + Lines & Buses:** `GameCommand`, `LocalGameTransport`, stop placement on road edges, line builder, composite 3D buses driving along smoothed edges at 60 FPS.
4. **Milestone 4 — Demand, Passengers & Economy:** `DemandCell` + heatmap overlay, cached `TransitGraph`, OD `DemandReservoir`s, boarding/alighting, `FinanceManager` + `LinePerformance` + loans + tile unlocking.
5. **Milestone 5 — Challenge & Polish:** Rush-hour clock, city events, milestones/stars, minimal React 19 HUD (hotkey `H` collapsible panel), JSON save/load.
6. **Milestone 6 (Future) — Multiplayer:** Drop `src/core/` into a Node.js WebSocket server (`WsGameTransport`), connect 2+ clients with distinct `companyId`s to the same city.
