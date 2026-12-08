import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Crosshair,
  Loader2,
} from 'lucide-react';
import {
  makeTileKey,
  parseMvtTile,
  tileToGeoBounds,
  type NormalizedTileData,
  type TileId,
} from '../../core';

interface TilePickerMapProps {
  centerTile: TileId;
  selectedTile: TileId;
  cityLabel: string;
  onSelectTile: (tile: TileId) => void;
  onPanCenter: (dx: number, dy: number) => void;
  onResetCenter: () => void;
}

const CELL_PX = 180;
const CANVAS_PX = CELL_PX * 3; // 540x540

interface CachedPreviewTile {
  data: NormalizedTileData;
  buildingCount: number;
  poiCount: number;
  roadCount: number;
}

// Module-level cache so panning around a city or revisiting presets is instantaneous
const previewTileCache = new Map<string, CachedPreviewTile>();

async function fetchPreviewTile(
  tileId: TileId,
  signal: AbortSignal
): Promise<CachedPreviewTile | null> {
  const key = makeTileKey(tileId);
  const hit = previewTileCache.get(key);
  if (hit) return hit;

  const res = await fetch(`/api/tiles/${tileId.z}/${tileId.x}/${tileId.y}.pbf`, {
    signal,
  });
  if (!res.ok) return null;
  const buf = await res.arrayBuffer();
  if (buf.byteLength === 0) return null;

  const geo = tileToGeoBounds(tileId);
  const originLat = (geo.north + geo.south) * 0.5;
  const originLon = (geo.east + geo.west) * 0.5;
  const data = parseMvtTile(new Uint8Array(buf), tileId, originLat, originLon);
  const entry: CachedPreviewTile = {
    data,
    buildingCount: data.buildings.length,
    poiCount: data.pois.length,
    roadCount: data.roads.length,
  };
  previewTileCache.set(key, entry);
  return entry;
}

