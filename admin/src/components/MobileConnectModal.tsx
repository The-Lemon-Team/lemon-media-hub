import React, { useEffect, useState } from 'react';
import { Smartphone, X, Copy, Check, Trash2, RefreshCw, ExternalLink, Wifi, Shield } from 'lucide-react';
import { HubHealthStatus, PairCodeResponse, PairedDevice } from '../types';
import { createPairCode, fetchPairedDevices, revokePairedDevice } from '../api';

interface MobileConnectModalProps {
  health: HubHealthStatus | null;
  onClose: () => void;
}

export const MobileConnectModal: React.FC<MobileConnectModalProps> = ({ health, onClose }) => {
  const [lanUrl, setLanUrl] = useState(health?.endpoints?.lan || window.location.origin);
  const [tailscaleUrl, setTailscaleUrl] = useState(health?.endpoints?.tailscale || 'http://100.72.50.18:3005');
  const [pairCode, setPairCode] = useState<PairCodeResponse | null>(null);
  const [devices, setDevices] = useState<PairedDevice[]>([]);
  const [loading, setLoading] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedPayload, setCopiedPayload] = useState(false);

  const loadDevices = async () => {
    try {
      const list = await fetchPairedDevices();
      setDevices(list);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadDevices();
  }, []);

  const handleGenerate = async () => {
    setLoading(true);
    try {
      const res = await createPairCode({
        lanUrl: lanUrl.trim() || undefined,
        tailscaleUrl: tailscaleUrl.trim() || undefined,
      });
      setPairCode(res);
    } catch (err: any) {
      alert(err.message || 'Ошибка генерации кода сопряжения');
    } finally {
      setLoading(false);
    }
  };

  const handleRevoke = async (id: string) => {
    if (!confirm('Отозвать доступ для этого мобильного устройства?')) return;
    await revokePairedDevice(id);
    setDevices((prev) => prev.filter((d) => d.id !== id));
  };

  const mobileWebUrl = `${lanUrl.replace(/\/$/, '')}/app/`;

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-xl max-h-[90vh] overflow-hidden shadow-2xl flex flex-col">
        <div className="p-4 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-amber-500/20 text-amber-400 flex items-center justify-center">
              <Smartphone className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-semibold text-sm text-white">Мобильный доступ (LAN & Tailscale)</h3>
              <p className="text-[11px] text-slate-400">
                Откройте веб-приложение в LAN или привяжите смартфон по коду сопряжения
              </p>
            </div>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-5">
          {/* Quick LAN Mobile Web Link */}
          <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-emerald-300 flex items-center gap-1.5">
                <Wifi className="w-3.5 h-3.5" />
                <span>LAN Mobile Web (PWA)</span>
              </div>
              <div className="text-[11px] font-mono text-slate-400 truncate mt-0.5">{mobileWebUrl}</div>
            </div>
            <a
              href="/app/"
              target="_blank"
              rel="noreferrer"
              className="px-3 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 text-xs font-medium flex items-center gap-1.5 shrink-0"
            >
              <span>Открыть /app/</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>

          {/* Endpoint Config & Pair Code Generator */}
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">LAN адрес сервера</label>
                <input
                  type="text"
                  value={lanUrl}
                  onChange={(e) => setLanUrl(e.target.value)}
                  placeholder="http://192.168.1.100:3005"
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-slate-200"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Tailscale адрес (VPN / MagicDNS)</label>
                <input
                  type="text"
                  value={tailscaleUrl}
                  onChange={(e) => setTailscaleUrl(e.target.value)}
                  placeholder="https://hub.tailnet.ts.net"
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-slate-200"
                />
              </div>
            </div>

            <button
              onClick={handleGenerate}
              disabled={loading}
              className="w-full py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Создать одноразовый код сопряжения (5 мин)</span>
            </button>

            {pairCode && (
              <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-amber-200 font-medium">Код подключения:</span>
                  <div className="flex items-center gap-2">
                    <span className="text-lg font-mono font-bold tracking-widest text-amber-300">
                      {pairCode.code}
                    </span>
                    <button
                      onClick={() => {
                        navigator.clipboard.writeText(pairCode.code);
                        setCopiedCode(true);
                        setTimeout(() => setCopiedCode(false), 2000);
                      }}
                      className="p-1.5 rounded-lg bg-slate-900 text-amber-300 hover:bg-slate-800"
                    >
                      {copiedCode ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
                <div className="text-[11px] text-slate-300">
                  Введите код на экране входа в мобильном приложении или скопируйте JSON-пакет настройки (LAN + Tailscale + код):
                </div>
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(pairCode.qrPayload);
                    setCopiedPayload(true);
                    setTimeout(() => setCopiedPayload(false), 2000);
                  }}
                  className="w-full py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-xs text-slate-200 border border-slate-700 flex items-center justify-center gap-1.5"
                >
                  {copiedPayload ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedPayload ? 'Пакет подключения скопирован!' : 'Скопировать пакет подключения (JSON)'}</span>
                </button>
              </div>
            )}
          </div>

          {/* Active Paired Devices */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <Shield className="w-3.5 h-3.5" />
                <span>Подключённые устройства ({devices.length})</span>
              </span>
              <button onClick={loadDevices} className="text-[11px] text-slate-400 hover:text-amber-300">
                Обновить
              </button>
            </div>

            {devices.length === 0 ? (
              <div className="text-xs text-slate-500 p-4 text-center rounded-xl border border-dashed border-slate-800">
                Нет привязанных мобильных устройств
              </div>
            ) : (
              <div className="space-y-2">
                {devices.map((d) => (
                  <div
                    key={d.id}
                    className="p-3 rounded-xl bg-slate-950/70 border border-slate-800 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-200 truncate">
                        {d.name}{' '}
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 ml-1">
                          {d.platform}
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-500 font-mono mt-0.5">
                        {d.tokenPrefix} • активен до {d.expiresAt ? new Date(d.expiresAt).toLocaleDateString('ru-RU') : '∞'}
                      </div>
                    </div>
                    <button
                      onClick={() => handleRevoke(d.id)}
                      className="p-1.5 rounded-lg text-rose-400 hover:bg-rose-500/15"
                      title="Отозвать доступ"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
