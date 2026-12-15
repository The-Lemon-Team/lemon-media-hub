import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { MediaVisibility } from '@prisma/client';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as fsPromises from 'fs/promises';
import * as path from 'path';
import { AssetsService } from '../assets/assets.service';
import { MediaCallerContext } from '../auth/auth.types';
import { StorageService } from '../storage/storage.service';

export interface InitChunkedUploadInput {
  filename: string;
  mimeType?: string;
  totalBytes: number;
  chunkSize?: number;
  folderPath?: string;
  title?: string;
  description?: string;
  tags?: string[];
  visibility?: MediaVisibility;
  allowedClients?: string[];
}

interface UploadSessionMeta {
  uploadId: string;
  filename: string;
  mimeType: string;
  totalBytes: number;
  chunkSize: number;
  totalChunks: number;
  folderPath?: string;
  title?: string;
  description?: string;
  tags: string[];
  visibility?: MediaVisibility;
  allowedClients: string[];
  createdAt: string;
  callerSlug: string;
}

@Injectable()
export class UploadsService {
  private readonly logger = new Logger(UploadsService.name);
  private readonly defaultChunkSize = 2 * 1024 * 1024; // 2 MB chunks (great for mobile/Tailscale)
  private readonly maxChunkSize = 16 * 1024 * 1024; // 16 MB max per chunk

  constructor(
    private readonly storage: StorageService,
    private readonly assetsService: AssetsService,
  ) {}

  private sessionDir(uploadId: string): string {
    if (!/^[a-f0-9-]{8,64}$/i.test(uploadId)) {
      throw new BadRequestException('Invalid uploadId format');
    }
    return path.join(this.storage.tmpDir, 'chunks', uploadId);
  }

  private metaPath(uploadId: string): string {
    return path.join(this.sessionDir(uploadId), 'meta.json');
  }

  private chunkPath(uploadId: string, index: number): string {
    return path.join(this.sessionDir(uploadId), `chunk-${String(index).padStart(6, '0')}`);
  }

  private async readMeta(uploadId: string): Promise<UploadSessionMeta> {
    try {
      const raw = await fsPromises.readFile(this.metaPath(uploadId), 'utf-8');
      return JSON.parse(raw) as UploadSessionMeta;
    } catch {
      throw new NotFoundException(`Upload session '${uploadId}' not found`);
    }
  }

  async initSession(caller: MediaCallerContext, input: InitChunkedUploadInput) {
    if (!input.filename?.trim()) {
      throw new BadRequestException('filename is required');
    }
    const totalBytes = Number(input.totalBytes);
    if (!Number.isFinite(totalBytes) || totalBytes < 0) {
      throw new BadRequestException('totalBytes must be a non-negative number');
    }

    const chunkSize = Math.min(
      Math.max(Number(input.chunkSize) || this.defaultChunkSize, 64 * 1024),
      this.maxChunkSize,
    );
    const totalChunks = Math.max(1, Math.ceil(totalBytes / chunkSize));
    const uploadId = randomUUID();
    const dir = this.sessionDir(uploadId);
    await fsPromises.mkdir(dir, { recursive: true });

    const mimeType =
      input.mimeType && input.mimeType !== 'application/octet-stream'
        ? input.mimeType
        : this.storage.guessMimeType(input.filename);

    const meta: UploadSessionMeta = {
      uploadId,
      filename: input.filename.trim(),
      mimeType,
      totalBytes,
      chunkSize,
      totalChunks,
      folderPath: input.folderPath,
      title: input.title,
      description: input.description,
      tags: input.tags || [],
      visibility: input.visibility,
      allowedClients: input.allowedClients || [],
      createdAt: new Date().toISOString(),
      callerSlug: caller.type === 'admin' ? 'admin' : caller.slug,
    };

    await fsPromises.writeFile(this.metaPath(uploadId), JSON.stringify(meta, null, 2), 'utf-8');
    return {
      uploadId,
      chunkSize,
      totalChunks,
      totalBytes,
      filename: meta.filename,
    };
  }

  async getSessionStatus(uploadId: string) {
    const meta = await this.readMeta(uploadId);
    const dir = this.sessionDir(uploadId);
    const files = await fsPromises.readdir(dir);
    const receivedIndices = files
      .map((f) => /^chunk-(\d{6})$/.exec(f))
      .filter((m): m is RegExpExecArray => Boolean(m))
      .map((m) => Number(m[1]))
      .sort((a, b) => a - b);

    return {
      uploadId: meta.uploadId,
      filename: meta.filename,
      totalBytes: meta.totalBytes,
      chunkSize: meta.chunkSize,
      totalChunks: meta.totalChunks,
      receivedChunks: receivedIndices.length,
      receivedIndices,
      complete: receivedIndices.length >= meta.totalChunks,
    };
  }

  async writeChunk(uploadId: string, chunkIndex: number, data: Buffer) {
    const meta = await this.readMeta(uploadId);
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= meta.totalChunks) {
      throw new BadRequestException(
        `chunkIndex must be between 0 and ${meta.totalChunks - 1}`,
      );
    }
    if (data.length > this.maxChunkSize + 1024) {
      throw new BadRequestException('Chunk exceeds maximum chunk size');
    }

    await fsPromises.writeFile(this.chunkPath(uploadId, chunkIndex), data);
    const status = await this.getSessionStatus(uploadId);
    return status;
  }

  async completeSession(caller: MediaCallerContext, uploadId: string) {
    const meta = await this.readMeta(uploadId);
    const status = await this.getSessionStatus(uploadId);
    if (status.receivedChunks < meta.totalChunks) {
      throw new BadRequestException(
        `Missing chunks: received ${status.receivedChunks} of ${meta.totalChunks}`,
      );
    }

    await this.storage.ensureDirectories();
    const ext = path.extname(meta.filename).slice(0, 12) || '.bin';
    const assembledPath = path.join(this.storage.tmpDir, `assembled-${uploadId}${ext}`);

    const outStream = fs.createWriteStream(assembledPath);
    try {
      for (let i = 0; i < meta.totalChunks; i++) {
        const cPath = this.chunkPath(uploadId, i);
        await new Promise<void>((resolve, reject) => {
          const rs = fs.createReadStream(cPath);
          rs.on('error', reject);
          rs.on('end', resolve);
          rs.pipe(outStream, { end: false });
        });
      }
      await new Promise<void>((resolve, reject) => {
        outStream.on('error', reject);
        outStream.end(() => resolve());
      });
    } catch (err) {
      outStream.destroy();
      await fsPromises.unlink(assembledPath).catch(() => {});
      throw err;
    }

    const stat = await fsPromises.stat(assembledPath);
    const multerLikeFile = {
      originalname: meta.filename,
      mimetype: meta.mimeType,
      path: assembledPath,
      size: stat.size,
    } as Express.Multer.File;

    try {
      const asset = await this.assetsService.uploadFile(caller, multerLikeFile, {
        folderPath: meta.folderPath,
        title: meta.title,
        description: meta.description,
        tags: meta.tags,
        visibility: meta.visibility,
        allowedClients: meta.allowedClients,
        model: 'chunked-upload',
      });
      await this.cleanupSession(uploadId);
      return asset;
    } catch (err) {
      await fsPromises.unlink(assembledPath).catch(() => {});
      throw err;
    }
  }

  async cleanupSession(uploadId: string) {
    try {
      await fsPromises.rm(this.sessionDir(uploadId), { recursive: true, force: true });
    } catch (err: any) {
      this.logger.warn(`Failed cleaning upload session ${uploadId}: ${err?.message || err}`);
    }
    return { success: true };
  }
}