function drawPolygonRing(
  ctx: CanvasRenderingContext2D,
  ring: Array<{ x: number; y: number }>,
  minX: number,
  minY: number,
  spanX: number,
  spanY: number,
  ox: number,
  oy: number
): void {
  if (ring.length < 3) return;
  for (let i = 0; i < ring.length; i++) {
    const px = ox + ((ring[i].x - minX) / spanX) * CELL_PX;
    const py = oy + ((ring[i].y - minY) / spanY) * CELL_PX;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

export const TilePickerMap: React.FC<TilePickerMapProps> = ({
  centerTile,
  selectedTile,
  cityLabel,
  onSelectTile,
  onPanCenter,
  onResetCenter,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [tiles, setTiles] = useState<Record<string, CachedPreviewTile>>({});
  const [loadingCount, setLoadingCount] = useState(0);
  const [hoveredCell, setHoveredCell] = useState<{ dx: number; dy: number } | null>(null);

  const gridTiles = useMemo(() => {
    const list: Array<{ dx: number; dy: number; id: TileId; key: string }> = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const id: TileId = {
          z: centerTile.z,
          x: centerTile.x + dx,
          y: centerTile.y + dy,
        };
        list.push({ dx, dy, id, key: makeTileKey(id) });
      }
    }
    return list;
  }, [centerTile.z, centerTile.x, centerTile.y]);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;

    const initial: Record<string, CachedPreviewTile> = {};
    const toFetch: Array<{ id: TileId; key: string }> = [];

    for (const item of gridTiles) {
      const cached = previewTileCache.get(item.key);
      if (cached) {
        initial[item.key] = cached;
      } else {
        toFetch.push({ id: item.id, key: item.key });
      }
    }

    setTiles(initial);
    setLoadingCount(toFetch.length);

    if (toFetch.length === 0) {
      return () => controller.abort();
    }

    for (const item of toFetch) {
      void fetchPreviewTile(item.id, controller.signal)
        .then((entry) => {
          if (cancelled) return;
          if (entry) {
            setTiles((prev) => ({ ...prev, [item.key]: entry }));
          }
        })
        .catch(() => {
          // Ignore aborts / transient fetch failures
        })
        .finally(() => {
          if (!cancelled) {
            setLoadingCount((c) => Math.max(0, c - 1));
          }
        });
    }

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [gridTiles]);

  // Draw the 3x3 vector tile preview onto the canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#0B1324';
    ctx.fillRect(0, 0, CANVAS_PX, CANVAS_PX);

    for (const item of gridTiles) {
      const col = item.dx + 1;
      const row = item.dy + 1;
      const ox = col * CELL_PX;
      const oy = row * CELL_PX;
      const entry = tiles[item.key];

      ctx.save();
      ctx.beginPath();
      ctx.rect(ox, oy, CELL_PX, CELL_PX);
      ctx.clip();

      // Base ground tone
      ctx.fillStyle = entry ? '#101B30' : '#0D1628';
      ctx.fillRect(ox, oy, CELL_PX, CELL_PX);

      if (entry) {
        const { data } = entry;
        const { minX, maxX, minY, maxY } = data.boundsMeters;
        const spanX = Math.max(1, maxX - minX);
        const spanY = Math.max(1, maxY - minY);

        // 1. Landcover (parks / water / plazas)
        for (const lc of data.landcover) {
          ctx.beginPath();
          drawPolygonRing(ctx, lc.points, minX, minY, spanX, spanY, ox, oy);
          if (lc.kind === 'water') {
            ctx.fillStyle = '#122E56';
          } else if (lc.kind === 'park' || lc.kind === 'forest' || lc.kind === 'grass') {
            ctx.fillStyle = '#14322B';
          } else {
            ctx.fillStyle = '#172338';
          }
          ctx.fill();
        }

        // 2. Buildings
        ctx.fillStyle = '#253856';
        ctx.beginPath();
        for (const b of data.buildings) {
          drawPolygonRing(ctx, b.points, minX, minY, spanX, spanY, ox, oy);
        }
        ctx.fill();

        // 3. Roads (layered by importance)
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (const road of data.roads) {
          if (road.points.length < 2) continue;
          const isMajor = road.roadClass === 'motorway' || road.roadClass === 'primary';
          const isMedium = road.roadClass === 'secondary' || road.roadClass === 'tertiary';
          const isTram = road.roadClass === 'tram';

          ctx.beginPath();
          for (let i = 0; i < road.points.length; i++) {
            const px = ox + ((road.points[i].x - minX) / spanX) * CELL_PX;
            const py = oy + ((road.points[i].y - minY) / spanY) * CELL_PX;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }

          if (isTram) {
            ctx.strokeStyle = 'rgba(251, 191, 36, 0.72)';
            ctx.lineWidth = 1.4;
          } else if (isMajor) {
            ctx.strokeStyle = 'rgba(148, 185, 228, 0.85)';
            ctx.lineWidth = 2.2;
          } else if (isMedium) {
            ctx.strokeStyle = 'rgba(100, 136, 178, 0.72)';
            ctx.lineWidth = 1.4;
          } else {
            ctx.strokeStyle = 'rgba(71, 95, 130, 0.55)';
            ctx.lineWidth = 0.8;
          }
          ctx.stroke();
        }

        // 4. POI hotspot dots
        ctx.fillStyle = 'rgba(251, 191, 36, 0.85)';
        for (const poi of data.pois) {
          const px = ox + ((poi.x - minX) / spanX) * CELL_PX;
          const py = oy + ((poi.y - minY) / spanY) * CELL_PX;
          ctx.fillRect(px - 1.2, py - 1.2, 2.4, 2.4);
        }
      }

      // Tile subtle separator border
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
      ctx.lineWidth = 1;
      ctx.strokeRect(ox + 0.5, oy + 0.5, CELL_PX - 1, CELL_PX - 1);

      // Hover highlight
      const isHovered = hoveredCell?.dx === item.dx && hoveredCell?.dy === item.dy;
      const isSelected =
        item.id.x === selectedTile.x &&
        item.id.y === selectedTile.y &&
        item.id.z === selectedTile.z;

      if (isHovered && !isSelected) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.12)';
        ctx.fillRect(ox, oy, CELL_PX, CELL_PX);
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.65)';
        ctx.lineWidth = 2;
        ctx.strokeRect(ox + 1, oy + 1, CELL_PX - 2, CELL_PX - 2);
      }

      if (isSelected) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
        ctx.fillRect(ox, oy, CELL_PX, CELL_PX);
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 3;
        ctx.strokeRect(ox + 1.5, oy + 1.5, CELL_PX - 3, CELL_PX - 3);

        // Corner brackets for crisp cartographic framing
        const b = 14;
        ctx.strokeStyle = '#e0f2fe';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(ox + 5, oy + 5 + b);
        ctx.lineTo(ox + 5, oy + 5);
        ctx.lineTo(ox + 5 + b, oy + 5);
        ctx.moveTo(ox + CELL_PX - 5 - b, oy + 5);
        ctx.lineTo(ox + CELL_PX - 5, oy + 5);
        ctx.lineTo(ox + CELL_PX - 5, oy + 5 + b);
        ctx.moveTo(ox + 5, oy + CELL_PX - 5 - b);
        ctx.lineTo(ox + 5, oy + CELL_PX - 5);
        ctx.lineTo(ox + 5 + b, oy + CELL_PX - 5);
        ctx.moveTo(ox + CELL_PX - 5 - b, oy + CELL_PX - 5);
        ctx.lineTo(ox + CELL_PX - 5, oy + CELL_PX - 5);
        ctx.lineTo(ox + CELL_PX - 5, oy + CELL_PX - 5 - b);
        ctx.stroke();
      }

      // Subtle building/POI count label in top-left of each tile
      if (entry) {
        ctx.fillStyle = isSelected ? 'rgba(14, 165, 233, 0.92)' : 'rgba(15, 23, 42, 0.78)';
        ctx.fillRect(ox + 6, oy + 6, isSelected ? 66 : 56, 17);
        ctx.font = '600 10px "JetBrains Mono", monospace';
        ctx.fillStyle = isSelected ? '#082f49' : '#cbd5e1';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          isSelected ? 'СТАРТ' : `${entry.poiCount} POI`,
          ox + 11,
          oy + 14.5
        );
      }

      ctx.restore();
    }
  }, [gridTiles, tiles, selectedTile, hoveredCell]);

  const handleCanvasPointer = (
    e: React.MouseEvent<HTMLCanvasElement>,
    click: boolean
  ) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const rx = (e.clientX - rect.left) / Math.max(1, rect.width);
    const ry = (e.clientY - rect.top) / Math.max(1, rect.height);
    const col = Math.min(2, Math.max(0, Math.floor(rx * 3)));
    const row = Math.min(2, Math.max(0, Math.floor(ry * 3)));
    const dx = col - 1;
    const dy = row - 1;
    setHoveredCell({ dx, dy });
    if (click) {
      onSelectTile({
        z: centerTile.z,
        x: centerTile.x + dx,
        y: centerTile.y + dy,
      });
    }
  };

  const selectedKey = makeTileKey(selectedTile);
  const selectedStats = tiles[selectedKey];
  const selectedGeo = useMemo(() => tileToGeoBounds(selectedTile), [selectedTile]);
  const centerLat = (selectedGeo.north + selectedGeo.south) * 0.5;
  const centerLon = (selectedGeo.east + selectedGeo.west) * 0.5;

  return (
    <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-4 flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-white truncate">
            Стартовый сектор · {cityLabel}
          </div>
          <div className="text-xs text-slate-400">
            Кликните любой тайл 3×3 или сдвиньте карту стрелками
          </div>
        </div>

        <button
          type="button"
          onClick={onResetCenter}
          title="Вернуться в центр города"
          className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs transition-colors cursor-pointer shrink-0 whitespace-nowrap"
        >
          <Crosshair className="w-3.5 h-3.5 text-sky-400" />
          Центр
        </button>
      </div>

      {/* Pan North */}
      <div className="flex flex-col items-center gap-1.5">
        <button
          type="button"
          onClick={() => onPanCenter(0, -1)}
          aria-label="Сдвинуть карту на север"
          className="w-24 h-6 rounded-md bg-slate-800/90 hover:bg-slate-700 text-slate-300 flex items-center justify-center transition-colors cursor-pointer"
        >
          <ChevronUp className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-1.5 w-full justify-center">
          <button
            type="button"
            onClick={() => onPanCenter(-1, 0)}
            aria-label="Сдвинуть карту на запад"
            className="w-6 h-24 rounded-md bg-slate-800/90 hover:bg-slate-700 text-slate-300 flex items-center justify-center transition-colors cursor-pointer shrink-0"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>

          <div className="relative w-full max-w-[360px] aspect-square rounded-lg overflow-hidden border border-slate-700/80 bg-[#0B1324]">
            <canvas
              ref={canvasRef}
              width={CANVAS_PX}
              height={CANVAS_PX}
              onMouseMove={(e) => handleCanvasPointer(e, false)}
              onMouseLeave={() => setHoveredCell(null)}
              onClick={(e) => handleCanvasPointer(e, true)}
              className="w-full h-full block cursor-pointer"
            />
            {loadingCount > 0 && (
              <div className="pointer-events-none absolute bottom-2 right-2 flex items-center gap-1.5 px-2 py-1 rounded-md bg-slate-950/90 border border-slate-700 text-[11px] text-sky-300">
                <Loader2 className="w-3 h-3 animate-spin" />
                Загрузка ({loadingCount})
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => onPanCenter(1, 0)}
            aria-label="Сдвинуть карту на восток"
            className="w-6 h-24 rounded-md bg-slate-800/90 hover:bg-slate-700 text-slate-300 flex items-center justify-center transition-colors cursor-pointer shrink-0"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => onPanCenter(0, 1)}
          aria-label="Сдвинуть карту на юг"
          className="w-24 h-6 rounded-md bg-slate-800/90 hover:bg-slate-700 text-slate-300 flex items-center justify-center transition-colors cursor-pointer"
        >
          <ChevronDown className="w-4 h-4" />
        </button>
      </div>

      {/* Selected sector stats & cartographic legend */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-800/80 text-xs text-slate-400">
        <div className="font-mono tabular-nums text-slate-200">
          Тайл {selectedTile.z}/{selectedTile.x}/{selectedTile.y}
          {selectedStats && (
            <span className="text-slate-400">
              {' · '}
              {selectedStats.buildingCount} зд. · {selectedStats.poiCount} POI ·{' '}
              {selectedStats.roadCount} дорог
            </span>
          )}
        </div>
        <div className="font-mono tabular-nums text-[11px] text-slate-500">
          {centerLat.toFixed(4)}, {centerLon.toFixed(4)}
        </div>
      </div>
    </div>
  );
};
