import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Compass,
  FolderOpen,
  Layers,
  LogIn,
  MapPin,
  Play,
  RefreshCw,
  Search,
  Settings,
  Users,
} from 'lucide-react';
import {
  CITY_PRESETS,
  presetToCityConfig,
  searchWorldCities,
  type CitySearchResult,
} from '../../data/cities';
import {
  DIFFICULTY_ORDER,
  DIFFICULTY_PRESETS,
  latLonToTile,
  tileToGeoBounds,
  type CityConfig,
  type DifficultyId,
  type TileId,
} from '../../core';
import type { RoomSummary } from '../../net/protocol';
import { TilePickerMap } from './TilePickerMap';
import {
  ColorPickerField,
  loadStoredPlayerColor,
  saveStoredPlayerColor,
} from './ColorPickerField';

interface TitleScreenProps {
  hasSavedGame: boolean;
  initialRoomCode?: string;
  onStartCity: (city: CityConfig) => void;
  onCreateRoom: (city: CityConfig, playerName: string, playerColor: string) => void;
  onJoinRoom: (roomCode: string, playerName: string, playerColor: string) => void;
  onContinueSave: () => void;
  onImportSave: (file: File) => void;
  onOpenSettings: () => void;
  onOpenArchitecture: () => void;
}

interface CustomSelection {
  name: string;
  displayName: string;
  lat: number;
  lon: number;
  defaultTile: TileId;
}

