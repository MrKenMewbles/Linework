import React, { useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Coins,
  Compass,
  GitFork,
  Lightbulb,
  MapPin,
  Route,
  TrainFront,
  TrendingUp,
  Users,
  X,
} from 'lucide-react';
import { GuideDiagram, type GuideDiagramId } from './GuidebookDiagrams';

interface GuidebookModalProps {
  open: boolean;
  onClose: () => void;
}

type GuideSectionId = 'demand' | 'economy' | 'vehicles' | 'routing' | 'strategy';

interface GuideCard {
  title: string;
  badge?: string;
  diagram?: GuideDiagramId;
  body: string;
  bullets?: string[];
  highlight?: {
    tone: 'sky' | 'emerald' | 'amber' | 'rose';
    text: string;
  };
}

interface GuideSection {
  id: GuideSectionId;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
  color: string;
  intro: string;
  cards: GuideCard[];
}

const SECTIONS: GuideSection[] = [
  {
    id: 'demand',
    label: 'Спрос и пассажиры',
    shortLabel: 'Спрос',
    icon: Users,
    color: 'text-sky-400',
    intro:
      'Пассажиры не спавнятся случайно — каждый район на карте рассчитывает реальную плотность жителей, рабочих мест и точек притяжения (POI) по данным зданий и карты, а затем решает, ехать ли вашим транспортом, на машине или идти пешком.',
    cards: [
      {
        title: 'Зона притяжения остановки (280 м) и пересадки (150 м)',
        badge: 'География',
        diagram: 'catchment_transfer',
        body: 'Каждая остановка собирает пассажиров в радиусе 280 м пешком. Если две остановки разных линий находятся в пределах 150 м друг от друга (или линии делят общую остановку), пассажиры автоматически строят маршруты с пересадками.',
        bullets: [
          'Жилые кварталы генерируют утренний поток к офисам, заводам, университетам и вокзалам, а вечером — обратный.',
          'Крупные POI (вокзалы, ТЦ, больницы, университеты, музеи) притягивают пассажиров в течение всего дня.',
          'Суточный ритм: средний спрос за сутки = 1.0×, ночью падает примерно вдвое (~0.5×), а в утренний и вечерний часы пик вырастает до ~1.6–1.8×.',
        ],
      },
      {
        title: 'Как пассажир выбирает: автобус, машина или пешком (Logit)',
        badge: 'Модель выбора',
        diagram: 'day_demand_curve',
        body: 'Для каждой пары «откуда → куда» симуляция сравнивает обобщённую стоимость поездки на общественном транспорте, личном автомобиле и пешком:',
        bullets: [
          'Время ожидания (~половина интервала движения) — редкий транспорт с интервалом 20+ минут проигрывает машине.',
          'Время в пути и пробки — застрявший в заторе автобус теряет долю рынка в пользу авто или ходьбы.',
          'Цена билета — завышенный тариф резко снижает готовность ехать, особенно на средних и длинных дистанциях.',
          'Пересадки — каждая пересадка добавляет небольшой штраф за неудобство, но если маршрут прямой или быстрый, пассажиры охотно пересаживаются.',
          'Минимальная полезная поездка: короткие перегоны (<150–300 м) почти не привлекают пассажиров — им проще и быстрее дойти пешком.',
        ],
      },
      {
        title: 'Охват сети и сетевой эффект (Network Reach)',
        badge: 'Ключевая механика',
        body: 'Одиночная линия всегда видит только малую часть потенциального спроса города: люди не поедут на автобусе, если он не довезёт их туда, куда им нужно. Чем больше районов и POI доступно с остановки (напрямую и через пересадки), тем выше «Потенциал охвата сети» (0–100%).',
        bullets: [
          'Соединив две линии пересадкой, вы поднимаете пассажиропоток сразу на ОБЕИХ линиях — это и есть сетевой эффект (×1.5…×3.0+ в карточке линии).',
          'Охват сети не падает при открытии нового тайла: симуляция использует стабильный масштаб мегаполиса, чтобы расширение карты никогда не «наказывало» уже работающие маршруты.',
          'Внутри вашей компании пересадки бесплатны для пассажира — он платит за суммарное полезное расстояние поездки.',
        ],
        highlight: {
          tone: 'sky',
          text: 'Переполненные автобусы (загрузка 90–100%) и длинные очереди на остановках снижают привлекательность линии: часть пассажиров уходит, если не влезает в салон.',
        },
      },
    ],
  },
  {
    id: 'economy',
    label: 'Экономика и прибыль',
    shortLabel: 'Экономика',
    icon: Coins,
    color: 'text-emerald-400',
    intro:
      'Доходность линии зависит от баланса между выручкой за километры, которые реально проехали пассажиры, и ежедневными расходами на выпуск транспорта и остановки.',
    cards: [
      {
        title: 'Откуда берутся деньги (выручка за пасс-км)',
        badge: 'Доходы',
        diagram: 'shortest_path_fare',
        body: 'Оплата начисляется в момент высадки пассажира на конечной остановке его поездки и рассчитывается пропорционально кратчайшему дорожному расстоянию от посадки до высадки:',
        bullets: [
          'Выручка за пассажира = (Ваш тариф за км + Городская субсидия за км) × пройденные км.',
          'Использование кратчайшего дорожного пути защищает экономику от «накрутки кругами»: длинный объездной крюк не принесёт больше денег, чем прямой маршрут, но сожжёт больше топлива и времени.',
          'Поездки короче 150 м не оплачиваются.',
          'Дополнительный доход приносят городские события (концерты, матчи — временный всплеск спроса) и контракты на подключение конкретных POI.',
        ],
      },
      {
        title: 'Из чего складываются расходы (OPEX) и порог окупаемости',
        badge: 'Расходы',
        diagram: 'economy_breakeven',
        body: 'Каждый игровой день с баланса списываются операционные затраты:',
        bullets: [
          'Суточное обслуживание каждой машины (фиксированная часть, даже если автобус стоит или едет пустым).',
          'Пробеговые расходы за каждый пройденный километр (топливо / электричество и износ).',
          'Ежедневное содержание каждой построенной остановки.',
          'Множитель сложности: на лёгком уровне расходы ниже, на высоком и очень высоком — заметно выше, требуя точного подбора выпуска.',
        ],
        highlight: {
          tone: 'emerald',
          text: 'Ориентир безубыточности: линия начинает стабильно выходить в плюс при средней суточной загрузке выше ~20–25%. Здоровая магистраль держит 40–65% загрузки.',
        },
      },
      {
        title: 'График по времени суток и Депо',
        badge: 'Оптимизация',
        body: 'Спрос днём и ночью сильно отличается, поэтому в настройках каждой линии можно включить автоматический «График выпуска» (Ночь / День / Пик):',
        bullets: [
          'Задайте число машин для ночи (22–06), дня (10–16) и часов пик (06–10, 16–20) — лишние автобусы сами уедут в депо, а к пику вернутся на маршрут.',
          'Первое депо открывается бесплатно: выберите на карте подходящее невысокое здание (≤ 18 м) рядом с дорогой — оно переоборудуется в ваш автопарк с предпросмотром и подтверждением. Автобусы вне смены не тратят топливо и экономят 70% суточного обслуживания.',
          'Улучшения депо: «Места» расширяют вместимость (8 → 16 → 28), «Мастерская» (техобслуживание) снижает суточный OPEX всего автопарка (−10% / −20%), «Выезд» ускоряет смену графика.',
          'Если средняя загрузка линии <25% — уменьшите ночной/дневной выпуск или возьмите маршрутку; если >85% — увеличьте выпуск в часы пик или выберите более вместительную модель.',
        ],
      },
    ],
  },
  {
    id: 'vehicles',
    label: 'Транспорт и пробки',
    shortLabel: 'Транспорт',
    icon: TrainFront,
    color: 'text-amber-400',
    intro:
      'Выбор правильного типа транспорта под пассажиропоток и дорожную обстановку — главный способ масштабировать прибыль без раздувания расходов.',
    cards: [
      {
        title: 'Роль каждого вида транспорта',
        badge: 'Автопарк',
        diagram: 'vehicle_roles',
        body: 'Разные модели отличаются ценой покупки (CAPEX), вместимостью, расходами на содержание и требованиями к инфраструктуре:',
        bullets: [
          'Маршрутка (Minibus) — дешёвый вход и низкий OPEX. Идеальна для стартовых подвозящих линий, спальных районов и проверки спроса.',
          'Городской автобус (Дизель / Сочленённый) — универсальная рабочая лошадка без вложений в провода и рельсы.',
          'Электробус (3★) — самый быстрый разгон на частых остановках, тихий комфорт (+15% к удовлетворённости) и низкий расход на км без проводов.',
          'Троллейбус — высокая вместимость, комфорт (+15%) и повышенная надёжность (+4%), но требует постройки контактной сети.',
          'Трамвай — максимальная провозная способность и полный иммунитет к дорожным пробкам. Дорогой старт, но на загруженных магистралях не имеет равных.',
        ],
        highlight: {
          tone: 'amber',
          text: 'Существующие на карте реальные трамвайные пути из OSM можно использовать бесплатно — рельсы достраиваются за деньги только на тех участках, где их ещё нет.',
        },
      },
      {
        title: 'Пробки в часы пик и выделенные полосы',
        badge: 'Трафик',
        diagram: 'traffic_bus_lane',
        body: 'В утренний и вечерний часы пик на магистралях возникают пробки. Смешанный поток замедляет автобусы и троллейбусы, растягивая интервалы и отпугивая пассажиров.',
        bullets: [
          'Включите слой «Пробки и выделенки» в верхней панели, чтобы увидеть проблемные улицы (жёлтые и красные).',
          'Выделенная полоса для автобусов и троллейбусов срезает штраф от пробок на 80% — её можно проложить прямо из карточки аналитики линии одной кнопкой.',
          'Трамваи полностью игнорируют автомобильные пробки и держат стабильный интервал даже в самый пик.',
        ],
      },
    ],
  },
  {
    id: 'routing',
    label: 'Проектирование линий',
    shortLabel: 'Маршруты',
    icon: Route,
    color: 'text-cyan-400',
    intro:
      'Грамотная геометрия остановок и маршрута часто даёт +30–50% пассажиров без покупки дополнительных автобусов.',
    cards: [
      {
        title: 'Односторонние и парные остановки',
        badge: 'Остановки',
        diagram: 'paired_stops',
        body: 'Каждая остановка привязана к конкретной стороне и направлению движения улицы — как в настоящем городе.',
        bullets: [
          'На двусторонней улице ставьте парную остановку на противоположной стороне: тогда линия A ↔ B ↔ C пойдёт туда и обратно без лишних петель и разворотов на перекрёстках.',
          'На односторонних улицах движение возможно только по направлению потока — обратный путь автоматически пройдёт по соседней параллельной улице.',
          'Если при редактировании линии сегмент стал красным («нет пути») — проверьте направление улицы или замените сторону остановки.',
        ],
      },
      {
        title: 'Топология сети: магистрали + пересадка vs «огрызки»',
        badge: 'Топология',
        diagram: 'line_topology',
        body: 'Выбор правильной формы маршрутов напрямую определяет, сколько пассажиров вы переманите с личных авто:',
        bullets: [
          'Челночная магистраль (A ↔ B ↔ C) — лучший выбор для радиальных маршрутов: пассажир в обе стороны едет по кратчайшему пути.',
          'Пересекайте 2–3 магистрали в центральном хабе — так пассажиры с любой окраины смогут доехать куда угодно с 1 бесплатной пересадкой.',
          'Кольцевая линия удобна только при разумной длине (2–4 км). Для больших колец лучше пускать две встречные линии с парными остановками.',
        ],
      },
      {
        title: 'Аналитические слои карты и 3D-дуги спроса',
        badge: 'Диагностика',
        body: 'Перед прокладкой новой линии используйте встроенную аналитику:',
        bullets: [
          'Потенциал спроса — подсвечивает районы, где много пассажиров, но нет маршрутов или не хватает мест.',
          'Покрытие сетью — зелёные зоны (в 280 м от рабочих остановок), жёлтые (остановка есть, но машин нет) и красные (белые пятна).',
          'Охват сети — показывает сетевой потенциал каждой точки города (0–100% с пересадками), напрямую влияющий на спавн пассажиров.',
          '3D-дуги спроса (при клике на остановку или в режиме планирования) — оранжевые/красные дуги указывают, куда люди хотят уехать с этой точки, но прямого маршрута ещё нет.',
        ],
      },
    ],
  },
  {
    id: 'strategy',
    label: 'Стратегия и ошибки',
    shortLabel: 'Советы',
    icon: Lightbulb,
    color: 'text-violet-400',
    intro:
      'Проверенный порядок развития транспортной сети и список самых частых ошибок, из-за которых линии уходят в минус.',
    cards: [
      {
        title: 'План развития: от первой линии до мегаполиса',
        badge: 'Гайд',
        diagram: 'network_growth',
        body: 'Как быстро выйти в устойчивый плюс на любой сложности:',
        bullets: [
          '1. Первая магистраль (1.5–3 км): соедините плотный жилой район с главным центром притяжения (вокзал / центр / университет), 4–7 остановок, 1–2 автобуса или маршрутки.',
          '2. Вторая линия — перпендикулярно первой с общей пересадкой в центре: сетевой эффект сразу поднимет выручку на обеих линиях.',
          '3. Следите за узкими местами в карточке линии: добавляйте машины только когда загрузка перегонов стабильно >75% или растут очереди.',
          '4. Поднимайте звёзды репутации (1★ → 5★) через рост пассажиропотока и контракты — они открывают вместительный транспорт и дешёвые кредиты.',
          '5. Открывайте новый тайл, когда базовый центр уже связан 2–3 прибыльными линиями и есть запас денег на продление сети в новый район.',
        ],
      },
      {
        title: '5 частых ошибок, которые убивают прибыль',
        badge: 'Осторожно',
        body: 'Если линия стабильно в минусе, почти всегда виновата одна из этих причин:',
        bullets: [
          'Короткий маршрут-«огрызок» (<500 м): пассажиры идут пешком, выручка около нуля, а OPEX капает каждый день.',
          'Спам автобусами: 6 машин там, где хватает 2, превращают прибыльную линию в глубоко убыточную.',
          'Изолированные линии без пересадок: не соединив маршруты в пределах 150 м, вы теряете ×1.5–×3.0 дополнительного спроса.',
          'Игнорирование пробок: в час пик автобусы без выделенок теряют скорость и пассажиров — проверяйте слой пробок.',
          'Остановки «не на той стороне» на двусторонней улице: автобус тратит лишние минуты и километры на объезды и развороты.',
        ],
        highlight: {
          tone: 'rose',
          text: 'Подсказка: откройте карточку любой линии (клик по линии → «Аналитика»), чтобы увидеть конкретный диагноз узкого места, почасовой график загрузки и кнопку быстрой прокладки выделенной полосы.',
        },
      },
    ],
  },
];

