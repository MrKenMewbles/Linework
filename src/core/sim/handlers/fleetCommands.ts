import type { CommandResult, GameCommand } from '../../commands';
import {
  BUS_MODELS,
  CRISIS_GRANT_CENTS,
  ECONOMY_CONFIG,
  LOAN_OFFERS,
  TIME_CONFIG,
  TRANSIT_MODE_LABELS,
  getDifficultyPreset,
  scaleCapexCents,
  type CompanyState,
  type DifficultyId,
} from '../../state';
import { samplePolyline } from '../../map/roadGraph';
import { repayCompanyLoanEarly, takeCompanyLoan } from '../../economy/loans';
import { pruneOrRerouteWaitingPassengers, type CommandContext } from '../lineGeometry';
import { getUnlockableNeighbors } from '../serialization';

export function handleSetSpeed(
  ctx: CommandContext,
  cmd: Extract<GameCommand, { type: 'SET_SPEED' }>
): CommandResult {
  if (
    typeof cmd.speed !== 'number' ||
    !Number.isFinite(cmd.speed) ||
    !TIME_CONFIG.allowedSpeeds.includes(cmd.speed)
  ) {
    return { ok: false, reason: 'Некорректная скорость симуляции' };
  }
  ctx.state.speed = cmd.speed;
  return { ok: true };
}

export function handleBuyBus(
  ctx: CommandContext,
  company: CompanyState,
  cmd: Extract<GameCommand, { type: 'BUY_BUS' }>
): CommandResult {
  const { state, finance, router, nextId } = ctx;
  const spec = BUS_MODELS[cmd.modelId];
  const line = state.lines[cmd.lineId];
  if (!spec) return { ok: false, reason: 'Неизвестная модель транспорта' };
  if (!line || line.companyId !== company.id) {
    return { ok: false, reason: 'Выберите линию для выпуска транспорта' };
  }
  if (spec.mode !== line.mode) {
    const lineModeLabel = TRANSIT_MODE_LABELS[line.mode].name.toLowerCase();
    return {
      ok: false,
      reason: `На линию ${line.code} (${lineModeLabel}) нельзя выпустить другой вид транспорта`,
    };
  }
  if (line.legs.length === 0) {
    return { ok: false, reason: 'На линии должно быть минимум 2 остановки' };
  }

  const preset = getDifficultyPreset(state.city.difficulty);
  if (!preset.unlockAllVehicles && company.starRating < spec.unlockStars) {
    return {
      ok: false,
      reason: `Модель открывается на уровне ${spec.unlockStars}★`,
    };
  }
  const purchaseCost = scaleCapexCents(spec.purchaseCostCents, state.city.difficulty);
  if (!preset.infiniteCash && company.cashCents < purchaseCost) {
    return { ok: false, reason: 'Недостаточно средств на покупку транспорта' };
  }

  if (!preset.infiniteCash) {
    finance.recordTransaction(company, 'capexBus', purchaseCost);
  }

  const existingOnLine = Object.values(state.buses).filter((b) => b.lineId === line.id).length;
  const startLegIdx = existingOnLine % line.legs.length;
  const startLeg = line.legs[startLegIdx];
  const legLen = Math.max(1, startLeg.lengthMeters);
  const startDist = Math.min(legLen * 0.35, (existingOnLine * 40) % legLen);
  const pose = samplePolyline(startLeg.polyline, startDist);

  const busId = nextId('bus');
  state.buses[busId] = {
    id: busId,
    companyId: company.id,
    modelId: cmd.modelId,
    lineId: line.id,
    direction: 1,
    legIndex: startLegIdx,
    distanceOnLeg: startDist,
    x: pose.x,
    y: pose.y,
    angle: pose.angle,
    speedMps: 0,
    dwellRemainingSec: startDist > 0 ? 0 : 1.5,
    holdingForHeadway: false,
    passengers: [],
    odometerMeters: 0,
    occupancySamples: 0,
    occupancySum: 0,
    todayRevenueCents: 0,
    todayFuelCents: 0,
    todayUpkeepCents: 0,
    todayBoardings: 0,
    purchasedAtSimSec: state.simTimeSec,
  };
  router.invalidate();
  return { ok: true, createdId: busId };
}

