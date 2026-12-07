import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  STOP_CATCHMENT_RADIUS_M,
  debugCompareRoadPaths,
  projectPointToRoadGraph,
  type ActiveCityEvent,
  type BlueprintLineForecast,
  type BusModelId,
  type DebugPathComparison,
  type DemandCell,
  type DemandCellAnalytics,
  type GameHudSnapshot,
  type LineDetailedAnalytics,
  type LineEditDemandOverlay,
  type LiveBusPose,
  type NormalizedTileData,
  type OverlayMapMode,
  type PlannedStopDraft,
  type RoadGraph,
  type StopDesireTarget,
  type StopKind,
  type TileKey,
  type TransitLineState,
  type TransitMode,
  type UnlockableNeighborTile,
  type Vec2,
  type VisualEvent,
} from '../core';
import { createSceneMaterialLibrary, type SceneMaterialLibrary } from './materials';
import { buildTileGroup, type TileSceneHandle } from './builders/buildTileGroup';
import {
  buildDirectionalChevronGeometry,
  buildDoubleTramRailsGeometry,
  buildFlatTransitRibbonGeometry,
  buildOverheadCatenaryGeometry,
  distancePointToPolylineSq,
  resolveLegEdgeDirections,
} from './builders/buildRoads';
import {
  buildBusModel,
  createBusGeometryPool,
  type BusGeometryPool,
} from './builders/buildBusModel';
import { buildStopModel, type StopModelHandle } from './builders/buildStopModel';
import {
  buildDebugPathProbeGroup,
  buildRoadGraphDebugGroup,
  type DebugGroupHandle,
} from './builders/buildGraphDebug';
import {
  buildBlueprintPreviewGroup,
  buildLineEditDemandGroup,
  buildLineLoadOverlayGroup,
  buildOrganicOverlayHeatmap,
  type OverlayMeshHandle,
} from './builders/buildHeatmapOverlay';

export type InteractionTool =
  | 'inspect'
  | 'place_bus_stop'
  | 'place_tram_stop'
  | 'edit_line'
  | 'plan_line';

export interface RoadPlacementTarget {
  stopKind: StopKind;
  roadNodeId?: string;
  edgeId: string;
  snapX: number;
  snapY: number;
  curbX: number;
  curbY: number;
  headingRad: number;
  oppositeCurbX: number;
  oppositeCurbY: number;
  oppositeHeadingRad: number;
  isOneWay: boolean;
  isValidStopSpot: boolean;
  invalidReason?: string;
  distAlongEdge: number;
  cursorX: number;
  cursorY: number;
  streetName?: string;
}

export interface DebugProbeSummary {
  startLabel: string;
  goalLabel: string | null;
  directedMeters: number | null;
  directedTimeSec: number | null;
  undirectedMeters: number | null;
  onewayDetourMeters: number;
  usedFallback: boolean;
  edgeCount: number;
}

export interface SceneCallbacks {
  onClickRoadPlacement: (target: RoadPlacementTarget) => void;
  onClickStop: (stopId: string) => void;
  onClickBus?: (busId: string) => void;
  onClickLine?: (lineId: string) => void;
  onClickUnlockTile: (tileKey: TileKey) => void;
  onPlanAddRoadStop?: (target: RoadPlacementTarget) => void;
  onPlanAddExistingStop?: (stopId: string) => void;
  onEditLinePickExistingStop?: (stopId: string) => void;
  onEditLinePickRoadStop?: (target: RoadPlacementTarget) => void;
  onFollowCanceled?: () => void;
  onHoverInfo?: (text: string | null) => void;
  onHoverStopPlacement?: (pt: { x: number; y: number } | null) => void;
  onDebugProbeChange?: (summary: DebugProbeSummary | null) => void;
}

interface BusRenderEntry {
  id: string;
  modelId: BusModelId;
  lineColor: string;
  lineCode: string;
  group: THREE.Group;
  bodyGroup: THREE.Group;
  badgeSprite: THREE.Sprite;
  hitProxy: THREE.Mesh;
  selectionRing: THREE.Mesh;
  updateLoad: (occupancy: number, capacity: number) => void;
  dispose: () => void;
  x: number;
  y: number;
  z: number;
  angle: number;
}

interface NeighborRenderEntry {
  tileKey: TileKey;
  group: THREE.Group;
  hitMesh: THREE.Mesh;
  dispose: () => void;
}

function getZoomBand(distance: number): number {
  if (distance < 270) return 0;
  if (distance < 520) return 1;
  if (distance < 920) return 2;
  return 3;
}

/**
 * Standalone, framework-agnostic Three.js 3D City Scene Manager.
 * Features centered zoom-scaled semi-transparent multi-line ribbons, zoom-scaled vehicles,
 * one-sided roadside stops, 3 analytical map overlays, stop desire arcs, and road graph debugging.
 */
export class SceneManager {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private pmremGenerator: THREE.PMREMGenerator;
  private envRenderTarget: THREE.WebGLRenderTarget;
  private materials: SceneMaterialLibrary;
  private busPool: BusGeometryPool;
  private callbacks: SceneCallbacks;

  private tileHandles = new Map<TileKey, TileSceneHandle>();
  private tilesRoot = new THREE.Group();
  private linesRoot = new THREE.Group();
  private stopsRoot = new THREE.Group();
  private busesRoot = new THREE.Group();
  private heatmapRoot = new THREE.Group();
  private blueprintRoot = new THREE.Group();
  private lineLoadRoot = new THREE.Group();
  private floatingPopupsRoot = new THREE.Group();
  private desireLinesRoot = new THREE.Group();
  private neighborsRoot = new THREE.Group();
  private eventsRoot = new THREE.Group();
  private candidatesRoot = new THREE.Group();
  private debugGraphRoot = new THREE.Group();
  private debugProbeRoot = new THREE.Group();

  private stopModels = new Map<string, StopModelHandle>();
  private latestStops = new Map<string, GameHudSnapshot['stops'][number]>();
  private busModels = new Map<string, BusRenderEntry>();
  private voidGeo: THREE.PlaneGeometry;
  private neighborEntries = new Map<TileKey, NeighborRenderEntry>();
  private lineDisposables: Array<() => void> = [];
  private lineMeshEntries = new Map<
    string,
    {
      ribbonMat: THREE.MeshBasicMaterial;
      chevronMat: THREE.MeshBasicMaterial | null;
      ribbonMesh: THREE.Mesh;
      chevronMesh: THREE.Mesh | null;
      baseOrder: number;
    }
  >();
  private linePickEntries: Array<{
    lineId: string;
    code: string;
    name: string;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    polylines: Array<{
      pts: Vec2[];
      minX: number;
      maxX: number;
      minY: number;
      maxY: number;
    }>;
  }> = [];
  private heatmapHandle: OverlayMeshHandle | null = null;
  private blueprintHandle: OverlayMeshHandle | null = null;
  private lineLoadHandle: OverlayMeshHandle | null = null;
  private floatingPopups: Array<{
    sprite: THREE.Sprite;
    tex: THREE.CanvasTexture;
    mat: THREE.SpriteMaterial;
    baseX: number;
    baseZ: number;
    age: number;
    duration: number;
    aspect: number;
  }> = [];
  private hasActiveBlueprintStops = false;
  private hasActiveEditOverlay = false;
  private planMode: TransitMode = 'bus';
  private desireDisposables: Array<() => void> = [];
  private eventsDisposables: Array<() => void> = [];
  private candidateDisposables: Array<() => void> = [];
  private debugGraphHandle: DebugGroupHandle | null = null;
  private debugProbeHandle: DebugGroupHandle | null = null;
  private debugGraphVisible = false;
  private debugProbeStartNodeId: string | null = null;
  private lastDebugGraphEdgeCount = -1;

  private hoverGhostGroup: THREE.Group;
  private ghostBayMat: THREE.MeshBasicMaterial;
  private ghostArrowMat: THREE.MeshBasicMaterial;
  private groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2();

  // Camera rig state
  private target = new THREE.Vector3(0, 0, 0);
  private targetGoal = new THREE.Vector3(0, 0, 0);
  private yaw = -0.32;
  private yawGoal = -0.32;
  private pitch = 0.88;
  private pitchGoal = 0.88;
  private distance = 440;
  private distanceGoal = 440;
  private currentZoomBand = 1;

  private tool: InteractionTool = 'inspect';
  private selectedLineId: string | null = null;
  private hoveredLineId: string | null = null;
  private selectedStopId: string | null = null;
  private selectedBusId: string | null = null;
  private followBusId: string | null = null;
  private hoveredStopId: string | null = null;
  private lastHoverDesireKey: string | null = null;
  private overlayMode: OverlayMapMode = 'none';

  private isPointerDown = false;
  private isRotating = false;
  private lastPointerPos = { x: 0, y: 0 };
  private draggedDistance = 0;
  private keysPressed = new Set<string>();

  private currentRoadGraph: RoadGraph | null = null;
  private currentLines: Record<string, TransitLineState> = {};
  private getLiveBusPoses: () => LiveBusPose[];
  private lastLineSignature = '';
  private lastEventsSignature = '';
  private lastNeighborsSignature = '';
  private lastDesireSignature = '';
  private rafId = 0;
  private lastFrameMs = 0;
  private elapsedSec = 0;
  private disposed = false;

  constructor(
    container: HTMLElement,
    getLiveBusPoses: () => LiveBusPose[],
    callbacks: SceneCallbacks
  ) {
    this.container = container;
    this.getLiveBusPoses = getLiveBusPoses;
    this.callbacks = callbacks;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(container.clientWidth || 1280, container.clientHeight || 720);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;

    const gl = this.renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const gpuStr = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
    const isSoftware = /SwiftShader|llvmpipe|Software/i.test(gpuStr);
    this.renderer.shadowMap.enabled = !isSoftware;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0c1424);
    this.scene.fog = new THREE.FogExp2(0x0c1424, 0.00026);

    const aspect = (container.clientWidth || 1280) / Math.max(1, container.clientHeight || 720);
    this.camera = new THREE.PerspectiveCamera(44, aspect, 4, 6500);

    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.envRenderTarget = this.pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
    this.scene.environment = this.envRenderTarget.texture;
    this.scene.environmentIntensity = 0.55;

    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.materials = createSceneMaterialLibrary(maxAniso);
    this.busPool = createBusGeometryPool();

