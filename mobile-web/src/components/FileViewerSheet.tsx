import React, { useEffect, useState } from 'react';
import {
  X,
  Download,
  Share2,
  Heart,
  Trash2,
  FileCode,
  FileText,
  FileArchive,
  File as FileIcon,
  FolderOpen,
  Music,
  Save,
  Copy,
  Check,
  Globe,
  Lock,
  FolderInput,
  ExternalLink,
} from 'lucide-react';
import { ArchiveEntry, MediaAsset, MediaFolder, MediaVisibility } from '../types';
import {
  createSignedShareLink,
  deleteAsset,
  fetchArchiveEntries,
  fetchTextContent,
  toggleFavorite,
  updateAssetMetadata,
  updateAssetVisibility,
  updateTextContent,
} from '../lib/api';
import { resolveMediaUrl } from '../lib/connection';
import { formatBytes, formatDuration, formatRelativeDate } from '../lib/format';

interface FileViewerSheetProps {
  asset: MediaAsset;
  folders: MediaFolder[];
  onClose: () => void;
  onUpdated: (asset: MediaAsset) => void;
  onDeleted: (id: string) => void;
}

export const FileViewerSheet: React.FC<FileViewerSheetProps> = ({
  asset,
  folders,
  onClose,
  onUpdated,
  onDeleted,
}) => {
  const [textContent, setTextContent] = useState<string | null>(null);
  const [textDirty, setTextDirty] = useState(false);
  const [savingText, setSavingText] = useState(false);
  const [isEditingText, setIsEditingText] = useState(false);
  const [copiedText, setCopiedText] = useState(false);
  const [videoOriginal, setVideoOriginal] = useState(false);

  const [archiveInfo, setArchiveInfo] = useState<{
    format: string;
    entryCount: number;
    totalUncompressedBytes: number;
    entries: ArchiveEntry[];
  } | null>(null);

  const [shareFeedback, setShareFeedback] = useState<string | null>(null);
  const [showMoveMenu, setShowMoveMenu] = useState(false);

  useEffect(() => {
    let active = true;
    setTextContent(null);
    setTextDirty(false);
    setIsEditingText(false);
    setArchiveInfo(null);
    setVideoOriginal(false);

    if (asset.kind === 'TEXT') {
      fetchTextContent(asset.id)
        .then((res) => {
          if (active) setTextContent(res.content);
        })
        .catch(() => {
          if (active) setTextContent('Не удалось загрузить содержимое файла.');
        });
    } else if (asset.kind === 'ARCHIVE') {
      fetchArchiveEntries(asset.id)
        .then((res) => {
          if (active) setArchiveInfo(res);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [asset.id, asset.kind]);

  const mediaSrc = resolveMediaUrl(
    asset.kind === 'VIDEO' && videoOriginal ? `/api/media/${asset.id}/file/original` : asset.url,
  );
  const downloadHref = resolveMediaUrl(asset.downloadUrl || `/api/media/${asset.id}/file/original?download=1`);

  const handleShare = async () => {
    try {
      const signed = await createSignedShareLink(asset.id, 86400);
      if (navigator.share) {
        await navigator.share({
          title: asset.title || asset.filename,
          url: signed.fullUrl,
        });
        return;
      }
      await navigator.clipboard.writeText(signed.fullUrl);
      setShareFeedback('Ссылка (24ч) скопирована!');
      setTimeout(() => setShareFeedback(null), 2500);
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        setShareFeedback('Не удалось создать ссылку');
        setTimeout(() => setShareFeedback(null), 2500);
      }
    }
  };

  const handleFavorite = async () => {
    const updated = await toggleFavorite(asset.id);
    onUpdated(updated);
  };

  const handleToggleVisibility = async () => {
    const next: MediaVisibility = asset.visibility === 'PUBLIC' ? 'PRIVATE' : 'PUBLIC';
    const updated = await updateAssetVisibility(asset.id, next);
    onUpdated(updated);
  };

  const handleMoveFolder = async (folderPath: string) => {
    const updated = await updateAssetMetadata(asset.id, { folderPath });
    onUpdated(updated);
    setShowMoveMenu(false);
  };

  const handleSaveText = async () => {
    if (textContent === null) return;
    setSavingText(true);
    try {
      const updated = await updateTextContent(asset.id, textContent);
      setTextDirty(false);
      setIsEditingText(false);
      onUpdated(updated);
    } finally {
      setSavingText(false);
    }
  };

  const handleDelete = async () => {
    if (!confirm(`Удалить «${asset.filename}» с сервера?`)) return;
    await deleteAsset(asset.id);
    onDeleted(asset.id);
    onClose();
  };

  const isPdf = asset.kind === 'DOCUMENT' && (asset.mimeType === 'application/pdf' || asset.filename.toLowerCase().endsWith('.pdf'));

  return (
    <div className="fixed inset-0 z-50 bg-slate-950 flex flex-col">
      {/* Top Bar */}
      <header className="pt-safe px-3 pb-2.5 border-b border-slate-800/80 bg-slate-900/90 backdrop-blur-md flex items-center justify-between gap-2">
        <button
          onClick={onClose}
          className="p-2 rounded-xl bg-slate-800/80 text-slate-200 active:scale-95"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="min-w-0 flex-1 text-center">
          <div className="text-sm font-semibold text-white truncate">
            {asset.title || asset.filename}
          </div>
          <div className="text-[11px] text-slate-400 font-mono truncate">
            /{asset.folderPath} • {formatBytes(asset.sizeBytes)}
          </div>
        </div>

        <button
          onClick={handleFavorite}
          className="p-2 rounded-xl bg-slate-800/80 text-slate-200 active:scale-95"
        >
          <Heart className={`w-5 h-5 ${asset.isFavorite ? 'text-rose-500 fill-rose-500' : ''}`} />
        </button>
      </header>

      {/* Main Viewer Canvas */}
      <main className="flex-1 overflow-y-auto flex flex-col items-center justify-center p-4 bg-slate-950 relative">
        {shareFeedback && (
          <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-emerald-500 text-slate-950 text-xs font-semibold shadow-lg">
            {shareFeedback}
          </div>
        )}

        {asset.kind === 'IMAGE' && (
          <img
            src={mediaSrc}
            alt={asset.filename}
            className="max-h-full max-w-full object-contain rounded-xl shadow-2xl"
          />
        )}

        {asset.kind === 'VIDEO' && (
          <div className="w-full max-w-2xl space-y-3">
            <video
              key={mediaSrc}
              src={mediaSrc}
              poster={asset.thumbnailUrl ? resolveMediaUrl(asset.thumbnailUrl) : undefined}
              controls
              playsInline
              className="w-full max-h-[65vh] rounded-2xl bg-black border border-slate-800 shadow-2xl"
            />
            <div className="flex items-center justify-between text-xs text-slate-400 px-1">
              <span className="font-mono">
                {asset.codec || 'video'} {asset.durationMs ? `• ${formatDuration(asset.durationMs)}` : ''}
              </span>
              <button
                onClick={() => setVideoOriginal((v) => !v)}
                className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-amber-300 font-mono text-[11px]"
              >
                {videoOriginal ? 'Качество: Оригинал' : 'Качество: 720p (быстро)'}
              </button>
            </div>
          </div>
        )}

        {asset.kind === 'AUDIO' && (
          <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-3xl p-6 space-y-5 shadow-2xl">
            <div className="flex items-center gap-3.5">
              <div className="w-14 h-14 rounded-2xl bg-cyan-500/15 text-cyan-400 flex items-center justify-center shrink-0">
                <Music className="w-7 h-7" />
              </div>
              <div className="min-w-0">
                <div className="text-base font-semibold text-white truncate">{asset.title || asset.filename}</div>
                <div className="text-xs text-slate-400 font-mono">
                  {asset.codec || asset.mimeType} {asset.durationMs ? `• ${formatDuration(asset.durationMs)}` : ''}
                </div>
              </div>
            </div>
            {Array.isArray(asset.waveformPeaks) && asset.waveformPeaks.length > 0 && (
              <div className="flex items-end gap-0.5 h-20 bg-slate-950 rounded-2xl p-3 border border-slate-800">
                {asset.waveformPeaks.map((p, i) => (
                  <span
                    key={i}
                    className="flex-1 bg-gradient-to-t from-cyan-500 to-sky-300 rounded-full"
                    style={{ height: `${Math.max(8, p)}%` }}
                  />
                ))}
              </div>
            )}
            <audio src={mediaSrc} controls className="w-full" />
          </div>
        )}

        {asset.kind === 'TEXT' && (
          <div className="w-full h-full flex flex-col bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="px-3.5 py-2.5 border-b border-slate-800 flex items-center justify-between gap-2 bg-slate-900">
              <span className="text-xs font-mono text-emerald-300 flex items-center gap-1.5 truncate">
                <FileCode className="w-4 h-4 shrink-0" />
                {asset.metadata?.language || 'text'} • {asset.metadata?.lineCount ?? '?'} строк
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  onClick={() => {
                    if (textContent !== null) {
                      navigator.clipboard.writeText(textContent);
                      setCopiedText(true);
                      setTimeout(() => setCopiedText(false), 1800);
                    }
                  }}
                  className="p-1.5 rounded-lg bg-slate-800 text-slate-300"
                >
                  {copiedText ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                </button>
                {!isEditingText ? (
                  <button
                    onClick={() => setIsEditingText(true)}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 text-amber-300 text-xs font-medium"
                  >
                    Править
                  </button>
                ) : (
                  <button
                    onClick={handleSaveText}
                    disabled={savingText || !textDirty}
                    className="px-3 py-1.5 rounded-lg bg-emerald-500 text-slate-950 text-xs font-semibold flex items-center gap-1 disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{savingText ? '...' : 'Сохранить'}</span>
                  </button>
                )}
              </div>
            </div>

            {isEditingText ? (
              <textarea
                value={textContent ?? ''}
                onChange={(e) => {
                  setTextContent(e.target.value);
                  setTextDirty(true);
                }}
                spellCheck={false}
                className="flex-1 w-full bg-slate-950 text-slate-100 font-mono text-xs p-4 focus:outline-none resize-none leading-relaxed"
              />
            ) : (
              <pre className="flex-1 w-full bg-slate-950 text-slate-200 font-mono text-xs p-4 overflow-auto whitespace-pre-wrap break-words leading-relaxed select-text">
                {textContent ?? 'Загрузка...'}
              </pre>
            )}
          </div>
        )}

        {asset.kind === 'DOCUMENT' && (
          isPdf ? (
            <div className="w-full h-full flex flex-col gap-2">
              <iframe
                src={mediaSrc}
                title={asset.filename}
                className="w-full flex-1 min-h-[60vh] rounded-2xl border border-slate-800 bg-white"
              />
              <a
                href={mediaSrc}
                target="_blank"
                rel="noreferrer"
                className="text-center text-xs text-sky-400 flex items-center justify-center gap-1 py-1"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Открыть PDF в системном просмотрщике</span>
              </a>
            </div>
          ) : (
            <div className="w-full max-w-sm bg-slate-900 border border-slate-800 rounded-3xl p-6 text-center space-y-3">
              <FileText className="w-14 h-14 text-sky-400 mx-auto" />
              <div className="text-sm font-semibold text-white break-all">{asset.filename}</div>
              <div className="text-xs text-slate-400 font-mono">
                {asset.mimeType} • {formatBytes(asset.sizeBytes)}
              </div>
              <div className="text-[11px] text-slate-500">Загружен {formatRelativeDate(asset.createdAt)}</div>
            </div>
          )
        )}

        {asset.kind === 'ARCHIVE' && (
          <div className="w-full h-full flex flex-col bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold text-orange-300">
                <FileArchive className="w-4 h-4" />
                <span>Содержимое архива</span>
              </div>
              {archiveInfo && (
                <span className="text-[11px] font-mono text-slate-400">
                  {archiveInfo.entryCount} шт • {formatBytes(archiveInfo.totalUncompressedBytes)}
                </span>
              )}
            </div>
            <div className="flex-1 overflow-y-auto p-2.5 space-y-1">
              {!archiveInfo ? (
                <div className="text-xs text-slate-400 text-center py-8">Чтение оглавления...</div>
              ) : archiveInfo.entries.length === 0 ? (
                <div className="text-xs text-slate-400 text-center py-8 px-4">
                  Предпросмотр содержимого доступен для ZIP / TAR / TAR.GZ. Для этого формата скачайте архив целиком.
                </div>
              ) : (
                archiveInfo.entries.map((entry) => (
                  <div
                    key={entry.path}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-950/70 border border-slate-800/60"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {entry.isDirectory ? (
                        <FolderOpen className="w-4 h-4 text-amber-400 shrink-0" />
                      ) : (
                        <FileIcon className="w-4 h-4 text-slate-400 shrink-0" />
                      )}
                      <span className="text-xs font-mono text-slate-200 truncate">{entry.path}</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {!entry.isDirectory && (
                        <span className="text-[10px] font-mono text-slate-400">
                          {formatBytes(entry.size)}
                        </span>
                      )}
                      {!entry.isDirectory && archiveInfo.format === 'zip' && !entry.encrypted && (
                        <a
                          href={resolveMediaUrl(
                            `/api/assets/${asset.id}/archive-entry?path=${encodeURIComponent(entry.path)}`,
                          )}
                          className="p-1.5 rounded-lg bg-amber-500/15 text-amber-300"
                          title="Скачать этот файл"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </a>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {asset.kind === 'BINARY' && (
          <div className="w-full max-w-sm bg-slate-900 border border-slate-800 rounded-3xl p-6 text-center space-y-3">
            <FileIcon className="w-14 h-14 text-violet-400 mx-auto" />
            <div className="text-sm font-semibold text-white break-all">{asset.filename}</div>
            <div className="text-xs text-slate-400 font-mono">
              {asset.mimeType} • {formatBytes(asset.sizeBytes)}
            </div>
            {asset.checksumSha256 && (
              <div className="text-[10px] font-mono text-slate-500 bg-slate-950 p-2.5 rounded-xl break-all">
                SHA-256: {asset.checksumSha256.slice(0, 32)}…
              </div>
            )}
          </div>
        )}
      </main>

      {/* Move Folder Picker Drawer */}
      {showMoveMenu && (
        <div className="px-4 py-3 border-t border-slate-800 bg-slate-900 space-y-2 max-h-56 overflow-y-auto">
          <div className="text-xs font-semibold text-slate-300">Переместить в папку:</div>
          <div className="flex flex-wrap gap-2">
            {folders.map((f) => (
              <button
                key={f.id}
                onClick={() => handleMoveFolder(f.path)}
                className={`px-3 py-1.5 rounded-xl text-xs border ${
                  f.path === asset.folderPath
                    ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                    : 'border-slate-800 bg-slate-950 text-slate-300'
                }`}
              >
                {f.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Bottom Action Bar */}
      <footer className="pb-safe px-3 pt-2.5 border-t border-slate-800 bg-slate-900/95 grid grid-cols-5 gap-1.5 text-[10px] text-slate-300">
        <a
          href={downloadHref}
          download={asset.filename}
          className="flex flex-col items-center justify-center gap-1 py-2 rounded-xl bg-slate-800/80 active:bg-slate-700"
        >
          <Download className="w-4 h-4 text-amber-400" />
          <span>Скачать</span>
        </a>
        <button
          onClick={handleShare}
          className="flex flex-col items-center justify-center gap-1 py-2 rounded-xl bg-slate-800/80 active:bg-slate-700"
        >
          <Share2 className="w-4 h-4 text-sky-400" />
          <span>Ссылка</span>
        </button>
        <button
          onClick={() => setShowMoveMenu((v) => !v)}
          className="flex flex-col items-center justify-center gap-1 py-2 rounded-xl bg-slate-800/80 active:bg-slate-700"
        >
          <FolderInput className="w-4 h-4 text-emerald-400" />
          <span>Папка</span>
        </button>
        <button
          onClick={handleToggleVisibility}
          className="flex flex-col items-center justify-center gap-1 py-2 rounded-xl bg-slate-800/80 active:bg-slate-700"
        >
          {asset.visibility === 'PUBLIC' ? (
            <Globe className="w-4 h-4 text-emerald-400" />
          ) : (
            <Lock className="w-4 h-4 text-slate-400" />
          )}
          <span>{asset.visibility === 'PUBLIC' ? 'Public' : 'Private'}</span>
        </button>
        <button
          onClick={handleDelete}
          className="flex flex-col items-center justify-center gap-1 py-2 rounded-xl bg-rose-500/10 text-rose-300 active:bg-rose-500/20"
        >
          <Trash2 className="w-4 h-4" />
          <span>Удалить</span>
        </button>
      </footer>
    </div>
  );
};