export function handleAssignBus(
  ctx: CommandContext,
  company: CompanyState,
  cmd: Extract<GameCommand, { type: 'ASSIGN_BUS' }>
): CommandResult {
  const { state, router } = ctx;
  const bus = state.buses[cmd.busId];
  const line = state.lines[cmd.lineId];
  if (!bus || bus.companyId !== company.id) {
    return { ok: false, reason: 'Транспорт не найден' };
  }
  if (!line || line.companyId !== company.id || line.legs.length === 0) {
    return { ok: false, reason: 'Целевая линия не готова' };
  }
  const spec = BUS_MODELS[bus.modelId];
  if (spec.mode !== line.mode) {
    return { ok: false, reason: 'Тип транспорта не совпадает с типом линии' };
  }
  const prevLineId = bus.lineId;
  bus.lineId = line.id;
  bus.direction = 1;
  bus.legIndex = 0;
  bus.distanceOnLeg = 0;
  bus.speedMps = 0;
  bus.dwellRemainingSec = 1.5;
  bus.holdingForHeadway = false;
  bus.manualDepotHold = false;
  bus.shiftState = 'in_service';
  bus.passengers = [];
  const pose = samplePolyline(line.legs[0].polyline, 0);
  bus.x = pose.x;
  bus.y = pose.y;
  bus.angle = pose.angle;
  router.invalidate();
  if (
    prevLineId !== line.id &&
    !Object.values(state.buses).some((b) => b.lineId === prevLineId)
  ) {
    pruneOrRerouteWaitingPassengers(state, router, undefined, undefined, prevLineId);
  }
  return { ok: true };
}

export function handleSetBusDepotState(
  ctx: CommandContext,
  company: CompanyState,
  cmd: Extract<GameCommand, { type: 'SET_BUS_DEPOT_STATE' }>
): CommandResult {
  const { state, router } = ctx;
  const bus = state.buses[cmd.busId];
  if (!bus || bus.companyId !== company.id) {
    return { ok: false, reason: 'Транспорт не найден' };
  }
  const ownedDepots = Object.values(state.depots ?? {}).filter((d) => d.companyId === company.id);
  const nearestDepot =
    ownedDepots.length > 0
      ? ownedDepots.reduce((best, d) =>
          Math.hypot(d.x - bus.x, d.y - bus.y) < Math.hypot(best.x - bus.x, best.y - bus.y)
            ? d
            : best
        )
      : null;

  if (cmd.parked) {
    bus.manualDepotHold = true;
    bus.holdingForHeadway = false;
    bus.dwellRemainingSec = 0;
    bus.passengers = [];
    if (nearestDepot) {
      bus.depotId = nearestDepot.id;
      bus.shiftState = 'returning_to_depot';
    } else {
      bus.shiftState = 'in_depot';
      bus.speedMps = 0;
    }
  } else {
    bus.manualDepotHold = false;
    if (bus.shiftState === 'in_depot' && nearestDepot) {
      bus.x = nearestDepot.x;
      bus.y = nearestDepot.y;
      bus.depotId = nearestDepot.id;
      bus.shiftState = 'deploying_from_depot';
    } else {
      bus.shiftState = 'in_service';
    }
  }
  router.invalidate();
  return { ok: true };
}

export function handleSellBus(
  ctx: CommandContext,
  company: CompanyState,
  cmd: Extract<GameCommand, { type: 'SELL_BUS' }>
): CommandResult {
  const { state, finance, router } = ctx;
  const bus = state.buses[cmd.busId];
  if (!bus || bus.companyId !== company.id) {
    return { ok: false, reason: 'Транспорт не найден' };
  }
  const prevLineId = bus.lineId;
  const preset = getDifficultyPreset(state.city.difficulty);
  if (!preset.infiniteCash) {
    const spec = BUS_MODELS[bus.modelId];
    if (spec) {
      const purchaseCost = scaleCapexCents(spec.purchaseCostCents, state.city.difficulty);
      const refund = Math.round(purchaseCost * ECONOMY_CONFIG.busSaleRefundRatio);
      finance.recordTransaction(company, 'busSale', refund);
    }
  }
  delete state.buses[cmd.busId];
  router.invalidate();
  if (!Object.values(state.buses).some((b) => b.lineId === prevLineId)) {
    pruneOrRerouteWaitingPassengers(state, router, undefined, undefined, prevLineId);
  }
  return { ok: true };
}

