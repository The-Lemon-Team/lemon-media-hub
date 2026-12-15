import React, { useState } from 'react';
import { Wifi, Globe, KeyRound, QrCode, Loader2, AlertCircle, CheckCircle2 } from 'lucide-react';
import { ConnectionState, EndpointProfile } from '../types';
import { discoverConnection, loadEndpoints, saveEndpoints } from '../lib/connection';
import { exchangePairPayload, loginWithPassword } from '../lib/api';

interface AuthConnectScreenProps {
  connection: ConnectionState;
  onConnectionChange: (state: ConnectionState) => void;
  onAuthenticated: () => void;
}

export const AuthConnectScreen: React.FC<AuthConnectScreenProps> = ({
  connection,
  onConnectionChange,
  onAuthenticated,
}) => {
  const [tab, setTab] = useState<'login' | 'pair'>('login');
  const existing = loadEndpoints();
  const [lanUrl, setLanUrl] = useState(
    existing.find((e) => e.lan)?.url || window.location.origin || 'http://192.168.1.100:3005',
  );
  const [tailscaleUrl, setTailscaleUrl] = useState(
    existing.find((e) => !e.lan)?.url || 'http://100.72.50.18:3005',
  );

  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [pairInput, setPairInput] = useState('');
  const [deviceName, setDeviceName] = useState('Мой смартфон');

  const [testing, setTesting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const buildEndpoints = (): EndpointProfile[] => {
    const list: EndpointProfile[] = [];
    if (lanUrl.trim()) list.push({ name: 'LAN', url: lanUrl.trim(), lan: true });
    if (tailscaleUrl.trim()) list.push({ name: 'Tailscale', url: tailscaleUrl.trim(), lan: false });
    return list;
  };

  const handleTest = async () => {
    setTesting(true);
    setError(null);
    const eps = buildEndpoints();
    saveEndpoints(eps);
    const state = await discoverConnection(eps);
    onConnectionChange(state);
    setTesting(false);
    if (state.mode === 'offline') {
      setError('Сервер недоступен ни по LAN, ни по Tailscale. Проверьте адреса и VPN.');
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const eps = buildEndpoints();
      saveEndpoints(eps);
      const state = await discoverConnection(eps);
      onConnectionChange(state);
      if (!state.activeUrl) {
        throw new Error('Сервер недоступен. Проверьте LAN или включите Tailscale.');
      }
      await loginWithPassword(username.trim(), password, state.activeUrl);
      onAuthenticated();
    } catch (err: any) {
      setError(err.message || 'Ошибка входа');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePair = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pairInput.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const eps = buildEndpoints();
      if (eps.length > 0) saveEndpoints(eps);
      await exchangePairPayload(pairInput, deviceName.trim() || 'Lemon Mobile', connection.activeUrl || eps[0]?.url);
      const refreshed = await discoverConnection();
      onConnectionChange(refreshed);
      onAuthenticated();
    } catch (err: any) {
      setError(err.message || 'Неверный или истёкший код сопряжения');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col justify-center px-5 py-8">
      <div className="w-full max-w-md mx-auto space-y-6">
        {/* Brand */}
        <div className="text-center space-y-2">
          <div className="w-16 h-16 mx-auto rounded-2xl bg-gradient-to-tr from-amber-500 to-yellow-300 flex items-center justify-center text-3xl shadow-xl shadow-amber-500/20">
            🍋
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-white">Lemon Hub</h1>
          <p className="text-xs text-slate-400">
            Личное файловое и медиа-хранилище • LAN & Tailscale
          </p>
        </div>

        {/* Live Connection Pill */}
        <div className="p-3 rounded-2xl bg-slate-900/90 border border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {connection.mode === 'offline' ? (
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            )}
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-200 truncate">
                {connection.mode === 'lan'
                  ? `LAN подключён (${connection.latencyMs ?? 0} мс)`
                  : connection.mode === 'tailscale'
                    ? `Tailscale подключён (${connection.latencyMs ?? 0} мс)`
                    : connection.mode === 'custom'
                      ? `Сервер подключён (${connection.latencyMs ?? 0} мс)`
                      : 'Нет связи с сервером'}
              </div>
              <div className="text-[11px] font-mono text-slate-400 truncate">
                {connection.activeUrl || 'Настройте LAN или Tailscale адрес'}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={handleTest}
            disabled={testing}
            className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-amber-300 font-medium shrink-0"
          >
            {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Проверить'}
          </button>
        </div>

        {/* Mode Switch */}
        <div className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-slate-900 border border-slate-800">
          <button
            type="button"
            onClick={() => setTab('login')}
            className={`py-2.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
              tab === 'login' ? 'bg-amber-500 text-slate-950' : 'text-slate-400'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>Логин / Пароль</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('pair')}
            className={`py-2.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
              tab === 'pair' ? 'bg-amber-500 text-slate-950' : 'text-slate-400'
            }`}
          >
            <QrCode className="w-3.5 h-3.5" />
            <span>Код сопряжения</span>
          </button>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {tab === 'login' ? (
          <form onSubmit={handleLogin} className="space-y-3.5 bg-slate-900/70 p-5 rounded-2xl border border-slate-800">
            <div className="space-y-2.5">
              <div>
                <label className="text-[11px] text-slate-400 flex items-center gap-1 mb-1">
                  <Wifi className="w-3 h-3 text-emerald-400" />
                  <span>LAN адрес (домашний Wi-Fi)</span>
                </label>
                <input
                  type="url"
                  value={lanUrl}
                  onChange={(e) => setLanUrl(e.target.value)}
                  placeholder="http://192.168.1.100:3005"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-slate-200 focus:outline-none focus:border-amber-500"
                />
              </div>
              <div>
                <label className="text-[11px] text-slate-400 flex items-center gap-1 mb-1">
                  <Globe className="w-3 h-3 text-sky-400" />
                  <span>Tailscale адрес (вне дома)</span>
                </label>
                <input
                  type="url"
                  value={tailscaleUrl}
                  onChange={(e) => setTailscaleUrl(e.target.value)}
                  placeholder="http://100.72.50.18:3005"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-slate-200 focus:outline-none focus:border-amber-500"
                />
              </div>
            </div>

            <div className="pt-2 border-t border-slate-800 space-y-2.5">
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Логин (admin)"
                autoComplete="username"
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm text-slate-100 focus:outline-none focus:border-amber-500"
              />
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Пароль"
                autoComplete="current-password"
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm text-slate-100 focus:outline-none focus:border-amber-500"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-3 rounded-xl bg-amber-500 hover:bg-amber-400 active:scale-[0.99] text-slate-950 font-semibold text-sm flex items-center justify-center gap-2 transition-all disabled:opacity-50"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
              <span>{submitting ? 'Подключение...' : 'Войти в хранилище'}</span>
            </button>
          </form>
        ) : (
          <form onSubmit={handlePair} className="space-y-3.5 bg-slate-900/70 p-5 rounded-2xl border border-slate-800">
            <p className="text-xs text-slate-400 leading-relaxed">
              Откройте Admin Studio → <b>Мобильный доступ</b> → создайте код и вставьте 8-значный код или скопированный JSON-пакет подключения.
            </p>
            <input
              type="text"
              value={deviceName}
              onChange={(e) => setDeviceName(e.target.value)}
              placeholder="Название устройства (например, Pixel 9)"
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm text-slate-100 focus:outline-none focus:border-amber-500"
            />
            <textarea
              rows={3}
              value={pairInput}
              onChange={(e) => setPairInput(e.target.value)}
              placeholder="Вставьте код (например, A1B2C3D4) или JSON-пакет..."
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-slate-200 focus:outline-none focus:border-amber-500"
            />
            <button
              type="submit"
              disabled={submitting || !pairInput.trim()}
              className="w-full py-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
              <span>Привязать устройство (90 дней)</span>
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
