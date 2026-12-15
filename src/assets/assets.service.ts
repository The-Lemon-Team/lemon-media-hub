import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AccessPermission,
  MediaKind,
  MediaVisibility,
  Prisma,
  ProcessingStatus,
  VariantType,
} from '@prisma/client';
import { randomUUID } from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';
import { AuthService } from '../auth/auth.service';
import { MediaCallerContext } from '../auth/auth.types';
import { MediaEventsService } from '../events/media-events.service';
import { FoldersService } from '../folders/folders.service';
import { PrismaService } from '../prisma/prisma.service';
import { ProcessingQueueService } from '../processing/processing-queue.service';
import {
  buildZipBuffer,
  computeFileSha256,
  extractZipEntryBuffer,
  inspectArchiveFile,
  inspectPdfFile,
  inspectTextFile,
  readTextFileSnippet,
} from '../storage/file-inspector.util';
import { StorageService } from '../storage/storage.service';
import { formatAssetRecord, pickMainVariantRoute } from './asset-formatter.util';
import {
  BulkDeleteAssetsDto,
  BulkMoveAssetsDto,
  CreateSignedUrlDto,
  CreateTextAssetDto,
  DownloadZipDto,
  QueryAssetsDto,
  UpdateAssetAccessDto,
  UpdateAssetMetadataDto,
  UpdateTextAssetDto,
} from './assets.dto';

export interface UploadMetadataInput {
  folderPath?: string;
  tags?: string[];
  title?: string;
  description?: string;
  visibility?: MediaVisibility;
  allowedClients?: string[];
  aiRequestId?: string;
  sourceAssetId?: string;
  prompt?: string;
  userPrompt?: string;
  style?: string;
  aspectRatio?: string;
  model?: string;
}

