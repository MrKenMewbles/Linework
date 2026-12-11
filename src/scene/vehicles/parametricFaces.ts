import * as THREE from 'three';
import {
  frontRakeXAtY,
  rearRakeXAtY,
  type SectionPlacement,
  type VehicleBlueprint,
} from './blueprint';
import {
  E_DASH_SCREEN,
  E_ELECTRIC_GREEN,
  E_HEADLIGHT,
  E_LED_AMBER,
  E_MARKER_AMBER,
  E_TAILLIGHT,
  GLASS_SENTINEL,
  LIVERY_SENTINEL,
  M_BUMPER,
  M_CHROME,
  M_CREAM_STRIPE,
  M_DARK_METAL,
  M_DARK_TRIM,
  M_INNER_WALL,
  M_PLATE,
} from './parametricParts';
import type { VehicleBuildContext } from './types';

/**
 * Builds the front face (+X) of the front section with model-specific styling
 * (`van`, `city_classic`, `ev_visor`, `heavy_quad`, `trolley_sleek`, `trolley_heavy`,
 * `tram_retro`, `tram_aero`) using only shared baked materials (0 extra draw calls).
 */
export function addFrontFace(
  exteriorRoot: THREE.Group,
  chassisRoot: THREE.Group,
  leftBlinkerRoot: THREE.Group,
  rightBlinkerRoot: THREE.Group,
  bp: VehicleBlueprint,
  placement: SectionPlacement,
  ctx: VehicleBuildContext
): void {
  const { centerX, halfLen } = placement;
  const frontX = centerX + halfLen;
  const halfW = bp.width * 0.5;
  const sideWallTopY = bp.height - 0.09;
  const isTram = bp.runningGear === 'tram_bogies';
  const style = bp.frontStyle ?? (isTram ? 'tram_retro' : 'city_classic');

  const bumperH = Math.min(0.28, (bp.beltY - bp.baseY) * 0.34);
  const maskH = Math.max(0.3, bp.beltY - (bp.baseY + bumperH) + 0.02);
  const maskMidY = bp.baseY + bumperH + maskH * 0.5 - 0.01;

  // Base structural front bumper, mask & interior lining
  const bumperMat = style === 'tram_retro' ? M_DARK_METAL : M_BUMPER;
  const fBumper = new THREE.Mesh(
    new THREE.BoxGeometry(0.14, bumperH, bp.width - 0.02),
    bumperMat
  );
  fBumper.position.set(frontX - 0.07, bp.baseY + bumperH * 0.5, 0);
  exteriorRoot.add(fBumper);

  const fMask = new THREE.Mesh(
    new THREE.BoxGeometry(0.09, maskH, bp.width - bp.wallT * 2),
    LIVERY_SENTINEL
  );
  fMask.position.set(frontX - 0.045, maskMidY, 0);
  exteriorRoot.add(fMask);

  const fInner = new THREE.Mesh(
    new THREE.BoxGeometry(0.025, bp.beltY - bp.baseY - 0.04, bp.width - bp.wallT * 2 - 0.02),
    M_INNER_WALL
  );
  fInner.position.set(frontX - 0.1, (bp.baseY + bp.beltY) * 0.5, 0);
  exteriorRoot.add(fInner);

  // Sloped windshield, A-pillars, destination header & wipers
  const rakeAngle = Math.atan2(bp.noseRake, bp.height - bp.beltY);
  const slopeLen = Math.hypot(bp.noseRake, bp.height - bp.beltY);
  const pilMidX =
    centerX +
    (frontRakeXAtY(bp, halfLen, bp.beltY) + frontRakeXAtY(bp, halfLen, sideWallTopY)) * 0.5;
  const pilMidY = (bp.beltY + sideWallTopY) * 0.5;

  for (const side of [-1, 1]) {
    const pillar = new THREE.Mesh(
      new THREE.BoxGeometry(0.085, slopeLen - 0.12, 0.085),
      M_DARK_TRIM
    );
    pillar.position.set(pilMidX, pilMidY, side * (halfW - 0.095));
    pillar.rotation.z = rakeAngle;
    exteriorRoot.add(pillar);
  }

  const wsBotY = bp.winBottomY - 0.01;
  const wsTopY = bp.winTopY;
  const wsBotX = centerX + frontRakeXAtY(bp, halfLen, wsBotY);
  const wsTopX = centerX + frontRakeXAtY(bp, halfLen, wsTopY);
  const wsLen = Math.hypot(wsBotX - wsTopX, wsTopY - wsBotY);

  const windshield = new THREE.Mesh(
    new THREE.PlaneGeometry(bp.width - 0.21, wsLen),
    GLASS_SENTINEL
  );
  windshield.position.set((wsBotX + wsTopX) * 0.5 - 0.02, (wsBotY + wsTopY) * 0.5, 0);
  windshield.rotation.order = 'YXZ';
  windshield.rotation.y = Math.PI / 2;
  windshield.rotation.x = -rakeAngle;
  exteriorRoot.add(windshield);

  const hdrBotY = wsTopY;
  const hdrTopY = sideWallTopY;
  const hdrBotX = centerX + frontRakeXAtY(bp, halfLen, hdrBotY);
  const hdrTopX = centerX + frontRakeXAtY(bp, halfLen, hdrTopY);
  const hdrLen = Math.hypot(hdrBotX - hdrTopX, hdrTopY - hdrBotY);
  const hdrMidX = (hdrBotX + hdrTopX) * 0.5 - 0.03;
  const hdrMidY = (hdrBotY + hdrTopY) * 0.5;

  const hdrBox = new THREE.Mesh(
    new THREE.BoxGeometry(0.11, hdrLen + 0.02, bp.width - 0.17),
    M_DARK_TRIM
  );
  hdrBox.position.set(hdrMidX - 0.04, hdrMidY, 0);
  hdrBox.rotation.z = rakeAngle;
  exteriorRoot.add(hdrBox);

  const ledW =
    style === 'tram_retro' ? bp.width * 0.42 : style === 'van' ? bp.width * 0.56 : bp.width * 0.66;
  const ledRouteSign = new THREE.Mesh(
    new THREE.BoxGeometry(0.03, Math.min(0.25, hdrLen * 0.72), ledW),
    E_LED_AMBER
  );
  ledRouteSign.position.set(hdrMidX + 0.02, hdrMidY, 0);
  ledRouteSign.rotation.z = rakeAngle;
  exteriorRoot.add(ledRouteSign);

  // Dual windshield wipers
  for (const [wz, idx] of [
    [-bp.width * 0.18, 0],
    [bp.width * 0.18, 1],
  ] as const) {
    const wiperPivot = new THREE.Group();
    wiperPivot.position.set(wsBotX + 0.01, wsBotY, wz);
    wiperPivot.rotation.z = rakeAngle;

    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.56, 0.02), M_DARK_METAL);
    arm.position.set(0.02, 0.27, idx === 0 ? 0.13 : -0.13);
    arm.rotation.x = idx === 0 ? -0.45 : 0.45;
    wiperPivot.add(arm);

    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.5, 0.026), M_BUMPER);
    blade.position.set(0.015, 0.5, idx === 0 ? 0.29 : -0.29);
    blade.rotation.x = idx === 0 ? -0.25 : 0.25;
    wiperPivot.add(blade);
    exteriorRoot.add(wiperPivot);
  }

  // Distinct model-specific front grille, nose contour, headlights & blinkers
  const hlY = bp.baseY + bumperH + maskH * 0.24;
  const hlZ = bp.width * 0.36;

  switch (style) {
    case 'van': {
      // Short protruding van bonnet/snout + 3-slat wide radiator grille + chrome bar
      const hood = new THREE.Mesh(
        new THREE.BoxGeometry(0.26, maskH * 0.78, bp.width - 0.18),
        LIVERY_SENTINEL
      );
      hood.position.set(frontX + 0.07, bp.baseY + bumperH + maskH * 0.34, 0);
      exteriorRoot.add(hood);

      const hoodSlope = new THREE.Mesh(
        new THREE.BoxGeometry(0.28, 0.16, bp.width - 0.2),
        LIVERY_SENTINEL
      );
      hoodSlope.position.set(frontX + 0.05, bp.beltY - 0.12, 0);
      hoodSlope.rotation.z = -0.32;
      exteriorRoot.add(hoodSlope);

      const snoutX = frontX + 0.2;
      const vanBumper = new THREE.Mesh(
        new THREE.BoxGeometry(0.22, bumperH * 0.92, bp.width - 0.06),
        M_BUMPER
      );
      vanBumper.position.set(frontX + 0.1, bp.baseY + bumperH * 0.46, 0);
      exteriorRoot.add(vanBumper);

      const grilleBg = new THREE.Mesh(
        new THREE.BoxGeometry(0.03, maskH * 0.56, bp.width * 0.52),
        M_DARK_TRIM
      );
      grilleBg.position.set(snoutX, hlY + 0.02, 0);
      exteriorRoot.add(grilleBg);

      for (const dy of [-0.08, 0, 0.08]) {
        const slat = new THREE.Mesh(
          new THREE.BoxGeometry(0.02, 0.024, bp.width * 0.48),
          dy === 0 ? M_CHROME : M_DARK_METAL
        );
        slat.position.set(snoutX + 0.012, hlY + 0.02 + dy, 0);
        exteriorRoot.add(slat);
      }

      for (const side of [-1, 1]) {
        const hz = side * (bp.width * 0.35);
        const housing = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.19, 0.26), M_DARK_TRIM);
        housing.position.set(snoutX - 0.005, hlY + 0.04, hz);
        exteriorRoot.add(housing);

        const beam = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.12, 0.18), E_HEADLIGHT);
        beam.position.set(snoutX + 0.012, hlY + 0.06, hz - side * 0.02);
        exteriorRoot.add(beam);

        const blinker = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.06, 0.12), E_MARKER_AMBER);
        blinker.position.set(snoutX + 0.014, hlY - 0.04, hz + side * 0.05);
        (side < 0 ? leftBlinkerRoot : rightBlinkerRoot).add(blinker);
      }

      const fPlate = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.11, 0.46), M_PLATE);
      fPlate.position.set(snoutX + 0.018, bp.baseY + bumperH * 0.52, 0);
      exteriorRoot.add(fPlate);
      break;
    }

    case 'ev_visor': {
      // Full-width glossy black EV visor mask + razor-slim LED blade + glowing emerald DRL bar
      const visor = new THREE.Mesh(
        new THREE.BoxGeometry(0.03, maskH + 0.08, bp.width - 0.14),
        M_DARK_TRIM
      );
      visor.position.set(frontX + 0.002, maskMidY + 0.02, 0);
      exteriorRoot.add(visor);

      const ecoBar = new THREE.Mesh(
        new THREE.BoxGeometry(0.026, 0.042, bp.width * 0.74),
        E_ELECTRIC_GREEN
      );
      ecoBar.position.set(frontX + 0.016, bp.beltY - 0.05, 0);
      exteriorRoot.add(ecoBar);

      const lowerAccent = new THREE.Mesh(
        new THREE.BoxGeometry(0.022, 0.03, bp.width * 0.46),
        E_ELECTRIC_GREEN
      );
      lowerAccent.position.set(frontX + 0.016, bp.baseY + bumperH + 0.05, 0);
      exteriorRoot.add(lowerAccent);

      for (const side of [-1, 1]) {
        const hz = side * (bp.width * 0.34);
        // Razor-slim LED headlight strip
        const ledBlade = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.065, 0.36), E_HEADLIGHT);
        ledBlade.position.set(frontX + 0.016, hlY + 0.03, hz);
        exteriorRoot.add(ledBlade);

        // Angled lower cheek accent + dynamic blinker
        const blinker = new THREE.Mesh(new THREE.BoxGeometry(0.038, 0.055, 0.14), E_MARKER_AMBER);
        blinker.position.set(frontX + 0.018, hlY - 0.045, hz + side * 0.1);
        (side < 0 ? leftBlinkerRoot : rightBlinkerRoot).add(blinker);
      }

      const fPlate = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.12, 0.5), M_PLATE);
      fPlate.position.set(frontX + 0.01, bp.baseY + bumperH * 0.56, 0);
      exteriorRoot.add(fPlate);
      break;
    }

    case 'heavy_quad': {
      // Articulated heavy-duty transit face: dark lower valence, split twin intake, stacked quad headlights
      const valence = new THREE.Mesh(
        new THREE.BoxGeometry(0.04, maskH * 0.48, bp.width * 0.62),
        M_BUMPER
      );
      valence.position.set(frontX + 0.004, bp.baseY + bumperH + maskH * 0.22, 0);
      exteriorRoot.add(valence);

      // Split horizontal twin intake slots + silver center crossbar
      for (const dy of [-0.07, 0.07]) {
        const slot = new THREE.Mesh(
          new THREE.BoxGeometry(0.03, 0.055, bp.width * 0.44),
          M_DARK_TRIM
        );
        slot.position.set(frontX + 0.016, maskMidY + dy, 0);
        exteriorRoot.add(slot);
      }
      const badgeBar = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.03, bp.width * 0.5), M_CHROME);
      badgeBar.position.set(frontX + 0.016, maskMidY, 0);
      exteriorRoot.add(badgeBar);

      // Bold dark windshield brow over destination box
      const brow = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.11, bp.width - 0.08), M_BUMPER);
      brow.position.set(hdrTopX + 0.03, sideWallTopY + 0.01, 0);
      exteriorRoot.add(brow);

      for (const side of [-1, 1]) {
        const hz = side * (bp.width * 0.37);
        const pod = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.26, 0.32), M_DARK_TRIM);
        pod.position.set(frontX - 0.005, hlY + 0.04, hz);
        exteriorRoot.add(pod);

        // Stacked dual-tier quad lamps
        for (const dy of [0.06, -0.05]) {
          const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.07, 0.19), E_HEADLIGHT);
          lamp.position.set(frontX + 0.012, hlY + 0.04 + dy, hz - side * 0.035);
          exteriorRoot.add(lamp);
        }

        const blinker = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.2, 0.075), E_MARKER_AMBER);
        blinker.position.set(frontX + 0.014, hlY + 0.04, hz + side * 0.11);
        (side < 0 ? leftBlinkerRoot : rightBlinkerRoot).add(blinker);
      }

      const fPlate = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.12, 0.5), M_PLATE);
      fPlate.position.set(frontX + 0.01, bp.baseY + bumperH * 0.58, 0);
      exteriorRoot.add(fPlate);
      break;
    }

    case 'trolley_sleek':
    case 'trolley_heavy': {
      // Trolleybus face: bright cyan/chrome electric transit bar + distinct corner light pods
      const isHeavy = style === 'trolley_heavy';
      const beltTrim = new THREE.Mesh(
        new THREE.BoxGeometry(0.025, 0.055, bp.width - 0.16),
        M_CHROME
      );
      beltTrim.position.set(frontX + 0.008, bp.beltY - 0.05, 0);
      exteriorRoot.add(beltTrim);

      const cyanBar = new THREE.Mesh(
        new THREE.BoxGeometry(0.026, 0.034, bp.width * (isHeavy ? 0.62 : 0.48)),
        E_DASH_SCREEN
      );
      cyanBar.position.set(frontX + 0.012, maskMidY + 0.04, 0);
      exteriorRoot.add(cyanBar);

      if (isHeavy) {
        const lowerShield = new THREE.Mesh(
          new THREE.BoxGeometry(0.045, bumperH + 0.12, bp.width * 0.66),
          M_DARK_TRIM
        );
        lowerShield.position.set(frontX + 0.004, bp.baseY + (bumperH + 0.12) * 0.5, 0);
        exteriorRoot.add(lowerShield);
      } else {
        const vent = new THREE.Mesh(
          new THREE.BoxGeometry(0.022, 0.14, bp.width * 0.36),
          M_DARK_TRIM
        );
        vent.position.set(frontX + 0.006, maskMidY - 0.1, 0);
        exteriorRoot.add(vent);
      }

      for (const side of [-1, 1]) {
        const hz = side * hlZ;
        const housing = new THREE.Mesh(
          new THREE.BoxGeometry(0.04, isHeavy ? 0.22 : 0.16, 0.34),
          M_DARK_TRIM
        );
        housing.position.set(frontX - 0.006, hlY + 0.02, hz);
        exteriorRoot.add(housing);

        const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.09, 0.22), E_HEADLIGHT);
        lamp.position.set(frontX + 0.008, hlY + 0.02, hz - side * 0.04);
        exteriorRoot.add(lamp);

        if (isHeavy) {
          // Vertical corner LED DRL blade distinguishing articulated trolleybus
          const drl = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.28, 0.035), E_DASH_SCREEN);
          drl.position.set(frontX + 0.01, hlY + 0.16, side * (halfW - 0.12));
          exteriorRoot.add(drl);
        }

        const blinker = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.12, 0.085), E_MARKER_AMBER);
        blinker.position.set(frontX + 0.012, hlY + 0.02, hz + side * 0.115);
        (side < 0 ? leftBlinkerRoot : rightBlinkerRoot).add(blinker);
      }

      const fPlate = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.12, 0.5), M_PLATE);
      fPlate.position.set(frontX + 0.012, bp.baseY + bumperH * 0.56, 0);
      exteriorRoot.add(fPlate);
      break;
    }

    case 'tram_retro': {
      // Classic retro streetcar (Tatra T3 vibe): cream band, twin round chrome headlights, chrome mustache & coupler
      const creamBand = new THREE.Mesh(
        new THREE.BoxGeometry(0.026, 0.28, bp.width - 0.08),
        M_CREAM_STRIPE
      );
      creamBand.position.set(frontX + 0.004, (bp.baseY + bp.beltY) * 0.52, 0);
      exteriorRoot.add(creamBand);

      const mustache = new THREE.Mesh(
        new THREE.BoxGeometry(0.028, 0.045, bp.width * 0.68),
        M_CHROME
      );
      mustache.position.set(frontX + 0.012, bp.beltY - 0.08, 0);
      exteriorRoot.add(mustache);

      const emblem = new THREE.Mesh(
        new THREE.CylinderGeometry(0.095, 0.095, 0.03, 12),
        M_CHROME
      );
      emblem.rotation.z = Math.PI / 2;
      emblem.position.set(frontX + 0.014, maskMidY + 0.06, 0);
      exteriorRoot.add(emblem);

      // Ribbed steel bumper bar + protruding Scharfenberg coupler
      const bumperGuard = new THREE.Mesh(
        new THREE.BoxGeometry(0.08, 0.12, bp.width + 0.02),
        M_BUMPER
      );
      bumperGuard.position.set(frontX + 0.03, bp.baseY + 0.14, 0);
      exteriorRoot.add(bumperGuard);

      const coupler = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.14, 0.28), M_DARK_METAL);
      coupler.position.set(frontX + 0.14, bp.baseY + 0.13, 0);
      exteriorRoot.add(coupler);

      // Iconic twin round chrome-bezel vintage headlights
      const roundY = bp.baseY + bumperH + maskH * 0.34;
      for (const side of [-1, 1]) {
        const hz = side * (bp.width * 0.31);
        const bezel = new THREE.Mesh(
          new THREE.CylinderGeometry(0.125, 0.13, 0.04, 14),
          M_CHROME
        );
        bezel.rotation.z = Math.PI / 2;
        bezel.position.set(frontX + 0.01, roundY, hz);
        exteriorRoot.add(bezel);

        const lens = new THREE.Mesh(
          new THREE.CylinderGeometry(0.1, 0.1, 0.046, 14),
          E_HEADLIGHT
        );
        lens.rotation.z = Math.PI / 2;
        lens.position.set(frontX + 0.014, roundY, hz);
        exteriorRoot.add(lens);

        const blinker = new THREE.Mesh(
          new THREE.CylinderGeometry(0.055, 0.055, 0.045, 10),
          E_MARKER_AMBER
        );
        blinker.rotation.z = Math.PI / 2;
        blinker.position.set(frontX + 0.014, roundY + 0.16, side * (halfW - 0.17));
        (side < 0 ? leftBlinkerRoot : rightBlinkerRoot).add(blinker);
      }
      break;
    }

    case 'tram_aero': {
      // Sleek modern LRT nose: full-height dark aero visor mask, boomerang LED headlights, recessed coupler
      const aeroMask = new THREE.Mesh(
        new THREE.BoxGeometry(0.035, maskH + 0.14, bp.width - 0.12),
        M_DARK_TRIM
      );
      aeroMask.position.set(frontX + 0.004, maskMidY + 0.04, 0);
      exteriorRoot.add(aeroMask);

      const lowerSkirt = new THREE.Mesh(
        new THREE.BoxGeometry(0.18, bumperH * 0.9, bp.width - 0.16),
        M_BUMPER
      );
      lowerSkirt.position.set(frontX + 0.02, bp.baseY + bumperH * 0.45, 0);
      exteriorRoot.add(lowerSkirt);

      const couplerCover = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 0.44), M_DARK_METAL);
      couplerCover.position.set(frontX + 0.08, bp.baseY + 0.13, 0);
      exteriorRoot.add(couplerCover);

      const aeroLedStrip = new THREE.Mesh(
        new THREE.BoxGeometry(0.028, 0.036, bp.width * 0.62),
        E_ELECTRIC_GREEN
      );
      aeroLedStrip.position.set(frontX + 0.02, bp.beltY - 0.04, 0);
      exteriorRoot.add(aeroLedStrip);

      for (const side of [-1, 1]) {
        const hz = side * (bp.width * 0.34);
        // Angled boomerang LED headlight
        const boomH = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.06, 0.34), E_HEADLIGHT);
        boomH.position.set(frontX + 0.02, hlY + 0.02, hz);
        boomH.rotation.x = side * -0.18;
        exteriorRoot.add(boomH);

        const boomV = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.24, 0.055), E_HEADLIGHT);
        boomV.position.set(frontX + 0.02, hlY + 0.14, hz + side * 0.14);
        exteriorRoot.add(boomV);

        const blinker = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.075, 0.14), E_MARKER_AMBER);
        blinker.position.set(frontX + 0.022, hlY - 0.06, hz + side * 0.08);
        (side < 0 ? leftBlinkerRoot : rightBlinkerRoot).add(blinker);
      }
      break;
    }

    case 'city_classic':
    default: {
      // Classic Euro low-floor diesel city bus (matches dieselCityBus.ts proportions)
      const fGrille = new THREE.Mesh(
        new THREE.BoxGeometry(0.025, Math.min(0.24, maskH * 0.42), bp.width * 0.45),
        M_DARK_TRIM
      );
      fGrille.position.set(frontX - 0.005, bp.baseY + bumperH + maskH * 0.45, 0);
      exteriorRoot.add(fGrille);

      const chromeBar = new THREE.Mesh(
        new THREE.BoxGeometry(0.02, 0.026, bp.width * 0.4),
        M_CHROME
      );
      chromeBar.position.set(frontX + 0.008, bp.baseY + bumperH + maskH * 0.45, 0);
      exteriorRoot.add(chromeBar);

      for (const side of [-1, 1]) {
        const hz = side * hlZ;
        const housing = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.15, 0.34), M_DARK_TRIM);
        housing.position.set(frontX - 0.01, hlY - 0.04, hz);
        exteriorRoot.add(housing);

        const mainBeam = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.1, 0.21), E_HEADLIGHT);
        mainBeam.position.set(frontX + 0.002, hlY - 0.04, hz - side * 0.045);
        exteriorRoot.add(mainBeam);

        const blinker = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.11, 0.095), E_MARKER_AMBER);
        blinker.position.set(frontX + 0.006, hlY - 0.04, hz + side * 0.115);
        (side < 0 ? leftBlinkerRoot : rightBlinkerRoot).add(blinker);

        const fogLamp = new THREE.Mesh(
          new THREE.CylinderGeometry(0.038, 0.038, 0.03, 10),
          E_HEADLIGHT
        );
        fogLamp.rotation.z = Math.PI / 2;
        fogLamp.position.set(frontX - 0.005, bp.baseY + bumperH * 0.5, hz * 0.96);
        exteriorRoot.add(fogLamp);
      }

      const fPlate = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.12, 0.5), M_PLATE);
      fPlate.position.set(frontX + 0.006, bp.baseY + bumperH * 0.62, 0);
      exteriorRoot.add(fPlate);
      break;
    }
  }

  // Side exterior mirrors (full bus mirrors or compact tram mirrors)
  const mirrorY = bp.winBottomY + (bp.winTopY - bp.winBottomY) * 0.66;
  const mirrorX = centerX + frontRakeXAtY(bp, halfLen, mirrorY) + 0.16;
  const armReach = isTram ? 0.22 : 0.32;
  for (const side of [-1, 1]) {
    const mirrorGroup = new THREE.Group();
    mirrorGroup.position.set(mirrorX, mirrorY, side * (halfW - 0.03));

    const arm1 = new THREE.Mesh(
      new THREE.CylinderGeometry(0.014, 0.014, armReach, 6),
      M_DARK_METAL
    );
    arm1.rotation.x = Math.PI / 2;
    arm1.rotation.z = -0.32;
    arm1.position.set(0.07, 0.09, side * (armReach * 0.45));
    mirrorGroup.add(arm1);

    const head = new THREE.Mesh(
      new THREE.BoxGeometry(0.095, isTram ? 0.24 : 0.34, 0.16),
      M_BUMPER
    );
    head.position.set(0.16, -0.02, side * (armReach * 0.78));
    head.rotation.y = side * -0.18;
    mirrorGroup.add(head);
    exteriorRoot.add(mirrorGroup);
  }

  // Front roof clearance lights
  const roofFrontX = centerX + frontRakeXAtY(bp, halfLen, bp.height);
  for (const side of [-1, 1]) {
    const fClr = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.03, 0.08), E_HEADLIGHT);
    fClr.position.set(roofFrontX + 0.01, bp.height - 0.02, side * (halfW - 0.18));
    exteriorRoot.add(fClr);
  }

  // Headlight beam sits on the road plane inside chassisRoot (never dips below asphalt on pitch!)
  const beam = new THREE.Mesh(ctx.pool.beamGeo, ctx.materials.busHeadlightBeam);
  beam.position.set(frontX + 3.8, 0.14, 0);
  beam.renderOrder = 6;
  chassisRoot.add(beam);
}

