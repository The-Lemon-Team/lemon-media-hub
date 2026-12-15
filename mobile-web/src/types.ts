export type MediaKind = 'IMAGE' | 'VIDEO' | 'AUDIO' | 'DOCUMENT' | 'TEXT' | 'ARCHIVE' | 'BINARY';
export type MediaVisibility = 'PRIVATE' | 'SCOPED' | 'PUBLIC';
export type ProcessingStatus = 'PENDING' | 'PROCESSING' | 'READY' | 'FAILED';

export interface MediaFolder {
  id: string;
  name: string;
  path: string;
  parentId?: string | null;
  icon?: string | null;
  color?: string | null;
  defaultVisibility: MediaVisibility;
  assetsCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface MediaVariant {
  id: string;
  variantType: string;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  url: string;
}

export interface MediaAsset {
  id: string;
  kind: MediaKind;
  title?: string | null;
  description?: string | null;
  url: string;
  downloadUrl?: string;
  thumbnailUrl: string | null;
  filename: string;
  originalFilename?: string;
  folderId?: string | null;
  folderPath: string;
  mimeType: string;
  sizeBytes: number;
  checksumSha256?: string | null;
  metadata?: Record<string, any> | null;
  width: number | null;
  height: number | null;
  aspectRatio: string;
  durationMs?: number | null;
  codec?: string | null;
  waveformPeaks?: number[] | null;
  processingStatus: ProcessingStatus;
  processingError?: string | null;
  visibility: MediaVisibility;
  tags: string[];
  isFavorite: boolean;
  usageCount: number;
  variants?: MediaVariant[];
  createdAt: string;
  updatedAt: string;
}

export interface EndpointProfile {
  name: string;
  url: string;
  lan: boolean;
}

export interface EndpointProbe {
  name: string;
  url: string;
  lan: boolean;
  ok: boolean;
  instanceId?: string | null;
  latencyMs?: number | null;
  error?: string | null;
}

export interface ConnectionState {
  mode: 'lan' | 'tailscale' | 'custom' | 'offline';
  activeUrl: string | null;
  activeName: string | null;
  latencyMs: number | null;
  instanceId: string | null;
  isTauri: boolean;
  probes: EndpointProbe[];
  lastCheckedAt: string | null;
}

export interface StorageStats {
  totalAssets: number;
  totalUsedBytes: number;
  disk: {
    totalBytes: number | null;
    freeBytes: number | null;
    availableBytes: number | null;
    uploadsRoot: string;
  };
  byKind: Array<{ kind: MediaKind; count: number; bytes: number }>;
  byFolder: Array<{ folderPath: string; count: number; bytes: number }>;
}

export interface ArchiveEntry {
  path: string;
  size: number;
  compressedSize: number;
  isDirectory: boolean;
  encrypted: boolean;
}

export interface UploadTask {
  id: string;
  filename: string;
  sizeBytes: number;
  folderPath: string;
  progress: number;
  status: 'queued' | 'uploading' | 'done' | 'error';
  error?: string;
  file?: File;
}