@Injectable()
export class AssetsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly foldersService: FoldersService,
    private readonly authService: AuthService,
    private readonly processingQueue: ProcessingQueueService,
    private readonly mediaEvents: MediaEventsService,
  ) {}

  private pickMainVariantRoute(asset: any): string {
    return pickMainVariantRoute(asset);
  }

  formatAsset(asset: any, includeAdminDetails = false) {
    return formatAssetRecord(asset, includeAdminDetails);
  }

  canCallerReadAsset(caller: MediaCallerContext, asset: any): boolean {
    if (caller.type === 'admin') return true;
    if (asset.visibility === MediaVisibility.PUBLIC) return true;
    if (asset.sourceApp === caller.slug) return true;
    if (asset.visibility === MediaVisibility.SCOPED) {
      const now = new Date();
      return (asset.grants || []).some(
        (g: any) => g.clientId === caller.clientId && (!g.expiresAt || g.expiresAt > now),
      );
    }
    return false;
  }

  private assertCallerRead(caller: MediaCallerContext, asset: any) {
    if (!this.canCallerReadAsset(caller, asset)) {
      throw new ForbiddenException(`You do not have access to asset '${asset.id}'`);
    }
  }

  private defaultInclude() {
    return {
      variants: true,
      grants: { include: { client: true } },
      jobs: { orderBy: { createdAt: 'desc' as const }, take: 5 },
    };
  }

  async queryAssets(caller: MediaCallerContext, dto?: QueryAssetsDto) {
    const andConditions: Prisma.MediaAssetWhereInput[] = [];
    const now = new Date();

    if (caller.type === 'client') {
      andConditions.push({
        OR: [
          { visibility: MediaVisibility.PUBLIC },
          { sourceApp: caller.slug },
          {
            AND: [
              { visibility: MediaVisibility.SCOPED },
              {
                grants: {
                  some: {
                    clientId: caller.clientId,
                    OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
                  },
                },
              },
            ],
          },
        ],
      });
    }

    if (dto?.kind) andConditions.push({ kind: dto.kind });
    if (dto?.visibility) andConditions.push({ visibility: dto.visibility });
    if (dto?.processingStatus) andConditions.push({ processingStatus: dto.processingStatus });
    if (dto?.folderId) andConditions.push({ folderId: dto.folderId });
    if (dto?.folderPath && dto.folderPath !== 'all') {
      const clean = dto.folderPath.toLowerCase().replace(/^\/|\/$/g, '');
      andConditions.push({ folderPath: { equals: clean, mode: 'insensitive' } });
    }
    if (dto?.isFavorite !== undefined) andConditions.push({ isFavorite: dto.isFavorite });
    if (dto?.style && dto.style !== 'all') {
      andConditions.push({ style: { equals: dto.style, mode: 'insensitive' } });
    }
    if (dto?.tag) {
      andConditions.push({ tags: { has: dto.tag } });
    }
    if (dto?.search?.trim()) {
      const s = dto.search.trim();
      andConditions.push({
        OR: [
          { filename: { contains: s, mode: 'insensitive' } },
          { title: { contains: s, mode: 'insensitive' } },
          { description: { contains: s, mode: 'insensitive' } },
          { prompt: { contains: s, mode: 'insensitive' } },
          { userPrompt: { contains: s, mode: 'insensitive' } },
          { searchText: { contains: s, mode: 'insensitive' } },
          { tags: { has: s } },
        ],
      });
    }

    const where: Prisma.MediaAssetWhereInput =
      andConditions.length > 0 ? { AND: andConditions } : {};

    const offset = Number(dto?.offset) || 0;
    const limit = Math.min(Number(dto?.limit) || 50, 200);
    const sortBy = dto?.sortBy || 'createdAt';
    const sortDir = dto?.sortDir || 'desc';

    const [total, rows] = await Promise.all([
      this.prisma.mediaAsset.count({ where }),
      this.prisma.mediaAsset.findMany({
        where,
        include: this.defaultInclude(),
        orderBy: { [sortBy]: sortDir },
        skip: offset,
        take: limit,
      }),
    ]);

    const isAdmin = caller.type === 'admin';
    return {
      items: rows.map((r) => this.formatAsset(r, isAdmin)),
      total,
    };
  }

  async getAssetById(caller: MediaCallerContext, id: string) {
    const asset = await this.prisma.mediaAsset.findUnique({
      where: { id },
      include: this.defaultInclude(),
    });
    if (!asset) return null;
    this.assertCallerRead(caller, asset);
    return this.formatAsset(asset, caller.type === 'admin');
  }

  async getAssetLineage(caller: MediaCallerContext, id: string) {
    const rootRaw = await this.prisma.mediaAsset.findUnique({
      where: { id },
      include: this.defaultInclude(),
    });
    if (!rootRaw) return null;
    this.assertCallerRead(caller, rootRaw);

    const ancestors: any[] = [];
    const visited = new Set<string>([rootRaw.id]);
    let currentParentId = rootRaw.sourceAssetId;

    while (currentParentId && !visited.has(currentParentId)) {
      visited.add(currentParentId);
      const parentAsset = await this.prisma.mediaAsset.findUnique({
        where: { id: currentParentId },
        include: this.defaultInclude(),
      });
      if (!parentAsset || !this.canCallerReadAsset(caller, parentAsset)) break;
      ancestors.unshift(parentAsset);
      currentParentId = parentAsset.sourceAssetId;
    }

    const [childrenRaw, siblingsRaw] = await Promise.all([
      this.prisma.mediaAsset.findMany({
        where: { sourceAssetId: rootRaw.id },
        include: this.defaultInclude(),
        orderBy: { createdAt: 'desc' },
      }),
      rootRaw.sourceAssetId
        ? this.prisma.mediaAsset.findMany({
            where: {
              sourceAssetId: rootRaw.sourceAssetId,
              NOT: { id: rootRaw.id },
            },
            include: this.defaultInclude(),
            orderBy: { createdAt: 'desc' },
          })
        : Promise.resolve([]),
    ]);

    const isAdmin = caller.type === 'admin';
    const parent = ancestors.length > 0 ? ancestors[ancestors.length - 1] : null;
    const rootAsset = ancestors.length > 0 ? ancestors[0] : null;

    return {
      asset: this.formatAsset(rootRaw, isAdmin),
      rootAsset: rootAsset ? this.formatAsset(rootAsset, isAdmin) : null,
      parent: parent ? this.formatAsset(parent, isAdmin) : null,
      ancestors: ancestors.map((a) => this.formatAsset(a, isAdmin)),
      children: childrenRaw
        .filter((a) => this.canCallerReadAsset(caller, a))
        .map((a) => this.formatAsset(a, isAdmin)),
      siblings: siblingsRaw
        .filter((a) => this.canCallerReadAsset(caller, a))
        .map((a) => this.formatAsset(a, isAdmin)),
    };
  }

  async uploadFile(
    caller: MediaCallerContext,
    file: Express.Multer.File,
    input: UploadMetadataInput,
  ) {
    if (!file) {
      throw new BadRequestException('File field is required');
    }

    const assetId = randomUUID();
    const originalName = file.originalname || `upload-${assetId}.bin`;
    const kind = this.storage.detectMediaKind(file.mimetype, originalName);
    const detectedMime =
      file.mimetype && file.mimetype !== 'application/octet-stream'
        ? file.mimetype
        : this.storage.guessMimeType(originalName);

    const savedOriginal = file.path
      ? await this.storage.moveTempToOriginal(file.path, assetId, originalName)
      : await this.storage.saveBufferAsOriginal(file.buffer, assetId, originalName);

    const checksumSha256 = await computeFileSha256(savedOriginal.absPath).catch(() => null);

    const folderPath = (input.folderPath || this.storage.defaultFolderForKind(kind))
      .trim()
      .replace(/^\/|\/$/g, '');
    const folder = await this.foldersService.getFolderByPath(folderPath);

    let visibility = input.visibility;
    if (!visibility) {
      if (input.allowedClients?.length) {
        visibility = MediaVisibility.SCOPED;
      } else if (folder?.defaultVisibility) {
        visibility = folder.defaultVisibility;
      } else {
        visibility = MediaVisibility.PRIVATE;
      }
    }

    let sourceAssetId = input.sourceAssetId || null;
    if (sourceAssetId) {
      const parentExists = await this.prisma.mediaAsset.findUnique({
        where: { id: sourceAssetId },
        select: { id: true },
      });
      if (!parentExists) sourceAssetId = null;
    }

    const sourceApp = caller.type === 'admin' ? 'admin' : caller.slug;

    let finalMime = detectedMime;
    let finalSize = savedOriginal.sizeBytes;
    let width: number | null = null;
    let height: number | null = null;
    let processingStatus: ProcessingStatus = ProcessingStatus.PENDING;
    let processedAt: Date | null = null;
    let metadata: Record<string, any> | null = null;
    let searchText: string | null = null;
    const extraVariants: Array<{
      variantType: VariantType;
      storageKey: string;
      mimeType: string;
      sizeBytes: number;
      width: number | null;
      height: number | null;
    }> = [];

    if (kind === MediaKind.IMAGE) {
      const imgResult = await this.storage.processImageFile(
        savedOriginal.absPath,
        assetId,
        originalName,
        detectedMime,
      );
      width = imgResult.width;
      height = imgResult.height;
      finalMime = imgResult.mimeType;
      if (imgResult.variants.length > 0) {
        finalSize = imgResult.sizeBytes;
      }
      extraVariants.push(...imgResult.variants);
      processingStatus = ProcessingStatus.READY;
      processedAt = new Date();
    } else if (kind === MediaKind.TEXT) {
      try {
        const textInfo = await inspectTextFile(savedOriginal.absPath, originalName);
        metadata = {
          lineCount: textInfo.lineCount,
          wordCount: textInfo.wordCount,
          charCount: textInfo.charCount,
          language: textInfo.language,
          encoding: textInfo.encoding,
          truncated: textInfo.truncated,
        };
        searchText = textInfo.searchText;
      } catch {
        // Fallback: keep file stored without text index
      }
      processingStatus = ProcessingStatus.READY;
      processedAt = new Date();
    } else if (kind === MediaKind.ARCHIVE) {
      try {
        const archiveInfo = await inspectArchiveFile(savedOriginal.absPath, originalName);
        metadata = {
          archiveFormat: archiveInfo.format,
          entryCount: archiveInfo.entryCount,
          totalUncompressedBytes: archiveInfo.totalUncompressedBytes,
          encrypted: archiveInfo.encrypted,
          truncated: archiveInfo.truncated,
          entries: archiveInfo.entries,
        };
        searchText = archiveInfo.entries
          .slice(0, 200)
          .map((e) => e.path)
          .join('\n')
          .slice(0, 16_000);
      } catch {
        metadata = { archiveFormat: 'unknown', entryCount: 0, entries: [] };
      }
      processingStatus = ProcessingStatus.READY;
      processedAt = new Date();
    } else if (kind === MediaKind.DOCUMENT) {
      const isPdf =
        detectedMime === 'application/pdf' || originalName.toLowerCase().endsWith('.pdf');
      if (isPdf) {
        try {
          const variantDir = await this.storage.ensureAssetVariantDir(assetId);
          const previewPrefix = path.join(variantDir, `${assetId}-page1`);
          const pdfInfo = await inspectPdfFile(savedOriginal.absPath, previewPrefix);
          metadata = {
            documentType: 'pdf',
            pageCount: pdfInfo.pageCount,
          };
          if (pdfInfo.previewImagePath) {
            const thumb = await this.storage.generateThumbnailFromImageFile(
              pdfInfo.previewImagePath,
              assetId,
            );
            if (thumb) extraVariants.push(thumb);
            await fs.unlink(pdfInfo.previewImagePath).catch(() => {});
          }
        } catch {
          metadata = { documentType: 'pdf' };
        }
      } else {
        metadata = {
          documentType: path.extname(originalName).replace(/^\./, '').toLowerCase() || 'document',
        };
      }
      processingStatus = ProcessingStatus.READY;
      processedAt = new Date();
    } else if (kind === MediaKind.BINARY) {
      metadata = {
        extension: path.extname(originalName).replace(/^\./, '').toLowerCase() || null,
      };
      processingStatus = ProcessingStatus.READY;
      processedAt = new Date();
    }

    const grantClientSlugs = new Set<string>(input.allowedClients || []);
    if (caller.type === 'client' && visibility === MediaVisibility.SCOPED) {
      grantClientSlugs.add(caller.slug);
    }

    const clientsToGrant =
      grantClientSlugs.size > 0
        ? await this.prisma.serviceClient.findMany({
            where: { slug: { in: Array.from(grantClientSlugs) }, isActive: true },
          })
        : [];

    const created = await this.prisma.mediaAsset.create({
      data: {
        id: assetId,
        kind,
        title: input.title || input.userPrompt || originalName,
        description: input.description || null,
        filename: originalName,
        originalFilename: originalName,
        mimeType: finalMime,
        sizeBytes: BigInt(finalSize),
        checksumSha256,
        metadata: metadata ?? Prisma.JsonNull,
        searchText,
        width,
        height,
        aspectRatio: input.aspectRatio || '16:9',
        processingStatus,
        processedAt,
        storageKey: savedOriginal.storageKey,
        visibility,
        folderId: folder?.id || null,
        folderPath,
        tags: input.tags || [],
        sourceAssetId,
        sourceApp,
        aiRequestId: input.aiRequestId || null,
        prompt: input.prompt || null,
        userPrompt: input.userPrompt || null,
        style: input.style || null,
        model: input.model || 'manual-upload',
        variants: {
          create: [
            {
              variantType: VariantType.ORIGINAL,
              storageKey: savedOriginal.storageKey,
              mimeType: detectedMime,
              sizeBytes: BigInt(savedOriginal.sizeBytes),
              width,
              height,
            },
            ...extraVariants.map((v) => ({
              variantType: v.variantType,
              storageKey: v.storageKey,
              mimeType: v.mimeType,
              sizeBytes: BigInt(v.sizeBytes),
              width: v.width,
              height: v.height,
            })),
          ],
        },
        ...(clientsToGrant.length > 0
          ? {
              grants: {
                create: clientsToGrant.map((c) => ({
                  clientId: c.id,
                  permission: AccessPermission.READ,
                })),
              },
            }
          : {}),
      },
      include: this.defaultInclude(),
    });

    if (kind === MediaKind.VIDEO || kind === MediaKind.AUDIO) {
      await this.processingQueue.enqueueAssetProcessing(created.id, kind);
    }

    const publicFormatted = this.formatAsset(created, false);
    this.mediaEvents.emitAssetEvent('MEDIA_ADDED', created, publicFormatted, {
      sourceApp,
    });

    return this.formatAsset(created, caller.type === 'admin');
  }

  async updateMetadata(id: string, dto: UpdateAssetMetadataDto) {
    const existing = await this.prisma.mediaAsset.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException(`Asset '${id}' not found`);

    let folderId = existing.folderId;
    let folderPath = existing.folderPath;
    if (dto.folderPath !== undefined) {
      const clean = dto.folderPath.trim().replace(/^\/|\/$/g, '');
      const folder = await this.foldersService.getFolderByPath(clean);
      folderId = folder?.id || null;
      folderPath = clean;
    }

    const updated = await this.prisma.mediaAsset.update({
      where: { id },
      data: {
        ...(dto.title !== undefined ? { title: dto.title } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
        ...(dto.folderPath !== undefined ? { folderId, folderPath } : {}),
        ...(dto.tags !== undefined ? { tags: dto.tags } : {}),
      },
      include: this.defaultInclude(),
    });

    this.mediaEvents.emitAssetEvent(
      'MEDIA_UPDATED',
      updated,
      this.formatAsset(updated, false),
      { previousFolderPath: existing.folderPath },
    );

    return this.formatAsset(updated, true);
  }

  async updateAccess(id: string, dto: UpdateAssetAccessDto) {
    const existing = await this.prisma.mediaAsset.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException(`Asset '${id}' not found`);

    const requestedEntries = dto.clients || [];
    const slugs = requestedEntries.map((c) => c.clientSlug.trim().toLowerCase()).filter(Boolean);
    const matchedClients =
      slugs.length > 0
        ? await this.prisma.serviceClient.findMany({ where: { slug: { in: slugs } } })
        : [];
    const bySlug = new Map(matchedClients.map((c) => [c.slug, c]));

    for (const entry of requestedEntries) {
      if (!bySlug.has(entry.clientSlug.trim().toLowerCase())) {
        throw new BadRequestException(`Unknown service client slug '${entry.clientSlug}'`);
      }
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.assetAccessGrant.deleteMany({ where: { assetId: id } });

      if (dto.visibility === MediaVisibility.SCOPED && requestedEntries.length > 0) {
        await tx.assetAccessGrant.createMany({
          data: requestedEntries.map((entry) => {
            const client = bySlug.get(entry.clientSlug.trim().toLowerCase())!;
            return {
              assetId: id,
              clientId: client.id,
              permission: entry.permission || AccessPermission.READ,
              expiresAt: entry.expiresAt ? new Date(entry.expiresAt) : null,
            };
          }),
        });
      }

      return tx.mediaAsset.update({
        where: { id },
        data: { visibility: dto.visibility },
        include: this.defaultInclude(),
      });
    });

    this.mediaEvents.emitAssetEvent(
      'MEDIA_ACCESS_CHANGED',
      updated,
      this.formatAsset(updated, false),
      { previousVisibility: existing.visibility, visibility: dto.visibility },
    );

    return this.formatAsset(updated, true);
  }

  async createSignedUrl(caller: MediaCallerContext, id: string, dto: CreateSignedUrlDto) {
    const asset = await this.prisma.mediaAsset.findUnique({
      where: { id },
      include: this.defaultInclude(),
    });
    if (!asset) throw new NotFoundException(`Asset '${id}' not found`);
    this.assertCallerRead(caller, asset);

    const variant = (dto.variant || this.pickMainVariantRoute(asset)).toLowerCase();
    const ttlSeconds = Math.min(Math.max(dto.ttlSeconds || 3600, 30), 604800);
    const expUnixSec = Math.floor(Date.now() / 1000) + ttlSeconds;
    const clientSlug = caller.type === 'client' ? caller.slug : undefined;

    const sig = this.authService.signMediaUrl({
      assetId: asset.id,
      variant,
      expUnixSec,
      clientSlug,
    });

    const query = new URLSearchParams({
      exp: String(expUnixSec),
      sig,
    });
    if (clientSlug) query.set('client', clientSlug);

    const relativeUrl = `/api/media/${asset.id}/file/${variant}?${query.toString()}`;
    return {
      assetId: asset.id,
      variant,
      relativeUrl,
      expiresAt: new Date(expUnixSec * 1000).toISOString(),
    };
  }

  async toggleFavorite(caller: MediaCallerContext, id: string) {
    const existing = await this.prisma.mediaAsset.findUnique({
      where: { id },
      include: this.defaultInclude(),
    });
    if (!existing) throw new NotFoundException(`Asset '${id}' not found`);
    this.assertCallerRead(caller, existing);

    const updated = await this.prisma.mediaAsset.update({
      where: { id },
      data: { isFavorite: !existing.isFavorite },
      include: this.defaultInclude(),
    });
    this.mediaEvents.emitAssetEvent('MEDIA_FAVORITED', updated, this.formatAsset(updated, false), {
      isFavorite: updated.isFavorite,
    });
    return this.formatAsset(updated, caller.type === 'admin');
  }

  async incrementUsage(caller: MediaCallerContext, id: string) {
    const existing = await this.prisma.mediaAsset.findUnique({
      where: { id },
      include: { grants: true },
    });
    if (!existing) return;
    if (!this.canCallerReadAsset(caller, existing)) return;

    const updated = await this.prisma.mediaAsset.update({
      where: { id },
      data: { usageCount: { increment: 1 } },
      include: this.defaultInclude(),
    });
    this.mediaEvents.emitAssetEvent('MEDIA_VIEWED', updated, this.formatAsset(updated, false), {
      usageCount: updated.usageCount,
      viewer: caller.type === 'admin' ? 'admin' : caller.slug,
    });
  }

  async reprocessAsset(id: string) {
    const asset = await this.prisma.mediaAsset.findUnique({
      where: { id },
      include: this.defaultInclude(),
    });
    if (!asset) throw new NotFoundException(`Asset '${id}' not found`);

    if (asset.kind === MediaKind.IMAGE) {
      const absOriginal = this.storage.resolveStoragePath(asset.storageKey);
      const imgResult = await this.storage.processImageFile(
        absOriginal,
        asset.id,
        asset.originalFilename,
        asset.mimeType,
      );
      for (const v of imgResult.variants) {
        await this.prisma.mediaVariant.upsert({
          where: { assetId_variantType: { assetId: asset.id, variantType: v.variantType } },
          update: {
            storageKey: v.storageKey,
            mimeType: v.mimeType,
            sizeBytes: BigInt(v.sizeBytes),
            width: v.width,
            height: v.height,
          },
          create: {
            assetId: asset.id,
            variantType: v.variantType,
            storageKey: v.storageKey,
            mimeType: v.mimeType,
            sizeBytes: BigInt(v.sizeBytes),
            width: v.width,
            height: v.height,
          },
        });
      }
      const updated = await this.prisma.mediaAsset.update({
        where: { id },
        data: {
          width: imgResult.width,
          height: imgResult.height,
          processingStatus: ProcessingStatus.READY,
          processingError: null,
          processedAt: new Date(),
        },
        include: this.defaultInclude(),
      });
      this.mediaEvents.emitAssetEvent('MEDIA_READY', updated, this.formatAsset(updated, false));
      return this.formatAsset(updated, true);
    }

    if (asset.kind === MediaKind.VIDEO || asset.kind === MediaKind.AUDIO) {
      await this.prisma.mediaAsset.update({
        where: { id },
        data: { processingStatus: ProcessingStatus.PENDING, processingError: null },
      });
      await this.processingQueue.enqueueAssetProcessing(asset.id, asset.kind);
      const refreshed = await this.prisma.mediaAsset.findUnique({
        where: { id },
        include: this.defaultInclude(),
      });
      if (refreshed) {
        this.mediaEvents.emitAssetEvent(
          'MEDIA_PROCESSING',
          refreshed,
          this.formatAsset(refreshed, false),
        );
      }
      return this.formatAsset(refreshed, true);
    }

    return this.formatAsset(asset, true);
  }

  async deleteAsset(id: string): Promise<boolean> {
    const existing = await this.prisma.mediaAsset.findUnique({
      where: { id },
      include: { variants: true, grants: true },
    });
    if (!existing) throw new NotFoundException(`Asset '${id}' not found`);

    const keysToDelete = [
      existing.storageKey,
      ...existing.variants.map((v) => v.storageKey),
    ];

    await this.prisma.mediaAsset.delete({ where: { id } });
    await this.storage.deleteStorageKeys(keysToDelete);

    const variantDir = this.storage.resolveStoragePath(`variants/${id}`);
    await fs.rm(variantDir, { recursive: true, force: true }).catch(() => {});

    this.mediaEvents.emitAssetEvent('MEDIA_DELETED', existing, undefined, {
      folderPath: existing.folderPath,
      kind: existing.kind,
    });

    return true;
  }

  async createTextAsset(caller: MediaCallerContext, dto: CreateTextAssetDto) {
    let filename = dto.filename.trim().replace(/[\\/:*?"<>|]/g, '-');
    if (!filename) {
      throw new BadRequestException('Filename is required');
    }
    if (!path.extname(filename)) {
      filename = `${filename}.md`;
    }
    const buf = Buffer.from(dto.content || '', 'utf-8');
    const mimeType = this.storage.guessMimeType(filename, 'text/plain; charset=utf-8');
    const syntheticFile = {
      originalname: filename,
      mimetype: mimeType,
      buffer: buf,
      size: buf.length,
    } as Express.Multer.File;

    return this.uploadFile(caller, syntheticFile, {
      folderPath: dto.folderPath || 'notes',
      title: dto.title || filename,
      description: dto.description,
      tags: dto.tags || [],
      visibility: dto.visibility,
      model: 'text-editor',
    });
  }

  async getTextContent(caller: MediaCallerContext, id: string) {
    const asset = await this.prisma.mediaAsset.findUnique({
      where: { id },
      include: { grants: true },
    });
    if (!asset) throw new NotFoundException(`Asset '${id}' not found`);
    this.assertCallerRead(caller, asset);
    if (asset.kind !== MediaKind.TEXT) {
      throw new BadRequestException(`Asset '${id}' is not a text file (kind=${asset.kind})`);
    }

    const absPath = this.storage.resolveStoragePath(asset.storageKey);
    const snippet = await readTextFileSnippet(absPath);
    const meta = (asset.metadata as Record<string, any> | null) || {};
    return {
      assetId: asset.id,
      filename: asset.filename,
      mimeType: asset.mimeType,
      language: meta.language || 'plaintext',
      lineCount: meta.lineCount ?? snippet.content.split(/\r?\n/).length,
      content: snippet.content,
      truncated: snippet.truncated,
      sizeBytes: snippet.totalBytes,
      updatedAt: asset.updatedAt.toISOString(),
    };
  }

  async updateTextContent(id: string, dto: UpdateTextAssetDto) {
    const asset = await this.prisma.mediaAsset.findUnique({
      where: { id },
      include: this.defaultInclude(),
    });
    if (!asset) throw new NotFoundException(`Asset '${id}' not found`);
    if (asset.kind !== MediaKind.TEXT) {
      throw new BadRequestException(`Asset '${id}' is not a text file`);
    }

    const absPath = this.storage.resolveStoragePath(asset.storageKey);
    const buf = Buffer.from(dto.content ?? '', 'utf-8');
    await fs.writeFile(absPath, buf);

    const checksumSha256 = await computeFileSha256(absPath).catch(() => null);
    const textInfo = await inspectTextFile(absPath, asset.filename);

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.mediaVariant.updateMany({
        where: { assetId: id, variantType: VariantType.ORIGINAL },
        data: { sizeBytes: BigInt(buf.length) },
      });

      return tx.mediaAsset.update({
        where: { id },
        data: {
          ...(dto.title !== undefined ? { title: dto.title } : {}),
          sizeBytes: BigInt(buf.length),
          checksumSha256,
          metadata: {
            lineCount: textInfo.lineCount,
            wordCount: textInfo.wordCount,
            charCount: textInfo.charCount,
            language: textInfo.language,
            encoding: textInfo.encoding,
            truncated: textInfo.truncated,
          },
          searchText: textInfo.searchText,
        },
        include: this.defaultInclude(),
      });
    });

    this.mediaEvents.emitAssetEvent('MEDIA_UPDATED', updated, this.formatAsset(updated, false));
    return this.formatAsset(updated, true);
  }

  async getArchiveEntries(caller: MediaCallerContext, id: string) {
    const asset = await this.prisma.mediaAsset.findUnique({
      where: { id },
      include: { grants: true },
    });
    if (!asset) throw new NotFoundException(`Asset '${id}' not found`);
    this.assertCallerRead(caller, asset);
    if (asset.kind !== MediaKind.ARCHIVE) {
      throw new BadRequestException(`Asset '${id}' is not an archive`);
    }

    const meta = (asset.metadata as Record<string, any> | null) || null;
    if (meta && Array.isArray(meta.entries) && meta.archiveFormat) {
      return {
        assetId: asset.id,
        filename: asset.filename,
        format: meta.archiveFormat,
        entryCount: meta.entryCount ?? meta.entries.length,
        totalUncompressedBytes: meta.totalUncompressedBytes ?? 0,
        encrypted: Boolean(meta.encrypted),
        truncated: Boolean(meta.truncated),
        entries: meta.entries,
      };
    }

    const absPath = this.storage.resolveStoragePath(asset.storageKey);
    const inspected = await inspectArchiveFile(absPath, asset.filename);
    await this.prisma.mediaAsset
      .update({
        where: { id },
        data: {
          metadata: {
            archiveFormat: inspected.format,
            entryCount: inspected.entryCount,
            totalUncompressedBytes: inspected.totalUncompressedBytes,
            encrypted: inspected.encrypted,
            truncated: inspected.truncated,
            entries: inspected.entries as any,
          },
        },
      })
      .catch(() => {});

    return {
      assetId: asset.id,
      filename: asset.filename,
      ...inspected,
    };
  }

  async extractArchiveEntry(caller: MediaCallerContext, id: string, entryPath: string) {
    const asset = await this.prisma.mediaAsset.findUnique({
      where: { id },
      include: { grants: true },
    });
    if (!asset) throw new NotFoundException(`Asset '${id}' not found`);
    this.assertCallerRead(caller, asset);
    if (asset.kind !== MediaKind.ARCHIVE) {
      throw new BadRequestException(`Asset '${id}' is not an archive`);
    }

    const absPath = this.storage.resolveStoragePath(asset.storageKey);
    try {
      const extracted = await extractZipEntryBuffer(absPath, entryPath);
      const mimeType = this.storage.guessMimeType(extracted.filename);
      return { ...extracted, mimeType };
    } catch (err: any) {
      throw new BadRequestException(err.message || 'Failed to extract archive entry');
    }
  }

  async bulkMoveAssets(dto: BulkMoveAssetsDto) {
    if (!dto.assetIds.length) return { updatedCount: 0 };
    const clean = dto.folderPath.trim().replace(/^\/|\/$/g, '');
    const folder = await this.foldersService.getFolderByPath(clean);
    const res = await this.prisma.mediaAsset.updateMany({
      where: { id: { in: dto.assetIds } },
      data: {
        folderPath: clean,
        folderId: folder?.id || null,
      },
    });
    return { updatedCount: res.count, folderPath: clean };
  }

  async bulkDeleteAssets(dto: BulkDeleteAssetsDto) {
    let deletedCount = 0;
    for (const id of dto.assetIds) {
      try {
        await this.deleteAsset(id);
        deletedCount++;
      } catch {
        // Skip missing IDs
      }
    }
    return { deletedCount };
  }

  async buildZipForAssets(caller: MediaCallerContext, dto: DownloadZipDto) {
    if (!dto.assetIds.length) {
      throw new BadRequestException('assetIds must not be empty');
    }
    const assets = await this.prisma.mediaAsset.findMany({
      where: { id: { in: dto.assetIds.slice(0, 100) } },
      include: { grants: true },
    });

    const files: Array<{ name: string; data: Buffer }> = [];
    let totalBytes = 0;
    const maxZipInputBytes = 250 * 1024 * 1024;

    for (const asset of assets) {
      if (!this.canCallerReadAsset(caller, asset)) continue;
      const absPath = this.storage.resolveStoragePath(asset.storageKey);
      try {
        const stat = await fs.stat(absPath);
        if (totalBytes + stat.size > maxZipInputBytes) {
          throw new BadRequestException('Selected files exceed 250 MB ZIP download limit');
        }
        const data = await fs.readFile(absPath);
        totalBytes += data.length;
        files.push({
          name: asset.originalFilename || asset.filename,
          data,
        });
      } catch (err) {
        if (err instanceof BadRequestException) throw err;
      }
    }

    if (files.length === 0) {
      throw new NotFoundException('No accessible files found for ZIP archive');
    }

    const buffer = buildZipBuffer(files);
    const archiveName = (dto.archiveName || `lemon-hub-${Date.now()}.zip`).replace(/[^a-zA-Z0-9._-]/g, '_');
    return {
      filename: archiveName.endsWith('.zip') ? archiveName : `${archiveName}.zip`,
      buffer,
    };
  }

  async getStorageStats() {
    const [disk, groupedKind, groupedFolder, totalAgg] = await Promise.all([
      this.storage.getDiskStats(),
      this.prisma.mediaAsset.groupBy({
        by: ['kind'],
        _count: { _all: true },
        _sum: { sizeBytes: true },
      }),
      this.prisma.mediaAsset.groupBy({
        by: ['folderPath'],
        _count: { _all: true },
        _sum: { sizeBytes: true },
      }),
      this.prisma.mediaAsset.aggregate({
        _count: { _all: true },
        _sum: { sizeBytes: true },
      }),
    ]);

    return {
      totalAssets: totalAgg._count._all,
      totalUsedBytes: Number(totalAgg._sum.sizeBytes || 0n),
      disk,
      byKind: groupedKind.map((g) => ({
        kind: g.kind,
        count: g._count._all,
        bytes: Number(g._sum.sizeBytes || 0n),
      })),
      byFolder: groupedFolder.map((g) => ({
        folderPath: g.folderPath,
        count: g._count._all,
        bytes: Number(g._sum.sizeBytes || 0n),
      })),
    };
  }
}
