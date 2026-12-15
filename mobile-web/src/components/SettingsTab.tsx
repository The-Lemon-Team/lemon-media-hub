import React, { useEffect, useState } from 'react';
import {
  Wifi,
  Globe,
  WifiOff,
  RefreshCw,
  HardDrive,
  Plus,
  Trash2,
  LogOut,
  CheckCircle2,
  XCircle,
} from 'lucide-react';
import { ConnectionState, EndpointProfile, StorageStats } from '../types';
import { discoverConnection, loadEndpoints, saveEndpoints } from '../lib/connection';
import { fetchStorageStats } from '../lib/api';
import { formatBytes } from '../lib/format';

interface SettingsTabProps {
  connection: ConnectionState;
  userLabel: string;
  onConnectionChange: (state: ConnectionState) => void;
  onLogout: () => void;
}

export const SettingsTab: React.FC<SettingsTabProps> = ({
  connection,
  userLabel,
  onConnectionChange,
  onLogout,
}) => {
  const [endpoints, setEndpoints] = useState<EndpointProfile[]>(() => loadEndpoints());
  const [newName, setNewName] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [newLan, setNewLan] = useState(false);
  const [probing, setProbing] = useState(false);
  const [stats, setStats] = useState<StorageStats | null>(null);

  useEffect(() => {
    if (connection.mode !== 'offline') {
      fetchStorageStats().then(setStats).catch(() => {});
    }
  }, [connection.mode, connection.activeUrl]);

  const handleReprobe = async (list?: EndpointProfile[]) => {
    setProbing(true);
    const target = list || endpoints;
    saveEndpoints(target);
    const state = await discoverConnection(target);
    onConnectionChange(state);
    setProbing(false);
  };

  const handleAddEndpoint = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUrl.trim()) return;
    const updated = [
      ...endpoints,
      { name: newName.trim() || (newLan ? 'LAN' : 'Tailscale'), url: newUrl.trim(), lan: newLan },
    ];
    setEndpoints(updated);
    setNewName('');
    setNewUrl('');
    await handleReprobe(updated);
  };

  const handleRemoveEndpoint = async (idx: number) => {
    const updated = endpoints.filter((_, i) => i !== idx);
    setEndpoints(updated);
    await handleReprobe(updated);
  };

  const diskUsedPct =
    stats?.disk.totalBytes && stats.disk.availableBytes !== null
      ? Math.min(
          100,
          Math.round(((stats.disk.totalBytes - stats.disk.availableBytes) / stats.disk.totalBytes) * 100),
        )
      : null;

  return (
    <div className="p-4 space-y-4 pb-24">
      {/* Connection Status Card */}
      <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            {connection.mode === 'lan' ? (
              <div className="w-10 h-10 rounded-xl bg-emerald-500/15 text-emerald-400 flex items-center justify-center">
                <Wifi className="w-5 h-5" />
              </div>
            ) : connection.mode === 'tailscale' || connection.mode === 'custom' ? (
              <div className="w-10 h-10 rounded-xl bg-sky-500/15 text-sky-400 flex items-center justify-center">
                <Globe className="w-5 h-5" />
              </div>
            ) : (
              <div className="w-10 h-10 rounded-xl bg-rose-500/15 text-rose-400 flex items-center justify-center">
                <WifiOff className="w-5 h-5" />
              </div>
            )}
            <div>
              <div className="text-sm font-bold text-white">
                {connection.mode === 'lan'
                  ? 'Локальная сеть (LAN)'
                  : connection.mode === 'tailscale'
                    ? 'Удалённо (Tailscale)'
                    : connection.mode === 'custom'
                      ? 'Внешний сервер'
                      : 'Офлайн-режим'}
              </div>
              <div className="text-[11px] font-mono text-slate-400">
                {connection.activeUrl || 'Нет доступного маршрута'}
                {connection.latencyMs !== null ? ` • ${connection.latencyMs} мс` : ''}
              </div>
            </div>
          </div>

          <button
            onClick={() => handleReprobe()}
            disabled={probing}
            className="p-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-300"
            title="Переподключиться"
          >
            <RefreshCw className={`w-4 h-4 ${probing ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {/* Probe results */}
        {connection.probes.length > 0 && (
          <div className="space-y-1.5 pt-2 border-t border-slate-800/80">
            {connection.probes.map((p) => (
              <div key={p.url} className="flex items-center justify-between text-[11px]">
                <span className="flex items-center gap-1.5 text-slate-300 truncate">
                  {p.ok ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : (
                    <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                  )}
                  <span className="font-medium">{p.name}</span>
                  <span className="font-mono text-slate-500 truncate">{p.url}</span>
                </span>
                <span className="font-mono text-slate-400 shrink-0 ml-2">
                  {p.ok ? `${p.latencyMs ?? 0} мс` : p.error || 'off'}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Storage Usage Card */}
      {stats && (
        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-bold text-white">
              <HardDrive className="w-4 h-4 text-amber-400" />
              <span>Хранилище Production</span>
            </div>
            <span className="text-xs font-mono text-amber-300">
              {stats.totalAssets} файлов • {formatBytes(stats.totalUsedBytes)}
            </span>
          </div>

          {diskUsedPct !== null && stats.disk.totalBytes && stats.disk.availableBytes !== null && (
            <div className="space-y-1.5">
              <div className="h-2.5 rounded-full bg-slate-950 overflow-hidden border border-slate-800">
                <div
                  className="h-full bg-gradient-to-r from-amber-500 to-yellow-300 rounded-full"
                  style={{ width: `${diskUsedPct}%` }}
                />
              </div>
              <div className="flex justify-between text-[11px] font-mono text-slate-400">
                <span>Свободно: {formatBytes(stats.disk.availableBytes)}</span>
                <span>Диск: {formatBytes(stats.disk.totalBytes)} ({diskUsedPct}%)</span>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2 pt-1">
            {stats.byKind.map((k) => (
              <div key={k.kind} className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800/70">
                <div className="text-[10px] font-mono text-slate-400">{k.kind}</div>
                <div className="text-xs font-semibold text-slate-100 mt-0.5">
                  {k.count} шт • {formatBytes(k.bytes)}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Endpoints Editor */}
      <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3">
        <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          Маршруты сервера (приоритет сверху вниз)
        </div>
        <div className="space-y-2">
          {endpoints.map((ep, idx) => (
            <div
              key={`${ep.url}-${idx}`}
              className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-950 border border-slate-800"
            >
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                  <span>{ep.name}</span>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 font-mono">
                    {ep.lan ? 'LAN' : 'VPN/Ext'}
                  </span>
                </div>
                <div className="text-[11px] font-mono text-slate-400 truncate">{ep.url}</div>
              </div>
              {endpoints.length > 1 && (
                <button
                  onClick={() => handleRemoveEndpoint(idx)}
                  className="p-1.5 rounded-lg text-rose-400 hover:bg-rose-500/15"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          ))}
        </div>

        <form onSubmit={handleAddEndpoint} className="space-y-2 pt-2 border-t border-slate-800">
          <div className="grid grid-cols-2 gap-2">
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Название (Tailscale)"
              className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-200"
            />
            <label className="flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={newLan}
                onChange={(e) => setNewLan(e.target.checked)}
              />
              <span>Только Wi-Fi LAN</span>
            </label>
          </div>
          <div className="flex gap-2">
            <input
              type="url"
              value={newUrl}
              onChange={(e) => setNewUrl(e.target.value)}
              placeholder="https://hub.tailnet.ts.net"
              className="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-slate-200"
            />
            <button
              type="submit"
              className="px-3.5 py-2 rounded-xl bg-amber-500 text-slate-950 text-xs font-semibold flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Добавить</span>
            </button>
          </div>
        </form>
      </div>

      {/* Session Footer */}
      <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 flex items-center justify-between">
        <div>
          <div className="text-xs font-semibold text-white">{userLabel}</div>
          <div className="text-[11px] text-slate-400">
            {connection.isTauri ? 'Tauri Android App' : 'Mobile Web PWA'}
          </div>
        </div>
        <button
          onClick={onLogout}
          className="px-3.5 py-2 rounded-xl bg-rose-500/15 text-rose-300 border border-rose-500/30 text-xs font-semibold flex items-center gap-1.5"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>Выйти</span>
        </button>
      </div>
    </div>
  );
};
