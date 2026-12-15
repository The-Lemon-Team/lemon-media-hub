import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MediaKind, VariantType } from '@prisma/client';
import { randomUUID } from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as sharpPkg from 'sharp';

const sharp: any = (sharpPkg as any).default || sharpPkg;

export interface SavedVariantFile {
  variantType: VariantType;
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
}

export interface ImageProcessingResult {
  width: number | null;
  height: number | null;
  mimeType: string;
  sizeBytes: number;
  variants: SavedVariantFile[];
}

const IMAGE_EXTS = new Set([
  '.jpg', '.jpeg', '.jfif', '.png', '.webp', '.gif', '.svg', '.avif', '.bmp', '.tiff', '.tif', '.ico', '.heic', '.heif',
]);
const VIDEO_EXTS = new Set([
  '.mp4', '.webm', '.mov', '.mkv', '.avi', '.m4v', '.3gp', '.ts', '.ogv', '.wmv', '.flv',
]);
const AUDIO_EXTS = new Set([
  '.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac', '.opus', '.amr', '.aiff', '.wma', '.mid', '.midi',
]);
const DOCUMENT_EXTS = new Set([
  '.pdf', '.doc', '.docx', '.odt', '.rtf', '.xls', '.xlsx', '.ods', '.ppt', '.pptx', '.odp', '.epub', '.fb2', '.djvu',
]);
const TEXT_EXTS = new Set([
  '.txt', '.md', '.mdx', '.log', '.rst', '.org', '.tex',
  '.json', '.jsonc', '.yaml', '.yml', '.toml', '.xml', '.ini', '.env', '.conf', '.cfg', '.properties',
  '.csv', '.tsv',
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.rs', '.go', '.java', '.kt', '.kts',
  '.c', '.cpp', '.cc', '.h', '.hpp', '.cs', '.php', '.rb', '.swift', '.dart', '.lua',
  '.sh', '.bash', '.zsh', '.ps1', '.bat', '.cmd', '.sql', '.html', '.htm', '.css', '.scss', '.less',
  '.prisma', '.graphql', '.gql', '.dockerfile', '.gitignore', '.editorconfig',
]);
const ARCHIVE_EXTS = new Set([
  '.zip', '.tar', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar', '.zst', '.lz4', '.apk', '.jar', '.war', '.whl', '.iso', '.cab',
]);

@Injectable()
export class StorageService implements OnModuleInit {
  private readonly logger = new Logger(StorageService.name);
  readonly uploadsRoot: string;
  readonly tmpDir: string;
  readonly originalsDir: string;
  readonly variantsDir: string;

  constructor(private readonly config: ConfigService) {
    this.uploadsRoot = path.resolve(
      this.config.get<string>('UPLOAD_DIR') || path.join(process.cwd(), 'uploads'),
    );
    this.tmpDir = path.join(this.uploadsRoot, 'tmp');
    this.originalsDir = path.join(this.uploadsRoot, 'originals');
    this.variantsDir = path.join(this.uploadsRoot, 'variants');
  }

  async onModuleInit() {
    await this.ensureDirectories();
  }

  async ensureDirectories() {
    await fs.mkdir(this.uploadsRoot, { recursive: true });
    await fs.mkdir(this.tmpDir, { recursive: true });
    await fs.mkdir(this.originalsDir, { recursive: true });
    await fs.mkdir(this.variantsDir, { recursive: true });
    this.logger.log(`Local disk storage ready at: ${this.uploadsRoot}`);
  }

  resolveStoragePath(storageKey: string): string {
    const clean = storageKey.replace(/\\/g, '/').replace(/^\/+/, '');
    const resolved = path.resolve(this.uploadsRoot, clean);
    if (resolved !== this.uploadsRoot && !resolved.startsWith(this.uploadsRoot + path.sep)) {
      throw new BadRequestException('Invalid storage key path');
    }
    return resolved;
  }

