import {
  BASE_TILE_UNLOCK_COST_CENTS,
  ECONOMY_CONFIG,
  scaleCapexCents,
  type CompanyState,
  type DifficultyId,
  type MilestoneProgress,
  type WorldState,
} from '../state';
import { hashString32 } from '../map/projection';

/**
 * Progressive district unlock price formula:
 * BASE_COST * Math.pow(tileUnlockGrowthFactor, tilesBought) * densityFactor * capexMult
 */
export function computeTileUnlockCostCents(
  tilesAlreadyUnlocked: number,
  tileKey: string,
  densityFactor?: number,
  difficulty?: DifficultyId
): number {
  const tilesBought = Math.max(0, tilesAlreadyUnlocked - 1);
  // Deterministic density estimate before tile is downloaded if not yet parsed
  const estDensity =
    densityFactor ?? 0.85 + ((hashString32(tileKey) % 45) / 100);
  const raw =
    BASE_TILE_UNLOCK_COST_CENTS *
    Math.pow(ECONOMY_CONFIG.tileUnlockGrowthFactor, tilesBought) *
    estDensity;
  const scaled = scaleCapexCents(raw, difficulty);
  return Math.round(scaled / 5000) * 5000;
}

interface MilestoneRule {
  id: string;
  title: string;
  description: string;
  rewardStars: number;
  evaluate: (state: WorldState, company: CompanyState) => { done: boolean; progressText: string };
}

const MILESTONE_RULES: MilestoneRule[] = [
  {
    id: 'first_hundred',
    title: 'Первый пассажиропоток',
    description: 'Перевезите 150 пассажиров на своих маршрутах.',
    rewardStars: 1,
    evaluate: (_s, c) => ({
      done: c.totalPassengersCarried >= 150,
      progressText: `${Math.min(150, c.totalPassengersCarried)} / 150`,
    }),
  },
  {
    id: 'multi_line',
    title: 'Связная сеть',
    description: 'Запустите минимум 2 активные линии с автобусами и 6 остановками.',
    rewardStars: 1,
    evaluate: (s, c) => {
      const lines = Object.values(s.lines).filter(
        (l) =>
          l.companyId === c.id &&
          !l.isBroken &&
          l.stopIds.length >= 2 &&
          Object.values(s.buses).some((b) => b.lineId === l.id)
      ).length;
      const stops = Object.values(s.stops).filter((st) => st.companyId === c.id).length;
      return {
        done: lines >= 2 && stops >= 6,
        progressText: `${lines}/2 лин. · ${stops}/6 ост.`,
      };
    },
  },
  {
    id: 'district_expansion',
    title: 'Экспансия в соседний район',
    description: 'Откройте минимум 2 новых сектора карты (всего 3 тайла).',
    rewardStars: 1,
    evaluate: (_s, c) => ({
      done: c.unlockedTileKeys.length >= 3,
      progressText: `${c.unlockedTileKeys.length} / 3 тайлов`,
    }),
  },
  {
    id: 'profitable_operator',
    title: 'Устойчивый плюс',
    description: 'Выйдите на операционную прибыль €400/день при рейтинге сервиса ≥ 75%.',
    rewardStars: 1,
    evaluate: (_s, c) => ({
      done: c.operatingSurplusCents >= 40_000 && c.satisfaction >= 75,
      progressText: `€${Math.round(c.operatingSurplusCents / 100)}/д · ${Math.round(c.satisfaction)}%`,
    }),
  },
  {
    id: 'metropolis_master',
    title: 'Столичный перевозчик',
    description: 'Перевезите 2 000 пассажиров и откройте 5 секторов города.',
    rewardStars: 1,
    evaluate: (_s, c) => ({
      done: c.totalPassengersCarried >= 2000 && c.unlockedTileKeys.length >= 5,
      progressText: `${c.totalPassengersCarried}/2000 · ${c.unlockedTileKeys.length}/5`,
    }),
  },
];

export function evaluateCompanyMilestones(
  state: WorldState,
  company: CompanyState,
  mutate = true
): { milestones: MilestoneProgress[]; newlyCompleted: MilestoneProgress[] } {
  const milestones: MilestoneProgress[] = [];
  const newlyCompleted: MilestoneProgress[] = [];

  for (const rule of MILESTONE_RULES) {
    const already = company.completedMilestones.includes(rule.id);
    const res = rule.evaluate(state, company);
    const completed = already || res.done;
    const item: MilestoneProgress = {
      id: rule.id,
      title: rule.title,
      description: rule.description,
      completed,
      progressText: completed ? 'Выполнено' : res.progressText,
      rewardStars: rule.rewardStars,
    };
    milestones.push(item);

    if (!already && res.done) {
      if (mutate) {
        company.completedMilestones.push(rule.id);
      }
      newlyCompleted.push(item);
    }
  }

  if (mutate) {
    // Base 1 star + stars earned from milestones and live city contracts (clamped 1..5)
    company.starRating = Math.min(
      5,
      1 + company.completedMilestones.length + (company.contractBonusStars ?? 0)
    );
  }

  return { milestones, newlyCompleted };
}
