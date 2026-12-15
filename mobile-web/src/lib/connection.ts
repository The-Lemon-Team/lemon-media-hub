import { ConnectionState, EndpointProbe, EndpointProfile } from '../types';

const STORAGE_ENDPOINTS_KEY = 'lmh_mobile_endpoints_v1';
const STORAGE_TOKEN_KEY = 'lmh_mobile_token_v1';
const STORAGE_INSTANCE_KEY = 'lmh_mobile_instance_id_v1';
const STORAGE_ACTIVE_URL_KEY = 'lmh_mobile_active_url_v1';
const STORAGE_CACHE_ASSETS_KEY = 'lmh_mobile_cache_assets_v1';
const STORAGE_CACHE_FOLDERS_KEY = 'lmh_mobile_cache_folders_v1';

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__);
}

export async function tauriInvoke<T>(cmd: string, args?: Record<string, any>): Promise<T | null> {
  if (!isTauriRuntime()) return null;
  try {
    const invoke = (window as any).__TAURI_INTERNALS__?.invoke;
    if (typeof invoke !== 'function') return null;
    return await invoke(cmd, args || {});
  } catch {
    return null;
  }
}

export function getDefaultEndpoints(): EndpointProfile[] {
  const isTauri = isTauriRuntime();
  const origin =
    typeof window !== 'undefined' && window.location.origin.startsWith('http')
      ? window.location.origin
      : null;

  if (!isTauri && origin) {
    return [
      { name: 'Текущий сервер (LAN)', url: origin, lan: true },
      { name: 'Production LAN', url: 'http://192.168.1.100:3005', lan: true },
      { name: 'Tailscale VPN', url: 'http://100.72.50.18:3005', lan: false },
    ].filter((ep, idx, arr) => arr.findIndex((x) => x.url === ep.url) === idx);
  }

  return [
    { name: 'Production LAN', url: 'http://192.168.1.100:3005', lan: true },
    { name: 'Tailscale VPN', url: 'http://100.72.50.18:3005', lan: false },
  ];
}

export function loadEndpoints(): EndpointProfile[] {
  try {
    const raw = localStorage.getItem(STORAGE_ENDPOINTS_KEY);
    if (!raw) return getDefaultEndpoints();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) return parsed;
  } catch {
    // fallback
  }
  return getDefaultEndpoints();
}

export function saveEndpoints(endpoints: EndpointProfile[]): void {
  const cleaned = endpoints
    .map((e) => ({
      name: e.name.trim() || 'Server',
      url: e.url.trim().replace(/\/+$/, ''),
      lan: Boolean(e.lan),
    }))
    .filter((e) => /^https?:\/\//i.test(e.url));
  localStorage.setItem(STORAGE_ENDPOINTS_KEY, JSON.stringify(cleaned));
  void tauriInvoke('store_kv_set', { key: STORAGE_ENDPOINTS_KEY, value: JSON.stringify(cleaned) });
}

export function getStoredToken(): string | null {
  return localStorage.getItem(STORAGE_TOKEN_KEY);
}

export function setStoredToken(token: string | null): void {
  if (token) {
    localStorage.setItem(STORAGE_TOKEN_KEY, token);
    void tauriInvoke('store_kv_set', { key: STORAGE_TOKEN_KEY, value: token });
  } else {
    localStorage.removeItem(STORAGE_TOKEN_KEY);
    void tauriInvoke('store_kv_set', { key: STORAGE_TOKEN_KEY, value: '' });
  }
}

export function getExpectedInstanceId(): string | null {
  return localStorage.getItem(STORAGE_INSTANCE_KEY);
}

export function setExpectedInstanceId(id: string | null): void {
  if (id) {
    localStorage.setItem(STORAGE_INSTANCE_KEY, id);
    void tauriInvoke('store_kv_set', { key: STORAGE_INSTANCE_KEY, value: id });
  } else {
    localStorage.removeItem(STORAGE_INSTANCE_KEY);
  }
}

export function getActiveBaseUrl(): string {
  const cached = localStorage.getItem(STORAGE_ACTIVE_URL_KEY);
  if (cached) return cached;
  if (!isTauriRuntime() && typeof window !== 'undefined' && window.location.origin.startsWith('http')) {
    return window.location.origin;
  }
  const eps = loadEndpoints();
  return eps[0]?.url || 'http://192.168.1.100:3005';
}

export function setActiveBaseUrl(url: string | null): void {
  if (url) {
    localStorage.setItem(STORAGE_ACTIVE_URL_KEY, url.replace(/\/+$/, ''));
  } else {
    localStorage.removeItem(STORAGE_ACTIVE_URL_KEY);
  }
}

export function resolveMediaUrl(relativeOrAbsoluteUrl: string | null | undefined): string {
  if (!relativeOrAbsoluteUrl) return '';
  const base = getActiveBaseUrl().replace(/\/+$/, '');
  const full = /^https?:\/\//i.test(relativeOrAbsoluteUrl)
    ? relativeOrAbsoluteUrl
    : `${base}${relativeOrAbsoluteUrl.startsWith('/') ? relativeOrAbsoluteUrl : `/${relativeOrAbsoluteUrl}`}`;

  const token = getStoredToken();
  if (!token) return full;

  try {
    const parsed = new URL(full);
    if (!parsed.searchParams.has('sig') && !parsed.searchParams.has('token')) {
      parsed.searchParams.set('token', token);
    }
    return parsed.toString();
  } catch {
    return full;
  }
}

async function probeEndpointWeb(ep: EndpointProfile, timeoutMs = 1800): Promise<EndpointProbe> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = performance.now();
  try {
    const res = await fetch(`${ep.url.replace(/\/+$/, '')}/api/health`, {
      signal: controller.signal,
      cache: 'no-store',
    });
    const latencyMs = Math.round(performance.now() - started);
    if (!res.ok) {
      return { ...ep, ok: false, latencyMs, error: `HTTP ${res.status}` };
    }
    const body = await res.json();
    const ok = body?.status === 'ok';
    return {
      ...ep,
      ok,
      instanceId: body?.instanceId || null,
      latencyMs,
      error: ok ? null : 'degraded',
    };
  } catch (err: any) {
    return {
      ...ep,
      ok: false,
      latencyMs: null,
      error: err?.name === 'AbortError' ? 'Timeout' : err?.message || 'Unreachable',
    };
  } finally {
    clearTimeout(timer);
  }
}

