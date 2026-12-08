import React from 'react';
import { Cpu, Globe, Layers, Network, X } from 'lucide-react';

interface ArchitectureModalProps {
  open: boolean;
  onClose: () => void;
}

export const ArchitectureModal: React.FC<ArchitectureModalProps> = ({ open, onClose }) => {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4">
      <div className="w-full max-w-3xl bg-[#0F172A] border border-slate-700 rounded-2xl shadow-2xl overflow-hidden text-slate-100">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <Layers className="w-5 h-5 text-sky-400" />
            <h2 className="text-base font-semibold">Модульная архитектура проекта</h2>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-5 max-h-[75vh] overflow-y-auto text-sm">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="p-4 rounded-xl bg-slate-900 border border-slate-800 space-y-2">
              <div className="flex items-center gap-2 text-sky-400 font-semibold">
                <Cpu className="w-4 h-4" />
                src/core/ — Чистое ядро симуляции
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                100% чистый TypeScript без импортов Three.js, React или DOM. Фиксированный шаг
                симуляции (0.05с), целочисленная экономика в центах, 14-дневная бухгалтерия,
                кредиты, сетка спроса 120×120м, маршрутизатор пересадок (≤150м), A* с учётом
                односторонних дорог и детерминированный PRNG. Можно перенести на Node.js сервер
                без единой правки.
              </p>
            </div>

            <div className="p-4 rounded-xl bg-slate-900 border border-slate-800 space-y-2">
              <div className="flex items-center gap-2 text-emerald-400 font-semibold">
                <Network className="w-4 h-4" />
                src/net/ и src/server/ — Командная шина и онлайн-мультиплеер
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                Все действия игрока идут через сериализуемые команды <code className="text-sky-300">GameCommand</code>{' '}
                и контракт <code className="text-sky-300">IGameTransport</code>. В одиночной игре работает{' '}
                <code className="text-sky-300">LocalGameTransport</code>, а в мультиплеере —{' '}
                <code className="text-sky-300">WebSocketGameTransport</code> с серверным{' '}
                <code className="text-sky-300">MultiplayerRoomManager</code> поверх мультикомпанейского{' '}
                <code className="text-sky-300">WorldState</code> (снимки HUD 5 Гц + 60 FPS интерполяция транспорта).
              </p>
            </div>

            <div className="p-4 rounded-xl bg-slate-900 border border-slate-800 space-y-2">
              <div className="flex items-center gap-2 text-amber-400 font-semibold">
                <Globe className="w-4 h-4" />
                OpenFreeMap MVT (z=14) + сшивка тайлов
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                Серверный прокси <code className="text-sky-300">/api/tiles/:z/:x/:y.pbf</code> кэширует
                бинарные векторные тайлы. Парсер извлекает дороги, названия улиц, здания вместе с
                внутренними дворами (<code className="text-sky-300">holes</code>), парки, воду и POI. При
                открытии соседнего сектора дорожный граф автоматически сшивается с шагом 0.5 м.
              </p>
            </div>

            <div className="p-4 rounded-xl bg-slate-900 border border-slate-800 space-y-2">
              <div className="flex items-center gap-2 text-purple-400 font-semibold">
                <Layers className="w-4 h-4" />
                src/scene/ — Потайловый 3D-рендер Three.js
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                Каждый тайл монтируется отдельной <code className="text-sky-300">THREE.Group</code>:
                запечённая карта земли 512×512 (1 draw call), батченные дороги с митер-клемпом,
                мостами и тоннелями, матовые 3D-здания без окон с прорезанными дворами,
                аналитические тепловые карты спроса и 8 моделей 3D-транспорта (автобусы, троллейбусы
                и трамваи с контактной сетью).
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