export function handleUnlockTile(
  ctx: CommandContext,
  company: CompanyState,
  cmd: Extract<GameCommand, { type: 'UNLOCK_TILE' }>
): CommandResult {
  const { state, finance, pendingTileUnlocks } = ctx;
  if (state.tiles[cmd.tileKey]) {
    return { ok: false, reason: 'Этот сектор уже открыт' };
  }
  if (pendingTileUnlocks.has(cmd.tileKey)) {
    return { ok: false, reason: 'Этот сектор уже загружается' };
  }
  const neighbors = getUnlockableNeighbors(state, company.id);
  const target = neighbors.find((n) => n.tileKey === cmd.tileKey);
  if (!target) {
    return { ok: false, reason: 'Можно открывать только соседние сектора' };
  }
  const preset = getDifficultyPreset(state.city.difficulty);
  if (!preset.infiniteCash && company.cashCents < target.costCents) {
    return { ok: false, reason: 'Недостаточно средств для открытия сектора' };
  }
  const chargedCost = preset.infiniteCash ? 0 : target.costCents;
  pendingTileUnlocks.set(cmd.tileKey, {
    companyId: company.id,
    costCents: chargedCost,
  });
  if (chargedCost > 0) {
    finance.recordTransaction(company, 'capexTile', chargedCost);
  }
  return { ok: true, tileKeyToLoad: cmd.tileKey };
}

export function handleTakeLoan(
  ctx: CommandContext,
  company: CompanyState,
  cmd: Extract<GameCommand, { type: 'TAKE_LOAN' }>
): CommandResult {
  return takeCompanyLoan(company, cmd.tierId, ctx.state.day, () => ctx.nextId('loan'));
}

export function handleRepayLoan(
  ctx: CommandContext,
  company: CompanyState,
  cmd: Extract<GameCommand, { type: 'REPAY_LOAN' }>
): CommandResult {
  return repayCompanyLoanEarly(company, cmd.loanId, ctx.finance);
}

/**
 * Checks whether the one-time municipal crisis bailout (€2,500) is unlocked:
 * enabled on this difficulty, cash below ECONOMY_CONFIG.crisisGrantMaxCashCents, negative operating surplus, and no further loans can be taken.
 */
export function isCrisisGrantAvailable(
  company: CompanyState,
  difficulty?: DifficultyId
): boolean {
  const preset = getDifficultyPreset(difficulty);
  if (!preset.crisisGrantEnabled || preset.infiniteCash) return false;
  if (company.crisisGrantUsed) return false;
  if (company.cashCents >= ECONOMY_CONFIG.crisisGrantMaxCashCents) return false;
  if (company.operatingSurplusCents >= 0) return false;
  const canTakeAnyLoan =
    company.loans.length < ECONOMY_CONFIG.maxActiveLoans &&
    Object.values(LOAN_OFFERS).some(
      (offer) =>
        company.starRating >= offer.minStars &&
        company.operatingSurplusCents >= offer.minOperatingSurplusCents
    );
  return !canTakeAnyLoan;
}

export function handleClaimCrisisGrant(
  ctx: CommandContext,
  company: CompanyState
): CommandResult {
  const preset = getDifficultyPreset(ctx.state.city.difficulty);
  if (!preset.crisisGrantEnabled) {
    return { ok: false, reason: 'На выбранном уровне сложности антикризисный грант отключён' };
  }
  if (company.crisisGrantUsed) {
    return { ok: false, reason: 'Антикризисный грант уже был получен ранее' };
  }
  if (!isCrisisGrantAvailable(company, ctx.state.city.difficulty)) {
    const thresholdEur = Math.round(ECONOMY_CONFIG.crisisGrantMaxCashCents / 100).toLocaleString('ru-RU');
    return {
      ok: false,
      reason: `Грант доступен только при дефиците (< €${thresholdEur}), убытке и исчерпанных кредитах`,
    };
  }
  company.crisisGrantUsed = true;
  ctx.finance.recordTransaction(company, 'eventBonus', CRISIS_GRANT_CENTS);
  return { ok: true };
}
