import React from 'react';

export type GuideDiagramId =
  | 'catchment_transfer'
  | 'day_demand_curve'
  | 'economy_breakeven'
  | 'shortest_path_fare'
  | 'vehicle_roles'
  | 'traffic_bus_lane'
  | 'paired_stops'
  | 'line_topology'
  | 'network_growth';

const DiagramFrame: React.FC<{ caption?: string; children: React.ReactNode }> = ({
  caption,
  children,
}) => (
  <div className="rounded-xl bg-slate-950/85 border border-slate-800/90 p-3 space-y-2">
    <div className="w-full overflow-hidden">{children}</div>
    {caption && (
      <p className="text-[11px] text-slate-400 leading-snug text-center">{caption}</p>
    )}
  </div>
);

export const GuideDiagram: React.FC<{ id: GuideDiagramId }> = ({ id }) => {
  switch (id) {
    case 'catchment_transfer':
      return (
        <DiagramFrame caption="Если остановки двух линий находятся в пределах 150 м друг от друга, пассажиры переходят между ними пешком (бесплатно внутри компании) — это кратно расширяет охват сети.">
          <svg viewBox="0 0 520 184" className="w-full h-auto" role="img" aria-label="Схема пересадки в стиле метро: две линии и зона пересадки 150 м">
            {/* Subtle metro grid */}
            <g stroke="#1e293b" strokeWidth="1" opacity="0.45">
              <line x1="20" y1="92" x2="500" y2="92" />
              <line x1="244" y1="14" x2="244" y2="148" />
            </g>

            {/* Dashed <=150m transfer zone around the crossing */}
            <circle
              cx="236"
              cy="92"
              r="42"
              fill="#f59e0b"
              fillOpacity="0.14"
              stroke="#f59e0b"
              strokeWidth="1.8"
              strokeDasharray="6 4"
            />

            {/* Horizontal Line M1 (4 stations) */}
            <line x1="46" y1="92" x2="366" y2="92" stroke="#10b981" strokeWidth="6" strokeLinecap="round" />
            <rect x="20" y="64" width="32" height="20" rx="5" fill="#10b981" />
            <text x="36" y="78" textAnchor="middle" fill="#020617" fontSize="11.5" fontWeight="800" fontFamily="monospace">M1</text>

            {/* Vertical Line M2 (4 stations) */}
            <line x1="264" y1="20" x2="264" y2="146" stroke="#38bdf8" strokeWidth="6" strokeLinecap="round" />
            <rect x="278" y="16" width="32" height="20" rx="5" fill="#38bdf8" />
            <text x="294" y="30" textAnchor="middle" fill="#020617" fontSize="11.5" fontWeight="800" fontFamily="monospace">M2</text>

            {/* Small station circles on M1 (4 stations) */}
            {[54, 130, 210, 356].map((x) => (
              <circle key={`m1-${x}`} cx={x} cy="92" r={x === 210 ? 7.5 : 5.5} fill="#0a1120" stroke="#10b981" strokeWidth="3" />
            ))}

            {/* Small station circles on M2 (4 stations) */}
            {[24, 58, 92, 140].map((y) => (
              <circle key={`m2-${y}`} cx="264" cy={y} r={y === 92 ? 7.5 : 5.5} fill="#0a1120" stroke="#38bdf8" strokeWidth="3" />
            ))}

            {/* Pedestrian transfer walkway + simple walker icon between M1(210,92) and M2(264,92) */}
            <line x1="219" y1="92" x2="255" y2="92" stroke="#fde68a" strokeWidth="2.5" strokeDasharray="3 3" />
            {/* Minimalist walker icon above transfer bridge */}
            <g transform="translate(237, 68)" stroke="#fde68a" strokeWidth="1.8" strokeLinecap="round" fill="none">
              <circle cx="0" cy="-6" r="2.6" fill="#fde68a" stroke="none" />
              <line x1="0" y1="-3" x2="0" y2="3" />
              <line x1="-4" y1="0" x2="4" y2="-1" />
              <line x1="0" y1="3" x2="-3.5" y2="8" />
              <line x1="0" y1="3" x2="3.5" y2="8" />
            </g>

            {/* <= 150m badge below intersection */}
            <rect x="200" y="110" width="72" height="20" rx="5" fill="#451a03" stroke="#f59e0b" strokeWidth="1" />
            <text x="236" y="124" textAnchor="middle" fill="#fcd34d" fontSize="11" fontWeight="800" fontFamily="monospace">≤ 150 м</text>

            {/* Network synergy callout */}
            <rect x="386" y="54" width="122" height="72" rx="10" fill="#0f172a" stroke="#334155" strokeWidth="1.2" />
            <text x="447" y="76" textAnchor="middle" fill="#38bdf8" fontSize="14" fontWeight="800" fontFamily="monospace">×2.4 сеть</text>
            <text x="447" y="95" textAnchor="middle" fill="#e2e8f0" fontSize="11" fontWeight="600">Сетевой эффект</text>
            <text x="447" y="111" textAnchor="middle" fill="#94a3b8" fontSize="10">поток растёт у обеих</text>

            {/* Clean bottom legend */}
            <rect x="16" y="154" width="488" height="24" rx="6" fill="#0f172a" stroke="#1e293b" />
            <circle cx="32" cy="166" r="4.5" fill="#0a1120" stroke="#10b981" strokeWidth="2.2" />
            <text x="43" y="170" fill="#cbd5e1" fontSize="10.5">Станция (охват 280 м)</text>
            <circle cx="196" cy="166" r="5" fill="#f59e0b" fillOpacity="0.2" stroke="#f59e0b" strokeWidth="1.4" strokeDasharray="3 2" />
            <text x="208" y="170" fill="#fcd34d" fontSize="10.5">Зона пешей пересадки (≤ 150 м)</text>
          </svg>
        </DiagramFrame>
      );

    case 'day_demand_curve':
      return (
        <DiagramFrame caption="Среднесуточный спрос = 1.0×. Пики утром (08:00) и вечером (18:00) достигают ~1.7×, ночью падают до ~0.5×.">
          <svg viewBox="0 0 460 132" className="w-full h-auto" role="img" aria-label="Суточный график спроса">
            {/* Axes */}
            <line x1="36" y1="104" x2="442" y2="104" stroke="#334155" strokeWidth="1" />
            {/* 1.0x reference line */}
            <line x1="36" y1="62" x2="442" y2="62" stroke="#475569" strokeWidth="1" strokeDasharray="4 4" />
            <text x="30" y="65" textAnchor="end" fill="#94a3b8" fontSize="9" fontFamily="monospace">1.0×</text>
            <text x="30" y="25" textAnchor="end" fill="#34d399" fontSize="9" fontFamily="monospace">1.7×</text>
            <text x="30" y="92" textAnchor="end" fill="#64748b" fontSize="9" fontFamily="monospace">0.5×</text>

            {/* Area fill under curve */}
            <path
              d="M 36 86 C 68 92, 95 92, 122 68 C 148 40, 162 20, 180 22 C 202 24, 224 54, 255 56 C 288 58, 308 38, 336 20 C 358 14, 380 42, 405 72 C 420 86, 432 88, 442 86 L 442 104 L 36 104 Z"
              fill="#38bdf8"
              fillOpacity="0.14"
            />
            {/* Demand line */}
            <path
              d="M 36 86 C 68 92, 95 92, 122 68 C 148 40, 162 20, 180 22 C 202 24, 224 54, 255 56 C 288 58, 308 38, 336 20 C 358 14, 380 42, 405 72 C 420 86, 432 88, 442 86"
              fill="none"
              stroke="#38bdf8"
              strokeWidth="2.5"
              strokeLinecap="round"
            />

            {/* Peak markers */}
            <circle cx="176" cy="22" r="4" fill="#fbbf24" />
            <text x="176" y="13" textAnchor="middle" fill="#fde68a" fontSize="9.5" fontWeight="700">Утренний пик</text>

            <circle cx="342" cy="19" r="4" fill="#fb7185" />
            <text x="342" y="11" textAnchor="middle" fill="#fda4af" fontSize="9.5" fontWeight="700">Вечерний пик</text>

            <circle cx="84" cy="90" r="3.5" fill="#64748b" />
            <text x="84" y="81" textAnchor="middle" fill="#94a3b8" fontSize="9">Ночь</text>

            {/* Time labels */}
            {[
              { x: 36, t: '00:00' },
              { x: 104, t: '04:00' },
              { x: 172, t: '08:00' },
              { x: 240, t: '12:00' },
              { x: 308, t: '16:00' },
              { x: 376, t: '20:00' },
              { x: 438, t: '24:00' },
            ].map((m) => (
              <text key={m.t} x={m.x} y="118" textAnchor="middle" fill="#64748b" fontSize="9" fontFamily="monospace">
                {m.t}
              </text>
            ))}
          </svg>
        </DiagramFrame>
      );

    case 'economy_breakeven':
      return (
        <DiagramFrame caption="Оптимальная суточная загрузка салона — 40–65%. Ниже ~20% линия работает в убыток, выше 90% теряет пассажиров из-за отказов.">
          <svg viewBox="0 0 460 128" className="w-full h-auto" role="img" aria-label="Шкала загрузки и безубыточности">
            {/* Segmented zone bar */}
            <rect x="20" y="34" width="84" height="22" rx="5" fill="#f43f5e" fillOpacity="0.35" stroke="#f43f5e" strokeWidth="1" />
            <rect x="108" y="34" width="76" height="22" rx="5" fill="#f59e0b" fillOpacity="0.3" stroke="#f59e0b" strokeWidth="1" />
            <rect x="188" y="34" width="150" height="22" rx="5" fill="#10b981" fillOpacity="0.35" stroke="#10b981" strokeWidth="1.5" />
            <rect x="342" y="34" width="98" height="22" rx="5" fill="#f43f5e" fillOpacity="0.35" stroke="#f43f5e" strokeWidth="1" />

            {/* Labels inside zones */}
            <text x="62" y="48" textAnchor="middle" fill="#fda4af" fontSize="9.5" fontWeight="700">Убыток</text>
            <text x="146" y="48" textAnchor="middle" fill="#fcd34d" fontSize="9.5" fontWeight="700">Около нуля</text>
            <text x="263" y="48" textAnchor="middle" fill="#6ee7b7" fontSize="10" fontWeight="800">Оптимум прибыли</text>
            <text x="391" y="48" textAnchor="middle" fill="#fda4af" fontSize="9.5" fontWeight="700">Перегруз</text>

            {/* Break-even vertical marker */}
            <line x1="106" y1="18" x2="106" y2="66" stroke="#fbbf24" strokeWidth="2" strokeDasharray="3 2" />
            <text x="106" y="13" textAnchor="middle" fill="#fde68a" fontSize="9.5" fontWeight="700">Порог ~20%</text>

            {/* Percentage ticks */}
            <text x="20" y="72" fill="#64748b" fontSize="9" fontFamily="monospace">0%</text>
            <text x="106" y="72" textAnchor="middle" fill="#fbbf24" fontSize="9" fontFamily="monospace">20%</text>
            <text x="188" y="72" textAnchor="middle" fill="#34d399" fontSize="9" fontFamily="monospace">40%</text>
            <text x="338" y="72" textAnchor="middle" fill="#34d399" fontSize="9" fontFamily="monospace">75%</text>
            <text x="440" y="72" textAnchor="end" fill="#fb7185" fontSize="9" fontFamily="monospace">100%</text>

            {/* Concrete fleet comparison */}
            <rect x="20" y="84" width="204" height="36" rx="7" fill="#064e3b" fillOpacity="0.35" stroke="#10b981" strokeWidth="1" />
            <text x="30" y="99" fill="#6ee7b7" fontSize="10" fontWeight="700">✓ 2 автобуса · салон 55%</text>
            <text x="30" y="113" fill="#cbd5e1" fontSize="9.5" fontFamily="monospace">Прибыль: +€1 600 / день</text>

            <rect x="236" y="84" width="204" height="36" rx="7" fill="#4c0519" fillOpacity="0.4" stroke="#f43f5e" strokeWidth="1" />
            <text x="246" y="99" fill="#fda4af" fontSize="10" fontWeight="700">✗ 6 автобусов · салон 18%</text>
            <text x="246" y="113" fill="#cbd5e1" fontSize="9.5" fontFamily="monospace">Убыток: −€1 900 / день (OPEX)</text>
          </svg>
        </DiagramFrame>
      );

    case 'shortest_path_fare':
      return (
        <DiagramFrame caption="Пассажир платит за кратчайший дорожный путь A → B. Лишний крюк не добавляет выручки, но сжигает топливо и время.">
          <svg viewBox="0 0 460 110" className="w-full h-auto" role="img" aria-label="Оплата по кратчайшему пути">
            {/* Winding detour */}
            <path
              d="M 55 74 C 110 14, 195 14, 240 44 C 285 74, 340 16, 405 74"
              fill="none"
              stroke="#f43f5e"
              strokeWidth="3"
              strokeDasharray="6 4"
            />
            <text x="230" y="20" textAnchor="middle" fill="#fda4af" fontSize="10" fontWeight="700">
              ✗ Крюк 2.8 км → оплата всё равно за 1.4 км, но OPEX ×2
            </text>

            {/* Direct shortest road */}
            <line x1="55" y1="74" x2="405" y2="74" stroke="#10b981" strokeWidth="4.5" strokeLinecap="round" />
            <text x="230" y="95" textAnchor="middle" fill="#6ee7b7" fontSize="10" fontWeight="700">
              ✓ Прямой путь 1.4 км → 1.4 × (тариф + субсидия)
            </text>

            {/* Endpoints A and B */}
            <circle cx="55" cy="74" r="11" fill="#0f172a" stroke="#f8fafc" strokeWidth="2.5" />
            <text x="55" y="78" textAnchor="middle" fill="#f8fafc" fontSize="11" fontWeight="800" fontFamily="monospace">A</text>

            <circle cx="405" cy="74" r="11" fill="#0f172a" stroke="#f8fafc" strokeWidth="2.5" />
            <text x="405" y="78" textAnchor="middle" fill="#f8fafc" fontSize="11" fontWeight="800" fontFamily="monospace">B</text>
          </svg>
        </DiagramFrame>
      );

    case 'vehicle_roles':
      return (
        <DiagramFrame caption="Подбирайте вместимость под поток: маршрутка окупается на слабых линиях, трамвай незаменим на плотных коридорах с пробками.">
          <svg viewBox="0 0 460 156" className="w-full h-auto" role="img" aria-label="Сравнение видов транспорта">
            {[
              { y: 12, name: 'Маршрутка', cap: 22, w: 34, color: '#94a3b8', tag: 'Дешёвый старт / подвоз' },
              { y: 40, name: 'Автобус', cap: 55, w: 72, color: '#38bdf8', tag: 'Универсальный, без инфры' },
              { y: 68, name: 'Электробус', cap: 68, w: 90, color: '#22d3ee', tag: 'Быстрый разгон · комфорт +15%' },
              { y: 96, name: 'Троллейбус', cap: 120, w: 146, color: '#a78bfa', tag: 'Комфорт +15% · нужны провода' },
              { y: 124, name: 'Трамвай', cap: 215, w: 228, color: '#10b981', tag: '100% иммунитет к пробкам' },
            ].map((row) => (
              <g key={row.name}>
                <text x="8" y={row.y + 14} fill="#e2e8f0" fontSize="10.5" fontWeight="700">
                  {row.name}
                </text>
                <rect x="86" y={row.y + 3} width="232" height="15" rx="4" fill="#0f172a" stroke="#1e293b" />
                <rect x="86" y={row.y + 3} width={row.w} height="15" rx="4" fill={row.color} fillOpacity="0.85" />
                <text
                  x={86 + row.w + 5}
                  y={row.y + 14}
                  fill="#f8fafc"
                  fontSize="9.5"
                  fontWeight="700"
                  fontFamily="monospace"
                >
                  {row.cap}
                </text>
                <text x="454" y={row.y + 14} textAnchor="end" fill="#94a3b8" fontSize="9">
                  {row.tag}
                </text>
              </g>
            ))}
          </svg>
        </DiagramFrame>
      );

    case 'traffic_bus_lane':
      return (
        <DiagramFrame caption="В час пик (08:30 / 18:00) обычный автобус теряет скорость в заторе. Выделенка убирает 80% потерь, трамвай не замедляется вообще.">
          <svg viewBox="0 0 460 124" className="w-full h-auto" role="img" aria-label="Сравнение пробок, выделенки и трамвая">
            {/* Lane 1: Mixed traffic */}
            <rect x="12" y="10" width="436" height="30" rx="6" fill="#4c0519" fillOpacity="0.35" stroke="#f43f5e" strokeWidth="1" />
            <rect x="24" y="18" width="26" height="14" rx="3" fill="#fb7185" />
            <rect x="58" y="19" width="16" height="12" rx="2" fill="#94a3b8" />
            <rect x="80" y="19" width="16" height="12" rx="2" fill="#94a3b8" />
            <rect x="102" y="19" width="16" height="12" rx="2" fill="#94a3b8" />
            <text x="134" y="29" fill="#fda4af" fontSize="10.5" fontWeight="700">Общий поток (пробка)</text>
            <text x="438" y="29" textAnchor="end" fill="#fb7185" fontSize="10" fontWeight="800" fontFamily="monospace">−45% скорости</text>

            {/* Lane 2: Bus lane */}
            <rect x="12" y="47" width="436" height="30" rx="6" fill="#083344" fillOpacity="0.45" stroke="#22d3ee" strokeWidth="1" />
            <line x1="20" y1="62" x2="120" y2="62" stroke="#22d3ee" strokeWidth="2" strokeDasharray="6 4" opacity="0.6" />
            <rect x="78" y="55" width="32" height="14" rx="3" fill="#22d3ee" />
            <text x="134" y="66" fill="#67e8f9" fontSize="10.5" fontWeight="700">Выделенная полоса</text>
            <text x="438" y="66" textAnchor="end" fill="#22d3ee" fontSize="10" fontWeight="800" fontFamily="monospace">−80% задержек</text>

            {/* Lane 3: Tram */}
            <rect x="12" y="84" width="436" height="30" rx="6" fill="#064e3b" fillOpacity="0.4" stroke="#10b981" strokeWidth="1" />
            <line x1="20" y1="96" x2="122" y2="96" stroke="#34d399" strokeWidth="1.2" opacity="0.7" />
            <line x1="20" y1="102" x2="122" y2="102" stroke="#34d399" strokeWidth="1.2" opacity="0.7" />
            <rect x="86" y="92" width="40" height="14" rx="3" fill="#10b981" />
            <text x="134" y="103" fill="#6ee7b7" fontSize="10.5" fontWeight="700">Трамвайные пути</text>
            <text x="438" y="103" textAnchor="end" fill="#34d399" fontSize="10" fontWeight="800" fontFamily="monospace">100% скорость</text>
          </svg>
        </DiagramFrame>
      );

    case 'paired_stops':
      return (
        <DiagramFrame caption="На двусторонних улицах ставьте парные остановки на обеих сторонах: автобус едет без лишних разворотов и собирает поток в обе стороны.">
          <svg viewBox="0 0 460 144" className="w-full h-auto" role="img" aria-label="Сравнение непарных и парных остановок">
            {/* LEFT PANEL: BAD */}
            <rect x="8" y="8" width="216" height="128" rx="10" fill="#0f172a" stroke="#f43f5e" strokeOpacity="0.5" />
            <text x="116" y="25" textAnchor="middle" fill="#fda4af" fontSize="10.5" fontWeight="800">✗ Одна сторона улицы</text>

            {/* Road */}
            <rect x="20" y="54" width="192" height="34" rx="4" fill="#1e293b" />
            <line x1="24" y1="71" x2="208" y2="71" stroke="#475569" strokeWidth="1.5" strokeDasharray="6 5" />

            {/* Outbound arrow (bottom lane) */}
            <line x1="30" y1="80" x2="195" y2="80" stroke="#10b981" strokeWidth="3" />
            <polygon points="198,80 190,76 190,84" fill="#10b981" />

            {/* Return detour loop (missing top stops) */}
            <path d="M 195 62 C 195 38, 120 38, 116 62 C 112 86, 40 38, 30 62" fill="none" stroke="#f43f5e" strokeWidth="2.5" strokeDasharray="5 3" />
            <polygon points="28,62 36,58 36,66" fill="#f43f5e" />

            {/* Stops only on bottom */}
            <circle cx="58" cy="91" r="5" fill="#10b981" stroke="#0f172a" strokeWidth="2" />
            <circle cx="116" cy="91" r="5" fill="#10b981" stroke="#0f172a" strokeWidth="2" />
            <circle cx="174" cy="91" r="5" fill="#10b981" stroke="#0f172a" strokeWidth="2" />

            <text x="116" y="114" textAnchor="middle" fill="#94a3b8" fontSize="9.5">Лишние петли и развороты,</text>
            <text x="116" y="126" textAnchor="middle" fill="#fda4af" fontSize="9.5">потеря обратного потока</text>

            {/* RIGHT PANEL: GOOD */}
            <rect x="236" y="8" width="216" height="128" rx="10" fill="#0f172a" stroke="#10b981" strokeOpacity="0.6" />
            <text x="344" y="25" textAnchor="middle" fill="#6ee7b7" fontSize="10.5" fontWeight="800">✓ Парные остановки</text>

            {/* Road */}
            <rect x="248" y="54" width="192" height="34" rx="4" fill="#1e293b" />
            <line x1="252" y1="71" x2="436" y2="71" stroke="#475569" strokeWidth="1.5" strokeDasharray="6 5" />

            {/* Outbound arrow (bottom lane) */}
            <line x1="258" y1="80" x2="424" y2="80" stroke="#10b981" strokeWidth="3" />
            <polygon points="428,80 420,76 420,84" fill="#10b981" />

            {/* Return arrow (top lane) */}
            <line x1="428" y1="62" x2="262" y2="62" stroke="#38bdf8" strokeWidth="3" />
            <polygon points="258,62 266,58 266,66" fill="#38bdf8" />

            {/* Paired stops on both curbs */}
            {[286, 344, 402].map((cx) => (
              <g key={cx}>
                <line x1={cx} y1="51" x2={cx} y2="91" stroke="#64748b" strokeWidth="1" strokeDasharray="2 2" />
                <circle cx={cx} cy="51" r="5" fill="#38bdf8" stroke="#0f172a" strokeWidth="2" />
                <circle cx={cx} cy="91" r="5" fill="#10b981" stroke="#0f172a" strokeWidth="2" />
              </g>
            ))}

            <text x="344" y="114" textAnchor="middle" fill="#cbd5e1" fontSize="9.5">Прямой путь туда и обратно,</text>
            <text x="344" y="126" textAnchor="middle" fill="#6ee7b7" fontSize="9.5">максимум пассажиров</text>
          </svg>
        </DiagramFrame>
      );

    case 'line_topology':
      return (
        <DiagramFrame caption="Лучшая основа города — пересекающиеся магистрали (крест/сетка) с общим пересадочным узлом в центре, а не короткие «огрызки».">
          <svg viewBox="0 0 460 150" className="w-full h-auto" role="img" aria-label="Топология линий: плохо vs хорошо">
            {/* LEFT: BAD */}
            <rect x="8" y="8" width="216" height="134" rx="10" fill="#0f172a" stroke="#f43f5e" strokeOpacity="0.45" />
            <text x="116" y="25" textAnchor="middle" fill="#fda4af" fontSize="10.5" fontWeight="800">✗ Огрызки без пересадок</text>

            {/* Disconnected short stubs */}
            <line x1="34" y1="62" x2="86" y2="62" stroke="#f43f5e" strokeWidth="4" strokeLinecap="round" />
            <circle cx="34" cy="62" r="4.5" fill="#fda4af" />
            <circle cx="86" cy="62" r="4.5" fill="#fda4af" />
            <text x="60" y="52" textAnchor="middle" fill="#94a3b8" fontSize="8.5">300 м</text>

            <line x1="142" y1="54" x2="196" y2="88" stroke="#f59e0b" strokeWidth="4" strokeLinecap="round" />
            <circle cx="142" cy="54" r="4.5" fill="#fcd34d" />
            <circle cx="196" cy="88" r="4.5" fill="#fcd34d" />

            <line x1="48" y1="100" x2="112" y2="100" stroke="#94a3b8" strokeWidth="4" strokeLinecap="round" />
            <circle cx="48" cy="100" r="4.5" fill="#cbd5e1" />
            <circle cx="112" cy="100" r="4.5" fill="#cbd5e1" />

            <text x="116" y="124" textAnchor="middle" fill="#fda4af" fontSize="9.5">Люди идут пешком, охват низкий</text>

            {/* RIGHT: GOOD */}
            <rect x="236" y="8" width="216" height="134" rx="10" fill="#0f172a" stroke="#10b981" strokeOpacity="0.6" />
            <text x="344" y="25" textAnchor="middle" fill="#6ee7b7" fontSize="10.5" fontWeight="800">✓ Магистрали + пересадка</text>

            {/* Spine M1 horizontal */}
            <line x1="258" y1="74" x2="430" y2="74" stroke="#10b981" strokeWidth="4.5" strokeLinecap="round" />
            {/* Spine M2 vertical */}
            <line x1="344" y1="36" x2="344" y2="112" stroke="#38bdf8" strokeWidth="4.5" strokeLinecap="round" />

            {/* Stops on M1 */}
            {[262, 302, 386, 426].map((x) => (
              <circle key={x} cx={x} cy="74" r="4.5" fill="#0f172a" stroke="#10b981" strokeWidth="2.5" />
            ))}
            {/* Stops on M2 */}
            {[40, 108].map((y) => (
              <circle key={y} cx="344" cy={y} r="4.5" fill="#0f172a" stroke="#38bdf8" strokeWidth="2.5" />
            ))}

            {/* Glowing central transfer hub */}
            <circle cx="344" cy="74" r="11" fill="#fbbf24" fillOpacity="0.2" stroke="#fbbf24" strokeWidth="1.5" />
            <circle cx="344" cy="74" r="5.5" fill="#fbbf24" />
            <text x="366" y="64" fill="#fde68a" fontSize="9" fontWeight="700">Хаб</text>

            <text x="262" y="90" textAnchor="middle" fill="#94a3b8" fontSize="8.5">Жильё</text>
            <text x="426" y="90" textAnchor="middle" fill="#94a3b8" fontSize="8.5">Вокзал</text>
            <text x="344" y="128" textAnchor="middle" fill="#6ee7b7" fontSize="9.5">Все районы связаны через 1 пересадку</text>
          </svg>
        </DiagramFrame>
      );

    case 'network_growth':
      return (
        <DiagramFrame caption="Поэтапное развитие: сначала прибыльная магистраль, затем перпендикулярная линия для сетевого эффекта, и только потом — новые тайлы.">
          <svg viewBox="0 0 460 118" className="w-full h-auto" role="img" aria-label="Этапы развития сети">
            {/* Step 1 */}
            <rect x="8" y="8" width="136" height="102" rx="9" fill="#0f172a" stroke="#334155" />
            <text x="76" y="24" textAnchor="middle" fill="#6ee7b7" fontSize="10" fontWeight="800">1. База (1.5–3 км)</text>
            <line x1="26" y1="60" x2="126" y2="60" stroke="#10b981" strokeWidth="4" strokeLinecap="round" />
            {[28, 60, 92, 124].map((x) => (
              <circle key={x} cx={x} cy="60" r="4" fill="#0f172a" stroke="#10b981" strokeWidth="2.5" />
            ))}
            <text x="76" y="86" textAnchor="middle" fill="#94a3b8" fontSize="9">Жильё ↔ Центр</text>
            <text x="76" y="99" textAnchor="middle" fill="#cbd5e1" fontSize="9">1–2 автобуса</text>

            {/* Arrow 1->2 */}
            <path d="M 148 59 L 158 59" stroke="#475569" strokeWidth="2" />
            <polygon points="161,59 155,55 155,63" fill="#475569" />

            {/* Step 2 */}
            <rect x="162" y="8" width="136" height="102" rx="9" fill="#0f172a" stroke="#334155" />
            <text x="230" y="24" textAnchor="middle" fill="#7dd3fc" fontSize="10" fontWeight="800">2. Пересадка ×2</text>
            <line x1="180" y1="60" x2="280" y2="60" stroke="#10b981" strokeWidth="3.5" strokeLinecap="round" />
            <line x1="230" y1="34" x2="230" y2="82" stroke="#38bdf8" strokeWidth="3.5" strokeLinecap="round" />
            <circle cx="230" cy="60" r="6" fill="#fbbf24" />
            <text x="230" y="98" textAnchor="middle" fill="#cbd5e1" fontSize="9">Пересечение в центре</text>

            {/* Arrow 2->3 */}
            <path d="M 302 59 L 312 59" stroke="#475569" strokeWidth="2" />
            <polygon points="315,59 309,55 309,63" fill="#475569" />

            {/* Step 3 */}
            <rect x="316" y="8" width="136" height="102" rx="9" fill="#0f172a" stroke="#334155" />
            <text x="384" y="24" textAnchor="middle" fill="#c4b5fd" fontSize="10" fontWeight="800">3. Новые тайлы</text>
            <rect x="328" y="34" width="52" height="44" rx="4" fill="#1e293b" stroke="#475569" />
            <rect x="384" y="34" width="56" height="44" rx="4" fill="#312e81" fillOpacity="0.45" stroke="#818cf8" strokeDasharray="3 2" />
            <line x1="336" y1="56" x2="430" y2="56" stroke="#10b981" strokeWidth="3.5" strokeLinecap="round" />
            <line x1="354" y1="38" x2="354" y2="74" stroke="#38bdf8" strokeWidth="3" strokeLinecap="round" />
            <circle cx="354" cy="56" r="4.5" fill="#fbbf24" />
            <circle cx="426" cy="56" r="4" fill="#a78bfa" />
            <text x="384" y="98" textAnchor="middle" fill="#cbd5e1" fontSize="9">Продление + трамвай</text>
          </svg>
        </DiagramFrame>
      );
  }
};