/**
 * Builds the rear wall (-X) of the rear section with model-specific styling
 * (`van`, `diesel_louver`, `ev_clean`, `artic_heavy`, `trolley_reels`, `tram_retro`, `tram_aero`).
 */
export function addRearFace(
  exteriorRoot: THREE.Group,
  leftBlinkerRoot: THREE.Group,
  rightBlinkerRoot: THREE.Group,
  brakeLightsRoot: THREE.Group,
  bp: VehicleBlueprint,
  placement: SectionPlacement
): void {
  const { centerX, halfLen } = placement;
  const rearX = centerX - halfLen;
  const halfW = bp.width * 0.5;
  const sideWallTopY = bp.height - 0.09;
  const isTram = bp.runningGear === 'tram_bogies';
  const rearRake = bp.rearRake ?? 0;
  const style = bp.rearStyle ?? (isTram ? 'tram_retro' : 'diesel_louver');

  const bumperH = Math.min(0.27, (bp.beltY - bp.baseY) * 0.33);
  const rBumper = new THREE.Mesh(
    new THREE.BoxGeometry(0.12, bumperH, bp.width - 0.02),
    style === 'tram_retro' ? M_DARK_METAL : M_BUMPER
  );
  rBumper.position.set(rearX + 0.06, bp.baseY + bumperH * 0.5, 0);
  exteriorRoot.add(rBumper);

  const lowerPanelTopY = bp.winBottomY + 0.1;
  const lowerH = Math.max(0.35, lowerPanelTopY - (bp.baseY + bumperH));
  const rLower = new THREE.Mesh(
    new THREE.BoxGeometry(0.075, lowerH, bp.width - bp.wallT * 2),
    LIVERY_SENTINEL
  );
  rLower.position.set(rearX + 0.038, bp.baseY + bumperH + lowerH * 0.5, 0);
  exteriorRoot.add(rLower);

  const rInner = new THREE.Mesh(
    new THREE.BoxGeometry(0.025, lowerH - 0.04, bp.width - bp.wallT * 2 - 0.02),
    M_INNER_WALL
  );
  rInner.position.set(rearX + 0.088, bp.baseY + bumperH + lowerH * 0.5, 0);
  exteriorRoot.add(rInner);

  // Rear upper pillars, header & rear window
  const rWinBotY = lowerPanelTopY;
  const rWinTopY = Math.min(bp.winTopY - 0.08, sideWallTopY - 0.34);
  const rWinH = Math.max(0.5, rWinTopY - rWinBotY);
  const rWinW = style === 'tram_retro' || style === 'tram_aero' ? bp.width - 0.44 : bp.width - 0.62;
  const rearAngle = rearRake > 0.02 ? Math.atan2(rearRake, bp.height - bp.beltY) : 0;

  const rWinBotX = centerX + rearRakeXAtY(bp, halfLen, rWinBotY);
  const rWinTopX = centerX + rearRakeXAtY(bp, halfLen, rWinTopY);
  const rWinSlopeLen = Math.hypot(rWinTopX - rWinBotX, rWinH);

  const rWin = new THREE.Mesh(new THREE.PlaneGeometry(rWinW, rWinSlopeLen), GLASS_SENTINEL);
  rWin.position.set((rWinBotX + rWinTopX) * 0.5 + 0.035, (rWinBotY + rWinTopY) * 0.5, 0);
  rWin.rotation.order = 'YXZ';
  rWin.rotation.y = -Math.PI / 2;
  rWin.rotation.x = -rearAngle;
  exteriorRoot.add(rWin);

  const upperSpanH = sideWallTopY - rWinBotY;
  const upperBotX = centerX + rearRakeXAtY(bp, halfLen, rWinBotY);
  const upperTopX = centerX + rearRakeXAtY(bp, halfLen, sideWallTopY);
  const upperSlopeLen = Math.hypot(upperTopX - upperBotX, upperSpanH);
  const colW = (bp.width - bp.wallT * 2 - rWinW) * 0.5 + 0.02;
  const upperSurroundMat =
    style === 'ev_clean' || style === 'tram_aero' ? M_DARK_TRIM : LIVERY_SENTINEL;

  for (const side of [-1, 1]) {
    const col = new THREE.Mesh(
      new THREE.BoxGeometry(0.075, upperSlopeLen, colW),
      upperSurroundMat
    );
    col.position.set(
      (upperBotX + upperTopX) * 0.5 + 0.038,
      (rWinBotY + sideWallTopY) * 0.5,
      side * (halfW - bp.wallT - colW * 0.5)
    );
    col.rotation.z = -rearAngle;
    exteriorRoot.add(col);
  }

  const hdrH = sideWallTopY - rWinTopY;
  const hdrSlopeLen = Math.hypot(upperTopX - rWinTopX, hdrH);
  const rHeader = new THREE.Mesh(
    new THREE.BoxGeometry(0.075, hdrSlopeLen + 0.02, rWinW + 0.04),
    upperSurroundMat
  );
  rHeader.position.set((rWinTopX + upperTopX) * 0.5 + 0.038, (rWinTopY + sideWallTopY) * 0.5, 0);
  rHeader.rotation.z = -rearAngle;
  exteriorRoot.add(rHeader);

  // Roof rear clearance lights & dynamic top 3rd brake light
  const roofRearX = centerX + rearRakeXAtY(bp, halfLen, bp.height);
  for (const side of [-1, 1]) {
    const rClr = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.03, 0.08), E_TAILLIGHT);
    rClr.position.set(roofRearX - 0.005, bp.height - 0.02, side * (halfW - 0.18));
    exteriorRoot.add(rClr);
  }

  const topBrakeX = centerX + rearRakeXAtY(bp, halfLen, sideWallTopY - 0.12);
  const topBrake = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.06, 0.62), E_TAILLIGHT);
  topBrake.position.set(topBrakeX - 0.008, sideWallTopY - 0.12, 0);
  topBrake.rotation.z = -rearAngle;
  brakeLightsRoot.add(topBrake);

  // Model-specific rear face architecture & tail/brake/blinker signatures
  const clusterY = bp.baseY + bumperH + lowerH * 0.42;
  const clusterZ = halfW - 0.16;

  switch (style) {
    case 'van': {
      // Twin vertical split barn doors with center seam, divider bar & black door handle
      const seam = new THREE.Mesh(
        new THREE.BoxGeometry(0.02, rWinTopY - (bp.baseY + bumperH), 0.03),
        M_DARK_TRIM
      );
      seam.position.set(rearX - 0.004, (bp.baseY + bumperH + rWinTopY) * 0.5, 0);
      exteriorRoot.add(seam);

      const handle = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.14, 0.04), M_BUMPER);
      handle.position.set(rearX - 0.012, clusterY + 0.02, 0.1);
      exteriorRoot.add(handle);

      for (const side of [-1, 1]) {
        const tz = side * (halfW - 0.13);
        const tower = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.56, 0.13), M_DARK_TRIM);
        tower.position.set(rearX + 0.002, clusterY + 0.08, tz);
        exteriorRoot.add(tower);

        const pos = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.14, 0.095), E_TAILLIGHT);
        pos.position.set(rearX - 0.005, clusterY + 0.25, tz);
        exteriorRoot.add(pos);

        const brake = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.24, 0.1), E_TAILLIGHT);
        brake.position.set(rearX - 0.01, clusterY + 0.08, tz);
        brakeLightsRoot.add(brake);

        const blinker = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.12, 0.1), E_MARKER_AMBER);
        blinker.position.set(rearX - 0.01, clusterY - 0.12, tz);
        (side < 0 ? leftBlinkerRoot : rightBlinkerRoot).add(blinker);
      }

      const rPlate = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.11, 0.44), M_PLATE);
      rPlate.position.set(rearX - 0.008, clusterY - 0.05, -0.34);
      exteriorRoot.add(rPlate);
      break;
    }

    case 'ev_clean': {
      // Smooth ventless EV tail with full-width horizontal LED tail blade & emerald accent bar
      const ecoStrip = new THREE.Mesh(
        new THREE.BoxGeometry(0.024, 0.034, bp.width * 0.72),
        E_ELECTRIC_GREEN
      );
      ecoStrip.position.set(rearX - 0.005, lowerPanelTopY - 0.1, 0);
      exteriorRoot.add(ecoStrip);

      const fullTailBar = new THREE.Mesh(
        new THREE.BoxGeometry(0.028, 0.055, bp.width - 0.22),
        E_TAILLIGHT
      );
      fullTailBar.position.set(rearX - 0.004, lowerPanelTopY - 0.03, 0);
      exteriorRoot.add(fullTailBar);

      const fullBrakeBar = new THREE.Mesh(
        new THREE.BoxGeometry(0.04, 0.075, bp.width - 0.24),
        E_TAILLIGHT
      );
      fullBrakeBar.position.set(rearX - 0.01, lowerPanelTopY - 0.03, 0);
      brakeLightsRoot.add(fullBrakeBar);

      for (const side of [-1, 1]) {
        const tz = side * (halfW - 0.2);
        const pod = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.22, 0.26), M_DARK_TRIM);
        pod.position.set(rearX + 0.002, clusterY - 0.04, tz);
        exteriorRoot.add(pod);

        const brake = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.09, 0.22), E_TAILLIGHT);
        brake.position.set(rearX - 0.01, clusterY + 0.01, tz);
        brakeLightsRoot.add(brake);

        const blinker = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.075, 0.22), E_MARKER_AMBER);
        blinker.position.set(rearX - 0.01, clusterY - 0.09, tz);
        (side < 0 ? leftBlinkerRoot : rightBlinkerRoot).add(blinker);
      }

      const rPlate = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.12, 0.5), M_PLATE);
      rPlate.position.set(rearX - 0.006, bp.baseY + bumperH * 0.6, 0);
      exteriorRoot.add(rPlate);
      break;
    }

    case 'trolley_reels': {
      // Iconic dual cylindrical trolleybus rope retriever drums + cables rising toward roof poles
      const cyanTrim = new THREE.Mesh(
        new THREE.BoxGeometry(0.022, 0.032, bp.width * 0.6),
        E_DASH_SCREEN
      );
      cyanTrim.position.set(rearX - 0.005, lowerPanelTopY - 0.03, 0);
      exteriorRoot.add(cyanTrim);

      const reelY = bp.baseY + bumperH + lowerH * 0.54;
      for (const rz of [-0.46, 0.46]) {
        const drum = new THREE.Mesh(
          new THREE.CylinderGeometry(0.145, 0.145, 0.12, 14),
          M_DARK_METAL
        );
        drum.rotation.z = Math.PI / 2;
        drum.position.set(rearX - 0.055, reelY, rz);
        exteriorRoot.add(drum);

        const cap = new THREE.Mesh(
          new THREE.CylinderGeometry(0.08, 0.08, 0.135, 10),
          M_CHROME
        );
        cap.rotation.z = Math.PI / 2;
        cap.position.set(rearX - 0.058, reelY, rz);
        exteriorRoot.add(cap);

        // Tension rope rising vertically along the rear toward roof collectors
        const ropeH = bp.height - reelY;
        const rope = new THREE.Mesh(
          new THREE.CylinderGeometry(0.01, 0.01, ropeH, 6),
          M_BUMPER
        );
        rope.position.set(rearX - 0.055, reelY + ropeH * 0.5, rz);
        exteriorRoot.add(rope);
      }

      for (const side of [-1, 1]) {
        const tz = side * clusterZ;
        const cluster = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.48, 0.14), M_DARK_TRIM);
        cluster.position.set(rearX + 0.004, clusterY, tz);
        exteriorRoot.add(cluster);

        const tailPos = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.12, 0.1), E_TAILLIGHT);
        tailPos.position.set(rearX - 0.004, clusterY + 0.16, tz);
        exteriorRoot.add(tailPos);

        const brake = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.24, 0.11), E_TAILLIGHT);
        brake.position.set(rearX - 0.01, clusterY + 0.05, tz);
        brakeLightsRoot.add(brake);

        const blinker = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.12, 0.11), E_MARKER_AMBER);
        blinker.position.set(rearX - 0.01, clusterY - 0.14, tz);
        (side < 0 ? leftBlinkerRoot : rightBlinkerRoot).add(blinker);
      }

      const rPlate = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.12, 0.5), M_PLATE);
      rPlate.position.set(rearX - 0.006, bp.baseY + bumperH * 0.6, 0);
      exteriorRoot.add(rPlate);
      break;
    }

    case 'tram_retro': {
      // Classic Tatra rear: cream wraparound band, round vintage tail/brake lamps, steel bumper & coupler
      const creamBand = new THREE.Mesh(
        new THREE.BoxGeometry(0.026, 0.28, bp.width - 0.08),
        M_CREAM_STRIPE
      );
      creamBand.position.set(rearX - 0.004, (bp.baseY + bp.beltY) * 0.52, 0);
      exteriorRoot.add(creamBand);

      const rearGuard = new THREE.Mesh(
        new THREE.BoxGeometry(0.08, 0.12, bp.width + 0.02),
        M_BUMPER
      );
      rearGuard.position.set(rearX - 0.03, bp.baseY + 0.14, 0);
      exteriorRoot.add(rearGuard);

      const coupler = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.14, 0.26), M_DARK_METAL);
      coupler.position.set(rearX - 0.12, bp.baseY + 0.13, 0);
      exteriorRoot.add(coupler);

      for (const side of [-1, 1]) {
        const tz = side * (bp.width * 0.34);
        const bezel = new THREE.Mesh(
          new THREE.CylinderGeometry(0.11, 0.115, 0.04, 14),
          M_CHROME
        );
        bezel.rotation.z = Math.PI / 2;
        bezel.position.set(rearX - 0.01, clusterY + 0.06, tz);
        exteriorRoot.add(bezel);

        const tail = new THREE.Mesh(
          new THREE.CylinderGeometry(0.085, 0.085, 0.045, 14),
          E_TAILLIGHT
        );
        tail.rotation.z = Math.PI / 2;
        tail.position.set(rearX - 0.014, clusterY + 0.06, tz);
        exteriorRoot.add(tail);

        const brake = new THREE.Mesh(
          new THREE.CylinderGeometry(0.095, 0.095, 0.052, 14),
          E_TAILLIGHT
        );
        brake.rotation.z = Math.PI / 2;
        brake.position.set(rearX - 0.018, clusterY + 0.06, tz);
        brakeLightsRoot.add(brake);

        const blinker = new THREE.Mesh(
          new THREE.CylinderGeometry(0.06, 0.06, 0.048, 10),
          E_MARKER_AMBER
        );
        blinker.rotation.z = Math.PI / 2;
        blinker.position.set(rearX - 0.016, clusterY - 0.11, side * (halfW - 0.17));
        (side < 0 ? leftBlinkerRoot : rightBlinkerRoot).add(blinker);
      }
      break;
    }

    case 'tram_aero': {
      // Sleek symmetric modern LRT tail: dark lower skirt, boomerang LED tail/brake signature, eco strip
      const aeroApron = new THREE.Mesh(
        new THREE.BoxGeometry(0.032, lowerH + 0.04, bp.width - 0.14),
        M_DARK_TRIM
      );
      aeroApron.position.set(rearX - 0.003, bp.baseY + bumperH + lowerH * 0.5, 0);
      exteriorRoot.add(aeroApron);

      const ecoStrip = new THREE.Mesh(
        new THREE.BoxGeometry(0.028, 0.034, bp.width * 0.58),
        E_ELECTRIC_GREEN
      );
      ecoStrip.position.set(rearX - 0.02, lowerPanelTopY - 0.04, 0);
      exteriorRoot.add(ecoStrip);

      const couplerCover = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.16, 0.42), M_DARK_METAL);
      couplerCover.position.set(rearX - 0.06, bp.baseY + 0.13, 0);
      exteriorRoot.add(couplerCover);

      for (const side of [-1, 1]) {
        const tz = side * (bp.width * 0.34);
        const tailH = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.05, 0.32), E_TAILLIGHT);
        tailH.position.set(rearX - 0.018, clusterY + 0.04, tz);
        exteriorRoot.add(tailH);

        const brakeV = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.34, 0.06), E_TAILLIGHT);
        brakeV.position.set(rearX - 0.022, clusterY + 0.12, tz + side * 0.14);
        brakeLightsRoot.add(brakeV);

        const blinker = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.075, 0.14), E_MARKER_AMBER);
        blinker.position.set(rearX - 0.022, clusterY - 0.06, tz + side * 0.08);
        (side < 0 ? leftBlinkerRoot : rightBlinkerRoot).add(blinker);
      }
      break;
    }

    case 'artic_heavy': {
      // Heavy articulated pusher rear: oversized multi-row radiator louvers + tall high-vis corner towers
      for (const gz of [-0.68, 0, 0.68]) {
        const louver = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.42, 0.5), M_DARK_TRIM);
        louver.position.set(rearX - 0.002, bp.baseY + bumperH + lowerH * 0.48, gz);
        exteriorRoot.add(louver);
      }
      const tailBar = new THREE.Mesh(
        new THREE.BoxGeometry(0.024, 0.045, bp.width * 0.84),
        E_TAILLIGHT
      );
      tailBar.position.set(rearX - 0.004, lowerPanelTopY - 0.03, 0);
      exteriorRoot.add(tailBar);

      for (const side of [-1, 1]) {
        const tz = side * clusterZ;
        const tower = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.72, 0.15), M_DARK_TRIM);
        tower.position.set(rearX + 0.002, clusterY + 0.12, tz);
        exteriorRoot.add(tower);

        const tailPos = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.16, 0.1), E_TAILLIGHT);
        tailPos.position.set(rearX - 0.005, clusterY + 0.34, tz);
        exteriorRoot.add(tailPos);

        const brake = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.3, 0.11), E_TAILLIGHT);
        brake.position.set(rearX - 0.01, clusterY + 0.12, tz);
        brakeLightsRoot.add(brake);

        const blinker = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.14, 0.11), E_MARKER_AMBER);
        blinker.position.set(rearX - 0.01, clusterY - 0.14, tz);
        (side < 0 ? leftBlinkerRoot : rightBlinkerRoot).add(blinker);
      }

      const rPlate = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.12, 0.5), M_PLATE);
      rPlate.position.set(rearX - 0.006, bp.baseY + bumperH * 0.6, 0);
      exteriorRoot.add(rPlate);
      break;
    }

    case 'diesel_louver':
    default: {
      // Classic diesel city bus rear (3 cooling grilles, tail bar, vertical corner clusters)
      for (const gz of [-0.66, 0, 0.66]) {
        const grill = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.28, 0.44), M_DARK_TRIM);
        grill.position.set(rearX + 0.005, bp.baseY + bumperH + lowerH * 0.45, gz);
        exteriorRoot.add(grill);
      }

      const tailBar = new THREE.Mesh(
        new THREE.BoxGeometry(0.024, 0.04, bp.width * 0.8),
        E_TAILLIGHT
      );
      tailBar.position.set(rearX - 0.002, lowerPanelTopY - 0.04, 0);
      exteriorRoot.add(tailBar);

      for (const side of [-1, 1]) {
        const tz = side * clusterZ;
        const cluster = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.44, 0.14), M_DARK_TRIM);
        cluster.position.set(rearX + 0.004, clusterY, tz);
        exteriorRoot.add(cluster);

        const tailPos = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.1, 0.095), E_TAILLIGHT);
        tailPos.position.set(rearX - 0.002, clusterY + 0.14, tz);
        exteriorRoot.add(tailPos);

        const brake = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.24, 0.11), E_TAILLIGHT);
        brake.position.set(rearX - 0.008, clusterY + 0.06, tz);
        brakeLightsRoot.add(brake);

        const blinker = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.13, 0.11), E_MARKER_AMBER);
        blinker.position.set(rearX - 0.008, clusterY - 0.13, tz);
        (side < 0 ? leftBlinkerRoot : rightBlinkerRoot).add(blinker);
      }

      const rPlate = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.12, 0.5), M_PLATE);
      rPlate.position.set(rearX - 0.006, bp.baseY + bumperH * 0.6, 0);
      exteriorRoot.add(rPlate);
      break;
    }
  }
}
