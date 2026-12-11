import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  debugCompareRoadPaths,
  evaluateBuildingForDepot,
  projectPointToRoadGraph,
  type DepotCandidateEval,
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
  type RoadProjectionResult,
  type StopDesireTarget,
  type StopKind,
  type TileKey,
  type TransitLineState,
  type TransitMode,
  type VisualEvent,
} from '../core';
import { createSceneMaterialLibrary, type SceneMaterialLibrary } from './materials';
import {
  buildTileGroup,
  type PoiLodFrameBudget,
  type TileSceneHandle,
} from './builders/buildTileGroup';
import {
  createPoiSharedResourcePool,
  type PoiSharedResourcePool,
} from './builders/buildPoiIcons';
import {
  buildBusModel,
  createBusGeometryPool,
  getVehicleCabinCamera,
  type BusGeometryPool,
} from './builders/buildBusModel';
import {
  buildStopModel,
  createStopGeometryPool,
  type StopGeometryPool,
  type StopModelHandle,
  type StopPairLabelContext,
} from './builders/buildStopModel';
import {
  buildDebugPathProbeGroup,
  buildRoadGraphDebugGroup,
  type DebugGroupHandle,
} from './builders/buildGraphDebug';
import {
  buildBlueprintPreviewGroup,
  buildLineEditDemandGroup,
  buildLineLoadOverlayGroup,
  type OverlayMeshHandle,
} from './builders/buildHeatmapOverlay';
import { CameraRig } from './CameraRig';
import { TwoFingerGesture } from './TwoFingerGesture';
import { TransitLineLayer } from './TransitLineLayer';
import { FloatingPopupLayer } from './FloatingPopupLayer';
import { WorldOverlaysLayer } from './WorldOverlaysLayer';
import {
  computeWindowAvg,
  computeWindowPercentile,
  freezeStaticSubtree,
  refreshFrozenSubtree,
  round2,
  type AutoBenchmarkResult,
  type BenchmarkStageResult,
  type CpuStageTiming,
  type GraphicsSettings,
  type LabelsDetailMode,
  type LayerBreakdownEntry,
  type SceneCpuBreakdown,
  type ScenePerfReport,
  type ScenePerfStats,
  type ShadowQuality,
} from './sceneUtils';

export type InteractionTool =
  | 'inspect'
  | 'place_bus_stop'
  | 'place_tram_stop'
  | 'place_depot'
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
  onSelectDepotCandidate?: (candidate: DepotCandidateEval) => void;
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

const SUSPENSION_LOD_MAX_CAM_DIST = 280;
const SUSPENSION_MAX_ROLL_RAD = 0.068;
const SUSPENSION_MAX_PITCH_RAD = 0.042;
const SUSPENSION_ROLL_K = 68;
const SUSPENSION_ROLL_C = 7.8;
const SUSPENSION_PITCH_K = 82;
const SUSPENSION_PITCH_C = 8.6;

interface BusRenderEntry {
  id: string;
  lineId: string;
  modelId: BusModelId;
  lineColor: string;
  lineCode: string;
  group: THREE.Group;
  bodyGroup: THREE.Group;
  chassisGroup: THREE.Group;
  sprungGroup: THREE.Group;
  badgeSprite: THREE.Sprite;
  hitProxy: THREE.Mesh;
  selectionRing: THREE.Mesh;
  headlightBeamMesh: THREE.Mesh | null;
  updateLoad: (occupancy: number, capacity: number) => void;
  setInteriorVisible: (visible: boolean) => void;
  setDoorOpen: (t: number) => void;
  setSignals: (leftBlinker: boolean, rightBlinker: boolean, brake: boolean) => void;
  dispose: () => void;
  x: number;
  y: number;
  z: number;
  angle: number;
  speedMps: number;
  roll: number;
  pitch: number;
  rollVel: number;
  pitchVel: number;
  doorOpen: number;
  signalPhase: number;
}

