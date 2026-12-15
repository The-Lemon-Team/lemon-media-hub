import { Injectable, Logger, Optional } from '@nestjs/common';
import { MediaVisibility } from '@prisma/client';
import { randomUUID } from 'crypto';
import { Observable, Subject, filter, map } from 'rxjs';
import { MediaCallerContext } from '../auth/auth.types';
import { MediaFolderDto } from '../folders/folders.service';
import { MediaStackBusService } from './media-stack-bus.service';
import {
  InternalMediaEvent,
  MediaEventImpulse,
  MediaImpulseType,
  MediaStreamFilter,
} from './media-events.types';

const IMPULSE_TO_BUS_EVENT: Record<MediaImpulseType, string> = {
  MEDIA_ADDED: 'created',
  MEDIA_PROCESSING: 'processing',
  MEDIA_READY: 'ready',
  MEDIA_FAILED: 'failed',
  MEDIA_UPDATED: 'updated',
  MEDIA_ACCESS_CHANGED: 'access_changed',
  MEDIA_FAVORITED: 'favorited',
  MEDIA_VIEWED: 'viewed',
  MEDIA_DELETED: 'deleted',
  FOLDER_CREATED: 'created',
  FOLDER_UPDATED: 'updated',
  FOLDER_DELETED: 'deleted',
};

@Injectable()
export class MediaEventsService {
  private readonly logger = new Logger(MediaEventsService.name);
  private readonly stream$ = new Subject<InternalMediaEvent>();

  constructor(@Optional() private readonly stackBus?: MediaStackBusService) {}

  emitAssetEvent(
    type: MediaImpulseType,
    rawAsset: any,
    formattedAsset?: Record<string, any>,
    extraPayload?: Record<string, any>,
  ): void {
    const now = new Date();
    const grantedClientIds = (rawAsset.grants || [])
      .filter((g: any) => !g.expiresAt || new Date(g.expiresAt) > now)
      .map((g: any) => g.clientId);

    const event: InternalMediaEvent = {
      id: randomUUID(),
      type,
      timestamp: now.toISOString(),
      assetId: rawAsset.id,
      folderId: rawAsset.folderId ?? undefined,
      folderPath: rawAsset.folderPath,
      kind: rawAsset.kind,
      visibility: rawAsset.visibility,
      processingStatus: rawAsset.processingStatus,
      asset: formattedAsset,
      payload: extraPayload,
      _access: {
        visibility: rawAsset.visibility,
        sourceApp: rawAsset.sourceApp,
        grantedClientIds,
      },
    };

    this.stream$.next(event);

    if (this.stackBus) {
      const busEvent = IMPULSE_TO_BUS_EVENT[type] || type.toLowerCase();
      const dedupKey =
        type === 'MEDIA_ADDED' || type === 'MEDIA_READY' || type === 'MEDIA_DELETED' || type === 'MEDIA_FAILED'
          ? `media:${busEvent}:${rawAsset.id}`
          : undefined;
      void this.stackBus
        .publish({
          domain: 'media',
          event: busEvent,
          dedupKey,
          tags: [
            'media-hub',
            'media',
            busEvent,
            ...(rawAsset.kind ? [String(rawAsset.kind).toLowerCase()] : []),
            ...(rawAsset.sourceApp ? [String(rawAsset.sourceApp).toLowerCase()] : []),
          ],
          payload: {
            assetId: rawAsset.id,
            kind: rawAsset.kind,
            folderPath: rawAsset.folderPath,
            visibility: rawAsset.visibility,
            processingStatus: rawAsset.processingStatus,
            url: formattedAsset?.url,
            thumbnailUrl: formattedAsset?.thumbnailUrl,
            filename: rawAsset.filename ?? formattedAsset?.filename,
            sourceApp: rawAsset.sourceApp,
            ...(extraPayload ?? {}),
          },
        })
        .catch((err) => {
          this.logger.debug(`Media StackBus publish skipped: ${err?.message || err}`);
        });
    }
  }

  emitFolderEvent(type: 'FOLDER_CREATED' | 'FOLDER_UPDATED' | 'FOLDER_DELETED', folder: MediaFolderDto): void {
    this.stream$.next({
      id: randomUUID(),
      type,
      timestamp: new Date().toISOString(),
      folderId: folder.id,
      folderPath: folder.path,
      visibility: folder.defaultVisibility,
      folder,
    });

    if (this.stackBus) {
      const busEvent = IMPULSE_TO_BUS_EVENT[type];
      void this.stackBus
        .publish({
          domain: 'folder',
          event: busEvent,
          dedupKey: `folder:${busEvent}:${folder.id}`,
          tags: ['media-hub', 'folder', busEvent],
          payload: {
            folderId: folder.id,
            folderPath: folder.path,
            visibility: folder.defaultVisibility,
          },
        })
        .catch(() => {});
    }
  }

  private canCallerObserve(caller: MediaCallerContext, event: InternalMediaEvent): boolean {
    if (caller.type === 'admin') return true;
    if (event.type === 'FOLDER_CREATED' || event.type === 'FOLDER_UPDATED' || event.type === 'FOLDER_DELETED') {
      return event.visibility === MediaVisibility.PUBLIC || event.type === 'FOLDER_CREATED';
    }
    const acl = event._access;
    if (!acl) return false;
    if (acl.visibility === MediaVisibility.PUBLIC) return true;
    if (acl.sourceApp === caller.slug) return true;
    if (acl.visibility === MediaVisibility.SCOPED && acl.grantedClientIds.includes(caller.clientId)) {
      return true;
    }
    return false;
  }

  private sanitizeForCaller(
    caller: MediaCallerContext,
    event: InternalMediaEvent,
  ): MediaEventImpulse {
    const { _access, ...publicEvent } = event;
    if (caller.type === 'admin' || !publicEvent.asset) {
      return publicEvent;
    }
    const { grants, jobs, ...safeAsset } = publicEvent.asset;
    return {
      ...publicEvent,
      asset: safeAsset,
    };
  }

  observeFiltered(
    caller: MediaCallerContext,
    filters: MediaStreamFilter = {},
  ): Observable<MediaEventImpulse> {
    const normalizedFolder =
      filters.folderPath && filters.folderPath !== 'all'
        ? filters.folderPath.trim().replace(/^\/|\/$/g, '').toLowerCase()
        : undefined;

    return this.stream$.pipe(
      filter((event) => this.canCallerObserve(caller, event)),
      filter((event) => {
        if (filters.assetId && event.assetId !== filters.assetId) return false;
        if (filters.kind && event.kind && event.kind !== filters.kind) return false;
        if (normalizedFolder && event.folderPath?.toLowerCase() !== normalizedFolder) {
          return false;
        }
        if (
          filters.includeFolderEvents === false &&
          (event.type === 'FOLDER_CREATED' || event.type === 'FOLDER_UPDATED' || event.type === 'FOLDER_DELETED')
        ) {
          return false;
        }
        return true;
      }),
      map((event) => this.sanitizeForCaller(caller, event)),
    );
  }
}
