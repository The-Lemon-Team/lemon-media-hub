import React, { useRef, useState } from 'react';
import { X, Upload, Camera, FilePlus2, FolderPlus, Loader2 } from 'lucide-react';
import { MediaAsset, MediaFolder } from '../types';
import { createFolder, createTextFile } from '../lib/api';

interface UploadSheetProps {
  folders: MediaFolder[];
  defaultFolder: string;
  onClose: () => void;
  onQueueFiles: (files: File[], folderPath: string) => void;
  onTextCreated: (asset: MediaAsset) => void;
  onFolderCreated: (folder: MediaFolder) => void;
}

export const UploadSheet: React.FC<UploadSheetProps> = ({
  folders,
  defaultFolder,
  onClose,
  onQueueFiles,
  onTextCreated,
  onFolderCreated,
}) => {
  const [mode, setMode] = useState<'menu' | 'note' | 'folder'>('menu');
  const [targetFolder, setTargetFolder] = useState(
    defaultFolder === 'all' ? 'inbox' : defaultFolder,
  );

  // New text note state
  const [noteName, setNoteName] = useState(`note-${new Date().toISOString().slice(0, 10)}.md`);
  const [noteContent, setNoteContent] = useState('');
  const [savingNote, setSavingNote] = useState(false);

  // New folder state
  const [folderName, setFolderName] = useState('');
  const [savingFolder, setSavingFolder] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);

  const handleFilesSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files ? Array.from(e.target.files) : [];
    if (list.length > 0) {
      onQueueFiles(list, targetFolder);
      onClose();
    }
  };

  const handleSaveNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteName.trim()) return;
    setSavingNote(true);
    try {
      const asset = await createTextFile({
        filename: noteName.trim(),
        content: noteContent,
        folderPath: targetFolder || 'notes',
      });
      onTextCreated(asset);
      onClose();
    } catch (err: any) {
      alert(err.message || 'Ошибка создания заметки');
    } finally {
      setSavingNote(false);
    }
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!folderName.trim()) return;
    setSavingFolder(true);
    try {
      const slug = folderName
        .toLowerCase()
        .trim()
        .replace(/[\s_]+/g, '-')
        .replace(/[^a-z0-9-]/g, '') || `folder-${Date.now().toString(36)}`;
      const folder = await createFolder({
        name: folderName.trim(),
        path: slug,
        color: '#f59e0b',
      });
      onFolderCreated(folder);
      onClose();
    } catch (err: any) {
      alert(err.message || 'Ошибка создания папки');
    } finally {
      setSavingFolder(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end justify-center" onClick={onClose}>
      <div
        className="w-full max-w-lg bg-slate-900 border-t border-slate-800 rounded-t-3xl p-5 pb-safe space-y-4 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-white">
            {mode === 'menu'
              ? 'Добавить в хранилище'
              : mode === 'note'
                ? 'Новый текстовый файл'
                : 'Новая папка'}
          </h3>
          <button onClick={onClose} className="p-1.5 rounded-xl bg-slate-800 text-slate-400">
            <X className="w-4 h-4" />
          </button>
        </div>

        {mode !== 'folder' && (
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Папка назначения</label>
            <select
              value={targetFolder}
              onChange={(e) => setTargetFolder(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-200"
            >
              {folders.map((f) => (
                <option key={f.id} value={f.path}>
                  {f.name} (/{f.path})
                </option>
              ))}
            </select>
          </div>
        )}

        {mode === 'menu' && (
          <div className="grid grid-cols-2 gap-3 pt-1">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={handleFilesSelected}
            />
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*,video/*"
              capture="environment"
              className="hidden"
              onChange={handleFilesSelected}
            />

            <button
              onClick={() => fileInputRef.current?.click()}
              className="p-4 rounded-2xl bg-amber-500/15 border border-amber-500/30 text-left space-y-2 active:scale-[0.98] transition-transform"
            >
              <Upload className="w-6 h-6 text-amber-400" />
              <div>
                <div className="text-sm font-semibold text-white">Любые файлы</div>
                <div className="text-[11px] text-slate-400">Фото, видео, PDF, ZIP, код…</div>
              </div>
            </button>

            <button
              onClick={() => cameraInputRef.current?.click()}
              className="p-4 rounded-2xl bg-rose-500/15 border border-rose-500/30 text-left space-y-2 active:scale-[0.98] transition-transform"
            >
              <Camera className="w-6 h-6 text-rose-400" />
              <div>
                <div className="text-sm font-semibold text-white">Камера</div>
                <div className="text-[11px] text-slate-400">Снять фото / видео сразу</div>
              </div>
            </button>

            <button
              onClick={() => {
                setTargetFolder('notes');
                setMode('note');
              }}
              className="p-4 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-left space-y-2 active:scale-[0.98] transition-transform"
            >
              <FilePlus2 className="w-6 h-6 text-emerald-400" />
              <div>
                <div className="text-sm font-semibold text-white">Текст / Заметка</div>
                <div className="text-[11px] text-slate-400">Создать .md / .txt / .json</div>
              </div>
            </button>

            <button
              onClick={() => setMode('folder')}
              className="p-4 rounded-2xl bg-sky-500/15 border border-sky-500/30 text-left space-y-2 active:scale-[0.98] transition-transform"
            >
              <FolderPlus className="w-6 h-6 text-sky-400" />
              <div>
                <div className="text-sm font-semibold text-white">Новая папка</div>
                <div className="text-[11px] text-slate-400">Создать каталог хранения</div>
              </div>
            </button>
          </div>
        )}

        {mode === 'note' && (
          <form onSubmit={handleSaveNote} className="space-y-3">
            <input
              type="text"
              value={noteName}
              onChange={(e) => setNoteName(e.target.value)}
              placeholder="Имя файла (например, ideas.md)"
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-slate-100"
            />
            <textarea
              rows={7}
              value={noteContent}
              onChange={(e) => setNoteContent(e.target.value)}
              placeholder="Введите текст, Markdown или JSON..."
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-slate-100 resize-none"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setMode('menu')}
                className="flex-1 py-2.5 rounded-xl bg-slate-800 text-slate-300 text-xs font-medium"
              >
                Назад
              </button>
              <button
                type="submit"
                disabled={savingNote}
                className="flex-1 py-2.5 rounded-xl bg-emerald-500 text-slate-950 text-xs font-semibold flex items-center justify-center gap-1.5"
              >
                {savingNote && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Сохранить файл</span>
              </button>
            </div>
          </form>
        )}

        {mode === 'folder' && (
          <form onSubmit={handleCreateFolder} className="space-y-3">
            <input
              type="text"
              value={folderName}
              onChange={(e) => setFolderName(e.target.value)}
              placeholder="Название папки (например, Проекты 2026)"
              autoFocus
              className="w-full px-3.5 py-3 rounded-xl bg-slate-950 border border-slate-800 text-sm text-slate-100"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setMode('menu')}
                className="flex-1 py-2.5 rounded-xl bg-slate-800 text-slate-300 text-xs font-medium"
              >
                Назад
              </button>
              <button
                type="submit"
                disabled={savingFolder || !folderName.trim()}
                className="flex-1 py-2.5 rounded-xl bg-amber-500 text-slate-950 text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                {savingFolder && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Создать папку</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