/**
 * Standalone, framework-agnostic Three.js 3D City Scene Manager facade.
 * Coordinates tiles, stops, vehicles, input picking, and extracted camera/line/overlay/popup layers.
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
  private stopPool: StopGeometryPool;
  private poiPool: PoiSharedResourcePool;
  private busHitGeo: THREE.BoxGeometry;
  private busHitMat: THREE.MeshBasicMaterial;
  private busSelRingGeo: THREE.RingGeometry;
  private busSelRingMat: THREE.MeshBasicMaterial;
  private callbacks: SceneCallbacks;

  private cameraRig: CameraRig;
  private lineLayer: TransitLineLayer;
  private popupLayer: FloatingPopupLayer;
  private overlaysLayer: WorldOverlaysLayer;

  private tileHandles = new Map<TileKey, TileSceneHandle>();
  private sortedTilesBuf: TileSceneHandle[] = [];
  private tilesRoot = new THREE.Group();
  private stopsRoot = new THREE.Group();
  private depotsRoot = new THREE.Group();
  private depotPreviewRoot = new THREE.Group();
  private busesRoot = new THREE.Group();
  private tileDataByKey = new Map<TileKey, NormalizedTileData>();
  private occupiedDepotBuildingIds = new Set<string>();
  private depotPreviewHandle: { group: THREE.Group; signature: string; dispose: () => void } | null = null;
  private pendingDepotCandidate: DepotCandidateEval | null = null;
  private depotModels = new Map<
    string,
    { group: THREE.Group; signature: string; dispose: () => void }
  >();
  private blueprintRoot = new THREE.Group();
  private lineLoadRoot = new THREE.Group();
  private debugGraphRoot = new THREE.Group();
  private debugProbeRoot = new THREE.Group();

  private stopModels = new Map<string, StopModelHandle>();
  private latestStops = new Map<string, GameHudSnapshot['stops'][number]>();
  private busModels = new Map<string, BusRenderEntry>();
  private readonly aliveBusIdsBuf = new Set<string>();
  private animClockSec = 0;
  private voidGeo: THREE.PlaneGeometry;
  private voidMesh: THREE.Mesh;
  private sunLight: THREE.DirectionalLight;

  private blueprintHandle: OverlayMeshHandle | null = null;
  private lineLoadHandle: OverlayMeshHandle | null = null;
  private lineLoadActiveLineId: string | null = null;
  private hasActiveBlueprintStops = false;
  private hasActiveEditOverlay = false;
  private planMode: TransitMode = 'bus';

  private debugGraphHandle: DebugGroupHandle | null = null;
  private debugProbeHandle: DebugGroupHandle | null = null;
  private debugGraphVisible = false;
  private debugProbeStartNodeId: string | null = null;
  private lastDebugGraphEdgeCount = -1;

  private hoverGhostGroup: THREE.Group;
  private ghostBayMat: THREE.MeshBasicMaterial;
  private searchPinGroup: THREE.Group;
  private searchPinRing: THREE.Mesh;
  private searchPinRingMat: THREE.MeshBasicMaterial;
  private searchPinCoreMat: THREE.MeshBasicMaterial;
  private searchPinStemMat: THREE.MeshBasicMaterial;
  private searchPinRemainingSec = 0;
  private ghostArrowMat: THREE.MeshBasicMaterial;
  private groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2();

  private tool: InteractionTool = 'inspect';
  private selectedStopId: string | null = null;
  private selectedBusId: string | null = null;
  private hoveredStopId: string | null = null;
  private lastHoverDesireKey: string | null = null;
  private overlayMode: OverlayMapMode = 'none';
  private lastSimTimeSec = 27_000;
  private currentSimSpeed = 1;
  private isMobile = false;
  private isIntegratedGpu = false;
  private gpuRendererName = 'unknown';
  private antialiasEnabled = false;
  private effectiveMaxAnisotropy = 2;

  // Dynamic shadow frustum state (tracks unlocked tile AABB + camera target with texel snapping)
  private readonly sunOffset = new THREE.Vector3(420, 680, 320);
  private unlockedMinX = Infinity;
  private unlockedMaxX = -Infinity;
  private unlockedMinZ = Infinity;
  private unlockedMaxZ = -Infinity;
  private lastShadowCenterX = Number.NaN;
  private lastShadowCenterZ = Number.NaN;
  private lastShadowHalfExtent = -1;
  private shadowBoundsDirty = true;

  // Live graphics settings (adjustable at runtime without reload)
  private shadowQuality: ShadowQuality = 'medium';
  private labelsDetail: LabelsDetailMode = 'all';
  private effectsEnabled = true;
  private userDesireArcsVisible = true;
  private lodDirty = true;
  private lastLodUpdateMs = 0;
  private lastDetailFadeDist = -999;
  private readonly poiBudgetBuf: PoiLodFrameBudget = { remainingCreates: 0, deadlineMs: 0 };
  private readonly stopPairCtxBuf: StopPairLabelContext = {
    isPaired: false,
    isPrimary: true,
    midCurbX: 0,
    midCurbY: 0,
    combinedWaiting: 0,
    combinedOvercrowded: false,
  };

  // Zero-GC profiler telemetry ring buffer (10s sliding window for min FPS + 120-frame breakdown)
  private readonly fpsRingCap = 720;
  private readonly fpsRingTime = new Float64Array(720);
  private readonly fpsRingVal = new Float32Array(720);
  private fpsRingHead = 0;
  private fpsRingCount = 0;
  private smoothedFrameMs = 16.67;
  private smoothedRenderMs = 0;
  private maxFpsObserved = 0;
  private avgFpsSum = 0;
  private avgFpsSamples = 0;

  private readonly perfWinCap = 120;
  private perfWinHead = 0;
  private perfWinCount = 0;
  private readonly winRawFrameMs = new Float32Array(120);
  private readonly winCameraMs = new Float32Array(120);
  private readonly winShadowFrustumMs = new Float32Array(120);
  private readonly winLodMs = new Float32Array(120);
  private readonly winOverlaysMs = new Float32Array(120);
  private readonly winStopsMs = new Float32Array(120);
  private readonly winBusesMs = new Float32Array(120);
  private readonly winPopupsMs = new Float32Array(120);
  private readonly winRenderSubmitMs = new Float32Array(120);
  private readonly winTotalCpuMs = new Float32Array(120);
  private readonly perfScratch = new Float32Array(120);

  // Optional WebGL2 GPU timer query ring pool (non-blocking)
  private gpuGl: WebGL2RenderingContext | null = null;
  private gpuTimerExt: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null = null;
  private readonly gpuQueryPool: WebGLQuery[] = [];
  private gpuQueryHead = 0;
  private gpuQueryTail = 0;
  private gpuQueryInFlightCount = 0;
  private smoothedGpuMs: number | null = null;

  // Auto-benchmark state
  private benchmarkRunning = false;
  private benchCollecting = false;
  private benchFrameCount = 0;
  private benchRawFrameMsSum = 0;
  private benchTotalCpuSum = 0;
  private benchGpuSum = 0;
  private benchGpuCount = 0;
  private benchDrawCallsSum = 0;
  private benchTrianglesSum = 0;
  private readonly benchRawFrames = new Float32Array(512);
  private readonly benchScratch = new Float32Array(512);

  private activePointers = new Map<
    number,
    { x: number; y: number; startX: number; startY: number; pointerType: string }
  >();
  private primaryPointerId: number | null = null;
  private isPointerDown = false;
  private isRotating = false;
  private hadMultiTouch = false;
  private twoFingerGesture = new TwoFingerGesture();
  private lastPointerPos = { x: 0, y: 0 };
  private draggedDistance = 0;

  private currentRoadGraph: RoadGraph | null = null;
  private currentLines: Record<string, TransitLineState> = {};
  private getLiveBusPoses: () => LiveBusPose[];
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

    this.isMobile =
      typeof navigator !== 'undefined' &&
      (/iPhone|iPad|iPod|Android/i.test(navigator.userAgent) ||
        (typeof window !== 'undefined' && window.innerWidth < 768));

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isMobile,
      powerPreference: 'high-performance',
    });
    // Strict 1.0 DPR by default (avoids fractional OS scaling overhead like 1.40625x on Intel/Mesa)
    this.renderer.setPixelRatio(1.0);
    this.renderer.setSize(container.clientWidth || 1280, container.clientHeight || 720);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;

    const gl = this.renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const gpuStr = String(
      dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)
    );
    this.gpuRendererName = gpuStr;
    this.antialiasEnabled = Boolean(this.renderer.getContextAttributes()?.antialias);

    if (typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext) {
      const timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2') as {
        TIME_ELAPSED_EXT: number;
        GPU_DISJOINT_EXT: number;
      } | null;
      if (timerExt) {
        const poolSize = 5;
        let ok = true;
        for (let i = 0; i < poolSize; i++) {
          const q = gl.createQuery();
          if (q) {
            this.gpuQueryPool.push(q);
          } else {
            ok = false;
            break;
          }
        }
        if (ok && this.gpuQueryPool.length === poolSize) {
          this.gpuGl = gl;
          this.gpuTimerExt = timerExt;
        } else {
          for (const q of this.gpuQueryPool) gl.deleteQuery(q);
          this.gpuQueryPool.length = 0;
        }
      }
    }

    const isSoftware = /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpuStr);
    this.isIntegratedGpu =
      this.isMobile ||
      isSoftware ||
      /Intel|Mesa|UHD|Iris|HD Graphics|Adreno|Mali|PowerVR|Apple|Radeon\(TM\) Graphics|Radeon Graphics|Vega/i.test(
        gpuStr
      );

    const hwMaxAniso = Math.max(1, this.renderer.capabilities.getMaxAnisotropy());
    this.effectiveMaxAnisotropy = Math.min(this.isIntegratedGpu ? 2 : 4, hwMaxAniso);

    const defaultShadowQuality: ShadowQuality = !isSoftware && !this.isMobile ? 'medium' : 'off';
    this.shadowQuality = defaultShadowQuality;
    this.renderer.shadowMap.enabled = defaultShadowQuality !== 'off';
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.type = this.isMobile
      ? THREE.BasicShadowMap
      : THREE.PCFShadowMap;

    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0c1424);
    this.scene.fog = new THREE.FogExp2(0x0c1424, 0.00026);

    const aspect = (container.clientWidth || 1280) / Math.max(1, container.clientHeight || 720);
    this.camera = new THREE.PerspectiveCamera(44, aspect, 4, 6500);
    this.cameraRig = new CameraRig(this.camera);
    this.cameraRig.setMobilePitchLock(this.isMobile);

    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.envRenderTarget = this.pmremGenerator.fromScene(new RoomEnvironment(), 0.04);

    this.materials = createSceneMaterialLibrary(
      this.effectiveMaxAnisotropy,
      this.envRenderTarget.texture
    );
    this.busPool = createBusGeometryPool();
    this.stopPool = createStopGeometryPool(this.materials);
    this.poiPool = createPoiSharedResourcePool();

    this.busHitGeo = new THREE.BoxGeometry(15.5, 7.0, 6.2);
    this.busHitMat = new THREE.MeshBasicMaterial({ visible: false });
    this.busSelRingGeo = new THREE.RingGeometry(7.2, 9.4, 32);
    this.busSelRingGeo.rotateX(-Math.PI / 2);
    this.busSelRingMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    this.lineLayer = new TransitLineLayer(this.materials);
    this.popupLayer = new FloatingPopupLayer();
    this.overlaysLayer = new WorldOverlaysLayer();

    this.voidGeo = new THREE.PlaneGeometry(14000, 14000);
    this.voidGeo.rotateX(-Math.PI / 2);
    this.voidMesh = new THREE.Mesh(this.voidGeo, this.materials.baseVoid);
    this.voidMesh.position.y = -0.14;
    this.voidMesh.receiveShadow = false;
    this.voidMesh.renderOrder = 0;
    this.scene.add(this.voidMesh);

    const hemi = new THREE.HemisphereLight(0xcbe3ff, 0x162238, 0.85);
    this.scene.add(hemi);

    this.sunLight = new THREE.DirectionalLight(0xfff5e4, 1.55);
    this.sunLight.position.copy(this.sunOffset);
    // Always configure shadow frustum upfront so shadow tiers can be toggled live without reload
    const initShadowSize = this.isMobile ? 512 : 1024;
    this.sunLight.castShadow = defaultShadowQuality !== 'off';
    this.sunLight.shadow.mapSize.set(initShadowSize, initShadowSize);
    this.sunLight.shadow.camera.near = 120;
    this.sunLight.shadow.camera.far = 1650;
    const d = this.isMobile ? 280 : 420;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.normalBias = 0.45;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);
    if (this.sunLight.castShadow) {
      this.renderer.shadowMap.needsUpdate = true;
    }

    const rim = new THREE.DirectionalLight(0x60a5fa, 0.45);
    rim.position.set(-480, 260, -380);
    this.scene.add(rim);

    // Directional one-sided roadside shelter ghost preview
    this.hoverGhostGroup = new THREE.Group();
    this.ghostBayMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.58,
      depthWrite: false,
    });
    const ghostBay = new THREE.Mesh(new THREE.BoxGeometry(15.0, 0.65, 4.6), this.ghostBayMat);
    ghostBay.position.set(0, 0.35, 0.85);
    ghostBay.renderOrder = 22;
    this.hoverGhostGroup.add(ghostBay);

    const ghostCanopy = new THREE.Mesh(new THREE.BoxGeometry(10.6, 0.35, 3.6), this.ghostBayMat);
    ghostCanopy.position.set(0, 5.1, 1.0);
    ghostCanopy.rotation.x = -0.06;
    ghostCanopy.renderOrder = 22;
    this.hoverGhostGroup.add(ghostCanopy);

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
      opacity: 0.92,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ghostArrow = new THREE.Mesh(ghostArrowGeo, this.ghostArrowMat);
    ghostArrow.position.set(0, 0.72, -2.6);
    ghostArrow.renderOrder = 22;
    this.hoverGhostGroup.add(ghostArrow);

    const ghostTotem = new THREE.Mesh(
      new THREE.CylinderGeometry(0.62, 0.72, 8.2, 10),
      this.ghostArrowMat
    );
    ghostTotem.position.set(6.2, 4.4, 0.2);
    ghostTotem.renderOrder = 22;
    this.hoverGhostGroup.add(ghostTotem);

    this.hoverGhostGroup.visible = false;
    this.scene.add(this.hoverGhostGroup);

    // Temporary pulsing beacon pin for Google Maps-style street/POI search results
    this.searchPinGroup = new THREE.Group();
    this.searchPinRingMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const pinRingGeo = new THREE.RingGeometry(8.5, 12.5, 36);
    pinRingGeo.rotateX(-Math.PI / 2);
    this.searchPinRing = new THREE.Mesh(pinRingGeo, this.searchPinRingMat);
    this.searchPinRing.position.y = 0.45;
    this.searchPinRing.renderOrder = 26;
    this.searchPinGroup.add(this.searchPinRing);

    this.searchPinStemMat = new THREE.MeshBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });
    const pinStem = new THREE.Mesh(
      new THREE.CylinderGeometry(0.9, 0.35, 22, 12),
      this.searchPinStemMat
    );
    pinStem.position.y = 11.5;
    pinStem.renderOrder = 26;
    this.searchPinGroup.add(pinStem);

    this.searchPinCoreMat = new THREE.MeshBasicMaterial({
      color: 0x0ea5e9,
      transparent: true,
      opacity: 0.96,
      depthWrite: false,
    });
    const pinHead = new THREE.Mesh(new THREE.SphereGeometry(4.2, 16, 12), this.searchPinCoreMat);
    pinHead.position.y = 24.0;
    pinHead.renderOrder = 27;
    this.searchPinGroup.add(pinHead);

    this.searchPinGroup.visible = false;

    this.debugGraphRoot.visible = false;
    this.debugProbeRoot.visible = false;

    this.scene.add(
      this.tilesRoot,
      this.overlaysLayer.neighborsRoot,
      this.overlaysLayer.heatmapRoot,
      this.blueprintRoot,
      this.overlaysLayer.candidatesRoot,
      this.lineLayer.root,
      this.lineLoadRoot,
      this.overlaysLayer.eventsRoot,
      this.overlaysLayer.desireLinesRoot,
      this.stopsRoot,
      this.depotsRoot,
      this.depotPreviewRoot,
      this.busesRoot,
      this.searchPinGroup,
      this.popupLayer.root,
      this.debugGraphRoot,
      this.debugProbeRoot
    );

    // Freeze the entire static scene graph (eliminates per-frame updateMatrixWorld traversal!).
    // Moving entities (vehicles, camera, active popups/beacons/ghost/desire riders) update their own matrices explicitly.
    freezeStaticSubtree(this.scene);

    this.bindEvents();
    this.lastFrameMs = performance.now();
    this.loop();
  }

  mountTile(tile: NormalizedTileData, ignoreOneWay = false): void {
    this.tileDataByKey.set(tile.tileKey, tile);
    if (this.tileHandles.has(tile.tileKey)) return;
    const handle = buildTileGroup(
      tile,
      this.materials,
      this.effectiveMaxAnisotropy,
      this.isMobile,
      ignoreOneWay,
      this.poiPool
    );
    this.tileHandles.set(tile.tileKey, handle);
    this.tilesRoot.add(handle.group);

    this.unlockedMinX = Math.min(this.unlockedMinX, tile.boundsMeters.minX);
    this.unlockedMaxX = Math.max(this.unlockedMaxX, tile.boundsMeters.maxX);
    this.unlockedMinZ = Math.min(this.unlockedMinZ, tile.boundsMeters.minY);
    this.unlockedMaxZ = Math.max(this.unlockedMaxZ, tile.boundsMeters.maxY);
    this.shadowBoundsDirty = true;
    this.updateShadowFrustum(this.cameraRig.target.x, this.cameraRig.target.z, true);
    if (this.sunLight.castShadow) {
      this.renderer.shadowMap.needsUpdate = true;
    }

    handle.updateLOD(
      this.cameraRig.getDistance(),
      this.cameraRig.target.x,
      this.cameraRig.target.z,
      this.cameraRig.getYaw(),
      {
        remainingCreates: this.isMobile ? 1 : 2,
        deadlineMs: performance.now() + 2.0,
      },
      this.labelsDetail
    );
    this.lodDirty = true;
  }

  /**
   * Fits the orthographic shadow frustum tightly to the unlocked sector bounds
   * (clamped around the camera target once many tiles are unlocked) and snaps
   * to shadow-texel increments so panning never causes shadow edge shimmer.
   */
  private updateShadowFrustum(focusX: number, focusZ: number, force = false): void {
    if (!this.sunLight.castShadow) return;

    const maxHalf = this.isMobile ? 280 : 560;
    let cx = focusX;
    let cz = focusZ;
    let halfExtent = this.isMobile ? 260 : 420;

    if (Number.isFinite(this.unlockedMinX)) {
      const pad = 45;
      const sectorCx = (this.unlockedMinX + this.unlockedMaxX) * 0.5;
      const sectorCz = (this.unlockedMinZ + this.unlockedMaxZ) * 0.5;
      const sectorHalfX = (this.unlockedMaxX - this.unlockedMinX) * 0.5 + pad;
      const sectorHalfZ = (this.unlockedMaxZ - this.unlockedMinZ) * 0.5 + pad;
      const neededHalf = Math.max(sectorHalfX, sectorHalfZ);

      if (neededHalf <= maxHalf) {
        halfExtent = Math.max(160, neededHalf);
        cx = sectorCx;
        cz = sectorCz;
      } else {
        halfExtent = maxHalf;
        const clampMinX = this.unlockedMinX + maxHalf * 0.5;
        const clampMaxX = this.unlockedMaxX - maxHalf * 0.5;
        const clampMinZ = this.unlockedMinZ + maxHalf * 0.5;
        const clampMaxZ = this.unlockedMaxZ - maxHalf * 0.5;
        cx =
          clampMinX < clampMaxX
            ? THREE.MathUtils.clamp(focusX, clampMinX, clampMaxX)
            : sectorCx;
        cz =
          clampMinZ < clampMaxZ
            ? THREE.MathUtils.clamp(focusZ, clampMinZ, clampMaxZ)
            : sectorCz;
      }
    }

    const orthoHalf = halfExtent * 1.16;
    const mapSize = Math.max(256, this.sunLight.shadow.mapSize.x);
    const texelWorld = (orthoHalf * 2) / mapSize;
    cx = Math.round(cx / texelWorld) * texelWorld;
    cz = Math.round(cz / texelWorld) * texelWorld;

    if (
      !force &&
      !this.shadowBoundsDirty &&
      Math.abs(cx - this.lastShadowCenterX) < texelWorld * 0.5 &&
      Math.abs(cz - this.lastShadowCenterZ) < texelWorld * 0.5 &&
      Math.abs(orthoHalf - this.lastShadowHalfExtent) < 2
    ) {
      return;
    }

    this.lastShadowCenterX = cx;
    this.lastShadowCenterZ = cz;
    this.lastShadowHalfExtent = orthoHalf;
    this.shadowBoundsDirty = false;

    this.sunLight.target.position.set(cx, 0, cz);
    this.sunLight.position.set(
      cx + this.sunOffset.x,
      this.sunOffset.y,
      cz + this.sunOffset.z
    );
    this.sunLight.target.updateMatrix();
    this.sunLight.target.updateMatrixWorld(true);
    this.sunLight.updateMatrix();
    this.sunLight.updateMatrixWorld(true);

    const sc = this.sunLight.shadow.camera;
    sc.left = -orthoHalf;
    sc.right = orthoHalf;
    sc.top = orthoHalf;
    sc.bottom = -orthoHalf;
    sc.near = 120;
    sc.far = 1650;
    sc.updateProjectionMatrix();
    this.sunLight.shadow.normalBias = THREE.MathUtils.clamp(texelWorld * 0.7, 0.35, 1.2);
    this.renderer.shadowMap.needsUpdate = true;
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
    this.lastSimTimeSec = snapshot.simTimeSec ?? this.lastSimTimeSec;
    this.currentSimSpeed = snapshot.speed ?? 1;
    this.overlaysLayer.rebuildStopCandidates(roadGraph);
    if (this.overlayMode !== 'none' && (overlayAnalytics || this.overlayMode === 'traffic')) {
      this.overlaysLayer.rebuildOverlayMap(
        overlayAnalytics ?? [],
        this.overlayMode,
        roadGraph,
        this.effectiveMaxAnisotropy,
        !this.hasActiveBlueprintStops && !this.hasActiveEditOverlay,
        this.lastSimTimeSec,
        this.isMobile
      );
    }
    this.rebuildDebugGraphIfNeeded(roadGraph);
    this.syncStops(snapshot);
    this.syncDepots(snapshot);
    this.lineLayer.sync(roadGraph, lines, this.cameraRig.getZoomBand());

    this.overlaysLayer.syncNeighbors(snapshot.unlockableNeighbors);
    this.overlaysLayer.syncActiveEvents(snapshot.activeEvents);
  }

  setOverlayMode(
    mode: OverlayMapMode,
    analytics?: DemandCellAnalytics[],
    simTimeSec?: number
  ): void {
    this.overlayMode = mode;
    if (simTimeSec !== undefined) this.lastSimTimeSec = simTimeSec;
    const visible = mode !== 'none' && !this.hasActiveBlueprintStops && !this.hasActiveEditOverlay;
    this.overlaysLayer.setHeatmapVisible(visible);
    if (mode !== 'none' && (analytics || mode === 'traffic')) {
      this.overlaysLayer.rebuildOverlayMap(
        analytics ?? [],
        mode,
        this.currentRoadGraph,
        this.effectiveMaxAnisotropy,
        visible,
        this.lastSimTimeSec,
        this.isMobile
      );
    }
  }

  setBlueprintPreview(
    plannedStops: PlannedStopDraft[],
    forecast: BlueprintLineForecast | null,
    mode: TransitMode,
    previewColor?: string
  ): void {
    this.planMode = mode;
    if (this.blueprintHandle) {
      this.blueprintRoot.remove(this.blueprintHandle.group);
      this.blueprintHandle.dispose();
      this.blueprintHandle = null;
    }
    this.hasActiveBlueprintStops = plannedStops.length > 0;
    this.overlaysLayer.setHeatmapVisible(
      this.overlayMode !== 'none' && !this.hasActiveBlueprintStops && !this.hasActiveEditOverlay
    );

    if (plannedStops.length > 0) {
      this.blueprintHandle = buildBlueprintPreviewGroup(
        plannedStops,
        forecast,
        mode,
        this.currentRoadGraph,
        this.effectiveMaxAnisotropy,
        this.isMobile,
        previewColor
      );
      this.blueprintRoot.add(this.blueprintHandle.group);
      freezeStaticSubtree(this.blueprintHandle.group);
    }
    this.updateGhostStyle();
  }

  setLineEditDemandOverlay(overlay: LineEditDemandOverlay | null, mode?: TransitMode): void {
    if (mode) this.planMode = mode;
    if (this.blueprintHandle) {
      this.blueprintRoot.remove(this.blueprintHandle.group);
      this.blueprintHandle.dispose();
      this.blueprintHandle = null;
    }
    this.hasActiveEditOverlay = Boolean(overlay);
    this.overlaysLayer.setHeatmapVisible(
      this.overlayMode !== 'none' && !this.hasActiveBlueprintStops && !this.hasActiveEditOverlay
    );

    if (overlay) {
      this.blueprintHandle = buildLineEditDemandGroup(
        overlay,
        this.currentRoadGraph,
        this.effectiveMaxAnisotropy,
        this.isMobile
      );
      this.blueprintRoot.add(this.blueprintHandle.group);
      freezeStaticSubtree(this.blueprintHandle.group);
    }
    this.updateGhostStyle();
  }

  setLineLoadOverlay(analytics: LineDetailedAnalytics | null): void {
    if (this.lineLoadHandle) {
      this.lineLoadRoot.remove(this.lineLoadHandle.group);
      this.lineLoadHandle.dispose();
      this.lineLoadHandle = null;
    }
    this.lineLoadActiveLineId = analytics ? analytics.lineId : null;
    if (analytics) {
      this.lineLoadHandle = buildLineLoadOverlayGroup(analytics);
      this.lineLoadRoot.add(this.lineLoadHandle.group);
      freezeStaticSubtree(this.lineLoadHandle.group);
      this.lineLoadRoot.visible = !this.debugGraphVisible;
      this.lineLayer.setVisible(false);
    } else {
      this.lineLayer.setVisible(!this.debugGraphVisible);
    }
    for (const entry of this.busModels.values()) {
      entry.group.visible =
        !this.lineLoadActiveLineId || entry.lineId === this.lineLoadActiveLineId;
    }
  }

  pushVisualEvents(events: VisualEvent[]): void {
    this.popupLayer.pushVisualEvents(events);
  }

  setSelectedBus(busId: string | null, follow = false): void {
    this.selectedBusId = busId;
    const followId = busId && follow ? busId : null;
    const entry = followId ? this.busModels.get(followId) : undefined;
    this.cameraRig.setFollowBus(followId, entry ? { x: entry.x, z: entry.z } : undefined);
  }

  setFollowBus(follow: boolean): void {
    const followId = follow && this.selectedBusId ? this.selectedBusId : null;
    this.cameraRig.setFollowBus(followId);
  }

  private cabinHideWorldUi = true;
  private lastCabinCleanUi = false;

  setCabinView(enabled: boolean): void {
    if (enabled && this.selectedBusId) {
      const entry = this.busModels.get(this.selectedBusId);
      this.cameraRig.setFollowBus(
        this.selectedBusId,
        entry ? { x: entry.x, z: entry.z } : undefined
      );
      this.cameraRig.setCabinView(true);
    } else {
      this.cameraRig.setCabinView(false);
    }
    this.lodDirty = true;
  }

  setCabinHideWorldUi(hidden: boolean): void {
    this.cabinHideWorldUi = hidden;
    this.lodDirty = true;
  }

  setSelectedLineId(lineId: string | null): void {
    this.lineLayer.setSelectedLineId(lineId);
  }

  setHiddenLineIds(ids: ReadonlySet<string>): void {
    this.lineLayer.setHiddenLineIds(ids);
  }

  setDesirePreview(
    origin: { x: number; y: number } | null,
    targets: StopDesireTarget[]
  ): void {
    this.overlaysLayer.setDesirePreview(origin, targets);
  }

  setDesireArcsVisible(visible: boolean): void {
    this.userDesireArcsVisible = visible;
    this.overlaysLayer.setDesireArcsVisible(visible && this.effectsEnabled);
  }

  private markAllMaterialsNeedsUpdate(): void {
    const touched = new Set<THREE.Material>();
    this.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        const mat = obj.material;
        if (Array.isArray(mat)) {
          for (const m of mat) touched.add(m);
        } else if (mat) {
          touched.add(mat);
        }
      }
    });
    for (const m of touched) {
      m.needsUpdate = true;
    }
  }

  /**
   * Applies live graphics settings immediately without reloading the page or WebGL context.
   */
  applyGraphicsSettings(settings: GraphicsSettings): void {
    const nativeDpr = Math.max(1, window.devicePixelRatio || 1);
    // Strict 1.0x when renderScale === 1 (eliminates fractional OS scaling like 1.40625x)
    const targetDpr =
      settings.renderScale === 'max'
        ? nativeDpr
        : settings.renderScale === 1
          ? 1.0
          : settings.renderScale < 1
            ? settings.renderScale
            : Math.min(nativeDpr, settings.renderScale);

    if (Math.abs(this.renderer.getPixelRatio() - targetDpr) > 0.001) {
      this.renderer.setPixelRatio(targetDpr);
      this.onResize();
    }

    if (this.shadowQuality !== settings.shadows) {
      this.shadowQuality = settings.shadows;
      const enabled = settings.shadows !== 'off';
      this.renderer.shadowMap.enabled = enabled;
      this.sunLight.castShadow = enabled;
      this.voidMesh.receiveShadow = false;

      if (enabled) {
        const targetMapSize = this.isMobile
          ? 512
          : settings.shadows === 'high' && !this.isIntegratedGpu
            ? 2048
            : 1024;
        this.renderer.shadowMap.type = this.isMobile
          ? THREE.BasicShadowMap
          : THREE.PCFShadowMap;
        this.sunLight.shadow.mapSize.set(targetMapSize, targetMapSize);
      }

      if (this.sunLight.shadow.map) {
        this.sunLight.shadow.map.dispose();
        this.sunLight.shadow.map = null;
      }

      this.markAllMaterialsNeedsUpdate();
      this.shadowBoundsDirty = true;
      this.updateShadowFrustum(this.cameraRig.target.x, this.cameraRig.target.z, true);
      this.renderer.shadowMap.needsUpdate = true;
    }

    if (this.labelsDetail !== settings.labelsDetail) {
      this.labelsDetail = settings.labelsDetail;
      this.lodDirty = true;
    }

    this.effectsEnabled = settings.desireArcsAndEffects;
    this.overlaysLayer.setDesireArcsVisible(this.userDesireArcsVisible && this.effectsEnabled);
  }

  forceRebuildOverlay(analytics?: DemandCellAnalytics[], simTimeSec?: number): void {
    this.overlaysLayer.forceRebuildOverlay();
    if (this.overlayMode !== 'none') {
      this.setOverlayMode(this.overlayMode, analytics, simTimeSec ?? this.lastSimTimeSec);
    }
  }

  private buildStageTiming(buf: Float32Array, count: number): CpuStageTiming {
    return {
      avg: round2(computeWindowAvg(buf, count)),
      p95: round2(computeWindowPercentile(buf, this.perfScratch, count, 95)),
    };
  }

  private buildCpuBreakdown(count: number): SceneCpuBreakdown {
    return {
      cameraMs: this.buildStageTiming(this.winCameraMs, count),
      shadowFrustumMs: this.buildStageTiming(this.winShadowFrustumMs, count),
      lodMs: this.buildStageTiming(this.winLodMs, count),
      overlaysMs: this.buildStageTiming(this.winOverlaysMs, count),
      stopsMs: this.buildStageTiming(this.winStopsMs, count),
      busesMs: this.buildStageTiming(this.winBusesMs, count),
      popupsMs: this.buildStageTiming(this.winPopupsMs, count),
      renderSubmitMs: this.buildStageTiming(this.winRenderSubmitMs, count),
      totalCpuMs: this.buildStageTiming(this.winTotalCpuMs, count),
    };
  }

  getPerformanceStats(): ScenePerfStats {
    const now = performance.now();
    const cutoff = now - 10_000;
    let minFps = Infinity;
    for (let i = 0; i < this.fpsRingCount; i++) {
      if (this.fpsRingTime[i] >= cutoff) {
        const v = this.fpsRingVal[i];
        if (v < minFps) minFps = v;
      }
    }
    const currentFps = this.smoothedFrameMs > 0.1 ? 1000 / this.smoothedFrameMs : 0;
    const avgFps =
      this.avgFpsSamples > 0 ? this.avgFpsSum / this.avgFpsSamples : currentFps;

    const wCount = this.perfWinCount;
    let spikesOver33ms = 0;
    for (let i = 0; i < wCount; i++) {
      if (this.winRawFrameMs[i] > 33.3) spikesOver33ms += 1;
    }

    return {
      fps: currentFps,
      minFps10s: Number.isFinite(minFps) ? minFps : currentFps,
      maxFps: this.maxFpsObserved > 0 ? this.maxFpsObserved : currentFps,
      avgFps,
      frameMs: this.smoothedFrameMs,
      renderMs: this.smoothedRenderMs,
      gpuMs: this.smoothedGpuMs,
      frameP50Ms: round2(computeWindowPercentile(this.winRawFrameMs, this.perfScratch, wCount, 50)),
      frameP95Ms: round2(computeWindowPercentile(this.winRawFrameMs, this.perfScratch, wCount, 95)),
      frameP99Ms: round2(computeWindowPercentile(this.winRawFrameMs, this.perfScratch, wCount, 99)),
      spikesOver33ms,
      cpuBreakdown: this.buildCpuBreakdown(wCount),
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
      pixelRatio: this.renderer.getPixelRatio(),
    };
  }

  resetPerformanceMinMax(): void {
    this.fpsRingHead = 0;
    this.fpsRingCount = 0;
    this.maxFpsObserved = 0;
    this.avgFpsSum = 0;
    this.avgFpsSamples = 0;
  }

  private accumulateLayer(obj: THREE.Object3D, out: LayerBreakdownEntry): void {
    if (!obj.visible) return;

    if (obj instanceof THREE.InstancedMesh) {
      out.instancedMeshes += 1;
      out.visibleMeshes += 1;
      const geo = obj.geometry;
      const idx = geo.getIndex();
      const pos = geo.getAttribute('position');
      const trisPerInst = idx ? idx.count / 3 : pos ? pos.count / 3 : 0;
      out.triangles += Math.round(trisPerInst * obj.count);
      if (obj.castShadow) out.shadowCasters += 1;
      const mat = obj.material;
      if (Array.isArray(mat)) {
        if (mat.some((m) => m.transparent)) out.transparentCount += 1;
      } else if (mat && mat.transparent) {
        out.transparentCount += 1;
      }
    } else if (obj instanceof THREE.Mesh) {
      out.visibleMeshes += 1;
      const geo = obj.geometry;
      const idx = geo.getIndex();
      const pos = geo.getAttribute('position');
      const tris = idx ? idx.count / 3 : pos ? pos.count / 3 : 0;
      out.triangles += Math.round(tris);
      if (obj.castShadow) out.shadowCasters += 1;
      const mat = obj.material;
      if (Array.isArray(mat)) {
        if (mat.some((m) => m.transparent)) out.transparentCount += 1;
      } else if (mat && mat.transparent) {
        out.transparentCount += 1;
      }
    } else if (obj instanceof THREE.Sprite) {
      out.sprites += 1;
      out.triangles += 2;
      if (obj.material?.transparent) out.transparentCount += 1;
    }

    const children = obj.children;
    for (let i = 0; i < children.length; i++) {
      this.accumulateLayer(children[i], out);
    }
  }

  private measureLayer(...roots: THREE.Object3D[]): LayerBreakdownEntry {
    const entry: LayerBreakdownEntry = {
      visibleMeshes: 0,
      instancedMeshes: 0,
      sprites: 0,
      triangles: 0,
      shadowCasters: 0,
      transparentCount: 0,
    };
    for (const r of roots) {
      this.accumulateLayer(r, entry);
    }
    return entry;
  }

  collectPerfReport(): ScenePerfReport {
    const stats = this.getPerformanceStats();
    const perfWithMem = performance as Performance & {
      memory?: { usedJSHeapSize?: number };
    };
    const usedHeap = perfWithMem.memory?.usedJSHeapSize;
    const jsHeapMb =
      typeof usedHeap === 'number' && Number.isFinite(usedHeap)
        ? Math.round((usedHeap / (1024 * 1024)) * 10) / 10
        : null;

    return {
      timestamp: new Date().toISOString(),
      env: {
        gpuRenderer: this.gpuRendererName,
        viewport: {
          w: this.container.clientWidth || window.innerWidth,
          h: this.container.clientHeight || window.innerHeight,
        },
        canvas: {
          w: this.renderer.domElement.width,
          h: this.renderer.domElement.height,
        },
        nativeDpr: Math.max(1, window.devicePixelRatio || 1),
        effectiveDpr: round2(this.renderer.getPixelRatio()),
        antialias: this.antialiasEnabled,
        shadowQuality: this.shadowQuality,
        shadowMapSize: this.sunLight.castShadow ? this.sunLight.shadow.mapSize.x : 0,
        shadowAutoUpdate: this.renderer.shadowMap.autoUpdate,
        isMobile: this.isMobile,
        isIntegratedGpu: this.isIntegratedGpu,
        cameraDist: round2(this.cameraRig.getDistance()),
        cameraPitch: round2(this.cameraRig.getPitch()),
      },
      timings: {
        fps: round2(stats.fps),
        avgFps: round2(stats.avgFps),
        minFps10s: round2(stats.minFps10s),
        frameMs: round2(stats.frameMs),
        frameP50Ms: stats.frameP50Ms,
        frameP95Ms: stats.frameP95Ms,
        frameP99Ms: stats.frameP99Ms,
        spikesOver33ms: stats.spikesOver33ms,
        gpuMs: stats.gpuMs !== null ? round2(stats.gpuMs) : null,
        totalCpuMs: stats.cpuBreakdown.totalCpuMs.avg,
        totalCpuP95Ms: stats.cpuBreakdown.totalCpuMs.p95,
        cameraMs: stats.cpuBreakdown.cameraMs,
        shadowFrustumMs: stats.cpuBreakdown.shadowFrustumMs,
        lodMs: stats.cpuBreakdown.lodMs,
        overlaysMs: stats.cpuBreakdown.overlaysMs,
        stopsMs: stats.cpuBreakdown.stopsMs,
        busesMs: stats.cpuBreakdown.busesMs,
        popupsMs: stats.cpuBreakdown.popupsMs,
        renderSubmitMs: stats.cpuBreakdown.renderSubmitMs,
      },
      rendererInfo: {
        drawCalls: stats.drawCalls,
        triangles: stats.triangles,
        geometries: stats.geometries,
        textures: stats.textures,
        jsHeapMb,
      },
      layerBreakdown: {
        tilesRoot: this.measureLayer(this.tilesRoot),
        stopsRoot: this.measureLayer(this.stopsRoot),
        busesRoot: this.measureLayer(this.busesRoot),
        lineLayer: this.measureLayer(this.lineLayer.root),
        overlaysLayer: this.measureLayer(
          this.overlaysLayer.neighborsRoot,
          this.overlaysLayer.heatmapRoot,
          this.overlaysLayer.candidatesRoot,
          this.overlaysLayer.eventsRoot,
          this.overlaysLayer.desireLinesRoot
        ),
        popupLayer: this.measureLayer(this.popupLayer.root),
        voidMesh: this.measureLayer(this.voidMesh),
      },
    };
  }

  async runAutoBenchmark(
    onStage?: (stage: string, index: number, total: number) => void
  ): Promise<AutoBenchmarkResult> {
    if (this.benchmarkRunning) {
      throw new Error('Auto-benchmark is already running');
    }
    this.benchmarkRunning = true;

    const origDpr = this.renderer.getPixelRatio();
    const origShadowEnabled = this.renderer.shadowMap.enabled;
    const origCastShadow = this.sunLight.castShadow;
    const origLabelsDetail = this.labelsDetail;
    const origLinesVisible = this.lineLayer.root.visible;
    const buildingGroups: Array<{ obj: THREE.Object3D; visible: boolean }> = [];
    this.tilesRoot.traverse((obj) => {
      if (obj.name === 'tile_buildings') {
        buildingGroups.push({ obj, visible: obj.visible });
      }
    });

    const stageNames = [
      'baseline',
      'shadows_off',
      'dpr_half',
      'labels_poi_off',
      'buildings_off',
      'lines_off',
    ] as const;

    const results: BenchmarkStageResult[] = [];
    let baselineReport: ScenePerfReport | null = null;

    const waitMs = (ms: number) =>
      new Promise<void>((resolve) => {
        window.setTimeout(resolve, ms);
      });

    try {
      for (let i = 0; i < stageNames.length; i++) {
        if (this.disposed) break;
        const stage = stageNames[i];
        onStage?.(stage, i, stageNames.length);

        // Apply stage override
        if (stage === 'shadows_off' && origShadowEnabled) {
          this.renderer.shadowMap.enabled = false;
          this.renderer.shadowMap.needsUpdate = false;
          this.sunLight.castShadow = false;
          this.markAllMaterialsNeedsUpdate();
          this.renderer.compile(this.scene, this.camera);
        } else if (stage === 'dpr_half') {
          this.renderer.setPixelRatio(0.5);
          this.onResize();
        } else if (stage === 'labels_poi_off') {
          this.labelsDetail = 'hidden';
          this.lodDirty = true;
        } else if (stage === 'buildings_off') {
          for (const b of buildingGroups) b.obj.visible = false;
          if (this.sunLight.castShadow) this.renderer.shadowMap.needsUpdate = true;
        } else if (stage === 'lines_off') {
          this.lineLayer.setVisible(false);
        }

        // 200ms warmup
        await waitMs(200);
        if (this.disposed) break;

        // 800ms metric collection
        this.benchFrameCount = 0;
        this.benchRawFrameMsSum = 0;
        this.benchTotalCpuSum = 0;
        this.benchGpuSum = 0;
        this.benchGpuCount = 0;
        this.benchDrawCallsSum = 0;
        this.benchTrianglesSum = 0;
        this.benchCollecting = true;

        await waitMs(800);
        this.benchCollecting = false;
        if (this.disposed) break;

        const frames = this.benchFrameCount;
        const avgFps =
          frames > 0 && this.benchRawFrameMsSum > 0
            ? round2((frames * 1000) / this.benchRawFrameMsSum)
            : 0;
        const sampleCount = Math.min(frames, this.benchRawFrames.length);
        const p95FrameMs = round2(
          computeWindowPercentile(this.benchRawFrames, this.benchScratch, sampleCount, 95)
        );
        const totalCpuMs = frames > 0 ? round2(this.benchTotalCpuSum / frames) : 0;
        const gpuMs =
          this.benchGpuCount > 0 ? round2(this.benchGpuSum / this.benchGpuCount) : null;
        const drawCalls = frames > 0 ? Math.round(this.benchDrawCallsSum / frames) : 0;
        const triangles = frames > 0 ? Math.round(this.benchTrianglesSum / frames) : 0;

        results.push({
          stage,
          avgFps,
          p95FrameMs,
          totalCpuMs,
          gpuMs,
          drawCalls,
          triangles,
        });

        if (stage === 'baseline') {
          baselineReport = this.collectPerfReport();
        }

        // Restore stage override before next stage
        if (stage === 'shadows_off' && origShadowEnabled) {
          this.renderer.shadowMap.enabled = origShadowEnabled;
          this.sunLight.castShadow = origCastShadow;
          this.markAllMaterialsNeedsUpdate();
          this.renderer.shadowMap.needsUpdate = true;
          this.renderer.compile(this.scene, this.camera);
        } else if (stage === 'dpr_half') {
          this.renderer.setPixelRatio(origDpr);
          this.onResize();
        } else if (stage === 'labels_poi_off') {
          this.labelsDetail = origLabelsDetail;
          this.lodDirty = true;
        } else if (stage === 'buildings_off') {
          for (const b of buildingGroups) b.obj.visible = b.visible;
          if (this.sunLight.castShadow) this.renderer.shadowMap.needsUpdate = true;
        } else if (stage === 'lines_off') {
          this.lineLayer.setVisible(origLinesVisible);
        }
      }
    } finally {
      this.benchCollecting = false;
      this.benchmarkRunning = false;

      if (!this.disposed) {
        if (Math.abs(this.renderer.getPixelRatio() - origDpr) > 0.001) {
          this.renderer.setPixelRatio(origDpr);
          this.onResize();
        }
        if (
          this.renderer.shadowMap.enabled !== origShadowEnabled ||
          this.sunLight.castShadow !== origCastShadow
        ) {
          this.renderer.shadowMap.enabled = origShadowEnabled;
          this.sunLight.castShadow = origCastShadow;
          this.markAllMaterialsNeedsUpdate();
        }
        this.labelsDetail = origLabelsDetail;
        this.lodDirty = true;
        for (const b of buildingGroups) b.obj.visible = b.visible;
        this.lineLayer.setVisible(origLinesVisible);
        this.shadowBoundsDirty = true;
        this.updateShadowFrustum(this.cameraRig.target.x, this.cameraRig.target.z, true);
        if (this.sunLight.castShadow) {
          this.renderer.shadowMap.needsUpdate = true;
        }
      }
    }

    return {
      report: baselineReport ?? this.collectPerfReport(),
      benchmark: results,
    };
  }

  setDebugGraphVisible(visible: boolean): void {
    this.debugGraphVisible = visible;
    this.debugGraphRoot.visible = visible;
    this.debugProbeRoot.visible = visible;
    this.lineLoadRoot.visible = !visible;
    this.lineLayer.setVisible(!visible && !this.lineLoadHandle);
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

  setTool(tool: InteractionTool): void {
    this.tool = tool;
    const isPlacing =
      tool === 'place_bus_stop' ||
      tool === 'place_tram_stop' ||
      tool === 'plan_line' ||
      tool === 'edit_line';
    this.overlaysLayer.setCandidatesVisible(false);
    if (isPlacing) {
      this.updateGhostStyle();
    } else {
      this.hoverGhostGroup.visible = false;
      this.lastHoverDesireKey = null;
      this.callbacks.onHoverStopPlacement?.(null);
    }
    if (tool !== 'place_depot') {
      this.pendingDepotCandidate = null;
      this.renderDepotPreview(null, false);
    }
  }

  setPendingDepotPreview(candidate: DepotCandidateEval | null): void {
    this.pendingDepotCandidate = candidate;
    this.renderDepotPreview(candidate, Boolean(candidate));
  }

  private renderDepotPreview(candidate: DepotCandidateEval | null, locked: boolean): void {
    const sig = candidate?.buildingId
      ? `${candidate.buildingId}|${candidate.ok ? '1' : '0'}|${locked ? 'L' : 'H'}`
      : 'none';
    if (this.depotPreviewHandle && this.depotPreviewHandle.signature === sig) return;
    if (this.depotPreviewHandle) {
      this.depotPreviewRoot.remove(this.depotPreviewHandle.group);
      this.depotPreviewHandle.dispose();
      this.depotPreviewHandle = null;
    }
    if (!candidate || !candidate.footprint || candidate.footprint.length < 3) return;

    const group = new THREE.Group();
    const disposables: Array<() => void> = [];
    const pts = candidate.footprint;
    const shape = new THREE.Shape();
    shape.moveTo(pts[0].x, -pts[0].y);
    for (let i = 1; i < pts.length; i++) {
      shape.lineTo(pts[i].x, -pts[i].y);
    }
    shape.closePath();

    const h = Math.max(5.5, (candidate.heightMeters ?? 8) + 1.0);
    const geo = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false });
    geo.rotateX(-Math.PI / 2);
    const color = candidate.ok ? (locked ? 0xfbbf24 : 0x10b981) : 0xf43f5e;
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: locked ? 0.58 : 0.42,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.y = 0.25;
    mesh.renderOrder = 24;
    group.add(mesh);

    const edgesGeo = new THREE.EdgesGeometry(geo);
    const edgesMat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.95 });
    const edges = new THREE.LineSegments(edgesGeo, edgesMat);
    edges.position.y = 0.28;
    edges.renderOrder = 25;
    group.add(edges);

    disposables.push(() => {
      geo.dispose();
      mat.dispose();
      edgesGeo.dispose();
      edgesMat.dispose();
    });

    this.depotPreviewRoot.add(group);
    this.depotPreviewHandle = {
      group,
      signature: sig,
      dispose: () => {
        for (const fn of disposables) fn();
      },
    };
  }

  setSelectedStopId(stopId: string | null): void {
    this.selectedStopId = stopId;
  }

  zoomBy(factor: number): void {
    this.cameraRig.zoomBy(factor);
  }

  focusPoint(x: number, y: number, dist?: number): void {
    this.cameraRig.focusPoint(x, y, dist);
  }

  showSearchPin(x: number, y: number, durationSec = 5.5): void {
    this.searchPinGroup.position.set(x, 0, y);
    this.searchPinGroup.visible = true;
    this.searchPinRemainingSec = durationSec;
    refreshFrozenSubtree(this.searchPinGroup);
  }

  resetCamera(): void {
    this.cameraRig.reset();
  }

  rotateCameraBy(deltaRad: number): void {
    this.cameraRig.rotateYawBy(deltaRad);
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
    freezeStaticSubtree(this.debugGraphHandle.group);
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
    freezeStaticSubtree(this.debugProbeHandle.group);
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

  private updateGhostStyle(isValid = true): void {
    const isTram =
      this.tool === 'place_tram_stop' ||
      ((this.tool === 'plan_line' || this.tool === 'edit_line') && this.planMode === 'tram');
    const isTrolley =
      (this.tool === 'plan_line' || this.tool === 'edit_line') && this.planMode === 'trolleybus';
    if (!isValid) {
      this.ghostBayMat.color.setHex(0xef4444);
      this.ghostArrowMat.color.setHex(0xfca5a5);
    } else {
      this.ghostBayMat.color.setHex(isTram ? 0xf59e0b : isTrolley ? 0x10b981 : 0x38bdf8);
      this.ghostArrowMat.color.setHex(isTram ? 0xfde68a : isTrolley ? 0x6ee7b7 : 0x7dd3fc);
    }
    const camDist = this.cameraRig.getDistance();
    const bodyScale = THREE.MathUtils.clamp(1.0 + Math.max(0, camDist - 220) / 760, 1.0, 2.15);
    this.hoverGhostGroup.scale.set((isTram ? 1.25 : 1.0) * bodyScale, bodyScale, bodyScale);
    refreshFrozenSubtree(this.hoverGhostGroup);
  }

  private computeStopPairContext(
    stop: GameHudSnapshot['stops'][number]
  ): StopPairLabelContext | null {
    if (!stop.pairedStopId) return null;
    const twin = this.latestStops.get(stop.pairedStopId);
    if (!twin) return null;

    const selfIsReverse = /\(обр\.\)\s*$/i.test(stop.name);
    const twinIsReverse = /\(обр\.\)\s*$/i.test(twin.name);
    const isPrimary =
      selfIsReverse !== twinIsReverse ? !selfIsReverse : stop.id < twin.id;

    const buf = this.stopPairCtxBuf;
    buf.isPaired = true;
    buf.isPrimary = isPrimary;
    buf.midCurbX = (stop.curbX + twin.curbX) * 0.5;
    buf.midCurbY = (stop.curbY + twin.curbY) * 0.5;
    buf.combinedWaiting = stop.waitingCount + twin.waitingCount;
    buf.combinedOvercrowded =
      stop.waitingCount >= Math.round(stop.capacity * 0.72) ||
      twin.waitingCount >= Math.round(twin.capacity * 0.72);
    return buf;
  }

  private syncStops(snapshot: GameHudSnapshot): void {
    let stopsChanged = false;
    const activeIds = new Set(snapshot.stops.map((s) => s.id));
    for (const [id, handle] of this.stopModels.entries()) {
      if (!activeIds.has(id)) {
        this.stopsRoot.remove(handle.group);
        this.stopsRoot.remove(handle.hitProxy);
        handle.dispose();
        this.stopModels.delete(id);
        this.latestStops.delete(id);
        stopsChanged = true;
      }
    }

    // Populate latestStops first so paired stop lookups see fresh counts & positions for both twins
    for (const stop of snapshot.stops) {
      this.latestStops.set(stop.id, stop);
    }

    const camDist = this.cameraRig.getDistance();
    for (const stop of snapshot.stops) {
      let handle = this.stopModels.get(stop.id);
      if (!handle) {
        handle = buildStopModel(stop, this.stopPool);
        this.stopModels.set(stop.id, handle);
        this.stopsRoot.add(handle.group);
        this.stopsRoot.add(handle.hitProxy);
        stopsChanged = true;
      }
      handle.updateState(
        stop,
        this.hoveredStopId === stop.id,
        this.selectedStopId === stop.id,
        this.elapsedSec,
        camDist,
        this.effectsEnabled,
        this.computeStopPairContext(stop)
      );
    }

    if (stopsChanged && this.sunLight.castShadow) {
      this.renderer.shadowMap.needsUpdate = true;
    }
  }

  private syncDepots(snapshot: GameHudSnapshot): void {
    const depots = snapshot.depots ?? [];
    this.occupiedDepotBuildingIds.clear();
    for (const d of depots) {
      if (d.buildingId) this.occupiedDepotBuildingIds.add(d.buildingId);
    }

    const activeIds = new Set(depots.map((d) => d.id));
    for (const [id, entry] of this.depotModels.entries()) {
      if (!activeIds.has(id)) {
        this.depotsRoot.remove(entry.group);
        entry.dispose();
        this.depotModels.delete(id);
      }
    }

    for (const d of depots) {
      const color =
        d.companyId === snapshot.companyId
          ? snapshot.companyColor
          : snapshot.competitors.find((c) => c.id === d.companyId)?.color ?? '#38bdf8';
      const signature = `${d.name}|${d.level}|${d.parkedCount}|${d.capacity}|${color}|${Math.round(d.x)}|${Math.round(d.y)}|${d.buildingId ?? ''}`;
      const existing = this.depotModels.get(d.id);
      if (existing && existing.signature === signature) continue;
      if (existing) {
        this.depotsRoot.remove(existing.group);
        existing.dispose();
      }

      const group = new THREE.Group();
      const disposables: Array<() => void> = [];
      let labelHeight = 14;

      if (d.footprint && d.footprint.length >= 3) {
        // Converted existing building: extrude its exact OSM footprint slightly taller so it cleanly wraps the building
        const shape = new THREE.Shape();
        shape.moveTo(d.footprint[0].x, -d.footprint[0].y);
        for (let i = 1; i < d.footprint.length; i++) {
          shape.lineTo(d.footprint[i].x, -d.footprint[i].y);
        }
        shape.closePath();

        const h = Math.max(6.5, (d.heightMeters ?? 8) + 0.9 + (d.level - 1) * 0.6);
        labelHeight = h + 9.5;

        const bodyGeo = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false });
        bodyGeo.rotateX(-Math.PI / 2);
        const bodyMat = new THREE.MeshStandardMaterial({
          color: 0x0f172a,
          roughness: 0.6,
          metalness: 0.3,
        });
        const body = new THREE.Mesh(bodyGeo, bodyMat);
        body.position.y = 0.2;
        body.castShadow = true;
        body.receiveShadow = true;
        group.add(body);

        const roofGeo = new THREE.ShapeGeometry(shape);
        roofGeo.rotateX(-Math.PI / 2);
        const roofMat = new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.85,
        });
        const roof = new THREE.Mesh(roofGeo, roofMat);
        roof.position.y = h + 0.28;
        group.add(roof);

        const edgesGeo = new THREE.EdgesGeometry(bodyGeo);
        const edgesMat = new THREE.LineBasicMaterial({ color: 0xfbbf24 });
        const edges = new THREE.LineSegments(edgesGeo, edgesMat);
        edges.position.y = 0.24;
        group.add(edges);

        disposables.push(() => {
          bodyGeo.dispose();
          bodyMat.dispose();
          roofGeo.dispose();
          roofMat.dispose();
          edgesGeo.dispose();
          edgesMat.dispose();
        });
      } else {
        // Fallback compact hall for legacy depots without footprint
        group.position.set(d.x, 0, d.y);
        const hallW = 16 + (d.level - 1) * 2.5;
        const hallH = 5.8 + (d.level - 1) * 0.7;
        labelHeight = hallH + 9.5;
        const hallGeo = new THREE.BoxGeometry(hallW, hallH, 11);
        const hallMat = new THREE.MeshStandardMaterial({
          color: 0x0f172a,
          roughness: 0.65,
          metalness: 0.25,
        });
        const hall = new THREE.Mesh(hallGeo, hallMat);
        hall.position.set(0, hallH * 0.5 + 0.35, -1);
        group.add(hall);
        const stripeGeo = new THREE.BoxGeometry(hallW + 0.4, 0.7, 11.4);
        const stripeMat = new THREE.MeshBasicMaterial({ color });
        const stripe = new THREE.Mesh(stripeGeo, stripeMat);
        stripe.position.set(0, hallH + 0.55, -1);
        group.add(stripe);
        disposables.push(() => {
          hallGeo.dispose();
          hallMat.dispose();
          stripeGeo.dispose();
          stripeMat.dispose();
        });
      }

      // Floating depot label sprite
      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 68;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = 'rgba(10, 17, 32, 0.94)';
      ctx.strokeStyle = color;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.roundRect(4, 4, 248, 60, 14);
      ctx.fill();
      ctx.stroke();
      ctx.font = '800 22px "Inter", system-ui, sans-serif';
      ctx.fillStyle = '#f8fafc';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${d.name} (L${d.level})`, 128, 25);
      ctx.font = '700 18px "JetBrains Mono", monospace';
      ctx.fillStyle = '#fde68a';
      ctx.fillText(`В депо: ${d.parkedCount} / ${d.capacity}`, 128, 49);

      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      const spMat = new THREE.SpriteMaterial({
        map: tex,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(spMat);
      if (d.footprint && d.footprint.length >= 3) {
        sprite.position.set(d.x, labelHeight, d.y);
      } else {
        sprite.position.set(0, labelHeight, 0);
      }
      sprite.scale.set(28, 7.5, 1);
      sprite.renderOrder = 26;
      group.add(sprite);
      disposables.push(() => {
        tex.dispose();
        spMat.dispose();
      });

      this.depotsRoot.add(group);
      this.depotModels.set(d.id, {
        group,
        signature,
        dispose: () => {
          for (const fn of disposables) fn();
        },
      });
    }
  }

  private updateStops60Fps(): void {
    const camDist = this.cameraRig.getDistance();
    for (const [id, handle] of this.stopModels.entries()) {
      const stop = this.latestStops.get(id);
      if (!stop) continue;
      handle.updateState(
        stop,
        this.hoveredStopId === id,
        this.selectedStopId === id,
        this.elapsedSec,
        camDist,
        this.effectsEnabled,
        this.computeStopPairContext(stop)
      );
    }
  }

  private updateBuses60Fps(dt: number): void {
    this.animClockSec += dt;
    const poses = this.getLiveBusPoses();
    const aliveIds = this.aliveBusIdsBuf;
    aliveIds.clear();
    const smooth = 1 - Math.exp(-14 * dt);
    const camDist = this.cameraRig.getDistance();
    const cabinBusId = this.cameraRig.isCabinViewActive()
      ? this.cameraRig.getFollowBusId()
      : null;
    const showHeadlightBeams = camDist <= 520;
    const interiorLodDist = this.isMobile ? 105 : 130;
    const interiorLodDistSq = interiorLodDist * interiorLodDist;
    const allowAnyInterior = camDist <= interiorLodDist;
    const camX = this.camera.position.x;
    const camY = this.camera.position.y;
    const camZ = this.camera.position.z;
    const suspensionActive =
      this.effectsEnabled &&
      camDist <= SUSPENSION_LOD_MAX_CAM_DIST &&
      this.currentSimSpeed <= 1;
    const rigAnimBaseActive =
      (camDist <= SUSPENSION_LOD_MAX_CAM_DIST || cabinBusId !== null) &&
      this.currentSimSpeed <= 2;

    const bodyScale = THREE.MathUtils.clamp(1.0 + Math.max(0, camDist - 160) / 260, 1.0, 5.2);
    const badgeScale = THREE.MathUtils.clamp(camDist / 255, 0.34, 5.8);

    for (const p of poses) {
      aliveIds.add(p.id);
      let entry = this.busModels.get(p.id);
      let newlyCreated = false;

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
        const hitProxy = new THREE.Mesh(this.busHitGeo, this.busHitMat);
        hitProxy.position.set(0, 2.5, 0);
        hitProxy.matrixAutoUpdate = false;
        hitProxy.updateMatrix();
        hitProxy.userData = { busId: p.id };
        built.bodyGroup.add(hitProxy);
        built.badgeSprite.userData = { busId: p.id };

        const selectionRing = new THREE.Mesh(this.busSelRingGeo, this.busSelRingMat);
        selectionRing.position.set(0, 0.25, 0);
        selectionRing.visible = false;
        selectionRing.renderOrder = 22;
        built.group.add(selectionRing);

        built.bodyGroup.rotation.order = 'YXZ';
        built.sprungGroup.rotation.order = 'YXZ';

        const initialY = p.layer && p.layer > 0 ? 0.35 + p.layer * 0.4 : 0.45;
        let phaseHash = 0;
        for (let ci = 0; ci < p.id.length; ci++) {
          phaseHash = (phaseHash * 31 + p.id.charCodeAt(ci)) | 0;
        }
        entry = {
          id: p.id,
          lineId: p.lineId,
          modelId: p.modelId,
          lineColor: p.lineColor,
          lineCode: p.lineCode,
          group: built.group,
          bodyGroup: built.bodyGroup,
          chassisGroup: built.chassisGroup,
          sprungGroup: built.sprungGroup,
          badgeSprite: built.badgeSprite,
          hitProxy,
          selectionRing,
          headlightBeamMesh: built.headlightBeamMesh,
          updateLoad: built.updateLoad,
          setInteriorVisible: built.setInteriorVisible,
          setDoorOpen: built.setDoorOpen,
          setSignals: built.setSignals,
          dispose: () => {
            built.dispose();
          },
          x: p.x,
          y: initialY,
          z: p.y,
          angle: p.angle,
          speedMps: p.speedMps ?? 0,
          roll: 0,
          pitch: 0,
          rollVel: 0,
          pitchVel: 0,
          doorOpen: 0,
          signalPhase: (Math.abs(phaseHash) % 100) * 0.01,
        };
        this.busModels.set(p.id, entry);
        this.busesRoot.add(entry.group);
        newlyCreated = true;
      }

      entry.lineId = p.lineId;
      const shouldBeVisible =
        !this.lineLoadActiveLineId || p.lineId === this.lineLoadActiveLineId;
      if (entry.group.visible !== shouldBeVisible) {
        entry.group.visible = shouldBeVisible;
      }

      if (entry.headlightBeamMesh && entry.headlightBeamMesh.visible !== showHeadlightBeams) {
        entry.headlightBeamMesh.visible = showHeadlightBeams;
      }

      const isCabinBus = cabinBusId === p.id;
      if (isCabinBus) {
        entry.setInteriorVisible(true);
      } else if (allowAnyInterior && shouldBeVisible) {
        const dx = entry.x - camX;
        const dy = entry.y - camY;
        const dz = entry.z - camZ;
        entry.setInteriorVisible(dx * dx + dy * dy + dz * dz <= interiorLodDistSq);
      } else {
        entry.setInteriorVisible(false);
      }

      const badgeShouldBeVisible = !isCabinBus && !(cabinBusId !== null && this.cabinHideWorldUi);
      if (entry.badgeSprite.visible !== badgeShouldBeVisible) {
        entry.badgeSprite.visible = badgeShouldBeVisible;
      }

      entry.updateLoad(p.occupancy, p.capacity);

      const prevX = entry.x;
      const prevY = entry.y;
      const prevZ = entry.z;
      const prevAngle = entry.angle;
      const prevRoll = entry.roll;
      const prevPitch = entry.pitch;
      const prevBodyScale = entry.bodyGroup.scale.x;
      const prevBadgeScale = entry.badgeSprite.scale.y;

      const targetY = p.layer && p.layer > 0 ? 0.35 + p.layer * 0.4 : 0.45;
      entry.x += (p.x - entry.x) * smooth;
      entry.y += (targetY - entry.y) * smooth;
      entry.z += (p.y - entry.z) * smooth;

      let dAngle = p.angle - entry.angle;
      while (dAngle > Math.PI) dAngle -= Math.PI * 2;
      while (dAngle < -Math.PI) dAngle += Math.PI * 2;
      const angleSmooth = 1 - Math.exp(-11 * dt);
      const stepAngle = dAngle * angleSmooth;
      entry.angle += stepAngle;

      const safeDt = Math.min(0.05, Math.max(0.004, dt));
      const liveSpeed = p.speedMps ?? entry.speedMps;
      const accelMps2 = THREE.MathUtils.clamp((liveSpeed - entry.speedMps) / safeDt, -6.0, 6.0);
      const yawRate = THREE.MathUtils.clamp(stepAngle / safeDt, -2.2, 2.2);

      // Strict-LOD procedural spring-damper suspension applied ONLY to sprungGroup
      // (wheels/bogies in chassisGroup stay flat on Y=0 and never dip into asphalt).
      if (suspensionActive) {
        entry.speedMps += (liveSpeed - entry.speedMps) * (1 - Math.exp(-12 * safeDt));

        const isRail = p.mode === 'tram';
        const targetRoll = isRail
          ? 0
          : THREE.MathUtils.clamp(
              -yawRate * entry.speedMps * 0.0095,
              -SUSPENSION_MAX_ROLL_RAD,
              SUSPENSION_MAX_ROLL_RAD
            );
        const targetPitch = THREE.MathUtils.clamp(
          accelMps2 * (isRail ? 0.0028 : 0.0072),
          -SUSPENSION_MAX_PITCH_RAD,
          SUSPENSION_MAX_PITCH_RAD
        );

        const rollAcc =
          (targetRoll - entry.roll) * SUSPENSION_ROLL_K - entry.rollVel * SUSPENSION_ROLL_C;
        entry.rollVel += rollAcc * safeDt;
        entry.roll = THREE.MathUtils.clamp(
          entry.roll + entry.rollVel * safeDt,
          -SUSPENSION_MAX_ROLL_RAD,
          SUSPENSION_MAX_ROLL_RAD
        );

        const pitchAcc =
          (targetPitch - entry.pitch) * SUSPENSION_PITCH_K - entry.pitchVel * SUSPENSION_PITCH_C;
        entry.pitchVel += pitchAcc * safeDt;
        entry.pitch = THREE.MathUtils.clamp(
          entry.pitch + entry.pitchVel * safeDt,
          -SUSPENSION_MAX_PITCH_RAD,
          SUSPENSION_MAX_PITCH_RAD
        );
      } else {
        entry.speedMps = p.speedMps ?? 0;
        entry.roll = 0;
        entry.pitch = 0;
        entry.rollVel = 0;
        entry.pitchVel = 0;
      }

      // Close-LOD doors, brake lights & ~1.6Hz turn signals (zero allocations, culled at far LOD)
      if (rigAnimBaseActive && shouldBeVisible && (isCabinBus || camDist <= SUSPENSION_LOD_MAX_CAM_DIST)) {
        const isDwelling = p.isDwelling ?? (p.dwelling && !p.holding);
        const doorTarget = isDwelling ? 1 : 0;
        const doorStep = Math.min(1, safeDt * 1.85);
        const nextDoor =
          entry.doorOpen < doorTarget
            ? Math.min(doorTarget, entry.doorOpen + doorStep)
            : Math.max(doorTarget, entry.doorOpen - doorStep);
        if (Math.abs(nextDoor - entry.doorOpen) > 1e-4) {
          entry.doorOpen = nextDoor;
          entry.setDoorOpen(nextDoor);
        }

        const brakeOn = isDwelling || liveSpeed < 0.35 || accelMps2 < -0.65;
        const wantRight = isDwelling || yawRate > 0.32;
        const wantLeft = !isDwelling && yawRate < -0.32;
        const blinkOn = ((this.animClockSec + entry.signalPhase) * 1.6) % 1 < 0.5;
        entry.setSignals(wantLeft && blinkOn, wantRight && blinkOn, brakeOn);
      } else {
        if (entry.doorOpen > 0) {
          entry.doorOpen = 0;
          entry.setDoorOpen(0);
        }
        entry.setSignals(false, false, false);
      }

      const isSelected = this.selectedBusId === p.id && !isCabinBus;
      const selChanged = entry.selectionRing.visible !== isSelected;
      entry.selectionRing.visible = isSelected;

      const effectiveBodyScale = isCabinBus ? 1.0 : bodyScale;
      const nextBadgeH = 7.6 * badgeScale;
      const moved =
        newlyCreated ||
        selChanged ||
        Math.abs(entry.x - prevX) > 1e-4 ||
        Math.abs(entry.y - prevY) > 1e-4 ||
        Math.abs(entry.z - prevZ) > 1e-4 ||
        Math.abs(entry.angle - prevAngle) > 1e-4 ||
        Math.abs(entry.roll - prevRoll) > 1e-4 ||
        Math.abs(entry.pitch - prevPitch) > 1e-4 ||
        Math.abs(effectiveBodyScale - prevBodyScale) > 1e-4 ||
        Math.abs(nextBadgeH - prevBadgeScale) > 1e-3;

      if (moved) {
        entry.group.position.set(entry.x, entry.y, entry.z);
        entry.bodyGroup.rotation.y = -entry.angle;
        entry.bodyGroup.scale.setScalar(effectiveBodyScale);
        entry.sprungGroup.rotation.x = entry.roll;
        entry.sprungGroup.rotation.z = entry.pitch;

        if (isSelected) {
          entry.selectionRing.scale.setScalar(effectiveBodyScale);
        }

        entry.badgeSprite.position.set(
          0,
          4.4 * effectiveBodyScale + 4.4 * Math.min(badgeScale, 4.5),
          0
        );
        entry.badgeSprite.scale.set(22.5 * badgeScale, nextBadgeH, 1);
        // Targeted matrix update ONLY for moving/scaled vehicles (scene matrixWorldAutoUpdate is false)
        entry.group.updateMatrixWorld(true);
      }

      if (isCabinBus) {
        if (!moved) {
          entry.group.updateMatrixWorld(true);
        }
        this.cameraRig.updateCabinPose(
          dt,
          entry.sprungGroup.matrixWorld,
          getVehicleCabinCamera(entry.modelId)
        );
      }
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

  private pickBusAtPointer(groundPt?: THREE.Vector3 | null, isTouch = false): string | null {
    const targets: THREE.Object3D[] = [];
    for (const entry of this.busModels.values()) {
      targets.push(entry.hitProxy, entry.badgeSprite);
    }
    if (targets.length === 0) return null;
    const hits = this.raycaster.intersectObjects(targets, false);
    if (hits.length > 0 && hits[0].object.userData?.busId) {
      return hits[0].object.userData.busId as string;
    }
    if (isTouch && groundPt) {
      const hitRadius = THREE.MathUtils.clamp(this.cameraRig.getDistance() * 0.036, 11, 28);
      let bestId: string | null = null;
      let bestDist = hitRadius;
      for (const entry of this.busModels.values()) {
        const d = Math.hypot(entry.x - groundPt.x, entry.z - groundPt.z);
        if (d < bestDist) {
          bestDist = d;
          bestId = entry.id;
        }
      }
      return bestId;
    }
    return null;
  }

  private pickStopAtPointer(groundPt?: THREE.Vector3 | null, isTouch = false): string | null {
    const proxies: THREE.Object3D[] = [];
    for (const h of this.stopModels.values()) proxies.push(h.hitProxy);
    if (proxies.length === 0) return null;
    const hits = this.raycaster.intersectObjects(proxies, false);
    if (hits.length > 0) {
      if (groundPt) {
        let bestId: string | null = null;
        let bestCurbDist = Infinity;
        for (const hit of hits) {
          const sid = hit.object.userData?.stopId as string | undefined;
          if (!sid) continue;
          const st = this.latestStops.get(sid);
          const dCurb = st
            ? Math.hypot(st.curbX - groundPt.x, st.curbY - groundPt.z)
            : hit.distance;
          if (dCurb < bestCurbDist) {
            bestCurbDist = dCurb;
            bestId = sid;
          }
        }
        if (bestId) {
          const picked = this.latestStops.get(bestId);
          if (picked?.pairedStopId) {
            const twin = this.latestStops.get(picked.pairedStopId);
            if (twin) {
              const dTwin = Math.hypot(twin.curbX - groundPt.x, twin.curbY - groundPt.z);
              if (dTwin + 0.25 < bestCurbDist) {
                return twin.id;
              }
            }
          }
          return bestId;
        }
      }
      if (hits[0].object.userData?.stopId) {
        return hits[0].object.userData.stopId as string;
      }
    }
    if (isTouch && groundPt) {
      const hitRadius = THREE.MathUtils.clamp(this.cameraRig.getDistance() * 0.038, 12, 30);
      let bestId: string | null = null;
      let bestDist = hitRadius;
      for (const stop of this.latestStops.values()) {
        const d = Math.hypot(stop.curbX - groundPt.x, stop.curbY - groundPt.z);
        if (d < bestDist) {
          bestDist = d;
          bestId = stop.id;
        }
      }
      return bestId;
    }
    return null;
  }

  /**
   * During line planning/editing, if the cursor hits an unpaired stop's wide hitProxy
   * while actually pointing on the opposite curb of a two-way street, yield to road placement
   * so the player can place the paired opposite-direction stop instead of duplicating the first one.
   */
  private resolvePlacementStopHover(
    rawStopId: string | null,
    groundPt: THREE.Vector3 | null,
    proj: RoadProjectionResult | null
  ): string | null {
    if (!rawStopId || !groundPt || !proj) return rawStopId;
    const stop = this.latestStops.get(rawStopId);
    if (!stop || !proj.isValidStopSpot) return rawStopId;

    const sameCorridorLimit = proj.isOneWay ? 32 : 20;
    const sameRoadSpot = Math.hypot(proj.snapX - stop.x, proj.snapY - stop.y) < sameCorridorLimit;
    const oppositeHeading = Math.cos(proj.headingRad - stop.headingRad) < -0.5;
    const differentCurb = Math.hypot(proj.curbX - stop.curbX, proj.curbY - stop.curbY) >= 4.0;
    if (!stop.pairedStopId && sameRoadSpot && oppositeHeading && differentCurb) {
      const distToProjCurb = Math.hypot(groundPt.x - proj.curbX, groundPt.z - proj.curbY);
      const distToStopCurb = Math.hypot(groundPt.x - stop.curbX, groundPt.z - stop.curbY);
      if (distToProjCurb < distToStopCurb) {
        return null;
      }
    }
    return rawStopId;
  }

  private buildPlacementTarget(
    stopKind: StopKind,
    groundPt: THREE.Vector3
  ): RoadPlacementTarget | null {
    if (!this.currentRoadGraph) return null;
    const proj = projectPointToRoadGraph(
      this.currentRoadGraph,
      groundPt.x,
      groundPt.z,
      50,
      stopKind === 'tram'
    );
    if (!proj) return null;
    return {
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
  }

  private getTwoPointerCoords(): { ax: number; ay: number; bx: number; by: number } | null {
    if (this.activePointers.size < 2) return null;
    const iter = this.activePointers.values();
    const a = iter.next().value;
    const b = iter.next().value;
    if (!a || !b) return null;
    return { ax: a.x, ay: a.y, bx: b.x, by: b.y };
  }

  private onPointerDown = (e: PointerEvent) => {
    this.activePointers.set(e.pointerId, {
      x: e.clientX,
      y: e.clientY,
      startX: e.clientX,
      startY: e.clientY,
      pointerType: e.pointerType,
    });

    if (this.activePointers.size === 1) {
      this.primaryPointerId = e.pointerId;
      this.isPointerDown = true;
      this.isRotating = e.button === 2 || e.button === 1 || e.shiftKey;
      this.hadMultiTouch = false;
      this.twoFingerGesture.reset();
      this.lastPointerPos = { x: e.clientX, y: e.clientY };
      this.draggedDistance = 0;
    } else if (this.activePointers.size >= 2) {
      this.hadMultiTouch = true;
      this.isPointerDown = true;
      this.cameraRig.cancelFollowIfActive(this.callbacks.onFollowCanceled);
      if (this.activePointers.size === 2) {
        const coords = this.getTwoPointerCoords();
        if (coords) {
          this.twoFingerGesture.begin(coords.ax, coords.ay, coords.bx, coords.by);
        }
      }
    }
  };

  private onPointerMove = (e: PointerEvent) => {
    const tracked = this.activePointers.get(e.pointerId);
    if (tracked) {
      const dx = e.clientX - tracked.x;
      const dy = e.clientY - tracked.y;
      tracked.x = e.clientX;
      tracked.y = e.clientY;

      if (this.activePointers.size >= 2) {
        const coords = this.getTwoPointerCoords();
        if (coords) {
          // Two-finger gesture with independent zoom/rotate thresholds, cross-axis resistance,
          // and midpoint panning (camera pitch stays locked on mobile).
          const delta = this.twoFingerGesture.update(coords.ax, coords.ay, coords.bx, coords.by);
          if (delta.panDx !== 0 || delta.panDy !== 0) {
            this.cameraRig.applyDragPan(delta.panDx, delta.panDy);
          }
          if (delta.zoomRatio !== 1) {
            this.cameraRig.applyPinchZoom(delta.zoomRatio);
          }
          if (delta.twistDeltaRad !== 0) {
            this.cameraRig.applyTwistRotate(delta.twistDeltaRad);
          }
        }
        return;
      }

      if (this.isPointerDown && this.primaryPointerId === e.pointerId) {
        this.draggedDistance += Math.hypot(dx, dy);
        if (this.cameraRig.isCabinViewActive()) {
          this.cameraRig.applyCabinLook(dx, dy);
        } else if (this.isRotating) {
          this.cameraRig.applyDragRotate(dx, dy);
        } else {
          if (this.draggedDistance > 8) {
            this.cameraRig.cancelFollowIfActive(this.callbacks.onFollowCanceled);
          }
          this.cameraRig.applyDragPan(dx, dy);
        }
        return;
      }
    }

    // Touch devices do not have passive mouse hover
    if (e.pointerType === 'touch') return;

    const dx = e.clientX - this.lastPointerPos.x;
    const dy = e.clientY - this.lastPointerPos.y;
    void dx;
    void dy;
    this.lastPointerPos = { x: e.clientX, y: e.clientY };

    const groundPt = this.screenToGround(e.clientX, e.clientY);
    const rawHoveredStopId = this.pickStopAtPointer(groundPt, false);
    this.hoveredStopId = rawHoveredStopId;

    if (this.tool === 'place_depot' && groundPt) {
      if (!this.pendingDepotCandidate) {
        const evalRes = evaluateBuildingForDepot(
          this.tileDataByKey.values(),
          this.currentRoadGraph,
          this.occupiedDepotBuildingIds,
          groundPt.x,
          groundPt.z
        );
        this.renderDepotPreview(evalRes.buildingId ? evalRes : null, false);
        this.callbacks.onHoverInfo?.(
          evalRes.ok
            ? `Кликните, чтобы выбрать здание под Депо (${evalRes.areaM2} м², высота ${evalRes.heightMeters} м)`
            : evalRes.reason ?? 'Наведите на подходящее невысокое здание рядом с дорогой'
        );
      }
      return;
    }

    const isPlacingStop =
      this.tool === 'place_bus_stop' ||
      this.tool === 'place_tram_stop' ||
      this.tool === 'plan_line' ||
      this.tool === 'edit_line';

    if (isPlacingStop && groundPt && this.currentRoadGraph) {
      const isTram =
        this.tool === 'place_tram_stop' ||
        ((this.tool === 'plan_line' || this.tool === 'edit_line') && this.planMode === 'tram');

      const proj = projectPointToRoadGraph(
        this.currentRoadGraph,
        groundPt.x,
        groundPt.z,
        46,
        isTram
      );

      if (this.tool === 'plan_line' || this.tool === 'edit_line') {
        const resolvedHoverStopId = this.resolvePlacementStopHover(rawHoveredStopId, groundPt, proj);
        this.hoveredStopId = resolvedHoverStopId;
        if (resolvedHoverStopId) {
          this.hoverGhostGroup.visible = false;
          const hoveredStop = this.latestStops.get(resolvedHoverStopId);
          if (hoveredStop) {
            const qKey = `stop_${hoveredStop.id}`;
            if (this.lastHoverDesireKey !== qKey) {
              this.lastHoverDesireKey = qKey;
              this.callbacks.onHoverStopPlacement?.({ x: hoveredStop.x, y: hoveredStop.y });
            }
          }
          this.callbacks.onHoverInfo?.(
            hoveredStop
              ? this.tool === 'edit_line'
                ? `Кликните, чтобы вставить «${hoveredStop.name}» в маршрут (€0)`
                : `Кликните, чтобы добавить «${hoveredStop.name}» в план (€0)`
              : this.tool === 'edit_line'
                ? 'Кликните, чтобы вставить существующую станцию в маршрут (€0)'
                : 'Кликните, чтобы добавить существующую станцию в план (€0)'
          );
          return;
        }
      }

      if (proj) {
        this.hoverGhostGroup.position.set(proj.curbX, 0.15, proj.curbY);
        this.hoverGhostGroup.rotation.y = -proj.headingRad;
        this.hoverGhostGroup.visible = true;

        if (!proj.isValidStopSpot) {
          this.updateGhostStyle(false);
          this.callbacks.onHoverInfo?.(
            `⛔ ${proj.invalidReason ?? 'Нельзя ставить остановку здесь'}`
          );
        } else {
          this.updateGhostStyle(true);
          const qKey = `${Math.round(proj.snapX / 18)}_${Math.round(proj.snapY / 18)}`;
          if (this.lastHoverDesireKey !== qKey) {
            this.lastHoverDesireKey = qKey;
            this.callbacks.onHoverStopPlacement?.({ x: proj.snapX, y: proj.snapY });
          }

          const rx = -Math.sin(proj.headingRad);
          const ry = Math.cos(proj.headingRad);
          const cursorSideDot = (groundPt.x - proj.snapX) * rx + (groundPt.z - proj.snapY) * ry;
          const isWrongOneWaySide = proj.isOneWay && cursorSideDot < -0.5;

          if (isWrongOneWaySide) {
            this.callbacks.onHoverInfo?.(
              proj.streetName
                ? `${proj.streetName}: односторонняя улица — остановка ставится только по направлению движения`
                : 'Односторонняя улица — остановка ставится только по направлению движения'
            );
          } else {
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
        this.hoverGhostGroup.scale.setScalar(1);
        this.hoverGhostGroup.visible = true;
        refreshFrozenSubtree(this.hoverGhostGroup);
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
        const hitBus = this.pickBusAtPointer(groundPt, false);
        const nextHoveredLine =
          !hitBus && !this.hoveredStopId && groundPt
            ? this.lineLayer.pickLineAt(groundPt.x, groundPt.z, this.cameraRig.getDistance(), 1)
            : null;
        this.lineLayer.setHoveredLineId(nextHoveredLine);
        this.renderer.domElement.style.cursor =
          hitBus || this.hoveredStopId || nextHoveredLine ? 'pointer' : '';
        if (nextHoveredLine) {
          const entry = this.lineLayer.getPickEntry(nextHoveredLine);
          this.callbacks.onHoverInfo?.(
            entry
              ? `Линия ${entry.code} (${entry.name}) · клик — открыть в меню линий`
              : 'Клик — открыть линию в меню'
          );
        } else {
          this.callbacks.onHoverInfo?.(null);
        }
      } else {
        this.lineLayer.setHoveredLineId(null);
        this.renderer.domElement.style.cursor = '';
        this.callbacks.onHoverInfo?.(null);
      }
    }
  };

  private onPointerCancel = (e: PointerEvent) => {
    this.activePointers.delete(e.pointerId);
    if (this.activePointers.size < 2) {
      this.twoFingerGesture.reset();
    } else {
      const coords = this.getTwoPointerCoords();
      if (coords) this.twoFingerGesture.begin(coords.ax, coords.ay, coords.bx, coords.by);
    }
    if (this.activePointers.size === 0) {
      this.isPointerDown = false;
      this.isRotating = false;
      this.primaryPointerId = null;
      this.hadMultiTouch = false;
    } else if (this.activePointers.size === 1) {
      const remainingEntry = this.activePointers.entries().next().value;
      if (remainingEntry) {
        this.primaryPointerId = remainingEntry[0];
        this.lastPointerPos = { x: remainingEntry[1].x, y: remainingEntry[1].y };
      }
    }
  };

  private onPointerUp = (e: PointerEvent) => {
    const tracked = this.activePointers.get(e.pointerId);
    this.activePointers.delete(e.pointerId);

    const isTouch = e.pointerType === 'touch' || tracked?.pointerType === 'touch';
    const tapThreshold = isTouch ? 12 : 7;
    const wasClick =
      this.isPointerDown &&
      !this.isRotating &&
      !this.hadMultiTouch &&
      this.activePointers.size === 0 &&
      this.draggedDistance < tapThreshold;

    if (this.activePointers.size < 2) {
      this.twoFingerGesture.reset();
    } else {
      const coords = this.getTwoPointerCoords();
      if (coords) this.twoFingerGesture.begin(coords.ax, coords.ay, coords.bx, coords.by);
    }
    if (this.activePointers.size === 0) {
      this.isPointerDown = false;
      this.isRotating = false;
      this.primaryPointerId = null;
      this.hadMultiTouch = false;
    } else if (this.activePointers.size === 1) {
      const remainingEntry = this.activePointers.entries().next().value;
      if (remainingEntry) {
        this.primaryPointerId = remainingEntry[0];
        this.lastPointerPos = { x: remainingEntry[1].x, y: remainingEntry[1].y };
      }
    }

    if (!wasClick) return;
    const groundPt = this.screenToGround(e.clientX, e.clientY);
    const hitRadiusMult = isTouch ? 1.6 : 1.0;

    if (this.debugGraphVisible && this.tool === 'inspect' && groundPt && this.currentRoadGraph) {
      const nodeId = this.findNearestRoadNode(groundPt.x, groundPt.z, 40 * hitRadiusMult);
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

    if (this.tool === 'plan_line' || this.tool === 'edit_line') {
      const isTram = this.planMode === 'tram';
      const rawHitStop = this.pickStopAtPointer(groundPt, isTouch);
      const proj =
        groundPt && this.currentRoadGraph
          ? projectPointToRoadGraph(this.currentRoadGraph, groundPt.x, groundPt.z, 46, isTram)
          : null;
      const hitStop = this.resolvePlacementStopHover(rawHitStop, groundPt, proj);
      if (hitStop) {
        if (this.tool === 'edit_line') {
          this.callbacks.onEditLinePickExistingStop?.(hitStop);
        } else {
          this.callbacks.onPlanAddExistingStop?.(hitStop);
        }
        return;
      }
      if (groundPt) {
        const stopKind: StopKind = isTram ? 'tram' : 'bus';
        const payload = this.buildPlacementTarget(stopKind, groundPt);
        if (payload) {
          if (this.tool === 'edit_line') {
            this.callbacks.onEditLinePickRoadStop?.(payload);
          } else {
            this.callbacks.onPlanAddRoadStop?.(payload);
          }
        }
      }
      return;
    }

    if (this.tool === 'place_depot' && groundPt) {
      const evalRes = evaluateBuildingForDepot(
        this.tileDataByKey.values(),
        this.currentRoadGraph,
        this.occupiedDepotBuildingIds,
        groundPt.x,
        groundPt.z
      );
      this.callbacks.onSelectDepotCandidate?.(evalRes);
      return;
    }

    const isPlacingStop = this.tool === 'place_bus_stop' || this.tool === 'place_tram_stop';

    if (this.tool === 'inspect') {
      const hitBus = this.pickBusAtPointer(groundPt, isTouch);
      if (hitBus) {
        this.callbacks.onClickBus?.(hitBus);
        return;
      }
    }

    const hitStop = this.pickStopAtPointer(groundPt, isTouch);
    if (hitStop && !isPlacingStop) {
      this.callbacks.onClickStop(hitStop);
      return;
    }

    if (isPlacingStop && groundPt) {
      const stopKind: StopKind = this.tool === 'place_tram_stop' ? 'tram' : 'bus';
      const payload = this.buildPlacementTarget(stopKind, groundPt);
      if (payload) {
        this.callbacks.onClickRoadPlacement(payload);
      }
      return;
    }

    if (this.tool === 'inspect') {
      if (groundPt) {
        const hitLine = this.lineLayer.pickLineAt(
          groundPt.x,
          groundPt.z,
          this.cameraRig.getDistance(),
          hitRadiusMult
        );
        if (hitLine) {
          this.callbacks.onClickLine?.(hitLine);
          return;
        }
      }
      const neighborKey = this.overlaysLayer.pickNeighborTile(this.raycaster);
      if (neighborKey) {
        this.callbacks.onClickUnlockTile(neighborKey);
      }
    }
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    this.cameraRig.applyWheel(e.deltaY);
  };

  private onContextMenu = (e: MouseEvent) => e.preventDefault();

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    this.cameraRig.onKeyDown(e.code);
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.cameraRig.onKeyUp(e.code);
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
    window.addEventListener('pointercancel', this.onPointerCancel);
    el.addEventListener('wheel', this.onWheel, { passive: false });
    el.addEventListener('contextmenu', this.onContextMenu);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('resize', this.onResize);
  }

  private pollGpuTimerQueries(): void {
    const gl = this.gpuGl;
    const ext = this.gpuTimerExt;
    if (!gl || !ext) return;

    while (this.gpuQueryInFlightCount > 0) {
      const q = this.gpuQueryPool[this.gpuQueryTail];
      const available = gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE) as boolean;
      if (!available) break;

      const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT) as boolean;
      const elapsedNs = gl.getQueryParameter(q, gl.QUERY_RESULT) as number;
      this.gpuQueryTail = (this.gpuQueryTail + 1) % this.gpuQueryPool.length;
      this.gpuQueryInFlightCount -= 1;

      if (!disjoint && typeof elapsedNs === 'number' && Number.isFinite(elapsedNs) && elapsedNs >= 0) {
        const ms = elapsedNs / 1_000_000;
        this.smoothedGpuMs =
          this.smoothedGpuMs === null ? ms : this.smoothedGpuMs * 0.85 + ms * 0.15;
        if (this.benchCollecting) {
          this.benchGpuSum += ms;
          this.benchGpuCount += 1;
        }
      }
    }
  }

  private loop = () => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.loop);

    const frameStart = performance.now();
    const rawFrameMs = frameStart - this.lastFrameMs;
    const dt = Math.min(0.1, Math.max(0.001, rawFrameMs / 1000));
    this.lastFrameMs = frameStart;
    this.elapsedSec += dt;

    // Record zero-GC FPS & frame time telemetry
    if (rawFrameMs > 0.5 && rawFrameMs < 500) {
      this.smoothedFrameMs = this.smoothedFrameMs * 0.88 + rawFrameMs * 0.12;
      const instFps = Math.min(240, 1000 / rawFrameMs);
      this.fpsRingTime[this.fpsRingHead] = frameStart;
      this.fpsRingVal[this.fpsRingHead] = instFps;
      this.fpsRingHead = (this.fpsRingHead + 1) % this.fpsRingCap;
      if (this.fpsRingCount < this.fpsRingCap) this.fpsRingCount += 1;
      if (instFps > this.maxFpsObserved) this.maxFpsObserved = instFps;
      this.avgFpsSum += instFps;
      this.avgFpsSamples += 1;
    }

    const tCamStart = performance.now();
    const { zoomBandChanged, zoomBand } = this.cameraRig.update(
      dt,
      (busId) => {
        const b = this.busModels.get(busId);
        return b ? { x: b.x, z: b.z } : null;
      },
      this.callbacks.onFollowCanceled
    );
    const camDist = this.cameraRig.getDistance();
    const camYaw = this.cameraRig.getYaw();
    const focusX = this.cameraRig.target.x;
    const focusZ = this.cameraRig.target.z;
    const tCamEnd = performance.now();

    this.updateShadowFrustum(focusX, focusZ);
    const tShadowEnd = performance.now();

    const cabinCleanUi = this.cameraRig.isCabinViewActive() && this.cabinHideWorldUi;
    if (cabinCleanUi !== this.lastCabinCleanUi) {
      this.lastCabinCleanUi = cabinCleanUi;
      this.lodDirty = true;
      this.popupLayer.root.visible = !cabinCleanUi;
      this.overlaysLayer.eventsRoot.visible = !cabinCleanUi;
      this.overlaysLayer.desireLinesRoot.visible = !cabinCleanUi;
    }
    const effectiveLabelsDetail: LabelsDetailMode = cabinCleanUi ? 'hidden' : this.labelsDetail;

    // Throttle street label & POI LOD pass (~10 Hz, or ~6 Hz in eco mode, or immediately when dirty)
    const lodIntervalMs = this.effectsEnabled ? 95 : 165;
    if (this.lodDirty || frameStart - this.lastLodUpdateMs >= lodIntervalMs) {
      this.lodDirty = false;
      this.lastLodUpdateMs = frameStart;
      this.poiBudgetBuf.remainingCreates = this.isMobile ? 2 : 3;
      this.poiBudgetBuf.deadlineMs = performance.now() + (this.isMobile ? 1.5 : 2.5);

      this.sortedTilesBuf.length = 0;
      for (const tile of this.tileHandles.values()) {
        this.sortedTilesBuf.push(tile);
      }
      if (this.sortedTilesBuf.length > 1) {
        this.sortedTilesBuf.sort((a, b) => {
          const da = (a.centerX - focusX) * (a.centerX - focusX) + (a.centerZ - focusZ) * (a.centerZ - focusZ);
          const db = (b.centerX - focusX) * (b.centerX - focusX) + (b.centerZ - focusZ) * (b.centerZ - focusZ);
          return da - db;
        });
      }
      for (let i = 0; i < this.sortedTilesBuf.length; i++) {
        this.sortedTilesBuf[i].updateLOD(
          camDist,
          focusX,
          focusZ,
          camYaw,
          this.poiBudgetBuf,
          effectiveLabelsDetail
        );
      }
    }

    if (Math.abs(camDist - this.lastDetailFadeDist) > 2) {
      this.lastDetailFadeDist = camDist;
      const railOp = THREE.MathUtils.clamp((760 - camDist) / 340, 0, 1);
      this.materials.roadTramRail.opacity = railOp;
      this.materials.roadTramRail.visible = railOp > 0.01;

      const trolleyOp = THREE.MathUtils.clamp((980 - camDist) / 360, 0, 0.94);
      this.materials.trolleyWire.opacity = trolleyOp;
      this.materials.trolleyWire.visible = trolleyOp > 0.01;

      const tramWireOp = THREE.MathUtils.clamp((980 - camDist) / 360, 0, 0.88);
      this.materials.tramWire.opacity = tramWireOp;
      this.materials.tramWire.visible = tramWireOp > 0.01;
    }

    if (zoomBandChanged) {
      this.lineLayer.sync(this.currentRoadGraph, this.currentLines, zoomBand, true);
    }
    const tLodEnd = performance.now();

    if (this.searchPinRemainingSec > 0) {
      this.searchPinRemainingSec = Math.max(0, this.searchPinRemainingSec - dt);
      const fade = Math.min(1, this.searchPinRemainingSec / 1.0);
      const pulse = 1 + 0.32 * Math.sin(this.elapsedSec * 5.2);
      const pinScale = THREE.MathUtils.clamp(camDist / 320, 0.72, 2.2);
      this.searchPinGroup.scale.setScalar(pinScale);
      this.searchPinRing.scale.setScalar(pulse);
      this.searchPinRingMat.opacity = 0.78 * fade;
      this.searchPinStemMat.opacity = 0.88 * fade;
      this.searchPinCoreMat.opacity = 0.96 * fade;
      refreshFrozenSubtree(this.searchPinGroup);
      if (this.searchPinRemainingSec === 0) {
        this.searchPinGroup.visible = false;
      }
    }
    this.overlaysLayer.update(dt, this.elapsedSec, camDist);
    const tOverlaysEnd = performance.now();

    this.updateStops60Fps();
    const tStopsEnd = performance.now();

    this.updateBuses60Fps(dt);
    const tBusesEnd = performance.now();

    this.popupLayer.update(dt, camDist);
    const tPopupsEnd = performance.now();

    this.pollGpuTimerQueries();
    let startedGpuQuery = false;
    if (
      this.gpuGl &&
      this.gpuTimerExt &&
      this.gpuQueryInFlightCount < this.gpuQueryPool.length
    ) {
      const q = this.gpuQueryPool[this.gpuQueryHead];
      this.gpuGl.beginQuery(this.gpuTimerExt.TIME_ELAPSED_EXT, q);
      startedGpuQuery = true;
    }

    this.renderer.render(this.scene, this.camera);

    if (startedGpuQuery && this.gpuGl && this.gpuTimerExt) {
      this.gpuGl.endQuery(this.gpuTimerExt.TIME_ELAPSED_EXT);
      this.gpuQueryHead = (this.gpuQueryHead + 1) % this.gpuQueryPool.length;
      this.gpuQueryInFlightCount += 1;
    }
    const frameEnd = performance.now();

    const cameraMs = tCamEnd - tCamStart;
    const shadowFrustumMs = tShadowEnd - tCamEnd;
    const lodMs = tLodEnd - tShadowEnd;
    const overlaysMs = tOverlaysEnd - tLodEnd;
    const stopsMs = tStopsEnd - tOverlaysEnd;
    const busesMs = tBusesEnd - tStopsEnd;
    const popupsMs = tPopupsEnd - tBusesEnd;
    const renderSubmitMs = frameEnd - tPopupsEnd;
    const totalCpuMs = frameEnd - frameStart;

    this.smoothedRenderMs =
      this.smoothedRenderMs === 0
        ? totalCpuMs
        : this.smoothedRenderMs * 0.85 + totalCpuMs * 0.15;

    if (rawFrameMs > 0.5 && rawFrameMs < 2000) {
      const idx = this.perfWinHead;
      this.winRawFrameMs[idx] = rawFrameMs;
      this.winCameraMs[idx] = cameraMs;
      this.winShadowFrustumMs[idx] = shadowFrustumMs;
      this.winLodMs[idx] = lodMs;
      this.winOverlaysMs[idx] = overlaysMs;
      this.winStopsMs[idx] = stopsMs;
      this.winBusesMs[idx] = busesMs;
      this.winPopupsMs[idx] = popupsMs;
      this.winRenderSubmitMs[idx] = renderSubmitMs;
      this.winTotalCpuMs[idx] = totalCpuMs;
      this.perfWinHead = (idx + 1) % this.perfWinCap;
      if (this.perfWinCount < this.perfWinCap) this.perfWinCount += 1;

      if (this.benchCollecting) {
        if (this.benchFrameCount < this.benchRawFrames.length) {
          this.benchRawFrames[this.benchFrameCount] = rawFrameMs;
        }
        this.benchFrameCount += 1;
        this.benchRawFrameMsSum += rawFrameMs;
        this.benchTotalCpuSum += totalCpuMs;
        this.benchDrawCallsSum += this.renderer.info.render.calls;
        this.benchTrianglesSum += this.renderer.info.render.triangles;
      }
    }
  };

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);

    if (this.gpuGl) {
      for (let i = 0; i < this.gpuQueryPool.length; i++) {
        this.gpuGl.deleteQuery(this.gpuQueryPool[i]);
      }
    }
    this.gpuQueryPool.length = 0;
    this.gpuQueryInFlightCount = 0;
    this.gpuGl = null;
    this.gpuTimerExt = null;

    const el = this.renderer.domElement;
    el.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerCancel);
    el.removeEventListener('wheel', this.onWheel);
    el.removeEventListener('contextmenu', this.onContextMenu);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('resize', this.onResize);

    for (const t of this.tileHandles.values()) t.dispose();
    for (const s of this.stopModels.values()) s.dispose();
    this.latestStops.clear();
    for (const b of this.busModels.values()) b.dispose();
    for (const d of this.depotModels.values()) {
      d.dispose();
    }
    this.depotModels.clear();
    if (this.depotPreviewHandle) {
      this.depotPreviewHandle.dispose();
      this.depotPreviewHandle = null;
    }
    this.tileDataByKey.clear();
    this.lineLayer.dispose();
    this.popupLayer.dispose();
    this.overlaysLayer.dispose();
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
    this.searchPinGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        (obj.material as THREE.Material).dispose();
      }
    });
    this.busHitGeo.dispose();
    this.busHitMat.dispose();
    this.busSelRingGeo.dispose();
    this.busSelRingMat.dispose();
    this.stopPool.dispose();
    this.poiPool.dispose();
    this.busPool.dispose();
    this.materials.dispose();
    this.envRenderTarget.dispose();
    this.pmremGenerator.dispose();
    this.renderer.dispose();
    if (el.parentElement) el.parentElement.removeChild(el);
  }
}