    this.voidGeo = new THREE.PlaneGeometry(14000, 14000);
    this.voidGeo.rotateX(-Math.PI / 2);
    const voidMesh = new THREE.Mesh(this.voidGeo, this.materials.baseVoid);
    voidMesh.position.y = -0.14;
    voidMesh.receiveShadow = true;
    this.scene.add(voidMesh);

    const hemi = new THREE.HemisphereLight(0xcbe3ff, 0x162238, 0.85);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff5e4, 1.55);
    sun.position.set(420, 680, 320);
    if (!isSoftware) {
      sun.castShadow = true;
      sun.shadow.mapSize.set(2048, 2048);
      sun.shadow.camera.near = 60;
      sun.shadow.camera.far = 2200;
      const d = 900;
      sun.shadow.camera.left = -d;
      sun.shadow.camera.right = d;
      sun.shadow.camera.top = d;
      sun.shadow.camera.bottom = -d;
      sun.shadow.bias = -0.0004;
    }
    this.scene.add(sun);

    const rim = new THREE.DirectionalLight(0x60a5fa, 0.45);
    rim.position.set(-480, 260, -380);
    this.scene.add(rim);

    // Directional one-sided roadside shelter ghost preview (tints sky-blue for Bus or amber for Tram)
    this.hoverGhostGroup = new THREE.Group();
    this.ghostBayMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.68,
      depthWrite: false,
    });
    const ghostBay = new THREE.Mesh(
      new THREE.BoxGeometry(15.5, 0.7, 4.6),
      this.ghostBayMat
    );
    ghostBay.position.set(0, 0.4, 0.8);
    this.hoverGhostGroup.add(ghostBay);

    const arrowShape = new THREE.Shape();
    arrowShape.moveTo(5.2, 0);
    arrowShape.lineTo(1.5, 2.0);
    arrowShape.lineTo(1.5, 0.7);
    arrowShape.lineTo(-3.2, 0.7);
    arrowShape.lineTo(-3.2, -0.7);
    arrowShape.lineTo(1.5, -0.7);
    arrowShape.lineTo(1.5, -2.0);
    arrowShape.closePath();
    const ghostArrowGeo = new THREE.ShapeGeometry(arrowShape);
    ghostArrowGeo.rotateX(-Math.PI / 2);
    this.ghostArrowMat = new THREE.MeshBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.94,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ghostArrow = new THREE.Mesh(ghostArrowGeo, this.ghostArrowMat);
    ghostArrow.position.set(0, 0.88, -2.8);
    ghostArrow.renderOrder = 20;
    this.hoverGhostGroup.add(ghostArrow);
    this.hoverGhostGroup.visible = false;
    this.scene.add(this.hoverGhostGroup);

    this.heatmapRoot.visible = false;
    this.candidatesRoot.visible = false;
    this.debugGraphRoot.visible = false;
    this.debugProbeRoot.visible = false;

    this.scene.add(
      this.tilesRoot,
      this.neighborsRoot,
      this.heatmapRoot,
      this.blueprintRoot,
      this.candidatesRoot,
      this.linesRoot,
      this.lineLoadRoot,
      this.eventsRoot,
      this.desireLinesRoot,
      this.stopsRoot,
      this.busesRoot,
      this.floatingPopupsRoot,
      this.debugGraphRoot,
      this.debugProbeRoot
    );

    this.bindEvents();
    this.lastFrameMs = performance.now();
    this.loop();
  }

  mountTile(tile: NormalizedTileData): void {
    if (this.tileHandles.has(tile.tileKey)) return;
    const handle = buildTileGroup(
      tile,
      this.materials,
      this.renderer.capabilities.getMaxAnisotropy()
    );
    this.tileHandles.set(tile.tileKey, handle);
    this.tilesRoot.add(handle.group);
    handle.updateLOD(this.distance, this.target.x, this.target.z);
  }

  syncWorld(
    roadGraph: RoadGraph,
    _demandCells: DemandCell[],
    lines: Record<string, TransitLineState>,
    snapshot: GameHudSnapshot,
    overlayAnalytics?: DemandCellAnalytics[]
  ): void {
    this.currentRoadGraph = roadGraph;
    this.currentLines = lines;
    this.rebuildStopCandidates(roadGraph);
    if (this.overlayMode !== 'none' && overlayAnalytics) {
      this.rebuildOverlayMap(overlayAnalytics, this.overlayMode);
    }
    this.rebuildDebugGraphIfNeeded(roadGraph);
    this.syncStops(snapshot);
    this.syncTransitLines(lines);
    this.syncNeighbors(snapshot.unlockableNeighbors);
    this.syncActiveEvents(snapshot.activeEvents);
  }

  setOverlayMode(mode: OverlayMapMode, analytics?: DemandCellAnalytics[]): void {
    this.overlayMode = mode;
    this.heatmapRoot.visible =
      mode !== 'none' && !this.hasActiveBlueprintStops && !this.hasActiveEditOverlay;
    if (mode !== 'none' && analytics) {
      this.rebuildOverlayMap(analytics, mode);
    }
  }

  setBlueprintPreview(
    plannedStops: PlannedStopDraft[],
    forecast: BlueprintLineForecast | null,
    mode: TransitMode
  ): void {
    this.planMode = mode;
    if (this.blueprintHandle) {
      this.blueprintRoot.remove(this.blueprintHandle.group);
      this.blueprintHandle.dispose();
      this.blueprintHandle = null;
    }
    this.hasActiveBlueprintStops = plannedStops.length > 0;
    this.heatmapRoot.visible =
      this.overlayMode !== 'none' && !this.hasActiveBlueprintStops && !this.hasActiveEditOverlay;

    if (plannedStops.length > 0) {
      this.blueprintHandle = buildBlueprintPreviewGroup(
        plannedStops,
        forecast,
        mode,
        this.currentRoadGraph,
        this.renderer.capabilities.getMaxAnisotropy()
      );
      this.blueprintRoot.add(this.blueprintHandle.group);
    }
    this.updateGhostStyle();
  }

  /**
   * Renders the transfer-aware destination demand overlay while inserting a station into an existing line.
   */
  setLineEditDemandOverlay(
    overlay: LineEditDemandOverlay | null,
    mode?: TransitMode
  ): void {
    if (mode) this.planMode = mode;
    if (this.blueprintHandle) {
      this.blueprintRoot.remove(this.blueprintHandle.group);
      this.blueprintHandle.dispose();
      this.blueprintHandle = null;
    }
    this.hasActiveEditOverlay = Boolean(overlay);
    this.heatmapRoot.visible =
      this.overlayMode !== 'none' && !this.hasActiveBlueprintStops && !this.hasActiveEditOverlay;

    if (overlay) {
      this.blueprintHandle = buildLineEditDemandGroup(
        overlay,
        this.currentRoadGraph,
        this.renderer.capabilities.getMaxAnisotropy()
      );
      this.blueprintRoot.add(this.blueprintHandle.group);
    }
    this.updateGhostStyle();
  }

  /**
   * Shows or clears the 3D per-segment Line Load Map ("XX пас/ч") for a selected transit line.
   */
  setLineLoadOverlay(analytics: LineDetailedAnalytics | null): void {
    if (this.lineLoadHandle) {
      this.lineLoadRoot.remove(this.lineLoadHandle.group);
      this.lineLoadHandle.dispose();
      this.lineLoadHandle = null;
    }
    if (analytics) {
      this.lineLoadHandle = buildLineLoadOverlayGroup(analytics);
      this.lineLoadRoot.add(this.lineLoadHandle.group);
      this.linesRoot.visible = false;
    } else {
      this.linesRoot.visible = !this.debugGraphVisible;
    }
  }

  /**
   * Spawns crisp rising 3D floating popups at stops showing alighting (-X), boarding (+Y),
   * and ticket revenue (+€Z.ZZ) whenever a vehicle arrives and exchanges passengers.
   */
  pushVisualEvents(events: VisualEvent[]): void {
    for (const ev of events) {
      if (ev.kind !== 'boarding' || ev.x === undefined || ev.y === undefined) continue;
      const alighted = ev.alighted ?? 0;
      const boarded = ev.boarded ?? 0;
      const revCents = ev.revenueCents ?? 0;
      if (alighted === 0 && boarded === 0 && revCents === 0) continue;

      const tokens: Array<{ label: string; color: string }> = [];
      if (alighted > 0) tokens.push({ label: `↓${alighted}`, color: '#fbbf24' });
      if (boarded > 0) tokens.push({ label: `↑${boarded}`, color: '#38bdf8' });
      if (revCents > 0) {
        tokens.push({ label: `+€${(revCents / 100).toFixed(2)}`, color: '#34d399' });
      }
      if (tokens.length === 0) continue;

      const canvas = document.createElement('canvas');
      canvas.width = 360;
      canvas.height = 74;
      const ctx = canvas.getContext('2d')!;
      ctx.font = '800 30px "JetBrains Mono", monospace';
      const gap = 20;
      const widths = tokens.map((t) => ctx.measureText(t.label).width);
      const totalTextW =
        widths.reduce((a, b) => a + b, 0) + Math.max(0, tokens.length - 1) * gap;
      const boxW = Math.min(352, Math.max(120, totalTextW + 38));
      const boxX = (360 - boxW) * 0.5;

      ctx.fillStyle = 'rgba(11, 18, 33, 0.94)';
      ctx.strokeStyle = ev.color || '#38bdf8';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.roundRect(boxX, 8, boxW, 58, 14);
      ctx.fill();
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      let cursorX = (360 - totalTextW) * 0.5;
      for (let i = 0; i < tokens.length; i++) {
        ctx.fillStyle = tokens[i].color;
        ctx.fillText(tokens[i].label, cursorX, 38);
        cursorX += widths[i] + gap;
      }

      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      const mat = new THREE.SpriteMaterial({
        map: tex,
        transparent: true,
        opacity: 1,
        depthTest: false,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      // Slight lateral jitter if another popup is already rising right above this stop
      const sameSpotCount = this.floatingPopups.filter(
        (p) => Math.hypot(p.baseX - ev.x!, p.baseZ - ev.y!) < 14 && p.age < 1.1
      ).length;
      const jitterX = (sameSpotCount % 3 - 1) * 7;
      sprite.position.set(ev.x + jitterX, 15 + sameSpotCount * 4, ev.y);
      sprite.renderOrder = 32;
      this.floatingPopupsRoot.add(sprite);

      this.floatingPopups.push({
        sprite,
        tex,
        mat,
        baseX: ev.x + jitterX,
        baseZ: ev.y,
        age: 0,
        duration: 2.6,
        aspect: 360 / 74,
      });

      // Keep popup pool bounded
      while (this.floatingPopups.length > 26) {
        const oldest = this.floatingPopups.shift();
        if (oldest) {
          this.floatingPopupsRoot.remove(oldest.sprite);
          oldest.tex.dispose();
          oldest.mat.dispose();
        }
      }
    }
  }

  private updateFloatingPopups(dt: number): void {
    if (this.floatingPopups.length === 0) return;
    const zoomFactor = THREE.MathUtils.clamp(this.distance / 280, 0.9, 3.1);
    for (let i = this.floatingPopups.length - 1; i >= 0; i--) {
      const p = this.floatingPopups[i];
      p.age += dt;
      if (p.age >= p.duration) {
        this.floatingPopupsRoot.remove(p.sprite);
        p.tex.dispose();
        p.mat.dispose();
        this.floatingPopups.splice(i, 1);
        continue;
      }
      const t = p.age / p.duration;
      const easeOut = 1 - Math.pow(1 - t, 2.4);
      const y = 14 + easeOut * (18 + zoomFactor * 8);
      p.sprite.position.set(p.baseX, y, p.baseZ);
      const h = 8.4 * zoomFactor;
      p.sprite.scale.set(h * p.aspect, h, 1);
      p.mat.opacity = t > 0.62 ? Math.max(0, 1 - (t - 0.62) / 0.38) : 1;
    }
  }

  setSelectedBus(busId: string | null, follow = false): void {
    this.selectedBusId = busId;
    this.followBusId = busId && follow ? busId : null;
    if (this.followBusId) {
      const entry = this.busModels.get(this.followBusId);
      if (entry) {
        this.targetGoal.set(entry.x, 0, entry.z);
        if (this.distanceGoal > 360) {
          this.distanceGoal = 240;
        }
      }
    }
  }

  setFollowBus(follow: boolean): void {
    this.followBusId = follow && this.selectedBusId ? this.selectedBusId : null;
  }

  setSelectedLineId(lineId: string | null): void {
    if (this.selectedLineId === lineId) return;
    this.selectedLineId = lineId;
    this.updateLineHighlightMaterials();
  }

  private updateLineHighlightMaterials(): void {
    const focusId = this.hoveredLineId ?? this.selectedLineId;
    for (const [lid, entry] of this.lineMeshEntries.entries()) {
      const isHovered = this.hoveredLineId === lid;
      const isSelected = this.selectedLineId === lid;
      const isFocused = isHovered || isSelected;

      entry.ribbonMat.opacity = isHovered
        ? 0.84
        : isSelected
          ? 0.74
          : focusId
            ? 0.5
            : 0.62;
      entry.ribbonMesh.renderOrder = isFocused ? 11 : entry.baseOrder;

      if (entry.chevronMat && entry.chevronMesh) {
        entry.chevronMat.opacity = isHovered
          ? 1.0
          : isSelected
            ? 0.94
            : focusId
              ? 0.68
              : 0.84;
        entry.chevronMesh.renderOrder = isFocused ? 14 : 12;
      }
    }
  }

  /**
   * Renders 3D stop catchment ring + parabolic desire arcs + glowing destination beacons
   * showing where passengers near `origin` want to travel (amber = unserved, green = already served).
   */
  setDesirePreview(
    origin: { x: number; y: number } | null,
    targets: StopDesireTarget[]
  ): void {
    const sig = origin
      ? `${Math.round(origin.x)}_${Math.round(origin.y)}:${targets
          .map((t) => `${t.cellId}:${t.served ? 1 : 0}`)
          .join(',')}`
      : 'none';
    if (sig === this.lastDesireSignature) return;
    this.lastDesireSignature = sig;

    for (const d of this.desireDisposables) d();
    this.desireDisposables = [];
    this.desireLinesRoot.clear();

    if (!origin) return;

    // 1. 280m walking catchment circle around the stop
    const catchRingGeo = new THREE.RingGeometry(
      STOP_CATCHMENT_RADIUS_M - 4.5,
      STOP_CATCHMENT_RADIUS_M,
      56
    );
    catchRingGeo.rotateX(-Math.PI / 2);
    const catchRingMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.55,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const catchRing = new THREE.Mesh(catchRingGeo, catchRingMat);
    catchRing.position.set(origin.x, 0.72, origin.y);
    catchRing.renderOrder = 18;
    this.desireLinesRoot.add(catchRing);
    this.desireDisposables.push(() => {
      catchRingGeo.dispose();
      catchRingMat.dispose();
    });

    const catchFillGeo = new THREE.CircleGeometry(STOP_CATCHMENT_RADIUS_M - 4.5, 48);
    catchFillGeo.rotateX(-Math.PI / 2);
    const catchFillMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.08,
      depthWrite: false,
    });
    const catchFill = new THREE.Mesh(catchFillGeo, catchFillMat);
    catchFill.position.set(origin.x, 0.68, origin.y);
    catchFill.renderOrder = 17;
    this.desireLinesRoot.add(catchFill);
    this.desireDisposables.push(() => {
      catchFillGeo.dispose();
      catchFillMat.dispose();
    });

    // 2. Elevated parabolic desire arcs & glowing target beacons
    for (const t of targets) {
      const dist = Math.hypot(t.x - origin.x, t.y - origin.y);
      const midX = (origin.x + t.x) * 0.5;
      const midZ = (origin.y + t.y) * 0.5;
      const apexY = Math.min(115, 22 + dist * 0.14);

      const curve = new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(origin.x, 4.5, origin.y),
        new THREE.Vector3(midX, apexY, midZ),
        new THREE.Vector3(t.x, 3.5, t.y)
      );

      const radius = 0.65 + t.intensity * 1.35;
      const tubeGeo = new THREE.TubeGeometry(curve, 22, radius, 6, false);
      const colorHex = t.served ? 0x34d399 : t.intensity > 0.65 ? 0xf43f5e : 0xf59e0b;
      const tubeMat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: t.served ? 0.42 : 0.78,
        depthWrite: false,
      });
      const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
      tubeMesh.renderOrder = 23;
      this.desireLinesRoot.add(tubeMesh);

      const discGeo = new THREE.RingGeometry(4.5, 7.5 + t.intensity * 5.5, 20);
      discGeo.rotateX(-Math.PI / 2);
      const discMat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: t.served ? 0.5 : 0.88,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const disc = new THREE.Mesh(discGeo, discMat);
      disc.position.set(t.x, 1.4, t.y);
      disc.renderOrder = 23;
      this.desireLinesRoot.add(disc);

      this.desireDisposables.push(() => {
        tubeGeo.dispose();
        tubeMat.dispose();
        discGeo.dispose();
        discMat.dispose();
      });

      // Destination POI/zone label for strongest unmet desires
      if (t.label && !t.served && t.intensity >= 0.45) {
        const canvas = document.createElement('canvas');
        canvas.width = 280;
        canvas.height = 48;
        const ctx = canvas.getContext('2d')!;
        const txt = t.label.length > 20 ? `${t.label.slice(0, 19)}…` : t.label;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
        ctx.strokeStyle = t.intensity > 0.65 ? '#f43f5e' : '#f59e0b';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.roundRect(4, 4, 272, 40, 10);
        ctx.fill();
        ctx.stroke();
        ctx.font = '700 20px "Inter", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#F8FAFC';
        ctx.fillText(`→ ${txt}`, 140, 25);

        const tex = new THREE.CanvasTexture(canvas);
        tex.colorSpace = THREE.SRGBColorSpace;
        const spMat = new THREE.SpriteMaterial({
          map: tex,
          transparent: true,
          depthTest: false,
          depthWrite: false,
        });
        const sp = new THREE.Sprite(spMat);
        sp.position.set(t.x, 22, t.y);
        sp.scale.set(34, 5.8, 1);
        sp.renderOrder = 25;
        this.desireLinesRoot.add(sp);
        this.desireDisposables.push(() => {
          tex.dispose();
          spMat.dispose();
        });
      }
    }
  }

  setDebugGraphVisible(visible: boolean): void {
    this.debugGraphVisible = visible;
    this.debugGraphRoot.visible = visible;
    this.debugProbeRoot.visible = visible;
    // Hide regular transit ribbons while inspecting the raw road graph so paths never clash visually
    this.linesRoot.visible = !visible && !this.lineLoadHandle;
    if (visible && this.currentRoadGraph) {
      this.rebuildDebugGraphIfNeeded(this.currentRoadGraph);
    } else if (!visible) {
      this.clearDebugProbe();
    }
  }

  clearDebugProbe(): void {
    this.debugProbeStartNodeId = null;
    if (this.debugProbeHandle) {
      this.debugProbeRoot.remove(this.debugProbeHandle.group);
      this.debugProbeHandle.dispose();
      this.debugProbeHandle = null;
    }
    this.callbacks.onDebugProbeChange?.(null);
  }

  private rebuildDebugGraphIfNeeded(roadGraph: RoadGraph): void {
    const edgeCount = Object.keys(roadGraph.edges).length;
    if (!this.debugGraphVisible || edgeCount === this.lastDebugGraphEdgeCount) return;
    this.lastDebugGraphEdgeCount = edgeCount;
    if (this.debugGraphHandle) {
      this.debugGraphRoot.remove(this.debugGraphHandle.group);
      this.debugGraphHandle.dispose();
    }
    this.debugGraphHandle = buildRoadGraphDebugGroup(roadGraph);
    this.debugGraphRoot.add(this.debugGraphHandle.group);
  }

  private renderDebugProbe(startNodeId: string | null, cmp: DebugPathComparison | null): void {
    if (this.debugProbeHandle) {
      this.debugProbeRoot.remove(this.debugProbeHandle.group);
      this.debugProbeHandle.dispose();
      this.debugProbeHandle = null;
    }
    if (!this.currentRoadGraph || !startNodeId) return;
    this.debugProbeHandle = buildDebugPathProbeGroup(this.currentRoadGraph, startNodeId, cmp);
    this.debugProbeRoot.add(this.debugProbeHandle.group);
  }

  private describeRoadNode(nodeId: string): string {
    const g = this.currentRoadGraph;
    if (!g) return nodeId;
    const node = g.nodes[nodeId];
    if (!node) return nodeId;
    const adj = g.adjacency[nodeId] ?? [];
    const oneWays = adj.filter((eid) => g.edges[eid]?.oneWay !== 'both').length;
    const hasTram = adj.some((eid) => g.edges[eid]?.tramTrack || g.edges[eid]?.roadClass === 'tram');
    const classes = Array.from(
      new Set(adj.map((eid) => g.edges[eid]?.roadClass).filter(Boolean))
    ).join('/');
    const name = node.streetName || 'Безымянная улица';
    const dirLabel =
      oneWays === adj.length && adj.length > 0
        ? 'Односторонняя →'
        : oneWays > 0
          ? `Смешанная (${oneWays}/${adj.length} одностор.)`
          : 'Двусторонняя ↔';
    return `${name} · ${classes || 'road'}${hasTram ? ' · рельсы' : ''} · ${dirLabel} · deg=${adj.length}`;
  }

  private updateGhostStyle(): void {
    const isTram =
      this.tool === 'place_tram_stop' ||
      ((this.tool === 'plan_line' || this.tool === 'edit_line') && this.planMode === 'tram');
    const isTrolley =
      (this.tool === 'plan_line' || this.tool === 'edit_line') && this.planMode === 'trolleybus';
    this.ghostBayMat.color.setHex(isTram ? 0xf59e0b : isTrolley ? 0x10b981 : 0x38bdf8);
    this.ghostArrowMat.color.setHex(isTram ? 0xfde68a : isTrolley ? 0x6ee7b7 : 0x7dd3fc);
    this.hoverGhostGroup.scale.set(isTram ? 1.25 : 1.0, 1, 1);
  }

  setTool(tool: InteractionTool): void {
    this.tool = tool;
    const isPlacing =
      tool === 'place_bus_stop' ||
      tool === 'place_tram_stop' ||
      tool === 'plan_line' ||
      tool === 'edit_line';
    this.candidatesRoot.visible = false;
    if (isPlacing) {
      this.updateGhostStyle();
    } else {
      this.hoverGhostGroup.visible = false;
      this.lastHoverDesireKey = null;
      this.callbacks.onHoverStopPlacement?.(null);
    }
  }

  setSelectedStopId(stopId: string | null): void {
    this.selectedStopId = stopId;
  }

  zoomBy(factor: number): void {
    this.distanceGoal = THREE.MathUtils.clamp(this.distanceGoal * factor, 110, 1700);
  }

  focusPoint(x: number, y: number, dist?: number): void {
    this.targetGoal.set(x, 0, y);
    if (dist !== undefined) {
      this.distanceGoal = THREE.MathUtils.clamp(dist, 120, 1600);
    }
  }

  resetCamera(): void {
    this.targetGoal.set(0, 0, 0);
    this.yawGoal = -0.32;
    this.pitchGoal = 0.88;
    this.distanceGoal = 440;
  }

  private lastCandidateCount = -1;
  private rebuildStopCandidates(roadGraph: RoadGraph): void {
    if (roadGraph.stopCandidateIds.length === this.lastCandidateCount) return;
    this.lastCandidateCount = roadGraph.stopCandidateIds.length;

    for (const d of this.candidateDisposables) d();
    this.candidateDisposables = [];
    this.candidatesRoot.clear();

    const ids = roadGraph.stopCandidateIds;
    if (ids.length === 0) return;

    const ringGeo = new THREE.RingGeometry(3.8, 5.2, 14);
    ringGeo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.36,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    const inst = new THREE.InstancedMesh(ringGeo, mat, ids.length);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < ids.length; i++) {
      const n = roadGraph.nodes[ids[i]];
      if (!n) continue;
      dummy.position.set(n.x, 0.35, n.y);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    this.candidatesRoot.add(inst);
    this.candidateDisposables.push(() => {
      ringGeo.dispose();
      mat.dispose();
    });
  }

  private lastOverlaySignature = '';
  private rebuildOverlayMap(analytics: DemandCellAnalytics[], mode: OverlayMapMode): void {
    let hash = 2166136261 >>> 0;
    for (let i = 0; i < analytics.length; i++) {
      const a = analytics[i];
      const covCode = a.coverageStatus === 'served' ? 2 : a.coverageStatus === 'unserved_stop' ? 1 : 0;
      const v1 = Math.round(a.potentialScore * 10);
      const v2 = Math.round(a.accessibilityPct * 2);
      const v3 = Math.round(a.totalWeight * 10);
      hash ^= (v1 & 0xffff) ^ ((covCode & 0x3) << 16) ^ ((v2 & 0x3ff) << 18);
      hash = Math.imul(hash, 16777619) >>> 0;
      hash ^= v3 & 0xffff;
      hash = Math.imul(hash, 16777619) >>> 0;
    }
    const sig = `${mode}:${analytics.length}:${hash.toString(16)}`;
    if (sig === this.lastOverlaySignature) return;
    this.lastOverlaySignature = sig;

    if (this.heatmapHandle) {
      this.heatmapRoot.remove(this.heatmapHandle.group);
      this.heatmapHandle.dispose();
      this.heatmapHandle = null;
    }
    if (analytics.length === 0 || mode === 'none') return;

    this.heatmapHandle = buildOrganicOverlayHeatmap(
      analytics,
      mode,
      this.currentRoadGraph,
      this.renderer.capabilities.getMaxAnisotropy()
    );
    this.heatmapRoot.add(this.heatmapHandle.group);
    this.heatmapRoot.visible = !this.hasActiveBlueprintStops && !this.hasActiveEditOverlay;
  }

  private syncStops(snapshot: GameHudSnapshot): void {
    const activeIds = new Set(snapshot.stops.map((s) => s.id));

    for (const [id, handle] of this.stopModels.entries()) {
      if (!activeIds.has(id)) {
        this.stopsRoot.remove(handle.group);
        this.stopsRoot.remove(handle.hitProxy);
        handle.dispose();
        this.stopModels.delete(id);
        this.latestStops.delete(id);
      }
    }

    for (const stop of snapshot.stops) {
      this.latestStops.set(stop.id, stop);
      let handle = this.stopModels.get(stop.id);
      if (!handle) {
        handle = buildStopModel(stop, this.materials);
        this.stopModels.set(stop.id, handle);
        this.stopsRoot.add(handle.group);
        this.stopsRoot.add(handle.hitProxy);
      }
      handle.updateState(
        stop,
        this.hoveredStopId === stop.id,
        this.selectedStopId === stop.id,
        this.elapsedSec
      );
    }
  }

  private updateStops60Fps(): void {
    for (const [id, handle] of this.stopModels.entries()) {
      const stop = this.latestStops.get(id);
      if (!stop) continue;
      handle.updateState(
        stop,
        this.hoveredStopId === id,
        this.selectedStopId === id,
        this.elapsedSec
      );
    }
  }

  /**
   * Renders directional, zoom-scaled transit ribbons with crisp V-chevrons:
   * - Single direction on an edge sits centered (or neatly fanned if multiple lines share that direction)
   * - Bidirectional usage (even by the SAME line or loop!) automatically splits into right-hand
   *   and opposite-side directional lanes separated by a dark center median
   * - Crisp upward-facing V-chevrons (`> > >`) along every lane make travel direction obvious at intersections
   * - Tram lines draw metallic steel rails; trolleybus lines add an overhead catenary wire hint
   * - Builds per-line AABB + polyline hit data for instant click-to-open-in-Lines-menu selection
   */
  private syncTransitLines(lines: Record<string, TransitLineState>, forceRebuild = false): void {
    const list = Object.values(lines);
    const band = this.currentZoomBand;
    const sig =
      `${band}|` +
      list
        .map(
          (l) =>
            `${l.id}:${l.mode}:${l.color}:${l.isLoop}:${l.stopIds.join(',')}:${Math.round(l.totalLengthMeters)}`
        )
        .join('|');
    if (!forceRebuild && sig === this.lastLineSignature) return;
    this.lastLineSignature = sig;

    for (const d of this.lineDisposables) d();
    this.lineDisposables = [];
    this.lineMeshEntries.clear();
    this.linePickEntries = [];
    this.linesRoot.clear();

    if (!this.currentRoadGraph || list.length === 0) return;

    // 1. Collect directed line occupancy per road edge: forward vs reverse along edge.points
    const edgeDirSlots = new Map<string, { forward: string[]; reverse: string[] }>();
    const tramEdgeIds = new Set<string>();
    const trolleyEdgeIds = new Set<string>();

    const registerDirectedEdge = (edgeId: string, forward: boolean, line: TransitLineState) => {
      let bucket = edgeDirSlots.get(edgeId);
      if (!bucket) {
        bucket = { forward: [], reverse: [] };
        edgeDirSlots.set(edgeId, bucket);
      }
      const arr = forward ? bucket.forward : bucket.reverse;
      if (!arr.includes(line.id)) {
        arr.push(line.id);
      }
      if (line.mode === 'tram') tramEdgeIds.add(edgeId);
      if (line.mode === 'trolleybus') trolleyEdgeIds.add(edgeId);
    };

    for (const line of list) {
      const allLegs = line.isLoop ? line.legs : [...line.legs, ...line.returnLegs];

      // Build fast 2D pick bounds + polylines for clicking this line on the map
      let lineMinX = Infinity;
      let lineMaxX = -Infinity;
      let lineMinY = Infinity;
      let lineMaxY = -Infinity;
      const pickPolylines: Array<{
        pts: Vec2[];
        minX: number;
        maxX: number;
        minY: number;
        maxY: number;
      }> = [];

      for (const leg of allLegs) {
        const steps = resolveLegEdgeDirections(leg, this.currentRoadGraph);
        for (const step of steps) {
          registerDirectedEdge(step.edgeId, step.forward, line);
        }

        if (leg.polyline.length >= 2) {
          let pMinX = Infinity;
          let pMaxX = -Infinity;
          let pMinY = Infinity;
          let pMaxY = -Infinity;
          for (const pt of leg.polyline) {
            if (pt.x < pMinX) pMinX = pt.x;
            if (pt.x > pMaxX) pMaxX = pt.x;
            if (pt.y < pMinY) pMinY = pt.y;
            if (pt.y > pMaxY) pMaxY = pt.y;
          }
          if (pMinX < lineMinX) lineMinX = pMinX;
          if (pMaxX > lineMaxX) lineMaxX = pMaxX;
          if (pMinY < lineMinY) lineMinY = pMinY;
          if (pMaxY > lineMaxY) lineMaxY = pMaxY;
          pickPolylines.push({
            pts: leg.polyline,
            minX: pMinX,
            maxX: pMaxX,
            minY: pMinY,
            maxY: pMaxY,
          });
        }
      }

      if (pickPolylines.length > 0) {
        this.linePickEntries.push({
          lineId: line.id,
          code: line.code,
          name: line.name,
          minX: lineMinX,
          maxX: lineMaxX,
          minY: lineMinY,
          maxY: lineMaxY,
          polylines: pickPolylines,
        });
      }
    }

    // Zoom-responsive width, gap & chevron spacing
    const widthByBand = [2.35, 2.95, 3.95, 5.3][band] ?? 2.95;
    const gapByBand = [0.65, 0.9, 1.35, 1.95][band] ?? 0.9;
    const chevronSpacing = [18, 24, 34, 48][band] ?? 24;

    const lineGeos = new Map<string, THREE.BufferGeometry[]>();
    const lineChevronGeos = new Map<string, THREE.BufferGeometry[]>();
    const separatorGeos: THREE.BufferGeometry[] = [];
    const builtTramRailGeos: THREE.BufferGeometry[] = [];
    const builtTramSleeperGeos: THREE.BufferGeometry[] = [];
    const trolleyWireGeos: THREE.BufferGeometry[] = [];
    const tramWireGeos: THREE.BufferGeometry[] = [];
    const catenaryPoleGeos: THREE.BufferGeometry[] = [];
    const catenaryArmGeos: THREE.BufferGeometry[] = [];

    const pushLineGeo = (
      lid: string,
      pts: Vec2[],
      ribbonW: number,
      y: number,
      offset: number
    ) => {
      const geo = buildFlatTransitRibbonGeometry(pts, ribbonW, y, offset);
      if (geo) {
        const arr = lineGeos.get(lid) ?? [];
        arr.push(geo);
        lineGeos.set(lid, arr);
      }
      const chevHalfW = Math.max(0.62, ribbonW * 0.35);
      const chevLen = Math.max(1.9, ribbonW * 0.9);
      const chev = buildDirectionalChevronGeometry(
        pts,
        y + 0.032,
        offset,
        chevronSpacing,
        chevHalfW,
        chevLen
      );
      if (chev) {
        const arr = lineChevronGeos.get(lid) ?? [];
        arr.push(chev);
        lineChevronGeos.set(lid, arr);
      }
    };

    for (const [edgeId, bucket] of edgeDirSlots.entries()) {
      const edge = this.currentRoadGraph.edges[edgeId];
      if (!edge || edge.points.length < 2) continue;

      const fwdCount = bucket.forward.length;
      const revCount = bucket.reverse.length;
      const totalSlots = fwdCount + revCount;
      if (totalSlots === 0) continue;

      const isBidir = fwdCount > 0 && revCount > 0;
      const ribbonW =
        totalSlots === 1
          ? widthByBand
          : totalSlots === 2
            ? widthByBand * 0.84
            : totalSlots <= 4
              ? widthByBand * 0.72
              : widthByBand * 0.62;
      const pitch = ribbonW + gapByBand;
      const baseY = edge.layer > 0 ? 0.25 + edge.layer * 0.4 : 0.28;

      if (isBidir) {
        // Right-hand driving lanes: forward on +offset of edge.points, reverse on +offset of reversed(edge.points)
        const medianGap = Math.max(1.05, gapByBand * 1.2);
        const fwdMax = medianGap * 0.5 + fwdCount * ribbonW + Math.max(0, fwdCount - 1) * gapByBand;
        const revMax = medianGap * 0.5 + revCount * ribbonW + Math.max(0, revCount - 1) * gapByBand;
        const backingW = fwdMax + revMax + 1.0;
        const backingCenter = (fwdMax - revMax) * 0.5;
        const backing = buildFlatTransitRibbonGeometry(
          edge.points,
          backingW,
          baseY - 0.03,
          backingCenter
        );
        if (backing) separatorGeos.push(backing);

        for (let s = 0; s < fwdCount; s++) {
          const offset = medianGap * 0.5 + ribbonW * 0.5 + s * pitch;
          pushLineGeo(bucket.forward[s], edge.points, ribbonW, baseY + s * 0.012, offset);
        }

        const revPoints = [...edge.points].reverse();
        for (let s = 0; s < revCount; s++) {
          const offset = medianGap * 0.5 + ribbonW * 0.5 + s * pitch;
          pushLineGeo(
            bucket.reverse[s],
            revPoints,
            ribbonW,
            baseY + 0.018 + s * 0.012,
            offset
          );
        }
      } else {
        const activeIds = fwdCount > 0 ? bucket.forward : bucket.reverse;
        const orientedPts = fwdCount > 0 ? edge.points : [...edge.points].reverse();
        const count = activeIds.length;

        if (count > 1) {
          const totalBundleW = (count - 1) * pitch + ribbonW + 1.0;
          const backing = buildFlatTransitRibbonGeometry(
            orientedPts,
            totalBundleW,
            baseY - 0.03,
            0
          );
          if (backing) separatorGeos.push(backing);
        }

        for (let slot = 0; slot < count; slot++) {
          const offset = count === 1 ? 0 : (slot - (count - 1) * 0.5) * pitch;
          pushLineGeo(activeIds[slot], orientedPts, ribbonW, baseY + slot * 0.012, offset);
        }
      }

      // Always render crisp 3D metallic steel double rails + sleepers + overhead tram catenary on ALL Tram line edges!
      if (tramEdgeIds.has(edgeId)) {
        const { railsGeo, sleepersGeo } = buildDoubleTramRailsGeometry(edge.points, baseY + 0.11);
        if (railsGeo) builtTramRailGeos.push(railsGeo);
        if (sleepersGeo) builtTramSleeperGeos.push(sleepersGeo);

        const tramCat = buildOverheadCatenaryGeometry(edge.points, baseY, 'tram', {
          roadWidth: edge.widthMeters,
          bidirectional: false,
          poleSpacing: 40,
        });
        if (tramCat.polesGeo) catenaryPoleGeos.push(tramCat.polesGeo);
        if (tramCat.armsGeo) catenaryArmGeos.push(tramCat.armsGeo);
        if (tramCat.wiresGeo) tramWireGeos.push(tramCat.wiresGeo);
      }

      // Full 3D overhead electric catenary network (masts, brackets/spans, twin + / - wires) along Trolleybus corridors!
      if (trolleyEdgeIds.has(edgeId)) {
        const trolleyCat = buildOverheadCatenaryGeometry(edge.points, baseY, 'trolleybus', {
          roadWidth: edge.widthMeters,
          bidirectional: isBidir && edge.oneWay === 'both',
          poleSpacing: 36,
        });
        if (trolleyCat.polesGeo) catenaryPoleGeos.push(trolleyCat.polesGeo);
        if (trolleyCat.armsGeo) catenaryArmGeos.push(trolleyCat.armsGeo);
        if (trolleyCat.wiresGeo) trolleyWireGeos.push(trolleyCat.wiresGeo);
      }
    }

    // Dark translucent contrast backing under bidirectional / multi-line bundles
    if (separatorGeos.length > 0) {
      const merged = mergeGeometries(separatorGeos, false);
      for (const g of separatorGeos) g.dispose();
      if (merged) {
        const mat = new THREE.MeshBasicMaterial({
          color: 0x090f1d,
          transparent: true,
          opacity: 0.48,
          depthWrite: false,
        });
        const mesh = new THREE.Mesh(merged, mat);
        mesh.renderOrder = 6;
        this.linesRoot.add(mesh);
        this.lineDisposables.push(() => {
          merged.dispose();
          mat.dispose();
        });
      }
    }

    // Semi-transparent merged mesh + crisp directional V-chevrons per transit line
    list.forEach((line, idx) => {
      const parts = lineGeos.get(line.id);
      if (!parts || parts.length === 0) return;
      const merged = mergeGeometries(parts, false);
      for (const g of parts) g.dispose();
      if (!merged) return;

      const baseOrder = 8 + (idx % 3);
      const ribbonMat = new THREE.MeshBasicMaterial({
        color: line.isBroken ? new THREE.Color('#f43f5e') : new THREE.Color(line.color),
        transparent: true,
        opacity: line.isBroken ? 0.36 : 0.62,
        depthWrite: false,
      });
      const ribbonMesh = new THREE.Mesh(merged, ribbonMat);
      ribbonMesh.renderOrder = baseOrder;
      this.linesRoot.add(ribbonMesh);
      this.lineDisposables.push(() => {
        merged.dispose();
        ribbonMat.dispose();
      });

      let chevronMat: THREE.MeshBasicMaterial | null = null;
      let chevronMesh: THREE.Mesh | null = null;
      const chevParts = lineChevronGeos.get(line.id);
      if (chevParts && chevParts.length > 0) {
        const mergedChev = mergeGeometries(chevParts, false);
        for (const g of chevParts) g.dispose();
        if (mergedChev) {
          chevronMat = new THREE.MeshBasicMaterial({
            color: line.isBroken ? 0xfca5a5 : 0xf8fafc,
            transparent: true,
            opacity: line.isBroken ? 0.45 : 0.84,
            depthWrite: false,
          });
          chevronMesh = new THREE.Mesh(mergedChev, chevronMat);
          chevronMesh.renderOrder = 12;
          this.linesRoot.add(chevronMesh);
          this.lineDisposables.push(() => {
            mergedChev.dispose();
            chevronMat?.dispose();
          });
        }
      }

      this.lineMeshEntries.set(line.id, {
        ribbonMat,
        chevronMat,
        ribbonMesh,
        chevronMesh,
        baseOrder,
      });
    });

    this.updateLineHighlightMaterials();

    if (builtTramSleeperGeos.length > 0) {
      const merged = mergeGeometries(builtTramSleeperGeos, false);
      for (const g of builtTramSleeperGeos) g.dispose();
      if (merged) {
        const mesh = new THREE.Mesh(merged, this.materials.roadTramSleeper);
        mesh.renderOrder = 12;
        this.linesRoot.add(mesh);
        this.lineDisposables.push(() => merged.dispose());
      }
    }

    if (builtTramRailGeos.length > 0) {
      const merged = mergeGeometries(builtTramRailGeos, false);
      for (const g of builtTramRailGeos) g.dispose();
      if (merged) {
        const mesh = new THREE.Mesh(merged, this.materials.roadTramRail);
        mesh.renderOrder = 13;
        this.linesRoot.add(mesh);
        this.lineDisposables.push(() => merged.dispose());
      }
    }

    if (catenaryPoleGeos.length > 0) {
      const merged = mergeGeometries(catenaryPoleGeos, false);
      for (const g of catenaryPoleGeos) g.dispose();
      if (merged) {
        const mesh = new THREE.Mesh(merged, this.materials.catenaryPole);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.renderOrder = 14;
        this.linesRoot.add(mesh);
        this.lineDisposables.push(() => merged.dispose());
      }
    }

    if (catenaryArmGeos.length > 0) {
      const merged = mergeGeometries(catenaryArmGeos, false);
      for (const g of catenaryArmGeos) g.dispose();
      if (merged) {
        const mesh = new THREE.Mesh(merged, this.materials.catenaryArm);
        mesh.renderOrder = 14;
        this.linesRoot.add(mesh);
        this.lineDisposables.push(() => merged.dispose());
      }
    }

    if (trolleyWireGeos.length > 0) {
      const merged = mergeGeometries(trolleyWireGeos, false);
      for (const g of trolleyWireGeos) g.dispose();
      if (merged) {
        const mesh = new THREE.Mesh(merged, this.materials.trolleyWire);
        mesh.renderOrder = 15;
        this.linesRoot.add(mesh);
        this.lineDisposables.push(() => merged.dispose());
      }
    }

    if (tramWireGeos.length > 0) {
      const merged = mergeGeometries(tramWireGeos, false);
      for (const g of tramWireGeos) g.dispose();
      if (merged) {
        const mesh = new THREE.Mesh(merged, this.materials.tramWire);
        mesh.renderOrder = 15;
        this.linesRoot.add(mesh);
        this.lineDisposables.push(() => merged.dispose());
      }
    }
  }

  private syncNeighbors(neighbors: UnlockableNeighborTile[]): void {
    const sig = neighbors.map((n) => `${n.tileKey}:${n.costCents}`).join('|');
    if (sig === this.lastNeighborsSignature) return;
    this.lastNeighborsSignature = sig;

    for (const entry of this.neighborEntries.values()) {
      this.neighborsRoot.remove(entry.group);
      entry.dispose();
    }
    this.neighborEntries.clear();

    for (const n of neighbors) {
      const { minX, maxX, minY, maxY } = n.boundsMeters;
      const w = maxX - minX;
      const h = maxY - minY;
      const cx = (minX + maxX) * 0.5;
      const cz = (minY + maxY) * 0.5;

      const group = new THREE.Group();

      const planeGeo = new THREE.PlaneGeometry(w - 14, h - 14);
      planeGeo.rotateX(-Math.PI / 2);
      const planeMat = new THREE.MeshBasicMaterial({
        color: 0x1e293b,
        transparent: true,
        opacity: 0.24,
        depthWrite: false,
      });
      const hitMesh = new THREE.Mesh(planeGeo, planeMat);
      hitMesh.position.set(cx, 0.08, cz);
      hitMesh.userData = { unlockTileKey: n.tileKey, costCents: n.costCents };
      group.add(hitMesh);

      const edgesGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(w - 12, 0.4, h - 12));
      const edgesMat = new THREE.LineBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.4,
      });
      const border = new THREE.LineSegments(edgesGeo, edgesMat);
      border.position.set(cx, 0.22, cz);
      group.add(border);

      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 72;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = 'rgba(11, 18, 33, 0.88)';
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.65)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.roundRect(4, 4, 248, 64, 10);
      ctx.fill();
      ctx.stroke();
      ctx.font = '700 22px "Inter", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#38BDF8';
      ctx.fillText(`+ Открыть · €${Math.round(n.costCents / 100)}`, 128, 37);

      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      const spMat = new THREE.SpriteMaterial({
        map: tex,
        transparent: true,
        depthTest: false,
      });
      const sp = new THREE.Sprite(spMat);
      sp.position.set(cx, 12, cz);
      sp.scale.set(95, 27, 1);
      sp.renderOrder = 10;
      group.add(sp);

      this.neighborsRoot.add(group);
      this.neighborEntries.set(n.tileKey, {
        tileKey: n.tileKey,
        group,
        hitMesh,
        dispose: () => {
          planeGeo.dispose();
          planeMat.dispose();
          edgesGeo.dispose();
          edgesMat.dispose();
          tex.dispose();
          spMat.dispose();
        },
      });
    }
  }

  private syncActiveEvents(events: ActiveCityEvent[]): void {
    const sig = events.map((e) => e.id).join('|');
    if (sig === this.lastEventsSignature) return;
    this.lastEventsSignature = sig;

    for (const d of this.eventsDisposables) d();
    this.eventsDisposables = [];
    this.eventsRoot.clear();

    for (const ev of events) {
      if (ev.type === 'rain') continue;
      const color = ev.type === 'concert' ? 0xf59e0b : 0xef4444;
      const ringGeo = new THREE.RingGeometry(ev.radiusMeters - 6, ev.radiusMeters, 48);
      ringGeo.rotateX(-Math.PI / 2);
      const ringMat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.55,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(ringGeo, ringMat);
      mesh.position.set(ev.x, 0.55, ev.y);
      this.eventsRoot.add(mesh);
      this.eventsDisposables.push(() => {
        ringGeo.dispose();
        ringMat.dispose();
      });
    }
  }

  private updateBuses60Fps(dt: number): void {
    const poses = this.getLiveBusPoses();
    const aliveIds = new Set<string>();
    const smooth = 1 - Math.exp(-14 * dt);

    // Stronger zoom-adaptive scaling so vehicles and passenger load icons remain crystal clear from high altitude
    const bodyScale = THREE.MathUtils.clamp(0.95 + Math.max(0, this.distance - 170) / 470, 0.95, 3.2);
    const badgeScale = THREE.MathUtils.clamp(this.distance / 255, 0.86, 4.25);

    for (const p of poses) {
      aliveIds.add(p.id);
      let entry = this.busModels.get(p.id);

      if (
        !entry ||
        entry.modelId !== p.modelId ||
        entry.lineColor !== p.lineColor ||
        entry.lineCode !== p.lineCode
      ) {
        if (entry) {
          this.busesRoot.remove(entry.group);
          entry.dispose();
        }
        const built = buildBusModel(
          p.modelId,
          p.lineColor,
          p.lineCode,
          this.busPool,
          this.materials
        );
        const hitGeo = new THREE.BoxGeometry(22, 9.5, 9.5);
        const hitMat = new THREE.MeshBasicMaterial({ visible: false });
        const hitProxy = new THREE.Mesh(hitGeo, hitMat);
        hitProxy.position.set(0, 4.5, 0);
        hitProxy.userData = { busId: p.id };
        built.bodyGroup.add(hitProxy);
        built.badgeSprite.userData = { busId: p.id };

        const ringGeo = new THREE.RingGeometry(11.5, 14.5, 32);
        ringGeo.rotateX(-Math.PI / 2);
        const ringMat = new THREE.MeshBasicMaterial({
          color: 0x38bdf8,
          transparent: true,
          opacity: 0.92,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const selectionRing = new THREE.Mesh(ringGeo, ringMat);
        selectionRing.position.set(0, 0.25, 0);
        selectionRing.visible = false;
        selectionRing.renderOrder = 22;
        built.group.add(selectionRing);

        const initialY = p.layer && p.layer > 0 ? 0.35 + p.layer * 0.4 : 0.45;
        entry = {
          id: p.id,
          modelId: p.modelId,
          lineColor: p.lineColor,
          lineCode: p.lineCode,
          group: built.group,
          bodyGroup: built.bodyGroup,
          badgeSprite: built.badgeSprite,
          hitProxy,
          selectionRing,
          updateLoad: built.updateLoad,
          dispose: () => {
            hitGeo.dispose();
            hitMat.dispose();
            ringGeo.dispose();
            ringMat.dispose();
            built.dispose();
          },
          x: p.x,
          y: initialY,
          z: p.y,
          angle: p.angle,
        };
        this.busModels.set(p.id, entry);
        this.busesRoot.add(entry.group);
      }

      entry.updateLoad(p.occupancy, p.capacity);

      const targetY = p.layer && p.layer > 0 ? 0.35 + p.layer * 0.4 : 0.45;
      entry.x += (p.x - entry.x) * smooth;
      entry.y += (targetY - entry.y) * smooth;
      entry.z += (p.y - entry.z) * smooth;

      let dAngle = p.angle - entry.angle;
      while (dAngle > Math.PI) dAngle -= Math.PI * 2;
      while (dAngle < -Math.PI) dAngle += Math.PI * 2;
      entry.angle += dAngle * smooth;

      entry.group.position.set(entry.x, entry.y, entry.z);
      entry.bodyGroup.rotation.y = -entry.angle;
      entry.bodyGroup.scale.setScalar(bodyScale);

      const isSelected = this.selectedBusId === p.id;
      entry.selectionRing.visible = isSelected;
      if (isSelected) {
        entry.selectionRing.scale.setScalar(bodyScale);
      }

      entry.badgeSprite.position.set(0, 7.6 * bodyScale + 5.2 * badgeScale, 0);
      entry.badgeSprite.scale.set(22.5 * badgeScale, 7.6 * badgeScale, 1);
    }

    for (const [id, entry] of this.busModels.entries()) {
      if (!aliveIds.has(id)) {
        this.busesRoot.remove(entry.group);
        entry.dispose();
        this.busModels.delete(id);
      }
    }
  }

  private findNearestRoadNode(wx: number, wz: number, maxDist = 42): string | null {
    if (!this.currentRoadGraph) return null;
    let bestId: string | null = null;
    let bestD = maxDist;
    for (const node of Object.values(this.currentRoadGraph.nodes)) {
      const d = Math.hypot(node.x - wx, node.y - wz);
      if (d < bestD) {
        bestD = d;
        bestId = node.id;
      }
    }
    return bestId;
  }

  private screenToGround(clientX: number, clientY: number): THREE.Vector3 | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const out = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(this.groundPlane, out);
  }

  private pickBusAtPointer(): string | null {
    const targets: THREE.Object3D[] = [];
    for (const entry of this.busModels.values()) {
      targets.push(entry.hitProxy, entry.badgeSprite);
    }
    if (targets.length === 0) return null;
    const hits = this.raycaster.intersectObjects(targets, false);
    if (hits.length > 0 && hits[0].object.userData?.busId) {
      return hits[0].object.userData.busId as string;
    }
    return null;
  }

  private pickStopAtPointer(): string | null {
    const proxies: THREE.Object3D[] = [];
    for (const h of this.stopModels.values()) proxies.push(h.hitProxy);
    if (proxies.length === 0) return null;
    const hits = this.raycaster.intersectObjects(proxies, false);
    if (hits.length > 0 && hits[0].object.userData?.stopId) {
      return hits[0].object.userData.stopId as string;
    }
    return null;
  }

  private pickNeighborTileAtPointer(): TileKey | null {
    const meshes: THREE.Object3D[] = [];
    for (const e of this.neighborEntries.values()) meshes.push(e.hitMesh);
    if (meshes.length === 0) return null;
    const hits = this.raycaster.intersectObjects(meshes, false);
    if (hits.length > 0 && hits[0].object.userData?.unlockTileKey) {
      return hits[0].object.userData.unlockTileKey as TileKey;
    }
    return null;
  }

  private pickLineAtPointer(gx: number, gz: number): string | null {
    if (this.linePickEntries.length === 0) return null;
    const hitRadius = THREE.MathUtils.clamp(this.distance * 0.022, 6.5, 24);
    const maxDistSq = hitRadius * hitRadius;
    let bestLineId: string | null = null;
    let bestDistSq = maxDistSq;

    for (const entry of this.linePickEntries) {
      if (
        gx < entry.minX - hitRadius ||
        gx > entry.maxX + hitRadius ||
        gz < entry.minY - hitRadius ||
        gz > entry.maxY + hitRadius
      ) {
        continue;
      }
      for (const pl of entry.polylines) {
        if (
          gx < pl.minX - hitRadius ||
          gx > pl.maxX + hitRadius ||
          gz < pl.minY - hitRadius ||
          gz > pl.maxY + hitRadius
        ) {
          continue;
        }
        const dSq = distancePointToPolylineSq(gx, gz, pl.pts);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestLineId = entry.lineId;
        }
      }
    }
    return bestLineId;
  }

  private onPointerDown = (e: PointerEvent) => {
    this.isPointerDown = true;
    this.isRotating = e.button === 2 || e.shiftKey;
    this.lastPointerPos = { x: e.clientX, y: e.clientY };
    this.draggedDistance = 0;
  };

  private onPointerMove = (e: PointerEvent) => {
    const dx = e.clientX - this.lastPointerPos.x;
    const dy = e.clientY - this.lastPointerPos.y;
    this.lastPointerPos = { x: e.clientX, y: e.clientY };

    if (this.isPointerDown) {
      this.draggedDistance += Math.hypot(dx, dy);
      if (this.isRotating) {
        this.yawGoal -= dx * 0.0055;
        this.pitchGoal = THREE.MathUtils.clamp(this.pitchGoal + dy * 0.005, 0.36, 1.38);
      } else {
        if (this.followBusId && this.draggedDistance > 8) {
          this.followBusId = null;
          this.callbacks.onFollowCanceled?.();
        }
        const panScale = this.distance * 0.00145;
        const cosY = Math.cos(this.yaw);
        const sinY = Math.sin(this.yaw);
        this.targetGoal.x += (-dx * cosY - dy * sinY) * panScale;
        this.targetGoal.z += (dx * sinY - dy * cosY) * panScale;
      }
      return;
    }

    const groundPt = this.screenToGround(e.clientX, e.clientY);
    this.hoveredStopId = this.pickStopAtPointer();

    const isPlacingStop =
      this.tool === 'place_bus_stop' ||
      this.tool === 'place_tram_stop' ||
      this.tool === 'plan_line' ||
      this.tool === 'edit_line';

    if (isPlacingStop && groundPt && this.currentRoadGraph) {
      const isTram =
        this.tool === 'place_tram_stop' ||
        ((this.tool === 'plan_line' || this.tool === 'edit_line') && this.planMode === 'tram');

      if ((this.tool === 'plan_line' || this.tool === 'edit_line') && this.hoveredStopId) {
        this.hoverGhostGroup.visible = false;
        this.callbacks.onHoverInfo?.(
          this.tool === 'edit_line'
            ? 'Кликните, чтобы вставить существующую станцию в маршрут (€0)'
            : 'Кликните, чтобы добавить существующую станцию в план (€0)'
        );
        return;
      }

      const proj = projectPointToRoadGraph(
        this.currentRoadGraph,
        groundPt.x,
        groundPt.z,
        46,
        isTram
      );
      if (proj) {
        this.hoverGhostGroup.position.set(proj.curbX, 0.35, proj.curbY);
        this.hoverGhostGroup.rotation.y = -proj.headingRad;
        this.hoverGhostGroup.visible = true;

        if (!proj.isValidStopSpot) {
          this.ghostBayMat.color.setHex(0xef4444);
          this.ghostArrowMat.color.setHex(0xfca5a5);
          this.callbacks.onHoverInfo?.(
            `⛔ ${proj.invalidReason ?? 'Нельзя ставить остановку здесь'}`
          );
        } else {
          this.updateGhostStyle();
          // Only emit legacy desire arcs for direct stop placement (plan/edit modes use organic demand heatmap!)
          if (this.tool !== 'plan_line' && this.tool !== 'edit_line') {
            const qKey = `${Math.round(proj.snapX / 18)}_${Math.round(proj.snapY / 18)}`;
            if (this.lastHoverDesireKey !== qKey) {
              this.lastHoverDesireKey = qKey;
              this.callbacks.onHoverStopPlacement?.({ x: proj.snapX, y: proj.snapY });
            }
          }

          const kindText =
            this.tool === 'edit_line'
              ? isTram
                ? 'Вставить трамв. станцию'
                : 'Вставить новую остановку'
              : this.tool === 'plan_line'
                ? isTram
                  ? 'План трамв. станции'
                  : 'План остановки'
                : isTram
                  ? 'Трамв. станция'
                  : 'Авт. остановка';
          const sideHint = proj.isOneWay
            ? 'одностор. →'
            : this.tool === 'plan_line'
              ? 'двустор. (2-й клик = ⇄)'
              : 'сторона по курсору';
          const railTag = isTram && proj.hasTramTrack ? ' · рельсы OSM' : '';
          this.callbacks.onHoverInfo?.(
            proj.streetName
              ? `${kindText}: ${proj.streetName} (${sideHint}${railTag})`
              : `${kindText} (${sideHint}${railTag})`
          );
        }
      } else {
        this.hoverGhostGroup.visible = false;
        if (this.lastHoverDesireKey !== null) {
          this.lastHoverDesireKey = null;
          this.callbacks.onHoverStopPlacement?.(null);
        }
        this.callbacks.onHoverInfo?.(null);
      }
    } else if (this.debugGraphVisible && groundPt && this.currentRoadGraph) {
      const nodeId = this.findNearestRoadNode(groundPt.x, groundPt.z, 36);
      if (nodeId && this.currentRoadGraph.nodes[nodeId]) {
        const n = this.currentRoadGraph.nodes[nodeId];
        this.hoverGhostGroup.position.set(n.x, 1.4, n.y);
        this.hoverGhostGroup.rotation.y = 0;
        this.hoverGhostGroup.visible = true;
        this.callbacks.onHoverInfo?.(this.describeRoadNode(nodeId));
      } else {
        this.hoverGhostGroup.visible = false;
        this.callbacks.onHoverInfo?.(null);
      }
    } else {
      this.hoverGhostGroup.visible = false;
      if (this.lastHoverDesireKey !== null) {
        this.lastHoverDesireKey = null;
        this.callbacks.onHoverStopPlacement?.(null);
      }

      if (this.tool === 'inspect') {
        const hitBus = this.pickBusAtPointer();
        const nextHoveredLine =
          !hitBus && !this.hoveredStopId && groundPt
            ? this.pickLineAtPointer(groundPt.x, groundPt.z)
            : null;
        if (nextHoveredLine !== this.hoveredLineId) {
          this.hoveredLineId = nextHoveredLine;
          this.updateLineHighlightMaterials();
        }
        this.renderer.domElement.style.cursor =
          hitBus || this.hoveredStopId || nextHoveredLine ? 'pointer' : '';
        if (nextHoveredLine) {
          const entry = this.linePickEntries.find((l) => l.lineId === nextHoveredLine);
          this.callbacks.onHoverInfo?.(
            entry
              ? `Линия ${entry.code} (${entry.name}) · клик — открыть в меню линий`
              : 'Клик — открыть линию в меню'
          );
        } else {
          this.callbacks.onHoverInfo?.(null);
        }
      } else {
        if (this.hoveredLineId !== null) {
          this.hoveredLineId = null;
          this.updateLineHighlightMaterials();
        }
        this.renderer.domElement.style.cursor = '';
        this.callbacks.onHoverInfo?.(null);
      }
    }
  };

  private onPointerUp = (e: PointerEvent) => {
    const wasClick = this.isPointerDown && !this.isRotating && this.draggedDistance < 7;
    this.isPointerDown = false;
    this.isRotating = false;

    if (!wasClick) return;
    const groundPt = this.screenToGround(e.clientX, e.clientY);

    if (this.debugGraphVisible && this.tool === 'inspect' && groundPt && this.currentRoadGraph) {
      const nodeId = this.findNearestRoadNode(groundPt.x, groundPt.z, 40);
      if (nodeId) {
        if (!this.debugProbeStartNodeId || this.debugProbeStartNodeId === nodeId) {
          this.debugProbeStartNodeId = nodeId;
          this.renderDebugProbe(nodeId, null);
          const n = this.currentRoadGraph.nodes[nodeId];
          this.callbacks.onDebugProbeChange?.({
            startLabel: n?.streetName || nodeId,
            goalLabel: null,
            directedMeters: null,
            directedTimeSec: null,
            undirectedMeters: null,
            onewayDetourMeters: 0,
            usedFallback: false,
            edgeCount: 0,
          });
        } else {
          const cmp = debugCompareRoadPaths(
            this.currentRoadGraph,
            this.debugProbeStartNodeId,
            nodeId
          );
          this.renderDebugProbe(this.debugProbeStartNodeId, cmp);
          const startNode = this.currentRoadGraph.nodes[this.debugProbeStartNodeId];
          const goalNode = this.currentRoadGraph.nodes[nodeId];
          this.callbacks.onDebugProbeChange?.({
            startLabel: startNode?.streetName || this.debugProbeStartNodeId,
            goalLabel: goalNode?.streetName || nodeId,
            directedMeters: cmp.directed.found ? Math.round(cmp.directed.lengthMeters) : null,
            directedTimeSec: cmp.directed.found ? Math.round(cmp.directed.travelTimeSec) : null,
            undirectedMeters: cmp.undirected.found ? Math.round(cmp.undirected.lengthMeters) : null,
            onewayDetourMeters: cmp.onewayDetourMeters,
            usedFallback: Boolean(cmp.effective.usedUndirectedFallback),
            edgeCount: cmp.effective.edgeIds.length,
          });
          this.debugProbeStartNodeId = null;
        }
        return;
      }
    }

    // Blueprint planning OR TF3 line-edit insertion mode: click existing stop OR anywhere along a road!
    if (this.tool === 'plan_line' || this.tool === 'edit_line') {
      const hitStop = this.pickStopAtPointer();
      if (hitStop) {
        if (this.tool === 'edit_line') {
          this.callbacks.onEditLinePickExistingStop?.(hitStop);
        } else {
          this.callbacks.onPlanAddExistingStop?.(hitStop);
        }
        return;
      }
      if (groundPt && this.currentRoadGraph) {
        const stopKind: StopKind = this.planMode === 'tram' ? 'tram' : 'bus';
        const proj = projectPointToRoadGraph(
          this.currentRoadGraph,
          groundPt.x,
          groundPt.z,
          50,
          stopKind === 'tram'
        );
        if (proj) {
          const payload: RoadPlacementTarget = {
            stopKind,
            roadNodeId: proj.nearNodeId,
            edgeId: proj.edgeId,
            snapX: proj.snapX,
            snapY: proj.snapY,
            curbX: proj.curbX,
            curbY: proj.curbY,
            headingRad: proj.headingRad,
            oppositeCurbX: proj.oppositeCurbX,
            oppositeCurbY: proj.oppositeCurbY,
            oppositeHeadingRad: proj.oppositeHeadingRad,
            isOneWay: proj.isOneWay,
            isValidStopSpot: proj.isValidStopSpot,
            invalidReason: proj.invalidReason,
            distAlongEdge: proj.distAlongEdge,
            cursorX: groundPt.x,
            cursorY: groundPt.z,
            streetName: proj.streetName,
          };
          if (this.tool === 'edit_line') {
            this.callbacks.onEditLinePickRoadStop?.(payload);
          } else {
            this.callbacks.onPlanAddRoadStop?.(payload);
          }
        }
      }
      return;
    }

    const isPlacingStop =
      this.tool === 'place_bus_stop' || this.tool === 'place_tram_stop';

    // In inspect mode, allow clicking ANY moving vehicle (or its badge) to inspect & follow!
    if (this.tool === 'inspect') {
      const hitBus = this.pickBusAtPointer();
      if (hitBus) {
        this.callbacks.onClickBus?.(hitBus);
        return;
      }
    }

    const hitStop = this.pickStopAtPointer();
    if (hitStop && !isPlacingStop) {
      this.callbacks.onClickStop(hitStop);
      return;
    }

    if (isPlacingStop && groundPt && this.currentRoadGraph) {
      const stopKind: StopKind = this.tool === 'place_tram_stop' ? 'tram' : 'bus';
      const proj = projectPointToRoadGraph(
        this.currentRoadGraph,
        groundPt.x,
        groundPt.z,
        50,
        stopKind === 'tram'
      );
      if (proj) {
        this.callbacks.onClickRoadPlacement({
          stopKind,
          roadNodeId: proj.nearNodeId,
          edgeId: proj.edgeId,
          snapX: proj.snapX,
          snapY: proj.snapY,
          curbX: proj.curbX,
          curbY: proj.curbY,
          headingRad: proj.headingRad,
          oppositeCurbX: proj.oppositeCurbX,
          oppositeCurbY: proj.oppositeCurbY,
          oppositeHeadingRad: proj.oppositeHeadingRad,
          isOneWay: proj.isOneWay,
          isValidStopSpot: proj.isValidStopSpot,
          invalidReason: proj.invalidReason,
          distAlongEdge: proj.distAlongEdge,
          cursorX: groundPt.x,
          cursorY: groundPt.z,
          streetName: proj.streetName,
        });
      }
      return;
    }

    if (this.tool === 'inspect') {
      if (groundPt) {
        const hitLine = this.pickLineAtPointer(groundPt.x, groundPt.z);
        if (hitLine) {
          this.callbacks.onClickLine?.(hitLine);
          return;
        }
      }
      const neighborKey = this.pickNeighborTileAtPointer();
      if (neighborKey) {
        this.callbacks.onClickUnlockTile(neighborKey);
      }
    }
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const factor = e.deltaY > 0 ? 1.12 : 0.89;
    this.distanceGoal = THREE.MathUtils.clamp(this.distanceGoal * factor, 110, 1750);
  };

  private onContextMenu = (e: MouseEvent) => e.preventDefault();

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    this.keysPressed.add(e.code);
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.keysPressed.delete(e.code);
  };

  private onResize = () => {
    const w = this.container.clientWidth || window.innerWidth;
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };

  private bindEvents(): void {
    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    el.addEventListener('wheel', this.onWheel, { passive: false });
    el.addEventListener('contextmenu', this.onContextMenu);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('resize', this.onResize);
  }

  private updateCamera(dt: number): void {
    const panSpeed = this.distance * 0.9 * dt;
    const forwardX = -Math.sin(this.yaw);
    const forwardZ = -Math.cos(this.yaw);
    const rightX = Math.cos(this.yaw);
    const rightZ = -Math.sin(this.yaw);

    const manualPan =
      this.keysPressed.has('KeyW') ||
      this.keysPressed.has('ArrowUp') ||
      this.keysPressed.has('KeyS') ||
      this.keysPressed.has('ArrowDown') ||
      this.keysPressed.has('KeyA') ||
      this.keysPressed.has('ArrowLeft') ||
      this.keysPressed.has('KeyD') ||
      this.keysPressed.has('ArrowRight');

    if (manualPan && this.followBusId) {
      this.followBusId = null;
      this.callbacks.onFollowCanceled?.();
    }

    if (this.keysPressed.has('KeyW') || this.keysPressed.has('ArrowUp')) {
      this.targetGoal.x += forwardX * panSpeed;
      this.targetGoal.z += forwardZ * panSpeed;
    }
    if (this.keysPressed.has('KeyS') || this.keysPressed.has('ArrowDown')) {
      this.targetGoal.x -= forwardX * panSpeed;
      this.targetGoal.z -= forwardZ * panSpeed;
    }
    if (this.keysPressed.has('KeyA') || this.keysPressed.has('ArrowLeft')) {
      this.targetGoal.x -= rightX * panSpeed;
      this.targetGoal.z -= rightZ * panSpeed;
    }
    if (this.keysPressed.has('KeyD') || this.keysPressed.has('ArrowRight')) {
      this.targetGoal.x += rightX * panSpeed;
      this.targetGoal.z += rightZ * panSpeed;
    }
    if (this.keysPressed.has('KeyQ')) this.yawGoal -= 1.2 * dt;
    if (this.keysPressed.has('KeyE')) this.yawGoal += 1.2 * dt;

    // Smooth camera follow tracking for selected vehicle
    if (this.followBusId) {
      const followed = this.busModels.get(this.followBusId);
      if (followed) {
        this.targetGoal.set(followed.x, 0, followed.z);
      } else {
        this.followBusId = null;
        this.callbacks.onFollowCanceled?.();
      }
    }

    const damp = 1 - Math.exp(-10 * dt);
    this.target.lerp(this.targetGoal, damp);
    this.yaw += (this.yawGoal - this.yaw) * damp;
    this.pitch += (this.pitchGoal - this.pitch) * damp;
    this.distance += (this.distanceGoal - this.distance) * damp;

    const horiz = Math.cos(this.pitch) * this.distance;
    const camY = Math.sin(this.pitch) * this.distance;
    this.camera.position.set(
      this.target.x + Math.sin(this.yaw) * horiz,
      camY,
      this.target.z + Math.cos(this.yaw) * horiz
    );
    this.camera.lookAt(this.target);

    for (const tile of this.tileHandles.values()) {
      tile.updateLOD(this.distance, this.target.x, this.target.z);
    }

    // Re-scale parallel multi-line ribbons cleanly when crossing a zoom LOD band
    const nextBand = getZoomBand(this.distance);
    if (nextBand !== this.currentZoomBand) {
      this.currentZoomBand = nextBand;
      this.syncTransitLines(this.currentLines, true);
    }
  }

  private loop = () => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.loop);

    const now = performance.now();
    const dt = Math.min(0.1, Math.max(0.001, (now - this.lastFrameMs) / 1000));
    this.lastFrameMs = now;
    this.elapsedSec += dt;

    this.updateCamera(dt);
    this.updateStops60Fps();
    this.updateBuses60Fps(dt);
    this.updateFloatingPopups(dt);
    this.renderer.render(this.scene, this.camera);
  };

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);

    const el = this.renderer.domElement;
    el.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    el.removeEventListener('wheel', this.onWheel);
    el.removeEventListener('contextmenu', this.onContextMenu);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('resize', this.onResize);

    for (const t of this.tileHandles.values()) t.dispose();
    for (const s of this.stopModels.values()) s.dispose();
    this.latestStops.clear();
    for (const b of this.busModels.values()) b.dispose();
    for (const n of this.neighborEntries.values()) n.dispose();
    for (const d of this.lineDisposables) d();
    for (const d of this.desireDisposables) d();
    for (const d of this.eventsDisposables) d();
    for (const d of this.candidateDisposables) d();
    for (const p of this.floatingPopups) {
      p.tex.dispose();
      p.mat.dispose();
    }
    this.floatingPopups = [];
    this.heatmapHandle?.dispose();
    this.blueprintHandle?.dispose();
    this.lineLoadHandle?.dispose();
    this.debugGraphHandle?.dispose();
    this.debugProbeHandle?.dispose();
    this.voidGeo.dispose();

    this.hoverGhostGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        (obj.material as THREE.Material).dispose();
      }
    });
    this.busPool.dispose();
    this.materials.dispose();
    this.envRenderTarget.dispose();
    this.pmremGenerator.dispose();
    this.renderer.dispose();
    if (el.parentElement) el.parentElement.removeChild(el);
  }
}
