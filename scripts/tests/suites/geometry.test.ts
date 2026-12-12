import * as THREE from 'three';
import {
  type RoadGraph,
  type Vec2,
} from '../../../src/core';
import {
  buildDirectionalChevronGeometry,
  buildDoubleTramRailsGeometry,
  buildFlatTransitRibbonGeometry,
  buildOverheadCatenaryGeometry,
  buildSmoothTransitRibbonGeometry,
  distancePointToPolylineSq,
  resolveLegEdgeDirections,
  type SmoothRibbonSample,
} from '../../../src/scene/builders/buildRoads';
import { buildTileBuildingsGroup } from '../../../src/scene/builders/buildBuildings';
import { CameraRig } from '../../../src/scene/CameraRig';
import { TwoFingerGesture } from '../../../src/scene/TwoFingerGesture';
import { assert, assertFinite, type SuiteRegistrar } from '../runner';

export const geometrySuite: SuiteRegistrar = {
  id: 'geometry',
  label: '3D Road, Ribbon, Catenary, Building & Hit-Test Geometry',
  register(test) {
    // ---------------------------------------------------------------------------
    // 2. Directional Geometry, Right-Hand Lane Separation & V-Chevrons
    // ---------------------------------------------------------------------------
    test('Opposite travel directions separate strictly to opposite right-hand lanes', () => {
      const eastbound: Vec2[] = [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ];
      const westbound: Vec2[] = [
        { x: 100, y: 0 },
        { x: 0, y: 0 },
      ];

      const ribEast = buildFlatTransitRibbonGeometry(eastbound, 3.0, 0.3, 3.0);
      const ribWest = buildFlatTransitRibbonGeometry(westbound, 3.0, 0.3, 3.0);
      assert(ribEast !== null && ribWest !== null, 'Both ribbons should build');

      const avgZ = (geo: THREE.BufferGeometry): number => {
        const pos = geo.getAttribute('position');
        let sum = 0;
        for (let i = 0; i < pos.count; i++) {
          const z = pos.getZ(i);
          assertFinite(z, 'ribbon vertex Z');
          sum += z;
        }
        return sum / pos.count;
      };

      const zEast = avgZ(ribEast!);
      const zWest = avgZ(ribWest!);
      assert(zEast > 2.5, `Eastbound right-hand lane should sit at +Z (~+3), got ${zEast}`);
      assert(zWest < -2.5, `Westbound right-hand lane should sit at -Z (~-3), got ${zWest}`);

      ribEast!.dispose();
      ribWest!.dispose();
    });

    test('Directional V-chevrons have finite buffers, valid indices, and upward +Y winding', () => {
      const pts: Vec2[] = [
        { x: 0, y: 0 },
        { x: 80, y: 0 },
        { x: 80, y: 80 },
      ];
      const geo = buildDirectionalChevronGeometry(pts, 0.35, 2.5, 22, 1.0, 2.4);
      assert(geo !== null, 'Chevron geometry should be generated');
      const pos = geo!.getAttribute('position');
      const idx = geo!.getIndex();
      assert(pos.count >= 6 && idx !== null && idx.count >= 12, 'At least one full chevron');

      for (let i = 0; i < pos.count; i++) {
        assertFinite(pos.getX(i), 'chevron X');
        assertFinite(pos.getY(i), 'chevron Y');
        assertFinite(pos.getZ(i), 'chevron Z');
      }

      // Verify every triangle's geometric cross product points strictly UP (+Y > 0)
      const v0 = new THREE.Vector3();
      const v1 = new THREE.Vector3();
      const v2 = new THREE.Vector3();
      const e1 = new THREE.Vector3();
      const e2 = new THREE.Vector3();
      const cross = new THREE.Vector3();

      for (let t = 0; t < idx!.count; t += 3) {
        const a = idx!.getX(t);
        const b = idx!.getX(t + 1);
        const c = idx!.getX(t + 2);
        assert(a < pos.count && b < pos.count && c < pos.count, 'Index in bounds');
        v0.fromBufferAttribute(pos, a);
        v1.fromBufferAttribute(pos, b);
        v2.fromBufferAttribute(pos, c);
        e1.subVectors(v1, v0);
        e2.subVectors(v2, v0);
        cross.crossVectors(e1, e2);
        assert(cross.y > 0, `Chevron triangle ${t / 3} normal should face +Y, got ${cross.y}`);
      }
      geo!.dispose();
    });

    test('resolveLegEdgeDirections resolves multi-edge forward and reverse chains accurately', () => {
      const graph: RoadGraph = {
        nodes: {
          n0: { id: 'n0', x: 0, y: 0, degree: 1, maxRoadWidth: 9, maxLayer: 0, isStopCandidate: true },
          n1: { id: 'n1', x: 100, y: 0, degree: 2, maxRoadWidth: 9, maxLayer: 0, isStopCandidate: true },
          n2: { id: 'n2', x: 200, y: 0, degree: 1, maxRoadWidth: 9, maxLayer: 0, isStopCandidate: true },
        },
        edges: {
          e1: {
            id: 'e1',
            from: 'n0',
            to: 'n1',
            tileKey: '14/8848/5545',
            points: [
              { x: 0, y: 0 },
              { x: 100, y: 0 },
            ],
            widthMeters: 9,
            lengthMeters: 100,
            roadClass: 'secondary',
            oneWay: 'both',
            busAccess: true,
            speedKmh: 40,
            layer: 0,
            tramTrack: false,
          },
          e2: {
            id: 'e2',
            from: 'n2',
            to: 'n1', // Intentionally stored reversed in graph!
            tileKey: '14/8848/5545',
            points: [
              { x: 200, y: 0 },
              { x: 100, y: 0 },
            ],
            widthMeters: 9,
            lengthMeters: 100,
            roadClass: 'secondary',
            oneWay: 'both',
            busAccess: true,
            speedKmh: 40,
            layer: 0,
            tramTrack: false,
          },
        },
        adjacency: { n0: ['e1'], n1: ['e1', 'e2'], n2: ['e2'] },
        stopCandidateIds: ['n0', 'n1', 'n2'],
        worldBounds: { minX: -50, maxX: 250, minY: -50, maxY: 50 },
      };

      // Leg going n0 -> n1 -> n2 traverses e1 forward, e2 reverse
      const fwdSteps = resolveLegEdgeDirections(
        {
          edgeIds: ['e1', 'e2'],
          polyline: [
            { x: 0, y: 0 },
            { x: 100, y: 0 },
            { x: 200, y: 0 },
          ],
        },
        graph
      );
      assert(fwdSteps.length === 2, '2 edge steps');
      assert(fwdSteps[0].forward === true, 'e1 forward from n0->n1');
      assert(fwdSteps[1].forward === false, 'e2 reverse from n1->n2');

      // Return leg going n2 -> n1 -> n0 traverses e2 forward, e1 reverse
      const revSteps = resolveLegEdgeDirections(
        {
          edgeIds: ['e2', 'e1'],
          polyline: [
            { x: 200, y: 0 },
            { x: 100, y: 0 },
            { x: 0, y: 0 },
          ],
        },
        graph
      );
      assert(revSteps.length === 2, '2 reverse edge steps');
      assert(revSteps[0].forward === true, 'e2 forward from n2->n1');
      assert(revSteps[1].forward === false, 'e1 reverse from n1->n0');
    });

    test('distancePointToPolylineSq accurately measures 2D click distance to transit lines', () => {
      const pl: Vec2[] = [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
      ];
      assert(Math.abs(distancePointToPolylineSq(50, 0, pl)) < 1e-6, 'Point on segment has 0 distance');
      assert(Math.abs(distancePointToPolylineSq(50, 6, pl) - 36) < 1e-6, 'Perpendicular distance 6m -> 36');
      assert(Math.abs(distancePointToPolylineSq(-3, 4, pl) - 25) < 1e-6, 'Endpoint distance 5m -> 25');
    });

    // ---------------------------------------------------------------------------
    // 5. 3D Overhead Electric Catenary Geometry (Trolleybus & Tram)
    // ---------------------------------------------------------------------------
    test('buildOverheadCatenaryGeometry generates finite poles, arms, and wires for trolleybus and tram', () => {
      const pts: Vec2[] = [
        { x: 0, y: 0 },
        { x: 120, y: 0 },
        { x: 240, y: 40 },
      ];

      for (const mode of ['trolleybus', 'tram'] as const) {
        const res = buildOverheadCatenaryGeometry(pts, 0.2, mode, {
          roadWidth: 10,
          bidirectional: mode === 'trolleybus',
        });
        assert(res !== null, `Catenary should build for ${mode}`);
        for (const [label, geo] of [
          ['poles', res!.polesGeo],
          ['arms', res!.armsGeo],
          ['wires', res!.wiresGeo],
        ] as const) {
          assert(geo !== null, `${mode} ${label} geometry should exist`);
          const pos = geo!.getAttribute('position');
          assert(pos.count > 0, `${mode} ${label} should have vertices`);
          for (let i = 0; i < pos.count; i++) {
            assertFinite(pos.getX(i), `${mode} ${label} X`);
            assertFinite(pos.getY(i), `${mode} ${label} Y`);
            assertFinite(pos.getZ(i), `${mode} ${label} Z`);
          }
          geo!.dispose();
        }
      }
    });

    // ---------------------------------------------------------------------------
    // 27. Regression (1.1, 1.2, 4.1): Building Wall Normals, Tram Sleeper Winding & Catenary Clearance
    // ---------------------------------------------------------------------------
    test('Building wall normals face outward, tram sleepers face +Y upward, and catenary wires align with 1:1 collectors (~6.0m)', () => {
      // 1.1 Building wall normals (both outer perimeter and inner courtyard hole)
      const dummyMat = new THREE.MeshStandardMaterial();
      const fakeMaterials = {
        buildingFacades: {
          commercial: dummyMat,
          residential: dummyMat,
          civic: dummyMat,
          generic: dummyMat,
        },
        buildingRoofs: {
          commercial: dummyMat,
          residential: dummyMat,
          civic: dummyMat,
          generic: dummyMat,
        },
      };
      const bldgRes = buildTileBuildingsGroup(
        [
          {
            id: 'b_courtyard',
            kind: 'civic',
            heightMeters: 18,
            points: [
              { x: -20, y: -20 },
              { x: 20, y: -20 },
              { x: 20, y: 20 },
              { x: -20, y: 20 },
            ],
            holes: [
              [
                { x: -6, y: -6 },
                { x: 6, y: -6 },
                { x: 6, y: 6 },
                { x: -6, y: 6 },
              ],
            ],
          },
        ],
        fakeMaterials as never
      );
      // First mesh in group for 'civic' is walls (added before roofs)
      const wallMesh = bldgRes.group.children[0] as THREE.Mesh;
      const pos = wallMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      const norm = wallMesh.geometry.getAttribute('normal') as THREE.BufferAttribute;
      assert(pos.count > 0 && pos.count % 3 === 0, 'Wall mesh has non-empty triangle list');
      const v0 = new THREE.Vector3();
      const v1 = new THREE.Vector3();
      const v2 = new THREE.Vector3();
      const e1 = new THREE.Vector3();
      const e2 = new THREE.Vector3();
      const faceN = new THREE.Vector3();
      const attrN = new THREE.Vector3();
      for (let i = 0; i < pos.count; i += 3) {
        v0.fromBufferAttribute(pos, i);
        v1.fromBufferAttribute(pos, i + 1);
        v2.fromBufferAttribute(pos, i + 2);
        e1.subVectors(v1, v0);
        e2.subVectors(v2, v0);
        faceN.crossVectors(e1, e2).normalize();
        attrN.fromBufferAttribute(norm, i).normalize();
        assert(
          faceN.dot(attrN) > 0.99,
          `Building wall normal must match geometric outward face winding (dot=${faceN.dot(attrN).toFixed(3)})`
        );
      }
      bldgRes.dispose();
      dummyMat.dispose();

      // 1.2 Tram sleepers triangle winding faces +Y upward
      const tramGeo = buildDoubleTramRailsGeometry(
        [
          { x: 0, y: 0 },
          { x: 60, y: 0 },
        ],
        0.2
      );
      assert(tramGeo.sleepersGeo !== null, 'Tram sleepers geometry built');
      const sPos = tramGeo.sleepersGeo!.getAttribute('position') as THREE.BufferAttribute;
      const sIdx = tramGeo.sleepersGeo!.getIndex()!;
      assert(sIdx.count >= 6, 'Sleepers have triangles');
      for (let i = 0; i < sIdx.count; i += 3) {
        v0.fromBufferAttribute(sPos, sIdx.getX(i));
        v1.fromBufferAttribute(sPos, sIdx.getX(i + 1));
        v2.fromBufferAttribute(sPos, sIdx.getX(i + 2));
        e1.subVectors(v1, v0);
        e2.subVectors(v2, v0);
        faceN.crossVectors(e1, e2);
        assert(
          faceN.y > 0,
          `Tram sleeper triangle winding must face +Y upward (got faceN.y=${faceN.y.toFixed(4)})`
        );
      }
      tramGeo.railsGeo?.dispose();
      tramGeo.sleepersGeo?.dispose();

      // 4.1 Overhead catenary wires match 1:1 collector height (~6.02m at yBase=0.2) for both trolleybus and tram
      for (const mode of ['trolleybus', 'tram'] as const) {
        const cat = buildOverheadCatenaryGeometry(
          [
            { x: 0, y: 0 },
            { x: 100, y: 0 },
          ],
          0.2,
          mode
        );
        assert(cat.wiresGeo !== null, `Catenary wires built for ${mode}`);
        const wPos = cat.wiresGeo!.getAttribute('position') as THREE.BufferAttribute;
        let minY = Infinity;
        for (let i = 0; i < wPos.count; i++) {
          minY = Math.min(minY, wPos.getY(i));
        }
        assert(
          minY >= 5.8 && minY <= 6.4,
          `${mode} catenary wire Y must align with 1:1 collector height (5.8..6.4m), got ${minY.toFixed(2)}m`
        );
        cat.wiresGeo?.dispose();
        cat.polesGeo?.dispose();
        cat.armsGeo?.dispose();
      }
    });

    // ---------------------------------------------------------------------------
    // 46. Smooth Transit Ribbon Geometry (90° Turns, Large Offsets & Roundabouts)
    // ---------------------------------------------------------------------------
    test('buildSmoothTransitRibbonGeometry produces finite, strictly +Y upward triangles on 90° offset turns and 10-segment roundabouts', () => {
      const verifyRibbonGeometry = (geo: THREE.BufferGeometry | null, label: string) => {
        assert(geo !== null, `${label}: expected non-null BufferGeometry`);
        const pos = geo!.getAttribute('position');
        const norm = geo!.getAttribute('normal');
        const uv = geo!.getAttribute('uv');
        const idx = geo!.getIndex();
        assert(pos && pos.count >= 3, `${label}: expected >= 3 vertices`);
        assert(idx && idx.count >= 3 && idx.count % 3 === 0, `${label}: expected valid triangle index buffer`);

        for (let i = 0; i < pos.array.length; i++) {
          assertFinite(pos.array[i] as number, `${label} position[${i}]`);
        }
        if (norm) {
          for (let i = 0; i < norm.array.length; i++) {
            assertFinite(norm.array[i] as number, `${label} normal[${i}]`);
          }
        }
        if (uv) {
          for (let i = 0; i < uv.array.length; i++) {
            assertFinite(uv.array[i] as number, `${label} uv[${i}]`);
          }
        }

        const triCount = idx!.count / 3;
        for (let t = 0; t < triCount; t++) {
          const a = idx!.getX(t * 3);
          const b = idx!.getX(t * 3 + 1);
          const c = idx!.getX(t * 3 + 2);
          const ax = pos.getX(a);
          const az = pos.getZ(a);
          const bx = pos.getX(b);
          const bz = pos.getZ(b);
          const cx = pos.getX(c);
          const cz = pos.getZ(c);
          // (e1 x e2).y where e1 = B - A, e2 = C - A
          const crossY = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
          assert(
            Number.isFinite(crossY) && crossY > 0,
            `${label}: triangle ${t} must have strictly +Y normal (crossY=${crossY})`
          );
        }
        geo!.dispose();
      };

      // 1) 90° right and left turns with large inward & outward lateral offsets and varying widths
      const rightTurnPts: Vec2[] = [
        { x: 0, y: 0 },
        { x: 25, y: 0 },
        { x: 25, y: 25 },
      ];
      const leftTurnPts: Vec2[] = [
        { x: 0, y: 0 },
        { x: 25, y: 0 },
        { x: 25, y: -25 },
      ];

      const turnConfigs: Array<{ name: string; pts: Vec2[]; offset: number; widths: [number, number, number] }> = [
        { name: '90° right turn (inward offset +4.5, narrow)', pts: rightTurnPts, offset: 4.5, widths: [2.4, 2.4, 2.4] },
        { name: '90° right turn (inward offset +6.0, wide)', pts: rightTurnPts, offset: 6.0, widths: [4.8, 5.2, 4.4] },
        { name: '90° right turn (outward offset -4.5)', pts: rightTurnPts, offset: -4.5, widths: [3.2, 3.8, 2.9] },
        { name: '90° left turn (inward offset -4.5, narrow)', pts: leftTurnPts, offset: -4.5, widths: [2.4, 2.4, 2.4] },
        { name: '90° left turn (inward offset -6.0, wide)', pts: leftTurnPts, offset: -6.0, widths: [4.8, 5.2, 4.4] },
        { name: '90° left turn (outward offset +4.5)', pts: leftTurnPts, offset: 4.5, widths: [3.2, 3.8, 2.9] },
      ];

      for (const cfg of turnConfigs) {
        const samples: SmoothRibbonSample[] = cfg.pts.map((p, idx) => ({
          x: p.x,
          y: p.y,
          width: cfg.widths[idx],
          elevY: 0.28,
          offset: cfg.offset,
        }));
        verifyRibbonGeometry(
          buildSmoothTransitRibbonGeometry(samples, { closed: false, startCap: true, endCap: false, filletCorners: true }),
          cfg.name
        );
      }

      // 2) Closed 10-segment roundabout loop with short segments (center, inward offset, outward offset)
      const ringSegs = 10;
      const ringRadius = 11.5;
      for (const ringOffset of [0, 3.5, -3.5]) {
        const ringSamples: SmoothRibbonSample[] = [];
        for (let i = 0; i < ringSegs; i++) {
          const a = (i / ringSegs) * Math.PI * 2;
          ringSamples.push({
            x: Math.cos(a) * ringRadius,
            y: Math.sin(a) * ringRadius,
            width: 3.1,
            elevY: 0.28,
            offset: ringOffset,
          });
        }
        verifyRibbonGeometry(
          buildSmoothTransitRibbonGeometry(ringSamples, { closed: true, roundCaps: false, filletCorners: true }),
          `10-segment roundabout (offset=${ringOffset})`
        );
      }
    });

    // ---------------------------------------------------------------------------
    // 52. Mobile Two-Finger Gesture Disambiguation (Zoom, 1:1 Rotate, Pan & Locked Pitch)
    // ---------------------------------------------------------------------------
    test('TwoFingerGesture isolates pinch vs twist with cross-axis thresholds, zero-jump unlock, wraparound, and locked mobile pitch', () => {
      const deg = (d: number) => (d * Math.PI) / 180;
      const fingersAt = (cx: number, cy: number, halfSpan: number, angleRad: number): [number, number, number, number] => [
        cx - Math.cos(angleRad) * halfSpan,
        cy - Math.sin(angleRad) * halfSpan,
        cx + Math.cos(angleRad) * halfSpan,
        cy + Math.sin(angleRad) * halfSpan,
      ];

      // 1) Pure pinch unlocks zoom cleanly with zero-jump frame and blocks accidental <=14 deg twist drift
      {
        const g = new TwoFingerGesture();
        g.begin(...fingersAt(200, 300, 80, 0)); // 160px span

        // Small jitter below base threshold stays locked
        const d0 = g.update(...fingersAt(200, 300, 82, deg(3)));
        assert(!d0.zoomUnlocked && !d0.rotateUnlocked, 'Small jitter must keep both zoom and rotate locked');
        assert(d0.zoomRatio === 1 && d0.twistDeltaRad === 0, 'Locked axes emit neutral deltas');

        // Spread to 176px (+10% > 6% and +16px > 10px) with 6 deg drift -> zoom unlocks with zero-jump ratio=1
        const d1 = g.update(...fingersAt(200, 300, 88, deg(6)));
        assert(d1.zoomUnlocked && !d1.rotateUnlocked, 'Pinch should unlock zoom while keeping rotate locked');
        assert(d1.zoomRatio === 1 && d1.twistDeltaRad === 0, 'Unlock frame must re-anchor cleanly with zero jump');

        // Continue spreading to 220px with 14 deg drift (< 17.2 deg guarded threshold) -> zooms smoothly, ZERO rotation
        const d2 = g.update(...fingersAt(200, 300, 110, deg(14)));
        assert(d2.zoomUnlocked && !d2.rotateUnlocked, '14 deg drift during pinch must NOT unlock rotation');
        assert(d2.zoomRatio < 0.85 && d2.twistDeltaRad === 0, `Expected zoom-in ratio < 0.85 and 0 twist, got ratio=${d2.zoomRatio}, twist=${d2.twistDeltaRad}`);

        // Deliberate twist past 17.2 deg (to 20 deg) unlocks rotation with zero jump on unlock frame
        const d3 = g.update(...fingersAt(200, 300, 112, deg(20)));
        assert(d3.zoomUnlocked && d3.rotateUnlocked, 'Deliberate 20 deg twist during pinch must unlock rotation');
        assert(d3.twistDeltaRad === 0, 'Rotation unlock frame must re-anchor with zero jump');

        // Subsequent twist emits exact clockwise delta alongside zoom
        const d4 = g.update(...fingersAt(200, 300, 116, deg(26)));
        assert(Math.abs(d4.twistDeltaRad - deg(6)) < 1e-4, `Expected +6 deg twist delta, got ${d4.twistDeltaRad}`);
        assert(d4.zoomRatio < 1, 'Zoom remains smoothly active alongside unlocked rotation');
      }

      // 2) Pure two-finger twist unlocks rotation cleanly and blocks accidental <=11% span drift
      {
        const g = new TwoFingerGesture();
        g.begin(...fingersAt(200, 300, 90, 0)); // 180px span

        // Twist +11 deg (> 9.2 deg base) with slight +4% span drift -> rotation unlocks, zero jump
        const d1 = g.update(...fingersAt(200, 300, 94, deg(11)));
        assert(d1.rotateUnlocked && !d1.zoomUnlocked, '11 deg twist should unlock rotation without zooming');
        assert(d1.twistDeltaRad === 0 && d1.zoomRatio === 1, 'Rotation unlock frame must not jump');

        // Continue twisting +10 deg with +11% total span drift (< 15% guarded threshold) -> rotates, ZERO zoom
        const d2 = g.update(...fingersAt(200, 300, 100, deg(21)));
        assert(d2.rotateUnlocked && !d2.zoomUnlocked, '11% span drift during rotation must NOT unlock zoom');
        assert(Math.abs(d2.twistDeltaRad - deg(10)) < 1e-4 && d2.zoomRatio === 1, 'Active rotation emits 1:1 angle delta with neutral zoom');

        // Deliberate pinch spread to +22% (220px vs 180px, +40px >= 22px) unlocks zoom cleanly
        const d3 = g.update(...fingersAt(200, 300, 110, deg(26)));
        assert(d3.rotateUnlocked && d3.zoomUnlocked, 'Deliberate +22% spread during rotation must unlock zoom');
        assert(d3.zoomRatio === 1, 'Zoom unlock frame must re-anchor with zero jump');

        const d4 = g.update(...fingersAt(200, 300, 120, deg(30)));
        assert(d4.zoomRatio < 0.95 && Math.abs(d4.twistDeltaRad - deg(4)) < 1e-4, 'Both zoom and rotate flow smoothly once both unlocked');
      }

      // 3) Angle wraparound across +/-pi boundary (+175 deg -> -175 deg = +10 deg CW, never -350 deg)
      {
        const g = new TwoFingerGesture();
        g.begin(...fingersAt(200, 300, 90, deg(170)));
        const dUnlock = g.update(...fingersAt(200, 300, 90, deg(-178))); // +12 deg CW across +180/-180
        assert(dUnlock.rotateUnlocked, 'Crossing +/-pi by +12 deg must unlock rotation cleanly');
        const dStep = g.update(...fingersAt(200, 300, 90, deg(-170))); // +8 deg CW
        assert(
          Math.abs(dStep.twistDeltaRad - deg(8)) < 1e-4,
          `Angle wraparound must emit +8 deg CW, got ${(dStep.twistDeltaRad * 180) / Math.PI} deg`
        );
      }

      // 4) Two-finger midpoint pan + CameraRig mobile pitch lock & 1:1 clockwise yaw direction
      {
        const cam = new THREE.PerspectiveCamera(45, 1, 1, 5000);
        const rig = new CameraRig(cam);
        rig.setMobilePitchLock(true);
        const initialPitch = rig.getPitch();
        const initialYaw = rig.getYaw();
        const initialDist = rig.getDistance();

        const g = new TwoFingerGesture();
        g.begin(...fingersAt(200, 300, 90, 0));
        // Pan midpoint +20px X, +10px Y while twisting clockwise +15 deg
        g.update(...fingersAt(206, 303, 90, deg(12))); // unlocks pan & rotate
        const d = g.update(...fingersAt(226, 313, 90, deg(22))); // +20, +10 pan & +10 deg CW twist
        assert(Math.abs(d.panDx - 20) < 1e-4 && Math.abs(d.panDy - 10) < 1e-4, 'Two-finger midpoint pan tracks exact screen delta');

        rig.applyDragPan(d.panDx, d.panDy);
        rig.applyTwistRotate(d.twistDeltaRad);
        rig.applyPinchZoom(0.85);
        rig.applyTwoFingerTilt(50); // Must be ignored when mobilePitchLock=true

        for (let i = 0; i < 60; i++) {
          rig.update(0.05, () => null);
        }
        assert(rig.getYaw() > initialYaw + deg(8), `Clockwise two-finger twist must increase yaw (+CW), ${initialYaw} -> ${rig.getYaw()}`);
        assert(rig.getDistance() < initialDist * 0.9, `Pinch zoom-in must decrease camera distance, ${initialDist} -> ${rig.getDistance()}`);
        assert(Math.abs(rig.getPitch() - initialPitch) < 1e-6, `Mobile camera pitch must remain locked (${initialPitch} vs ${rig.getPitch()})`);
        assert(Math.hypot(rig.target.x, rig.target.z) > 1, 'Two-finger midpoint pan must move camera target on XZ plane');

        // Reset restores clean locked state for next touch session
        g.reset();
        assert(!g.isActive() && !g.isZoomUnlocked() && !g.isRotateUnlocked(), 'reset() clears all two-finger gesture flags');
        assertFinite(rig.getYaw(), 'camera yaw');
      }
    });
  },
};
