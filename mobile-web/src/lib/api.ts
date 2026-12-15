import {
  ArchiveEntry,
  EndpointProfile,
  MediaAsset,
  MediaFolder,
  MediaKind,
  MediaVisibility,
  StorageStats,
} from '../types';
import {
  getActiveBaseUrl,
  getStoredToken,
  saveEndpoints,
  setActiveBaseUrl,
  setExpectedInstanceId,
  setStoredToken,
} from './connection';

function buildHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra || {}) };
  const token = getStoredToken();
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}

async function apiRequest<T>(
  endpoint: string,
  init?: RequestInit & { baseUrlOverride?: string },
): Promise<T> {
  const base = (init?.baseUrlOverride || getActiveBaseUrl()).replace(/\/+$/, '');
  const url = `${base}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;
  const isFormData = init?.body instanceof FormData;
  const headers = buildHeaders(init?.headers as Record<string, string> | undefined);
  if (!isFormData && !headers['Content-Type'] && init?.body && typeof init.body === 'string') {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(url, {
    ...init,
    credentials: 'include',
    headers,
  });

  if (res.status === 401) {
    const isAuthAttempt = endpoint.includes('/api/auth/login') || endpoint.includes('/api/auth/pair-exchange');
    if (!isAuthAttempt) {
      window.dispatchEvent(new CustomEvent('lmh:unauthorized'));
      throw new Error('Требуется авторизация');
    }
    const err = await res.json().catch(() => ({ message: 'Неверный логин или пароль' }));
    throw new Error(err.message === 'Invalid admin username or password' ? 'Неверный логин или пароль' : err.message || 'Неверный логин или пароль');
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: res.statusText }));
    throw new Error(err.message || `HTTP ${res.status}`);
  }
  return res.json();
}

export async function checkSession(): Promise<{
  username: string;
  deviceName?: string;
} | null> {
  try {
    return await apiRequest('/api/auth/me');
  } catch {
    return null;
  }
}

export async function loginWithPassword(
  username: string,
  password: string,
  baseUrlOverride?: string,
): Promise<{ accessToken: string }> {
  const res = await apiRequest<{ accessToken: string }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
    baseUrlOverride,
  });
  if (res.accessToken) {
    setStoredToken(res.accessToken);
  }
  if (baseUrlOverride) {
    setActiveBaseUrl(baseUrlOverride);
  }
  return res;
}

export async function exchangePairPayload(
  rawInput: string,
  deviceName: string,
  fallbackBaseUrl?: string,
): Promise<{
  accessToken: string;
  endpoints: EndpointProfile[];
  instanceId?: string;
}> {
  let code = rawInput.trim();
  let endpoints: EndpointProfile[] = [];
  let targetUrl = fallbackBaseUrl || getActiveBaseUrl();

  if (code.startsWith('{')) {
    const parsed = JSON.parse(code);
    code = parsed.code;
    if (Array.isArray(parsed.endpoints) && parsed.endpoints.length > 0) {
      endpoints = parsed.endpoints;
    }
    if (parsed.instanceId) {
      setExpectedInstanceId(parsed.instanceId);
    }
  }

  const candidates = endpoints.length > 0 ? endpoints.map((e) => e.url) : [targetUrl];
  let lastError: any = null;

  for (const candidateUrl of candidates) {
    try {
      const res = await apiRequest<{
        accessToken: string;
        instanceId?: string;
        endpoints?: EndpointProfile[];
      }>('/api/auth/pair-exchange', {
        method: 'POST',
        body: JSON.stringify({
          code,
          deviceName: deviceName || 'Lemon Mobile',
          platform: /android/i.test(navigator.userAgent)
            ? 'android'
            : /iphone|ipad/i.test(navigator.userAgent)
              ? 'ios'
              : 'mobile-web',
        }),
        baseUrlOverride: candidateUrl,
      });

      const mergedEndpoints = res.endpoints?.length ? res.endpoints : endpoints;
      if (mergedEndpoints.length > 0) {
        saveEndpoints(mergedEndpoints);
      }
      if (res.instanceId) {
        setExpectedInstanceId(res.instanceId);
      }
      setActiveBaseUrl(candidateUrl);
      setStoredToken(res.accessToken);
      return {
        accessToken: res.accessToken,
        endpoints: mergedEndpoints,
        instanceId: res.instanceId,
      };
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError || new Error('Не удалось подключиться к серверу по коду сопряжения');
}

export async function logoutSession(): Promise<void> {
  try {
    await apiRequest('/api/auth/logout', { method: 'POST' });
  } catch {
    // ignore offline logout
  }
  setStoredToken(null);
}

export async function fetchFolders(): Promise<MediaFolder[]> {
  return apiRequest<MediaFolder[]>('/api/folders');
}

export async function createFolder(dto: {
  name: string;
  path?: string;
  color?: string;
}): Promise<MediaFolder> {
  return apiRequest<MediaFolder>('/api/folders', {
    method: 'POST',
    body: JSON.stringify(dto),
  });
}

export async function fetchAssets(params: {
  kind?: MediaKind | 'ALL';
  folderPath?: string;
  search?: string;
  isFavorite?: boolean;
  sortBy?: 'createdAt' | 'sizeBytes' | 'filename';
  sortDir?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}): Promise<{ items: MediaAsset[]; total: number }> {
  const q = new URLSearchParams();
  if (params.kind && params.kind !== 'ALL') q.set('kind', params.kind);
  if (params.folderPath && params.folderPath !== 'all') q.set('folderPath', params.folderPath);
  if (params.search?.trim()) q.set('search', params.search.trim());
  if (params.isFavorite) q.set('isFavorite', 'true');
  if (params.sortBy) q.set('sortBy', params.sortBy);
  if (params.sortDir) q.set('sortDir', params.sortDir);
  q.set('limit', String(params.limit || 100));
  if (params.offset) q.set('offset', String(params.offset));
  return apiRequest<{ items: MediaAsset[]; total: number }>(`/api/assets?${q.toString()}`);
}

export async function uploadFileSmart(
  file: File,
  opts: {
    folderPath?: string;
    visibility?: MediaVisibility;
    tags?: string[];
    onProgress?: (percent: number) => void;
  },
): Promise<MediaAsset> {
  const CHUNK_THRESHOLD = 4 * 1024 * 1024; // 4 MB -> use resumable chunks (great over Tailscale/4G)
  const CHUNK_SIZE = 2 * 1024 * 1024; // 2 MB per chunk

  if (file.size < CHUNK_THRESHOLD) {
    opts.onProgress?.(15);
    const form = new FormData();
    form.append('file', file);
    if (opts.folderPath) form.append('folderPath', opts.folderPath);
    if (opts.visibility) form.append('visibility', opts.visibility);
    if (opts.tags?.length) form.append('tags', opts.tags.join(','));
    const asset = await apiRequest<MediaAsset>('/api/assets/upload', {
      method: 'POST',
      body: form,
    });
    opts.onProgress?.(100);
    return asset;
  }

  // Chunked resumable upload
  const initRes = await apiRequest<{
    uploadId: string;
    chunkSize: number;
    totalChunks: number;
  }>('/api/uploads/init', {
    method: 'POST',
    body: JSON.stringify({
      filename: file.name,
      mimeType: file.type || undefined,
      totalBytes: file.size,
      chunkSize: CHUNK_SIZE,
      folderPath: opts.folderPath,
      visibility: opts.visibility,
      tags: opts.tags,
    }),
  });

  const { uploadId, chunkSize, totalChunks } = initRes;

  for (let i = 0; i < totalChunks; i++) {
    const start = i * chunkSize;
    const end = Math.min(file.size, start + chunkSize);
    const blob = file.slice(start, end);

    let uploaded = false;
    let attempt = 0;
    while (!uploaded && attempt < 3) {
      attempt++;
      try {
        const chunkForm = new FormData();
        chunkForm.append('chunk', blob, `chunk-${i}`);
        await apiRequest(`/api/uploads/${uploadId}/chunk?index=${i}`, {
          method: 'PATCH',
          body: chunkForm,
        });
        uploaded = true;
      } catch (err) {
        if (attempt >= 3) throw err;
        await new Promise((r) => setTimeout(r, 800 * attempt));
      }
    }
    opts.onProgress?.(Math.min(95, Math.round(((i + 1) / totalChunks) * 95)));
  }

  const completed = await apiRequest<MediaAsset>(`/api/uploads/${uploadId}/complete`, {
    method: 'POST',
  });
  opts.onProgress?.(100);
  return completed;
}

export async function createTextFile(dto: {
  filename: string;
  content: string;
  folderPath?: string;
  visibility?: MediaVisibility;
}): Promise<MediaAsset> {
  return apiRequest<MediaAsset>('/api/assets/text', {
    method: 'POST',
    body: JSON.stringify(dto),
  });
}

export async function fetchTextContent(id: string): Promise<{
  assetId: string;
  filename: string;
  language: string;
  lineCount: number;
  content: string;
  truncated: boolean;
}> {
  return apiRequest(`/api/assets/${id}/text`);
}

export async function updateTextContent(id: string, content: string): Promise<MediaAsset> {
  return apiRequest<MediaAsset>(`/api/assets/${id}/text`, {
    method: 'PUT',
    body: JSON.stringify({ content }),
  });
}

export async function fetchArchiveEntries(id: string): Promise<{
  assetId: string;
  filename: string;
  format: string;
  entryCount: number;
  totalUncompressedBytes: number;
  encrypted: boolean;
  entries: ArchiveEntry[];
}> {
  return apiRequest(`/api/assets/${id}/archive-entries`);
}

export async function toggleFavorite(id: string): Promise<MediaAsset> {
  return apiRequest<MediaAsset>(`/api/assets/${id}/favorite`, { method: 'PATCH' });
}

export async function updateAssetMetadata(
  id: string,
  dto: { title?: string; folderPath?: string; tags?: string[] },
): Promise<MediaAsset> {
  return apiRequest<MediaAsset>(`/api/assets/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(dto),
  });
}

export async function updateAssetVisibility(
  id: string,
  visibility: MediaVisibility,
): Promise<MediaAsset> {
  return apiRequest<MediaAsset>(`/api/assets/${id}/access`, {
    method: 'PATCH',
    body: JSON.stringify({ visibility, clients: [] }),
  });
}

export async function createSignedShareLink(
  id: string,
  ttlSeconds = 3600,
): Promise<{ relativeUrl: string; fullUrl: string; expiresAt: string }> {
  const res = await apiRequest<{ relativeUrl: string; expiresAt: string }>(
    `/api/assets/${id}/signed-url`,
    {
      method: 'POST',
      body: JSON.stringify({ variant: 'auto', ttlSeconds }),
    },
  );
  const base = getActiveBaseUrl().replace(/\/+$/, '');
  return {
    ...res,
    fullUrl: `${base}${res.relativeUrl}`,
  };
}

export async function deleteAsset(id: string): Promise<{ success: boolean }> {
  return apiRequest(`/api/assets/${id}`, { method: 'DELETE' });
}

export async function fetchStorageStats(): Promise<StorageStats> {
  return apiRequest<StorageStats>('/api/storage/stats');
}