export const TitleScreen: React.FC<TitleScreenProps> = ({
  hasSavedGame,
  initialRoomCode = '',
  onStartCity,
  onCreateRoom,
  onJoinRoom,
  onContinueSave,
  onImportSave,
  onOpenSettings,
  onOpenArchitecture,
}) => {
  const [playMode, setPlayMode] = useState<'solo' | 'multiplayer'>(() =>
    initialRoomCode ? 'multiplayer' : 'solo'
  );
  const [playerName, setPlayerName] = useState('Городской Транзит');
  const [playerColor, setPlayerColor] = useState<string>(() => loadStoredPlayerColor('#38bdf8'));
  const [roomCodeInput, setRoomCodeInput] = useState(initialRoomCode);
  const [activeRooms, setActiveRooms] = useState<RoomSummary[]>([]);
  const [loadingRooms, setLoadingRooms] = useState(false);

  const handlePlayerColorChange = (hex: string) => {
    setPlayerColor(hex);
    saveStoredPlayerColor(hex);
  };

  const [selectedId, setSelectedId] = useState(CITY_PRESETS[0].id);
  const [customCity, setCustomCity] = useState<CustomSelection | null>(null);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<CitySearchResult[]>([]);
  const [ignoreOneWay, setIgnoreOneWay] = useState(false);
  const [hideCompetitorAnalytics, setHideCompetitorAnalytics] = useState(false);
  const [difficulty, setDifficulty] = useState<DifficultyId>('normal');

  const fetchActiveRooms = useCallback(async () => {
    setLoadingRooms(true);
    try {
      const res = await fetch('/api/rooms');
      if (!res.ok) return;
      const json = (await res.json()) as { rooms?: RoomSummary[] };
      if (Array.isArray(json.rooms)) {
        setActiveRooms(json.rooms);
      }
    } catch {
      // Ignore transient room list errors
    } finally {
      setLoadingRooms(false);
    }
  }, []);

  useEffect(() => {
    if (playMode !== 'multiplayer') return;
    void fetchActiveRooms();
  }, [fetchActiveRooms, playMode]);

  const selectedPreset =
    CITY_PRESETS.find((c) => c.id === selectedId) ?? CITY_PRESETS[0];

  const defaultTile = useMemo<TileId>(() => {
    if (customCity) return customCity.defaultTile;
    return latLonToTile(selectedPreset.lat, selectedPreset.lon, selectedPreset.zoom);
  }, [customCity, selectedPreset]);

  const [viewCenterTile, setViewCenterTile] = useState<TileId>(() =>
    latLonToTile(CITY_PRESETS[0].lat, CITY_PRESETS[0].lon, CITY_PRESETS[0].zoom)
  );
  const [chosenTile, setChosenTile] = useState<TileId>(() =>
    latLonToTile(CITY_PRESETS[0].lat, CITY_PRESETS[0].lon, CITY_PRESETS[0].zoom)
  );

  const selectPreset = (presetId: string) => {
    const preset = CITY_PRESETS.find((c) => c.id === presetId) ?? CITY_PRESETS[0];
    const tile = latLonToTile(preset.lat, preset.lon, preset.zoom);
    setSelectedId(preset.id);
    setCustomCity(null);
    setViewCenterTile(tile);
    setChosenTile(tile);
  };

  const selectSearchCity = (r: CitySearchResult) => {
    const tile = latLonToTile(r.lat, r.lon, 14);
    setCustomCity({
      name: r.name,
      displayName: r.displayName,
      lat: r.lat,
      lon: r.lon,
      defaultTile: tile,
    });
    setViewCenterTile(tile);
    setChosenTile(tile);
  };

  const handlePanCenter = (dx: number, dy: number) => {
    setViewCenterTile((prev) => ({
      z: prev.z,
      x: prev.x + dx,
      y: prev.y + dy,
    }));
  };

  const handleResetCenter = () => {
    setViewCenterTile(defaultTile);
    setChosenTile(defaultTile);
  };

  const buildSelectedCityConfig = (): CityConfig => {
    const geo = tileToGeoBounds(chosenTile);
    const tileCenterLat = (geo.north + geo.south) * 0.5;
    const tileCenterLon = (geo.east + geo.west) * 0.5;
    const isCustomTileOffset =
      chosenTile.x !== defaultTile.x || chosenTile.y !== defaultTile.y;

    const cleanName = playerName.trim() || 'Городской Транзит';
    if (customCity) {
      return {
        id: `custom_${chosenTile.x}_${chosenTile.y}`,
        name: customCity.name,
        district: `${tileCenterLat.toFixed(3)}, ${tileCenterLon.toFixed(3)}`,
        country: 'OSM',
        originLat: tileCenterLat,
        originLon: tileCenterLon,
        centerTile: chosenTile,
        seed: Math.abs(Math.round(tileCenterLat * 10000 + tileCenterLon * 10000)),
        ignoreOneWay: ignoreOneWay || undefined,
        hideCompetitorAnalytics:
          playMode === 'multiplayer' && hideCompetitorAnalytics ? true : undefined,
        difficulty,
        playerName: cleanName,
        playerColor,
      };
    }

    const base = presetToCityConfig(selectedPreset);
    return {
      ...base,
      district: isCustomTileOffset
        ? `${base.district} · Сектор ${chosenTile.x}/${chosenTile.y}`
        : base.district,
      originLat: isCustomTileOffset ? tileCenterLat : base.originLat,
      originLon: isCustomTileOffset ? tileCenterLon : base.originLon,
      centerTile: chosenTile,
      ignoreOneWay: ignoreOneWay || undefined,
      hideCompetitorAnalytics:
        playMode === 'multiplayer' && hideCompetitorAnalytics ? true : undefined,
      difficulty,
      playerName: cleanName,
      playerColor,
    };
  };

  const handleLaunch = () => {
    const city = buildSelectedCityConfig();
    if (playMode === 'multiplayer') {
      onCreateRoom(city, playerName.trim() || 'Городской Транзит', playerColor);
    } else {
      onStartCity(city);
    }
  };

  const handleJoinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (roomCodeInput.trim().length < 4) return;
    onJoinRoom(roomCodeInput.trim(), playerName.trim() || 'Перевозчик', playerColor);
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (query.trim().length < 2) return;
    setSearching(true);
    try {
      const res = await searchWorldCities(query);
      setSearchResults(res);
    } finally {
      setSearching(false);
    }
  };

  const activeCityName = customCity ? customCity.name : selectedPreset.name;

  return (
    <div className="fixed inset-0 z-30 flex flex-col justify-between bg-[#0B1221] text-slate-100 overflow-y-auto">
      {/* Top minimal architectural bar */}
      <header className="flex flex-col sm:flex-row sm:items-center justify-between px-4 sm:px-8 py-3.5 sm:py-5 border-b border-slate-800/80 shrink-0 gap-3">
        <div className="flex items-start sm:items-center gap-3 min-w-0">
          <Compass className="w-6 h-6 text-sky-400 shrink-0 mt-0.5 sm:mt-0" />
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg font-semibold tracking-tight text-slate-50 leading-tight">
              City Transit Manager
            </h1>
            <p className="text-[11px] sm:text-xs text-slate-400 leading-snug mt-0.5">
              Реальные векторные карты OpenStreetMap · 3D-симуляция маршрутной сети
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          {hasSavedGame && (
            <button
              onClick={onContinueSave}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs sm:text-sm font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Play className="w-4 h-4" />
              Продолжить
            </button>
          )}
          <label className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs sm:text-sm cursor-pointer transition-colors whitespace-nowrap shrink-0">
            <FolderOpen className="w-4 h-4 text-slate-400" />
            Импорт JSON
            <input
              type="file"
              accept="application/json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onImportSave(f);
              }}
            />
          </label>
          <button
            onClick={onOpenSettings}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 hover:border-slate-500 text-slate-200 text-xs sm:text-sm transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Settings className="w-4 h-4 text-sky-400" />
            Настройки
          </button>
          <button
            onClick={onOpenArchitecture}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 hover:border-slate-500 text-slate-200 text-xs sm:text-sm transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Layers className="w-4 h-4 text-sky-400" />
            Архитектура
          </button>
        </div>
      </header>

      {/* Main 2-column city + starting tile selector */}
      <main className="max-w-6xl w-full mx-auto px-4 sm:px-8 py-4 sm:py-6 flex-1 flex flex-col justify-start lg:justify-center gap-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight text-white">
              {playMode === 'multiplayer'
                ? 'Онлайн-мультиплеер в одном городе'
                : 'Выберите город и стартовый сектор'}
            </h2>
            <p className="text-sm text-slate-400 max-w-2xl">
              {playMode === 'multiplayer'
                ? 'Создайте комнату и отправьте ссылку другу — вы будете строить маршруты в одном городе, конкурировать за пассажиров и объединять пересадки.'
                : 'Укажите город из списка или найдите любой на карте мира, выберите стартовый тайл 3×3 с нужной плотностью застройки и запустите маршрутную сеть.'}
            </p>
          </div>

          {/* Segmented Solo / Multiplayer Switch */}
          <div className="inline-flex p-1 rounded-xl bg-slate-900 border border-slate-800 shrink-0">
            <button
              type="button"
              onClick={() => setPlayMode('solo')}
              className={`px-3.5 py-1.5 rounded-lg text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                playMode === 'solo'
                  ? 'bg-sky-500 text-slate-950 font-semibold'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              Одиночная игра
            </button>
            <button
              type="button"
              onClick={() => setPlayMode('multiplayer')}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                playMode === 'multiplayer'
                  ? 'bg-emerald-500 text-slate-950 font-semibold'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Users className="w-4 h-4" />
              Мультиплеер
            </button>
          </div>
        </div>

        {/* Multiplayer Join / Identity Strip */}
        {playMode === 'multiplayer' && (
          <div className="p-4 rounded-xl bg-slate-900/90 border border-emerald-500/35 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
              <div className="md:col-span-5">
                <label className="block text-xs text-slate-400 mb-1">
                  Название и цвет вашей компании
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    maxLength={24}
                    value={playerName}
                    onChange={(e) => setPlayerName(e.target.value)}
                    placeholder="Например: Экспресс Прага"
                    className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-400"
                  />
                  <ColorPickerField
                    value={playerColor}
                    onChange={handlePlayerColorChange}
                    size="md"
                    showHexText
                    title="Цвет компании"
                  />
                </div>
              </div>

              <form onSubmit={handleJoinSubmit} className="md:col-span-7 flex items-end gap-2">
                <div className="flex-1">
                  <label className="block text-xs text-slate-400 mb-1">
                    Войти в существующую комнату по коду
                  </label>
                  <input
                    type="text"
                    maxLength={10}
                    value={roomCodeInput}
                    onChange={(e) =>
                      setRoomCodeInput(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))
                    }
                    placeholder="Код комнаты (например: K7M4PX)"
                    className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-sm font-mono uppercase tracking-wider text-white placeholder:text-slate-500 placeholder:font-sans placeholder:normal-case placeholder:tracking-normal focus:outline-none focus:border-emerald-400"
                  />
                </div>
                <button
                  type="submit"
                  disabled={roomCodeInput.trim().length < 4}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:bg-slate-800 disabled:text-slate-500 text-slate-950 text-sm font-semibold transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap shrink-0"
                >
                  <LogIn className="w-4 h-4" />
                  Войти
                </button>
                <button
                  type="button"
                  onClick={() => void fetchActiveRooms()}
                  title="Обновить список открытых комнат"
                  className="p-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer shrink-0"
                >
                  <RefreshCw className={`w-4 h-4 ${loadingRooms ? 'animate-spin' : ''}`} />
                </button>
              </form>
            </div>

            {activeRooms.length > 0 && (
              <div className="pt-2 border-t border-slate-800/80">
                <div className="text-xs text-slate-400 mb-2">
                  Открытые комнаты на сервере ({activeRooms.length})
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {activeRooms.map((room) => (
                    <button
                      key={room.roomCode}
                      type="button"
                      onClick={() =>
                        onJoinRoom(room.roomCode, playerName.trim() || 'Перевозчик', playerColor)
                      }
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-950/80 hover:bg-slate-800 border border-slate-800 hover:border-emerald-400/60 text-left transition-colors cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-white truncate">
                          {room.cityName}{' '}
                          <span className="font-mono text-xs text-emerald-400">
                            {room.roomCode}
                          </span>
                        </div>
                        <div className="text-xs text-slate-400 font-mono tabular-nums">
                          {room.onlineCount}/{room.maxPlayers} онлайн · День {room.day}
                        </div>
                      </div>
                      <span className="text-xs text-emerald-300 font-medium shrink-0">
                        Войти
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left column: Presets + Global OSM Search */}
          <div className="lg:col-span-7 flex flex-col gap-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {CITY_PRESETS.map((city) => {
                const active = !customCity && city.id === selectedPreset.id;
                return (
                  <button
                    key={city.id}
                    onClick={() => selectPreset(city.id)}
                    className={`text-left p-3.5 rounded-xl border transition-all cursor-pointer ${
                      active
                        ? 'bg-slate-900 border-sky-400 ring-1 ring-sky-400/40'
                        : 'bg-slate-900/60 border-slate-800 hover:border-slate-600'
                    }`}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-base font-semibold text-slate-50">
                        {city.name}
                      </span>
                      <span className="text-xs text-slate-400">{city.difficulty}</span>
                    </div>
                    <div className="text-xs text-sky-400/90 mt-0.5">
                      {city.district} · {city.country}
                    </div>
                    <p className="text-xs text-slate-400 mt-2 leading-relaxed">
                      {city.tagline}
                    </p>
                  </button>
                );
              })}
            </div>

            {/* Global OSM Search */}
            <form onSubmit={handleSearch} className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Любой город мира (например: Мюнхен, Вена, Казань, Осака)..."
                  className="w-full pl-9 pr-3 py-2.5 rounded-lg bg-slate-900 border border-slate-700 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-sky-400"
                />
              </div>
              <button
                type="submit"
                disabled={searching}
                className="px-4 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm font-medium transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {searching ? '...' : 'Найти'}
              </button>
            </form>

            {searchResults.length > 0 && (
              <div className="border border-slate-800 rounded-xl bg-slate-900/90 divide-y divide-slate-800/80 max-h-48 overflow-y-auto">
                {searchResults.map((r, i) => {
                  const active =
                    customCity &&
                    Math.abs(customCity.lat - r.lat) < 1e-4 &&
                    Math.abs(customCity.lon - r.lon) < 1e-4;
                  return (
                    <button
                      key={`${r.lat}_${r.lon}_${i}`}
                      onClick={() => selectSearchCity(r)}
                      className={`w-full flex items-center justify-between px-4 py-2.5 text-left transition-colors cursor-pointer ${
                        active ? 'bg-sky-500/15 text-sky-200' : 'hover:bg-slate-800/70'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <MapPin className="w-4 h-4 text-sky-400 shrink-0" />
                        <span className="text-sm text-slate-100 truncate">
                          {r.displayName}
                        </span>
                      </div>
                      <span className="text-xs text-sky-400 shrink-0 ml-3 whitespace-nowrap">
                        {active ? 'Выбрано' : 'Показать тайлы'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right column: Interactive 3x3 Starting Tile Selector + Launch CTA */}
          <div className="lg:col-span-5 flex flex-col gap-3">
            <TilePickerMap
              centerTile={viewCenterTile}
              selectedTile={chosenTile}
              cityLabel={activeCityName}
              onSelectTile={setChosenTile}
              onPanCenter={handlePanCenter}
              onResetCenter={handleResetCenter}
            />

            {/* Difficulty selector (solo & multiplayer room creation) */}
            <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800 space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-slate-300">Сложность экономики</span>
                <span
                  className="font-semibold"
                  style={{ color: DIFFICULTY_PRESETS[difficulty].badgeColor }}
                >
                  {DIFFICULTY_PRESETS[difficulty].name}
                </span>
              </div>
              <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5">
                {DIFFICULTY_ORDER.map((id) => {
                  const preset = DIFFICULTY_PRESETS[id];
                  const active = difficulty === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setDifficulty(id)}
                      className={`px-2 py-1.5 rounded-lg text-[11px] font-medium transition-colors cursor-pointer truncate border ${
                        active
                          ? 'bg-slate-800 text-white font-semibold'
                          : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                      }`}
                      style={active ? { borderColor: preset.badgeColor } : undefined}
                    >
                      {preset.shortName}
                    </button>
                  );
                })}
              </div>
              <p className="text-[11px] text-slate-400 leading-snug">
                {DIFFICULTY_PRESETS[difficulty].description}
              </p>
            </div>

            {playMode === 'solo' && (
              <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-slate-900/90 border border-slate-800">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-slate-200">Цвет компании и стартовой линии</div>
                  <div className="text-[11px] text-slate-400 truncate">
                    Любой оттенок RGB/HEX · можно менять прямо в игре
                  </div>
                </div>
                <ColorPickerField
                  value={playerColor}
                  onChange={handlePlayerColorChange}
                  size="sm"
                  showHexText
                  placement="top"
                  title="Цвет компании"
                />
              </div>
            )}

            <label className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-slate-900/90 border border-slate-800 hover:border-slate-700 text-xs text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={ignoreOneWay}
                onChange={(e) => setIgnoreOneWay(e.target.checked)}
                className="w-4 h-4 rounded accent-sky-500 cursor-pointer"
              />
              <span>Упрощённые дороги — без односторонних улиц</span>
            </label>

            {playMode === 'multiplayer' && (
              <label className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-slate-900/90 border border-slate-800 hover:border-slate-700 text-xs text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={hideCompetitorAnalytics}
                  onChange={(e) => setHideCompetitorAnalytics(e.target.checked)}
                  className="w-4 h-4 rounded accent-amber-400 cursor-pointer"
                />
                <span>Скрывать аналитику соперников (соревновательный режим)</span>
              </label>
            )}

            <button
              onClick={handleLaunch}
              className={`w-full flex items-center justify-center gap-2.5 px-6 py-3.5 rounded-xl font-semibold text-sm transition-colors cursor-pointer ${
                playMode === 'multiplayer'
                  ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                  : 'bg-sky-500 hover:bg-sky-400 text-slate-950'
              }`}
            >
              {playMode === 'multiplayer' ? (
                <Users className="w-4 h-4" />
              ) : (
                <Play className="w-4 h-4 fill-current" />
              )}
              {playMode === 'multiplayer'
                ? `Создать комнату в ${activeCityName} (${chosenTile.x}/${chosenTile.y})`
                : `Начать в ${activeCityName} (сектор ${chosenTile.x}/${chosenTile.y})`}
            </button>
          </div>
        </div>
      </main>

      <footer className="px-4 sm:px-8 py-3 sm:py-4 border-t border-slate-800/70 flex flex-wrap items-center justify-between text-[11px] sm:text-xs text-slate-500 gap-2 shrink-0">
        <span>Управление камерой: 1 палец / ЛКМ — панорама · 2 пальца / ПКМ — поворот и зум · Пробел — пауза</span>
        <span>OpenFreeMap Vector Tiles (OSM) · Pure TS Core · WebSocket Multiplayer</span>
      </footer>
    </div>
  );
};