const HIGHLIGHT_STYLES: Record<'sky' | 'emerald' | 'amber' | 'rose', string> = {
  sky: 'bg-sky-500/10 border-sky-500/35 text-sky-200',
  emerald: 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200',
  amber: 'bg-amber-500/10 border-amber-500/35 text-amber-200',
  rose: 'bg-rose-500/10 border-rose-500/35 text-rose-200',
};

export const GuidebookModal: React.FC<GuidebookModalProps> = ({ open, onClose }) => {
  const [activeId, setActiveId] = useState<GuideSectionId>('demand');

  if (!open) return null;

  const section = SECTIONS.find((s) => s.id === activeId) ?? SECTIONS[0];
  const SectionIcon = section.icon;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-2.5 pt-safe pb-safe sm:p-5"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl max-h-[88dvh] flex flex-col rounded-2xl bg-[#0D1628] border border-slate-700/90 shadow-2xl overflow-hidden text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 px-4 sm:px-5 py-3 sm:py-3.5 border-b border-slate-800 bg-[#0A1120] shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-sky-500/15 border border-sky-400/30 flex items-center justify-center shrink-0">
              <BookOpen className="w-4 h-4 text-sky-400" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-white leading-tight truncate">
                Гайдбук симуляции
              </h2>
              <p className="text-[11px] text-slate-400 truncate">
                Как работают спрос, пересадки, экономика, пробки и доходность линий
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 p-1.5 flex items-center justify-center rounded-xl sm:rounded-lg bg-slate-800/70 sm:bg-transparent text-slate-200 sm:text-slate-400 hover:text-white hover:bg-slate-800 shrink-0 cursor-pointer"
            aria-label="Закрыть гайдбук"
          >
            <X className="w-5 h-5 sm:w-4 sm:h-4" />
          </button>
        </div>

        {/* Body: Sidebar + Scrollable Content */}
        <div className="flex-1 min-h-0 flex flex-col md:flex-row">
          {/* Navigation Tabs */}
          <nav className="md:w-56 shrink-0 border-b md:border-b-0 md:border-r border-slate-800 bg-[#0A1120]/60 p-2 sm:p-3 flex md:flex-col gap-1.5 overflow-x-auto">
            {SECTIONS.map((s) => {
              const Icon = s.icon;
              const isActive = s.id === activeId;
              return (
                <button
                  key={s.id}
                  onClick={() => setActiveId(s.id)}
                  className={`flex items-center gap-2.5 px-3 py-2 rounded-xl text-left text-xs font-medium transition-colors cursor-pointer shrink-0 ${
                    isActive
                      ? 'bg-sky-500/15 border border-sky-400/40 text-white shadow-sm'
                      : 'border border-transparent text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
                  }`}
                >
                  <Icon className={`w-4 h-4 shrink-0 ${isActive ? s.color : 'text-slate-500'}`} />
                  <span className="hidden md:inline">{s.label}</span>
                  <span className="md:hidden">{s.shortLabel}</span>
                </button>
              );
            })}

            {/* Quick reference footer in desktop sidebar */}
            <div className="hidden md:block mt-auto pt-3 border-t border-slate-800/80 space-y-1.5 px-1 text-[11px] text-slate-400">
              <div className="font-semibold text-slate-300 flex items-center gap-1.5">
                <Compass className="w-3.5 h-3.5 text-sky-400" />
                Ключевые радиусы
              </div>
              <div className="flex justify-between">
                <span>Пешком к остановке</span>
                <span className="font-mono text-emerald-300">280 м</span>
              </div>
              <div className="flex justify-between">
                <span>Пешая пересадка</span>
                <span className="font-mono text-sky-300">150 м</span>
              </div>
              <div className="flex justify-between">
                <span>Выделенка (−пробки)</span>
                <span className="font-mono text-cyan-300">−80%</span>
              </div>
              <div className="flex justify-between">
                <span>Порог окупаемости</span>
                <span className="font-mono text-amber-300">~20%</span>
              </div>
            </div>
          </nav>

          {/* Content Pane */}
          <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 space-y-4">
            <div className="flex items-start gap-3 pb-3 border-b border-slate-800/80">
              <div className="p-2 rounded-xl bg-slate-900 border border-slate-800 shrink-0">
                <SectionIcon className={`w-5 h-5 ${section.color}`} />
              </div>
              <div>
                <h3 className="text-base sm:text-lg font-bold text-white">{section.label}</h3>
                <p className="mt-1 text-xs sm:text-sm text-slate-300 leading-relaxed">
                  {section.intro}
                </p>
              </div>
            </div>

            <div className="space-y-3.5">
              {section.cards.map((card, idx) => (
                <div
                  key={idx}
                  className="rounded-xl bg-slate-900/80 border border-slate-800 p-4 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-sm font-semibold text-white">{card.title}</h4>
                    {card.badge && (
                      <span className="px-2 py-0.5 rounded-md bg-slate-800 border border-slate-700/80 text-[10px] font-semibold uppercase tracking-wide text-slate-300 shrink-0">
                        {card.badge}
                      </span>
                    )}
                  </div>

                  <p className="text-xs sm:text-[13px] text-slate-300 leading-relaxed">
                    {card.body}
                  </p>

                  {card.diagram && <GuideDiagram id={card.diagram} />}

                  {card.bullets && (
                    <ul className="space-y-1.5 text-xs text-slate-300 pt-1">
                      {card.bullets.map((b, bi) => (
                        <li key={bi} className="flex items-start gap-2 leading-relaxed">
                          <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-sky-400 shrink-0" />
                          <span>{b}</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {card.highlight && (
                    <div
                      className={`mt-2 flex items-start gap-2 text-xs border rounded-lg px-3 py-2 leading-relaxed ${
                        HIGHLIGHT_STYLES[card.highlight.tone]
                      }`}
                    >
                      {card.highlight.tone === 'rose' ? (
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      ) : card.highlight.tone === 'emerald' ? (
                        <TrendingUp className="w-4 h-4 shrink-0 mt-0.5" />
                      ) : card.highlight.tone === 'amber' ? (
                        <MapPin className="w-4 h-4 shrink-0 mt-0.5" />
                      ) : (
                        <GitFork className="w-4 h-4 shrink-0 mt-0.5" />
                      )}
                      <span>{card.highlight.text}</span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-5 py-3 border-t border-slate-800 bg-[#0A1120] shrink-0">
          <span className="text-[11px] text-slate-400 hidden sm:inline">
            Совет: гайдбук всегда доступен по кнопке книги в верхней панели и в меню.
          </span>
          <button
            onClick={onClose}
            className="ml-auto px-4 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs cursor-pointer"
          >
            Понятно
          </button>
        </div>
      </div>
    </div>
  );
};