  toStorageKey(absPath: string): string {
    const rel = path.relative(this.uploadsRoot, absPath).replace(/\\/g, '/');
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new BadRequestException('Path escapes uploads root');
    }
    return rel;
  }

  detectMediaKind(mimeType: string | undefined, originalName: string): MediaKind {
    const mime = (mimeType || '').toLowerCase().split(';')[0].trim();
    const lowerName = (originalName || '').toLowerCase();
    const baseName = path.basename(lowerName);
    const ext = path.extname(lowerName);

    if (lowerName.endsWith('.tar.gz') || lowerName.endsWith('.tar.bz2') || lowerName.endsWith('.tar.xz')) {
      return MediaKind.ARCHIVE;
    }
    if (mime.startsWith('image/') || IMAGE_EXTS.has(ext)) return MediaKind.IMAGE;
    if (mime.startsWith('video/') || VIDEO_EXTS.has(ext)) return MediaKind.VIDEO;
    if (mime.startsWith('audio/') || AUDIO_EXTS.has(ext)) return MediaKind.AUDIO;
    if (
      ARCHIVE_EXTS.has(ext) ||
      mime === 'application/zip' ||
      mime === 'application/x-zip-compressed' ||
      mime === 'application/gzip' ||
      mime === 'application/x-tar' ||
      mime === 'application/x-7z-compressed' ||
      mime === 'application/vnd.rar' ||
      mime === 'application/x-rar-compressed' ||
      mime === 'application/vnd.android.package-archive'
    ) {
      return MediaKind.ARCHIVE;
    }
    if (
      DOCUMENT_EXTS.has(ext) ||
      mime === 'application/pdf' ||
      mime === 'application/msword' ||
      mime === 'application/rtf' ||
      mime === 'application/epub+zip' ||
      mime.startsWith('application/vnd.openxmlformats-officedocument') ||
      mime.startsWith('application/vnd.ms-') ||
      mime.startsWith('application/vnd.oasis.opendocument')
    ) {
      return MediaKind.DOCUMENT;
    }
    if (
      TEXT_EXTS.has(ext) ||
      baseName === 'dockerfile' ||
      baseName === 'makefile' ||
      baseName === 'readme' ||
      baseName === 'license' ||
      baseName.startsWith('.env') ||
      mime.startsWith('text/') ||
      mime === 'application/json' ||
      mime === 'application/xml' ||
      mime === 'application/javascript' ||
      mime === 'application/typescript' ||
      mime === 'application/x-yaml' ||
      mime === 'application/yaml' ||
      mime === 'application/toml' ||
      mime === 'application/sql' ||
      mime === 'application/x-sh'
    ) {
      return MediaKind.TEXT;
    }
    return MediaKind.BINARY;
  }

  defaultFolderForKind(kind: MediaKind): string {
    switch (kind) {
      case MediaKind.IMAGE:
        return 'covers';
      case MediaKind.VIDEO:
        return 'videos';
      case MediaKind.AUDIO:
        return 'audio';
      case MediaKind.DOCUMENT:
        return 'documents';
      case MediaKind.TEXT:
        return 'notes';
      case MediaKind.ARCHIVE:
        return 'archives';
      case MediaKind.BINARY:
      default:
        return 'files';
    }
  }

  guessMimeType(filename: string, fallback = 'application/octet-stream'): string {
    const lower = filename.toLowerCase();
    if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) return 'application/gzip';
    const ext = path.extname(lower);
    const map: Record<string, string> = {
      // Images
      '.webp': 'image/webp',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.jfif': 'image/jpeg',
      '.gif': 'image/gif',
      '.svg': 'image/svg+xml',
      '.avif': 'image/avif',
      '.bmp': 'image/bmp',
      '.tiff': 'image/tiff',
      '.tif': 'image/tiff',
      '.ico': 'image/x-icon',
      '.heic': 'image/heic',
      '.heif': 'image/heif',
      // Video
      '.mp4': 'video/mp4',
      '.webm': 'video/webm',
      '.mov': 'video/quicktime',
      '.mkv': 'video/x-matroska',
      '.avi': 'video/x-msvideo',
      '.m4v': 'video/x-m4v',
      '.3gp': 'video/3gpp',
      '.ogv': 'video/ogg',
      '.wmv': 'video/x-ms-wmv',
      // Audio
      '.mp3': 'audio/mpeg',
      '.wav': 'audio/wav',
      '.ogg': 'audio/ogg',
      '.m4a': 'audio/mp4',
      '.aac': 'audio/aac',
      '.flac': 'audio/flac',
      '.opus': 'audio/opus',
      '.amr': 'audio/amr',
      '.aiff': 'audio/aiff',
      '.wma': 'audio/x-ms-wma',
      // Documents
      '.pdf': 'application/pdf',
      '.doc': 'application/msword',
      '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      '.odt': 'application/vnd.oasis.opendocument.text',
      '.rtf': 'application/rtf',
      '.xls': 'application/vnd.ms-excel',
      '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
      '.ppt': 'application/vnd.ms-powerpoint',
      '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      '.odp': 'application/vnd.oasis.opendocument.presentation',
      '.epub': 'application/epub+zip',
      // Text & Code
      '.txt': 'text/plain; charset=utf-8',
      '.md': 'text/markdown; charset=utf-8',
      '.mdx': 'text/markdown; charset=utf-8',
      '.log': 'text/plain; charset=utf-8',
      '.rst': 'text/plain; charset=utf-8',
      '.org': 'text/plain; charset=utf-8',
      '.tex': 'application/x-tex',
      '.json': 'application/json; charset=utf-8',
      '.jsonc': 'application/json; charset=utf-8',
      '.yaml': 'application/yaml; charset=utf-8',
      '.yml': 'application/yaml; charset=utf-8',
      '.toml': 'application/toml; charset=utf-8',
      '.xml': 'application/xml; charset=utf-8',
      '.ini': 'text/plain; charset=utf-8',
      '.env': 'text/plain; charset=utf-8',
      '.conf': 'text/plain; charset=utf-8',
      '.csv': 'text/csv; charset=utf-8',
      '.tsv': 'text/tab-separated-values; charset=utf-8',
      '.ts': 'text/typescript; charset=utf-8',
      '.tsx': 'text/typescript; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.jsx': 'text/javascript; charset=utf-8',
      '.mjs': 'text/javascript; charset=utf-8',
      '.cjs': 'text/javascript; charset=utf-8',
      '.py': 'text/x-python; charset=utf-8',
      '.rs': 'text/x-rust; charset=utf-8',
      '.go': 'text/x-go; charset=utf-8',
      '.java': 'text/x-java-source; charset=utf-8',
      '.kt': 'text/x-kotlin; charset=utf-8',
      '.c': 'text/x-c; charset=utf-8',
      '.cpp': 'text/x-c++src; charset=utf-8',
      '.h': 'text/x-c; charset=utf-8',
      '.cs': 'text/x-csharp; charset=utf-8',
      '.sh': 'text/x-shellscript; charset=utf-8',
      '.ps1': 'text/plain; charset=utf-8',
      '.sql': 'application/sql; charset=utf-8',
      '.html': 'text/html; charset=utf-8',
      '.htm': 'text/html; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.scss': 'text/x-scss; charset=utf-8',
      '.prisma': 'text/plain; charset=utf-8',
      '.graphql': 'application/graphql; charset=utf-8',
      // Archives
      '.zip': 'application/zip',
      '.tar': 'application/x-tar',
      '.gz': 'application/gzip',
      '.bz2': 'application/x-bzip2',
      '.xz': 'application/x-xz',
      '.7z': 'application/x-7z-compressed',
      '.rar': 'application/vnd.rar',
      '.zst': 'application/zstd',
      '.apk': 'application/vnd.android.package-archive',
      '.jar': 'application/java-archive',
      '.iso': 'application/x-iso9660-image',
      // Common binaries
      '.sqlite': 'application/vnd.sqlite3',
      '.db': 'application/octet-stream',
      '.glb': 'model/gltf-binary',
      '.gltf': 'model/gltf+json',
      '.stl': 'model/stl',
      '.woff2': 'font/woff2',
      '.ttf': 'font/ttf',
      '.otf': 'font/otf',
    };
    return map[ext] || fallback;
  }

  async getDiskStats(): Promise<{
    totalBytes: number | null;
    freeBytes: number | null;
    availableBytes: number | null;
    uploadsRoot: string;
  }> {
    try {
      const stats = await fs.statfs(this.uploadsRoot);
      const bsize = Number(stats.bsize || 0);
      return {
        totalBytes: bsize * Number(stats.blocks || 0),
        freeBytes: bsize * Number(stats.bfree || 0),
        availableBytes: bsize * Number(stats.bavail || 0),
        uploadsRoot: this.uploadsRoot,
      };
    } catch {
      return {
        totalBytes: null,
        freeBytes: null,
        availableBytes: null,
        uploadsRoot: this.uploadsRoot,
      };
    }
  }

  async ensureAssetVariantDir(assetId: string): Promise<string> {
    const dir = path.join(this.variantsDir, assetId);
    await fs.mkdir(dir, { recursive: true });
    return dir;
  }

  async moveTempToOriginal(
    tmpPath: string,
    assetId: string,
    originalName: string,
  ): Promise<{ storageKey: string; absPath: string; sizeBytes: number; ext: string }> {
    await this.ensureDirectories();
    const now = new Date();
    const monthFolder = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    const destDir = path.join(this.originalsDir, monthFolder);
    await fs.mkdir(destDir, { recursive: true });

    const ext = path.extname(originalName) || '.bin';
    const destPath = path.join(destDir, `${assetId}-original${ext}`);

    try {
      await fs.rename(tmpPath, destPath);
    } catch {
      await fs.copyFile(tmpPath, destPath);
      await fs.unlink(tmpPath).catch(() => {});
    }

    const stat = await fs.stat(destPath);
    return {
      storageKey: this.toStorageKey(destPath),
      absPath: destPath,
      sizeBytes: stat.size,
      ext,
    };
  }

  async saveBufferAsOriginal(
    buffer: Buffer,
    assetId: string,
    originalName: string,
  ): Promise<{ storageKey: string; absPath: string; sizeBytes: number }> {
    await this.ensureDirectories();
    const tmpPath = path.join(this.tmpDir, `${randomUUID()}${path.extname(originalName) || '.bin'}`);
    await fs.writeFile(tmpPath, buffer);
    return this.moveTempToOriginal(tmpPath, assetId, originalName);
  }

  async processImageFile(
    sourcePath: string,
    assetId: string,
    originalName: string,
    mimeType: string,
  ): Promise<ImageProcessingResult> {
    const buffer = await fs.readFile(sourcePath);
    const isSvg = mimeType === 'image/svg+xml' || originalName.toLowerCase().endsWith('.svg');

    if (isSvg) {
      return {
        width: 1280,
        height: 720,
        mimeType: 'image/svg+xml',
        sizeBytes: buffer.length,
        variants: [],
      };
    }

    const variantDir = await this.ensureAssetVariantDir(assetId);
    const variants: SavedVariantFile[] = [];

    try {
      const baseSharp = sharp(buffer).rotate();
      const metadata = await baseSharp.metadata();

      const optimized = await sharp(buffer).rotate().webp({ quality: 90, effort: 4 }).toBuffer();
      const fullPath = path.join(variantDir, `${assetId}.webp`);
      await fs.writeFile(fullPath, optimized);

      variants.push({
        variantType: VariantType.FULL_WEBP,
        storageKey: this.toStorageKey(fullPath),
        mimeType: 'image/webp',
        sizeBytes: optimized.length,
        width: metadata.width || null,
        height: metadata.height || null,
      });

      const thumb = await sharp(buffer)
        .rotate()
        .resize({ width: 360, withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer();
      const thumbMeta = await sharp(thumb).metadata();
      const thumbPath = path.join(variantDir, `${assetId}-thumb.webp`);
      await fs.writeFile(thumbPath, thumb);

      variants.push({
        variantType: VariantType.THUMB_360,
        storageKey: this.toStorageKey(thumbPath),
        mimeType: 'image/webp',
        sizeBytes: thumb.length,
        width: thumbMeta.width || 360,
        height: thumbMeta.height || null,
      });

      return {
        width: metadata.width || null,
        height: metadata.height || null,
        mimeType: 'image/webp',
        sizeBytes: optimized.length,
        variants,
      };
    } catch (err: any) {
      this.logger.warn(`Sharp optimization fallback for ${originalName}: ${err.message}`);
      return {
        width: null,
        height: null,
        mimeType: mimeType || this.guessMimeType(originalName),
        sizeBytes: buffer.length,
        variants: [],
      };
    }
  }

  async generateThumbnailFromImageFile(
    imagePath: string,
    assetId: string,
  ): Promise<SavedVariantFile | null> {
    try {
      const variantDir = await this.ensureAssetVariantDir(assetId);
      const thumb = await sharp(imagePath)
        .rotate()
        .resize({ width: 360, withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer();
      const thumbMeta = await sharp(thumb).metadata();
      const thumbPath = path.join(variantDir, `${assetId}-thumb.webp`);
      await fs.writeFile(thumbPath, thumb);

      return {
        variantType: VariantType.THUMB_360,
        storageKey: this.toStorageKey(thumbPath),
        mimeType: 'image/webp',
        sizeBytes: thumb.length,
        width: thumbMeta.width || 360,
        height: thumbMeta.height || null,
      };
    } catch (err: any) {
      this.logger.warn(`Failed to generate thumbnail from ${imagePath}: ${err.message}`);
      return null;
    }
  }

  async deleteStorageKeys(storageKeys: string[]) {
    const unique = Array.from(new Set(storageKeys.filter(Boolean)));
    for (const key of unique) {
      try {
        const absPath = this.resolveStoragePath(key);
        await fs.unlink(absPath).catch(() => {});
      } catch {
        // Ignore invalid paths on cleanup
      }
    }
  }
}
