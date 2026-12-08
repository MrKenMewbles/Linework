import type { ActiveCityEvent, VisualEvent, WorldState } from '../state';
import type { SeededRng } from './prng';

const EVENT_COOLDOWN_SIM_SEC = 18_000; // ~5 in-game hours between city events
const START_OF_DAY_SEC = 7 * 3600 + 30 * 60; // Game starts at 07:30 (27,000 sim-sec)
const STARTUP_GRACE_SIM_SEC = 3600; // Wait 1 in-game hour (6 real min at 1x) before first event

/**
 * Advances active dynamic city events and occasionally spawns a new event
 * (Concert/Stadium surge, Roadwork bottleneck, or Rainy Rush).
 */
export function stepCityEvents(
  state: WorldState,
  dtSimSec: number,
  rng: SeededRng,
  nextId: () => string,
  emitVisualEvent: (ev: VisualEvent) => void
): void {
  const surviving: ActiveCityEvent[] = [];
  for (const ev of state.activeEvents) {
    ev.remainingSec -= dtSimSec;
    if (ev.remainingSec > 0) {
      surviving.push(ev);
    }
  }
  state.activeEvents = surviving;

  // Don't spawn events during the first in-game hour after start or if one is already active
  if (state.simTimeSec < START_OF_DAY_SEC + STARTUP_GRACE_SIM_SEC || state.activeEvents.length > 0) {
    return;
  }

  const spawnChance = dtSimSec / EVENT_COOLDOWN_SIM_SEC;
  if (rng.next() > spawnChance) return;

  const stops = Object.values(state.stops);
  if (stops.length < 2) return;

  const roll = rng.next();
  if (roll < 0.45) {
    // Concert / Stadium Surge around a stop
    const centerStop = rng.pick(stops)!;
    const radiusMeters = 240;
    const affectedStopIds = stops
      .filter((s) => Math.hypot(s.x - centerStop.x, s.y - centerStop.y) <= radiusMeters)
      .map((s) => s.id);

    const ev: ActiveCityEvent = {
      id: nextId(),
      type: 'concert',
      title: `Концерт у «${centerStop.name}»`,
      description: 'Поток пассажиров ×3 и бонус +€1.20 к каждому билету в радиусе события.',
      x: centerStop.x,
      y: centerStop.y,
      radiusMeters,
      remainingSec: 7200,
      durationSec: 7200,
      demandMultiplier: 3.0,
      speedMultiplier: 1.0,
      bonusFareCents: 120,
      affectedStopIds,
    };
    state.activeEvents.push(ev);
    emitVisualEvent({
      id: nextId(),
      kind: 'city_event',
      text: ev.title,
      x: ev.x,
      y: ev.y,
      color: '#f59e0b',
    });
  } else if (roll < 0.78) {
    // Roadwork bottleneck near a stop/avenue
    const centerStop = rng.pick(stops)!;
    const ev: ActiveCityEvent = {
      id: nextId(),
      type: 'roadwork',
      title: `Дорожные работы: ${centerStop.name}`,
      description: 'Скорость автобусов в зоне ремонта снижена до 40%. Возможен рост интервалов.',
      x: centerStop.x,
      y: centerStop.y,
      radiusMeters: 210,
      remainingSec: 6000,
      durationSec: 6000,
      demandMultiplier: 1.0,
      speedMultiplier: 0.4,
      bonusFareCents: 0,
      affectedStopIds: [centerStop.id],
    };
    state.activeEvents.push(ev);
    emitVisualEvent({
      id: nextId(),
      kind: 'city_event',
      text: ev.title,
      x: ev.x,
      y: ev.y,
      color: '#ef4444',
    });
  } else {
    // City-wide Rain / Snow
    const ev: ActiveCityEvent = {
      id: nextId(),
      type: 'rain',
      title: 'Ливень в городе',
      description: 'Спрос на автобусы +25%, но скорость по мокрым дорогам −15%.',
      x: 0,
      y: 0,
      radiusMeters: 9999,
      remainingSec: 9000,
      durationSec: 9000,
      demandMultiplier: 1.25,
      speedMultiplier: 0.85,
      bonusFareCents: 0,
      affectedStopIds: [],
    };
    state.activeEvents.push(ev);
    emitVisualEvent({
      id: nextId(),
      kind: 'city_event',
      text: ev.title,
      color: '#38bdf8',
    });
  }
}
