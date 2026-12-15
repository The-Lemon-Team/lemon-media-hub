import React, { useCallback, useEffect, useState } from 'react';
import {
  Folder,
  Image as ImageIcon,
  Heart,
  Settings,
  Plus,
  Search,
  X,
  LayoutGrid,
  List,
  Wifi,
  Globe,
  WifiOff,
  Film,
  Music,
  FileCode,
  FileText,
  FileArchive,
  File as FileIcon,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Loader2,
} from 'lucide-react';
import { ConnectionState, MediaAsset, MediaFolder, MediaKind, UploadTask } from './types';
import {
  discoverConnection,
  loadOfflineCatalogCache,
  resolveMediaUrl,
  saveOfflineCatalogCache,
} from './lib/connection';
import { checkSession, fetchAssets, fetchFolders, logoutSession, uploadFileSmart } from './lib/api';
import { formatBytes, formatDuration, formatRelativeDate, getExtension } from './lib/format';
import { AuthConnectScreen } from './components/AuthConnectScreen';
import { FileViewerSheet } from './components/FileViewerSheet';
import { UploadSheet } from './components/UploadSheet';
import { SettingsTab } from './components/SettingsTab';

type NavTab = 'files' | 'media' | 'favorites' | 'settings';

const KIND_CHIPS: Array<{ id: MediaKind | 'ALL'; label: string }> = [
  { id: 'ALL', label: 'Все' },
  { id: 'IMAGE', label: 'Фото' },
  { id: 'VIDEO', label: 'Видео' },
  { id: 'AUDIO', label: 'Аудио' },
  { id: 'TEXT', label: 'Тексты' },
  { id: 'DOCUMENT', label: 'Док-ты' },
  { id: 'ARCHIVE', label: 'Архивы' },
  { id: 'BINARY', label: 'Файлы' },
];

