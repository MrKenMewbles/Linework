import React, { useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Compass,
  Flame,
  GitFork,
  MapPin,
  TrainFront,
  X,
} from 'lucide-react';

interface TutorialModalProps {
  open: boolean;
  onClose: () => void;
}

const STEPS = [
  {
    icon: Compass,
    color: 'text-sky-400',
    title: 'В чём суть игры?',
    body: 'Вы управляете городской транспортной компанией на реальной 3D-карте города. Ваша задача — соединять жилые кварталы с главными точками притяжения (вокзалами, университетами, больницами, музеями — они отмечены иконками POI) и зарабатывать на билетах, расширяя сеть в соседние районы.',
    tip: 'Следите за операционной прибылью в день и рейтингом звёзд (1★ → 5★): звёзды открывают сочленённые автобусы, современные трамваи и выгодные кредиты.',
  },
  {
    icon: MapPin,
    color: 'text-emerald-400',
    title: 'Односторонние остановки и линии спроса',
    body: 'Остановки ставятся на одну сторону улицы — прямо как в реальном городе. На двусторонней дороге переместите курсор чуть левее или правее, чтобы выбрать нужную сторону. Автобусы и трамваи отъезжают вперёд по своей полосе и реалистично разворачиваются через перекрёстки.',
    tip: 'Когда вы ставите новую остановку или кликаете существующую, карта сразу рисует 3D-дуги спроса: оранжевые и красные ведут туда, куда хотят уехать пассажиры, но прямого маршрута ещё нет!',
  },
  {
    icon: TrainFront,
    color: 'text-amber-400',
    title: 'Автобусы, троллейбусы и трамваи',
    body: 'Создавайте линии трёх видов транспорта: гибкие автобусы (M), экономичные троллейбусы (Тб) и вместительные трамваи (Тр). На карте уже проложены реальные трамвайные пути из OSM — их использование бесплатно, а на обычных улицах рельсы автоматически достроятся при прокладке линии.',
    tip: 'Откройте «Автосалон и депо» в левой панели, чтобы сравнить внешний вид, вместимость и расходы транспорта перед покупкой.',
  },
  {
    icon: Flame,
    color: 'text-rose-400',
    title: 'Четыре аналитические карты города',
    body: 'В верхней панели можно переключать 4 аналитических слоя:',
    bullets: [
      'Потенциал — подсвечивает зоны с наибольшим числом пассажиров, чьи цели поездки ещё не покрыты маршрутами или где не хватает вместимости/частоты.',
      'Покрытие — наглядно показывает охваченные районы (зелёный), остановки без транспорта (жёлтый) и пустые зоны (красный).',
      'Пробки и выделенки — отображает загруженность магистралей по времени суток и выделенные полосы (срезают задержки автобусов и троллейбусов на 80%).',
      'Доступность — показывает, до какой доли всего города (с учётом пересадок!) пассажир может добраться из каждого района.',
    ],
  },
  {
    icon: GitFork,
    color: 'text-cyan-400',
    title: 'Управление и отладка графа',
    body: 'ЛКМ + перетаскивание — панорамирование, ПКМ или Shift + мышь — вращение камеры, колёсико — зум, WASD — движение по карте.',
    bullets: [
      'Клавиша G — включает отладку дорожного графа: кликните 2 точки (A → B), чтобы проверить кратчайший путь с учётом односторонних улиц.',
      'Пробел — пауза / продолжить (в мультиплеере доступно хосту), Esc — закрыть панель или отменить активный инструмент.',
    ],
  },
];

export const TutorialModal: React.FC<TutorialModalProps> = ({ open, onClose }) => {
  const [stepIdx, setStepIdx] = useState(0);

  if (!open) return null;

  const step = STEPS[stepIdx];
  const Icon = step.icon;
  const isLast = stepIdx === STEPS.length - 1;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4">
      <div className="w-full max-w-lg rounded-2xl bg-[#0D1628] border border-slate-700/90 shadow-2xl overflow-hidden text-slate-100">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-800 bg-[#0A1120]">
          <div className="flex items-center gap-2.5">
            <Icon className={`w-5 h-5 ${step.color}`} />
            <h2 className="text-sm font-semibold text-white">
              Обучение · Шаг {stepIdx + 1} из {STEPS.length}
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
            aria-label="Закрыть обучение"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-3.5">
          <h3 className="text-lg font-bold text-white">{step.title}</h3>
          <p className="text-sm text-slate-300 leading-relaxed">{step.body}</p>

          {step.bullets && (
            <ul className="space-y-2 text-xs text-slate-300 bg-slate-900/75 border border-slate-800 rounded-xl p-3.5">
              {step.bullets.map((b, i) => (
                <li key={i} className="leading-relaxed flex gap-2">
                  <span className="text-sky-400 font-bold shrink-0">•</span>
                  <span>{b}</span>
                </li>
              ))}
            </ul>
          )}

          {step.tip && (
            <div className="text-xs text-sky-200 bg-sky-950/45 border border-sky-700/50 rounded-xl p-3 leading-relaxed">
              <strong className="text-sky-300">Совет:</strong> {step.tip}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-5 py-3.5 border-t border-slate-800 bg-[#0A1120]">
          <div className="flex items-center gap-1.5">
            {STEPS.map((_, idx) => (
              <button
                key={idx}
                onClick={() => setStepIdx(idx)}
                className={`h-2 rounded-full transition-all cursor-pointer ${
                  idx === stepIdx ? 'w-6 bg-sky-400' : 'w-2 bg-slate-700 hover:bg-slate-500'
                }`}
                aria-label={`Шаг ${idx + 1}`}
              />
            ))}
          </div>

          <div className="flex items-center gap-2">
            {stepIdx > 0 && (
              <button
                onClick={() => setStepIdx((s) => Math.max(0, s - 1))}
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                Назад
              </button>
            )}
            {isLast ? (
              <button
                onClick={onClose}
                className="px-4 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-bold cursor-pointer"
              >
                Начать игру
              </button>
            ) : (
              <button
                onClick={() => setStepIdx((s) => Math.min(STEPS.length - 1, s + 1))}
                className="flex items-center gap-1 px-4 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-bold cursor-pointer"
              >
                Далее
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