function classifyMode(ep: EndpointProfile): 'lan' | 'tailscale' | 'custom' {
  const u = ep.url.toLowerCase();
  if (u.includes('100.') || u.includes('.ts.net') || ep.name.toLowerCase().includes('tailscale')) {
    return 'tailscale';
  }
  if (ep.lan || u.includes('192.168.') || u.includes('10.0.') || u.includes('localhost') || u.includes('127.0.0.1')) {
    return 'lan';
  }
  return 'custom';
}

export async function discoverConnection(customEndpoints?: EndpointProfile[]): Promise<ConnectionState> {
  const endpoints = customEndpoints || loadEndpoints();
  const expectedInstanceId = getExpectedInstanceId();
  const isTauri = isTauriRuntime();

  let probes: EndpointProbe[] = [];

  if (isTauri) {
    const rustRes = await tauriInvoke<{
      probes: Array<{
        name: string;
        url: string;
        lan: boolean;
        ok: boolean;
        instanceId?: string | null;
        latencyMs?: number | null;
        error?: string | null;
      }>;
      selected?: {
        name: string;
        url: string;
        lan: boolean;
        instanceId?: string | null;
        latencyMs?: number | null;
      } | null;
    }>('discover_backend', {
      endpoints,
      expectedInstanceId,
      timeoutMs: 1800,
    });

    if (rustRes) {
      probes = rustRes.probes;
      const sel = rustRes.selected;
      if (sel) {
        setActiveBaseUrl(sel.url);
        if (sel.instanceId && !expectedInstanceId) {
          setExpectedInstanceId(sel.instanceId);
        }
        return {
          mode: classifyMode(sel),
          activeUrl: sel.url,
          activeName: sel.name,
          latencyMs: sel.latencyMs ?? null,
          instanceId: sel.instanceId ?? null,
          isTauri: true,
          probes,
          lastCheckedAt: new Date().toISOString(),
        };
      }
    }
  }

  if (probes.length === 0) {
    probes = await Promise.all(endpoints.map((ep) => probeEndpointWeb(ep, 2000)));
  }

  // Pick first healthy endpoint in priority order (preferring matching instanceId if set)
  const selected =
    probes.find((p) => p.ok && (!expectedInstanceId || !p.instanceId || p.instanceId === expectedInstanceId)) ||
    probes.find((p) => p.ok) ||
    null;

  if (selected) {
    setActiveBaseUrl(selected.url);
    if (selected.instanceId && !expectedInstanceId) {
      setExpectedInstanceId(selected.instanceId);
    }
    return {
      mode: classifyMode(selected),
      activeUrl: selected.url,
      activeName: selected.name,
      latencyMs: selected.latencyMs ?? null,
      instanceId: selected.instanceId ?? null,
      isTauri,
      probes,
      lastCheckedAt: new Date().toISOString(),
    };
  }

  return {
    mode: 'offline',
    activeUrl: null,
    activeName: null,
    latencyMs: null,
    instanceId: expectedInstanceId,
    isTauri,
    probes,
    lastCheckedAt: new Date().toISOString(),
  };
}

export function saveOfflineCatalogCache(folders: any[], assets: any[]): void {
  try {
    localStorage.setItem(STORAGE_CACHE_FOLDERS_KEY, JSON.stringify(folders));
    localStorage.setItem(STORAGE_CACHE_ASSETS_KEY, JSON.stringify(assets.slice(0, 150)));
  } catch {
    // Quota exceeded — ignore
  }
}

export function loadOfflineCatalogCache(): { folders: any[]; assets: any[] } {
  try {
    const folders = JSON.parse(localStorage.getItem(STORAGE_CACHE_FOLDERS_KEY) || '[]');
    const assets = JSON.parse(localStorage.getItem(STORAGE_CACHE_ASSETS_KEY) || '[]');
    return {
      folders: Array.isArray(folders) ? folders : [],
      assets: Array.isArray(assets) ? assets : [],
    };
  } catch {
    return { folders: [], assets: [] };
  }
}