export const App: React.FC = () => {
  const [booting, setBooting] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [userLabel, setUserLabel] = useState('admin');
  const [connection, setConnection] = useState<ConnectionState>({
    mode: 'offline',
    activeUrl: null,
    activeName: null,
    latencyMs: null,
    instanceId: null,
    isTauri: false,
    probes: [],
    lastCheckedAt: null,
  });

  const [tab, setTab] = useState<NavTab>('files');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('list');
  const [activeFolder, setActiveFolder] = useState<string>('all');
  const [selectedKind, setSelectedKind] = useState<MediaKind | 'ALL'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const [folders, setFolders] = useState<MediaFolder[]>([]);
  const [assets, setAssets] = useState<MediaAsset[]>([]);
  const [loading, setLoading] = useState(false);

  const [selectedAsset, setSelectedAsset] = useState<MediaAsset | null>(null);
  const [uploadSheetOpen, setUploadSheetOpen] = useState(false);
  const [uploads, setUploads] = useState<UploadTask[]>([]);

  const runDiscoveryAndAuth = useCallback(async () => {
    const conn = await discoverConnection();
    setConnection(conn);
    if (conn.mode === 'offline') {
      const cached = loadOfflineCatalogCache();
      if (cached.assets.length > 0 || cached.folders.length > 0) {
        setFolders(cached.folders);
        setAssets(cached.assets);
        setAuthenticated(true);
      }
      setBooting(false);
      return;
    }

    const session = await checkSession();
    if (session) {
      setAuthenticated(true);
      setUserLabel(session.deviceName ? `${session.username} (${session.deviceName})` : session.username);
    } else {
      setAuthenticated(false);
    }
    setBooting(false);
  }, []);

  useEffect(() => {
    void runDiscoveryAndAuth();
    const onUnauth = () => setAuthenticated(false);
    const onOnline = () => {
      void discoverConnection().then(setConnection);
    };
    window.addEventListener('lmh:unauthorized', onUnauth);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('lmh:unauthorized', onUnauth);
      window.removeEventListener('online', onOnline);
    };
  }, [runDiscoveryAndAuth]);

  const loadData = useCallback(async () => {
    if (!authenticated || connection.mode === 'offline') return;
    setLoading(true);
    try {
      const [folderList, assetRes] = await Promise.all([
        fetchFolders(),
        fetchAssets({
          folderPath: tab === 'files' ? activeFolder : 'all',
          kind: tab === 'media' ? undefined : selectedKind,
          isFavorite: tab === 'favorites' ? true : undefined,
          search: searchQuery,
          limit: 150,
        }),
      ]);
      const filtered =
        tab === 'media'
          ? assetRes.items.filter((a) => a.kind === 'IMAGE' || a.kind === 'VIDEO')
          : assetRes.items;
      setFolders(folderList);
      setAssets(filtered);
      if (tab === 'files' && activeFolder === 'all' && selectedKind === 'ALL' && !searchQuery) {
        saveOfflineCatalogCache(folderList, assetRes.items);
      }
    } catch {
      const cached = loadOfflineCatalogCache();
      if (cached.assets.length > 0) {
        setFolders(cached.folders);
        setAssets(cached.assets);
      }
    } finally {
      setLoading(false);
    }
  }, [authenticated, connection.mode, tab, activeFolder, selectedKind, searchQuery]);

  useEffect(() => {
    if (authenticated && tab !== 'settings') {
      void loadData();
    }
  }, [authenticated, tab, loadData]);

  const handleQueueFiles = async (files: File[], folderPath: string) => {
    const newTasks: UploadTask[] = files.map((file) => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      filename: file.name,
      sizeBytes: file.size,
      folderPath,
      progress: 0,
      status: 'queued',
      file,
    }));
    setUploads((prev) => [...newTasks, ...prev]);

    for (const task of newTasks) {
      setUploads((prev) =>
        prev.map((t) => (t.id === task.id ? { ...t, status: 'uploading', progress: 5 } : t)),
      );
      try {
        await uploadFileSmart(task.file!, {
          folderPath: task.folderPath,
          onProgress: (progress) => {
            setUploads((prev) => prev.map((t) => (t.id === task.id ? { ...t, progress } : t)));
          },
        });
        setUploads((prev) =>
          prev.map((t) => (t.id === task.id ? { ...t, status: 'done', progress: 100 } : t)),
        );
      } catch (err: any) {
        setUploads((prev) =>
          prev.map((t) =>
            t.id === task.id ? { ...t, status: 'error', error: err.message || 'Ошибка' } : t,
          ),
        );
      }
    }
    void loadData();
  };

  const renderKindIcon = (asset: MediaAsset, sizeClass = 'w-5 h-5') => {
    switch (asset.kind) {
      case 'IMAGE':
        return <ImageIcon className={`${sizeClass} text-amber-400`} />;
      case 'VIDEO':
        return <Film className={`${sizeClass} text-rose-400`} />;
      case 'AUDIO':
        return <Music className={`${sizeClass} text-cyan-400`} />;
      case 'TEXT':
        return <FileCode className={`${sizeClass} text-emerald-400`} />;
      case 'DOCUMENT':
        return <FileText className={`${sizeClass} text-sky-400`} />;
      case 'ARCHIVE':
        return <FileArchive className={`${sizeClass} text-orange-400`} />;
      default:
        return <FileIcon className={`${sizeClass} text-violet-400`} />;
    }
  };

  if (booting) {
    return (
      <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center gap-3 text-slate-400 text-xs">
        <div className="w-12 h-12 rounded-2xl bg-amber-500/15 flex items-center justify-center text-2xl">🍋</div>
        <Loader2 className="w-5 h-5 animate-spin text-amber-400" />
        <span>Поиск сервера (LAN / Tailscale)...</span>
      </div>
    );
  }

  if (!authenticated) {
    return (
      <AuthConnectScreen
        connection={connection}
        onConnectionChange={setConnection}
        onAuthenticated={() => {
          setAuthenticated(true);
          void runDiscoveryAndAuth();
        }}
      />
    );
  }

  const effectiveViewMode = tab === 'media' ? 'grid' : viewMode;
  const activeUploads = uploads.filter((u) => u.status === 'uploading' || u.status === 'queued' || u.status === 'error');

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Top Sticky Header */}
      <header className="sticky top-0 z-30 pt-safe px-4 pb-3 bg-slate-950/90 backdrop-blur-md border-b border-slate-800/80 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-xl">🍋</span>
            <h1 className="text-base font-bold text-white truncate">
              {tab === 'files'
                ? 'Файлы'
                : tab === 'media'
                  ? 'Галерея'
                  : tab === 'favorites'
                    ? 'Избранное'
                    : 'Подключение'}
            </h1>
          </div>

          <div className="flex items-center gap-2">
            {/* Route badge */}
            <button
              onClick={() => setTab('settings')}
              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold flex items-center gap-1 border ${
                connection.mode === 'lan'
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                  : connection.mode === 'tailscale' || connection.mode === 'custom'
                    ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                    : 'bg-rose-500/15 text-rose-300 border-rose-500/30'
              }`}
            >
              {connection.mode === 'lan' ? (
                <Wifi className="w-3 h-3" />
              ) : connection.mode === 'offline' ? (
                <WifiOff className="w-3 h-3" />
              ) : (
                <Globe className="w-3 h-3" />
              )}
              <span>
                {connection.mode === 'lan'
                  ? 'LAN'
                  : connection.mode === 'tailscale'
                    ? 'Tailscale'
                    : connection.mode === 'custom'
                      ? 'Online'
                      : 'Offline'}
              </span>
            </button>

            {tab === 'files' && (
              <button
                onClick={() => setViewMode((v) => (v === 'list' ? 'grid' : 'list'))}
                className="p-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-300"
              >
                {viewMode === 'list' ? <LayoutGrid className="w-4 h-4" /> : <List className="w-4 h-4" />}
              </button>
            )}

            {tab !== 'settings' && (
              <button
                onClick={() => void loadData()}
                className="p-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-300"
              >
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-amber-400' : ''}`} />
              </button>
            )}
          </div>
        </div>

        {/* Search & Filters (non-settings tabs) */}
        {tab !== 'settings' && (
          <>
            <div className="relative">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Поиск файлов, тегов, текста внутри заметок..."
                className="w-full pl-9 pr-8 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-amber-500"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {tab === 'files' && (
              <div className="space-y-2">
                {/* Folder Strip */}
                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                  <button
                    onClick={() => setActiveFolder('all')}
                    className={`px-3 py-1.5 rounded-xl text-xs font-medium shrink-0 border ${
                      activeFolder === 'all'
                        ? 'bg-amber-500 text-slate-950 border-amber-400 font-semibold'
                        : 'bg-slate-900 text-slate-300 border-slate-800'
                    }`}
                  >
                    Все папки
                  </button>
                  {folders.map((f) => (
                    <button
                      key={f.id}
                      onClick={() => setActiveFolder(f.path)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-medium shrink-0 border flex items-center gap-1.5 ${
                        activeFolder === f.path
                          ? 'bg-amber-500 text-slate-950 border-amber-400 font-semibold'
                          : 'bg-slate-900 text-slate-300 border-slate-800'
                      }`}
                    >
                      <span
                        className="w-2 h-2 rounded-full"
                        style={{ backgroundColor: f.color || '#f59e0b' }}
                      />
                      <span>{f.name}</span>
                    </button>
                  ))}
                </div>

                {/* File Kind Chips */}
                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                  {KIND_CHIPS.map((chip) => (
                    <button
                      key={chip.id}
                      onClick={() => setSelectedKind(chip.id)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-medium shrink-0 ${
                        selectedKind === chip.id
                          ? 'bg-slate-200 text-slate-950 font-semibold'
                          : 'bg-slate-900/80 text-slate-400'
                      }`}
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </header>

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto">
        {tab === 'settings' ? (
          <SettingsTab
            connection={connection}
            userLabel={userLabel}
            onConnectionChange={setConnection}
            onLogout={async () => {
              await logoutSession();
              setAuthenticated(false);
            }}
          />
        ) : (
          <div className="p-3.5 pb-list-safe">
            {/* Active Upload Queue Banner */}
            {activeUploads.length > 0 && (
              <div className="mb-3 p-3 rounded-2xl bg-slate-900 border border-amber-500/30 space-y-2">
                <div className="flex items-center justify-between text-xs font-semibold text-amber-300">
                  <span>Загрузка файлов ({activeUploads.length})</span>
                  <button
                    onClick={() => setUploads((prev) => prev.filter((u) => u.status === 'uploading' || u.status === 'queued'))}
                    className="text-[11px] text-slate-400"
                  >
                    Скрыть
                  </button>
                </div>
                {activeUploads.slice(0, 3).map((u) => (
                  <div key={u.id} className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="truncate text-slate-200">{u.filename}</span>
                      <span className="font-mono text-slate-400 shrink-0 ml-2">
                        {u.status === 'error' ? 'Ошибка' : `${u.progress}%`}
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-slate-950 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${
                          u.status === 'error' ? 'bg-rose-500' : 'bg-amber-400'
                        }`}
                        style={{ width: `${u.progress}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}

            {loading && assets.length === 0 ? (
              <div className="py-20 flex flex-col items-center justify-center gap-2 text-slate-400 text-xs">
                <Loader2 className="w-6 h-6 animate-spin text-amber-400" />
                <span>Загрузка файлов...</span>
              </div>
            ) : assets.length === 0 ? (
              <div className="py-16 px-6 text-center rounded-3xl border border-dashed border-slate-800 space-y-3 mt-4">
                <div className="text-3xl">📂</div>
                <div className="text-sm font-semibold text-slate-200">Здесь пока пусто</div>
                <p className="text-xs text-slate-400">
                  Нажмите «+», чтобы загрузить фото, видео, документы, архивы или создать текстовую заметку.
                </p>
              </div>
            ) : effectiveViewMode === 'grid' ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {assets.map((asset) => {
                  const hasThumb =
                    asset.kind === 'IMAGE' ||
                    ((asset.kind === 'VIDEO' || asset.kind === 'DOCUMENT') && Boolean(asset.thumbnailUrl));
                  return (
                    <button
                      key={asset.id}
                      onClick={() => setSelectedAsset(asset)}
                      className="rounded-2xl bg-slate-900 border border-slate-800/90 overflow-hidden text-left active:scale-[0.98] transition-transform flex flex-col"
                    >
                      <div className="aspect-square w-full bg-slate-950 relative overflow-hidden flex items-center justify-center">
                        {hasThumb ? (
                          <img
                            src={resolveMediaUrl(asset.thumbnailUrl || asset.url)}
                            alt={asset.filename}
                            loading="lazy"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <div className="flex flex-col items-center gap-1.5">
                            {renderKindIcon(asset, 'w-8 h-8')}
                            <span className="text-[10px] font-mono text-slate-400">
                              {getExtension(asset.filename) || asset.kind}
                            </span>
                          </div>
                        )}
                        {asset.kind === 'VIDEO' && asset.durationMs && (
                          <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded-md bg-black/75 text-[10px] font-mono text-white">
                            {formatDuration(asset.durationMs)}
                          </span>
                        )}
                        {asset.isFavorite && (
                          <Heart className="w-3.5 h-3.5 text-rose-500 fill-rose-500 absolute top-2 right-2" />
                        )}
                      </div>
                      <div className="p-2.5">
                        <div className="text-xs font-medium text-slate-100 truncate">
                          {asset.title || asset.filename}
                        </div>
                        <div className="text-[10px] font-mono text-slate-500 mt-0.5 truncate">
                          {formatBytes(asset.sizeBytes)} • /{asset.folderPath}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="space-y-2">
                {assets.map((asset) => {
                  const hasThumb =
                    asset.kind === 'IMAGE' ||
                    ((asset.kind === 'VIDEO' || asset.kind === 'DOCUMENT') && Boolean(asset.thumbnailUrl));
                  return (
                    <button
                      key={asset.id}
                      onClick={() => setSelectedAsset(asset)}
                      className="w-full p-2.5 rounded-2xl bg-slate-900/90 border border-slate-800/80 flex items-center gap-3 text-left active:bg-slate-800/90 transition-colors"
                    >
                      <div className="w-12 h-12 rounded-xl bg-slate-950 border border-slate-800 overflow-hidden flex items-center justify-center shrink-0">
                        {hasThumb ? (
                          <img
                            src={resolveMediaUrl(asset.thumbnailUrl || asset.url)}
                            alt={asset.filename}
                            loading="lazy"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          renderKindIcon(asset, 'w-5 h-5')
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium text-slate-100 truncate">
                          {asset.title || asset.filename}
                        </div>
                        <div className="text-[11px] text-slate-400 font-mono flex items-center gap-1.5 truncate mt-0.5">
                          <span>{formatBytes(asset.sizeBytes)}</span>
                          <span>•</span>
                          <span>/{asset.folderPath}</span>
                          {asset.kind === 'ARCHIVE' && asset.metadata?.entryCount !== undefined && (
                            <>
                              <span>•</span>
                              <span className="text-orange-300">{asset.metadata.entryCount} ф.</span>
                            </>
                          )}
                          {asset.kind === 'TEXT' && asset.metadata?.language && (
                            <>
                              <span>•</span>
                              <span className="text-emerald-300">{asset.metadata.language}</span>
                            </>
                          )}
                        </div>
                      </div>
                      <div className="text-right shrink-0 flex flex-col items-end gap-1">
                        {asset.isFavorite && <Heart className="w-3.5 h-3.5 text-rose-500 fill-rose-500" />}
                        <span className="text-[10px] text-slate-500">
                          {formatRelativeDate(asset.createdAt).split(',')[0]}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </main>

      {/* Floating Upload Action Button */}
      {tab !== 'settings' && connection.mode !== 'offline' && (
        <button
          onClick={() => setUploadSheetOpen(true)}
          className="fixed right-4 fab-above-nav z-40 w-14 h-14 rounded-2xl bg-gradient-to-tr from-amber-500 to-yellow-400 text-slate-950 shadow-xl shadow-amber-500/30 flex items-center justify-center active:scale-95 transition-transform"
          title="Загрузить файлы"
        >
          <Plus className="w-7 h-7 stroke-[2.5]" />
        </button>
      )}

      {/* Bottom Tab Bar */}
      <nav className="fixed bottom-0 inset-x-0 z-30 bg-slate-900/95 backdrop-blur-md border-t border-slate-800 pb-safe px-2 pt-1.5 grid grid-cols-4">
        {[
          { id: 'files' as NavTab, label: 'Файлы', icon: Folder },
          { id: 'media' as NavTab, label: 'Медиа', icon: ImageIcon },
          { id: 'favorites' as NavTab, label: 'Избранное', icon: Heart },
          { id: 'settings' as NavTab, label: 'Сеть', icon: Settings },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => setTab(item.id)}
              className={`flex flex-col items-center justify-center gap-1 py-1.5 rounded-xl transition-colors ${
                active ? 'text-amber-400' : 'text-slate-400'
              }`}
            >
              <Icon className={`w-5 h-5 ${active ? 'stroke-[2.25]' : ''}`} />
              <span className="text-[10px] font-medium">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Sheets & Modals */}
      {selectedAsset && (
        <FileViewerSheet
          asset={selectedAsset}
          folders={folders}
          onClose={() => setSelectedAsset(null)}
          onUpdated={(updated) => {
            setAssets((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
            setSelectedAsset(updated);
          }}
          onDeleted={(id) => {
            setAssets((prev) => prev.filter((a) => a.id !== id));
          }}
        />
      )}

      {uploadSheetOpen && (
        <UploadSheet
          folders={folders}
          defaultFolder={activeFolder}
          onClose={() => setUploadSheetOpen(false)}
          onQueueFiles={handleQueueFiles}
          onTextCreated={(created) => {
            setAssets((prev) => [created, ...prev]);
            setSelectedAsset(created);
          }}
          onFolderCreated={(folder) => {
            setFolders((prev) => [...prev, folder]);
            setActiveFolder(folder.path);
          }}
        />
      )}

      {/* Done toast for completed uploads */}
      {uploads.some((u) => u.status === 'done') && activeUploads.length === 0 && (
        <div className="fixed toast-above-nav left-4 z-40 px-3.5 py-2 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-xs flex items-center gap-2 backdrop-blur-md">
          <CheckCircle2 className="w-4 h-4" />
          <span>Файлы загружены</span>
          <button
            onClick={() => setUploads([])}
            className="text-slate-400 hover:text-white ml-1"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
};

export default App;
