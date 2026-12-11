import React from 'react';
import { Copy, Lock } from 'lucide-react';
import type { GameHudSnapshot } from '../../../core';
import type { MultiplayerSessionInfo } from '../../../net/protocol';
import { fmtEuro } from '../../utils/format';
import { ColorPickerField } from '../ColorPickerField';

interface MultiplayerPanelProps {
  snapshot: GameHudSnapshot;
  multiplayer: MultiplayerSessionInfo | null;
  onlineCount: number;
  onCopyInviteLink: () => void;
  onSetCompanyColor: (color: string) => void;
  onSetHideCompetitorAnalytics?: (hidden: boolean) => void;
}

export const MultiplayerPanel: React.FC<MultiplayerPanelProps> = ({
  snapshot,
  multiplayer,
  onlineCount,
  onCopyInviteLink,
  onSetCompanyColor,
  onSetHideCompetitorAnalytics,
}) => {
  return (
    <>
      {multiplayer && (
        <div className="p-3 rounded-xl bg-slate-900/90 border border-emerald-500/40 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span
                className={`w-2 h-2 rounded-full ${
                  multiplayer.connectionStatus === 'connected'
                    ? 'bg-emerald-400'
                    : multiplayer.connectionStatus === 'reconnecting'
                      ? 'bg-amber-400 animate-pulse'
                      : 'bg-rose-500'
                }`}
              />
              <span className="font-semibold text-white">
                Комната{' '}
                <span className="font-mono text-emerald-300">{multiplayer.roomCode}</span>
              </span>
            </div>
            <span className="text-[11px] text-slate-400 font-mono tabular-nums">
              {onlineCount} онлайн
            </span>
          </div>

          <button
            onClick={onCopyInviteLink}
            className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs transition-colors cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5" />
            Скопировать ссылку-приглашение
          </button>

          {multiplayer.isHost && onSetHideCompetitorAnalytics ? (
            <label className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-slate-950/75 border border-slate-800 hover:border-slate-700 text-[11px] text-slate-200 cursor-pointer select-none">
              <span className="flex items-center gap-1.5 min-w-0">
                <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span className="truncate">Скрывать аналитику соперников</span>
              </span>
              <input
                type="checkbox"
                checked={Boolean(snapshot.hideCompetitorAnalytics)}
                onChange={(e) => onSetHideCompetitorAnalytics(e.target.checked)}
                className="w-4 h-4 rounded accent-amber-400 cursor-pointer shrink-0"
              />
            </label>
          ) : snapshot.hideCompetitorAnalytics ? (
            <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-950/70 border border-slate-800 text-[11px] text-slate-400">
              <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span>Хост скрыл аналитику соперников</span>
            </div>
          ) : null}

          <p className="text-[11px] text-slate-400 leading-relaxed">
            Отправьте ссылку друзьям — они откроют этот же город прямо в браузере. Пассажиры
            выбирают более быстрые и выгодные линии и умеют пересаживаться между сетями игроков.
          </p>
        </div>
      )}

      <div className="space-y-1.5">
        <div className="text-white font-semibold">
          Компании в городе ({snapshot.competitors.length})
        </div>
        {snapshot.competitors.map((comp, idx) => {
          const isMe = comp.id === snapshot.companyId;
          const playerMeta = multiplayer?.players.find((p) => p.companyId === comp.id);
          return (
            <div
              key={comp.id}
              className={`p-2.5 rounded-xl border space-y-1.5 ${
                isMe ? 'bg-slate-800/90 border-sky-400/75' : 'bg-slate-900/80 border-slate-800'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-mono text-slate-400 text-[11px] w-4">#{idx + 1}</span>
                  {isMe ? (
                    <ColorPickerField
                      value={comp.color}
                      onChange={onSetCompanyColor}
                      size="xs"
                      title="Цвет вашей компании"
                    />
                  ) : (
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: comp.color }}
                    />
                  )}
                  <span className="font-semibold text-white truncate">{comp.name}</span>
                  {isMe && <span className="text-[10px] text-sky-300 font-medium">(Вы)</span>}
                  {playerMeta?.isHost && <span className="text-[10px] text-amber-300">Хост</span>}
                </div>
                {playerMeta && (
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      playerMeta.online ? 'bg-emerald-400' : 'bg-slate-600'
                    }`}
                    title={playerMeta.online ? 'В сети' : 'Офлайн'}
                  />
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-300">
                <span>{comp.totalPassengersCarried} пас.</span>
                <span>{fmtEuro(comp.cashCents)}</span>
                <span
                  className={
                    comp.operatingSurplusCents >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }
                >
                  {fmtEuro(comp.operatingSurplusCents, true)}/д
                </span>
              </div>

              <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono tabular-nums">
                <span>
                  {comp.lineCount} лин · {comp.busCount} ТС · {comp.stopCount} ост
                </span>
                <span>
                  {comp.satisfaction}% · {comp.starRating}★
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
};
