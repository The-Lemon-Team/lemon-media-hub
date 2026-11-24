import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import {
  connect,
  JetStreamClient,
  JetStreamManager,
  JSONCodec,
  NatsConnection,
  RetentionPolicy,
  StorageType,
} from 'nats';
import { randomUUID } from 'crypto';
import { Observable, Subject } from 'rxjs';
import { filter } from 'rxjs/operators';

export interface StackBusEnvelope<TPayload = Record<string, unknown>> {
  eventId: string;
  seq: number;
  topic: string;
  projectSlug: string;
  domain: string;
  event: string;
  sourceApp: string;
  timestamp: string;
  correlationId?: string;
  dedupKey?: string;
  tags?: string[];
  payload: TPayload;
}

export interface MediaBusPublishInput<TPayload = Record<string, unknown>> {
  domain: string;
  event: string;
  dedupKey?: string;
  correlationId?: string;
  tags?: string[];
  payload: TPayload;
}

@Injectable()
export class MediaStackBusService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MediaStackBusService.name);
  private readonly natsUrl = (process.env.NATS_URL || 'nats://127.0.0.1:4222').trim();
  private readonly streamName = (process.env.LEMON_STACK_BUS_STREAM || 'LEMON_STACK_BUS').trim();
  private readonly driverMode = (process.env.LEMON_BUS_DRIVER || 'auto').trim().toLowerCase();
  private readonly codec = JSONCodec<StackBusEnvelope<any>>();
  private readonly subject = new Subject<StackBusEnvelope<any>>();
  private readonly memoryBuffer: StackBusEnvelope<any>[] = [];
  private readonly seenDedupKeys = new Set<string>();

  private nc: NatsConnection | null = null;
  private js: JetStreamClient | null = null;
  private jsm: JetStreamManager | null = null;
  private seqCounter = 0;
  private totalPublished = 0;

  async onModuleInit(): Promise<void> {
    if (this.driverMode === 'memory') {
      this.logger.log('MediaStackBusService running in memory mode');
      return;
    }
    try {
      await this.connectNats();
      this.logger.log(`MediaStackBusService connected to NATS JetStream (${this.natsUrl})`);
    } catch (err: any) {
      if (this.driverMode === 'nats') {
        throw err;
      }
      this.logger.warn(
        `NATS unavailable (${this.natsUrl}); MediaStackBusService using in-memory fallback: ${err?.message || err}`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.nc) {
      await this.nc.drain().catch(() => this.nc?.close().catch(() => {}));
      this.nc = null;
      this.js = null;
      this.jsm = null;
    }
  }

  get driver(): 'nats' | 'memory' {
    return this.nc && !this.nc.isClosed() && this.js ? 'nats' : 'memory';
  }

  async publish<TPayload = Record<string, unknown>>(
    input: MediaBusPublishInput<TPayload>,
  ): Promise<StackBusEnvelope<TPayload>> {
    const cleanDomain = input.domain.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
    const cleanEvent = input.event.trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, '_');
    const topic = `lemon.media-hub.${cleanDomain}.${cleanEvent}`;

    const envelope: StackBusEnvelope<TPayload> = {
      eventId: randomUUID(),
      seq: 0,
      topic,
      projectSlug: 'media-hub',
      domain: cleanDomain,
      event: cleanEvent,
      sourceApp: 'lemon-media-hub',
      timestamp: new Date().toISOString(),
      correlationId: input.correlationId,
      dedupKey: input.dedupKey,
      tags: input.tags ? [...new Set(input.tags.map((t) => t.toLowerCase()).filter(Boolean))] : [],
      payload: input.payload,
    };

    if (this.js) {
      const ack = await this.js.publish(
        topic,
        this.codec.encode(envelope),
        input.dedupKey ? { msgID: input.dedupKey } : undefined,
      );
      envelope.seq = ack.seq;
      if (!ack.duplicate) {
        this.totalPublished += 1;
      }
      this.subject.next(envelope);
      return envelope;
    }

    if (input.dedupKey && this.seenDedupKeys.has(input.dedupKey)) {
      return envelope;
    }
    if (input.dedupKey) {
      this.seenDedupKeys.add(input.dedupKey);
      if (this.seenDedupKeys.size > 1000) {
        const oldest = this.seenDedupKeys.values().next().value;
        if (oldest) this.seenDedupKeys.delete(oldest);
      }
    }
    envelope.seq = ++this.seqCounter;
    this.totalPublished += 1;
    this.memoryBuffer.push(envelope);
    if (this.memoryBuffer.length > 500) this.memoryBuffer.shift();
    this.subject.next(envelope);
    return envelope;
  }

  events$(topicPrefix = 'lemon.media-hub.'): Observable<StackBusEnvelope<any>> {
    return this.subject.asObservable().pipe(
      filter((env) => env.topic.startsWith(topicPrefix)),
    );
  }

  getStatus() {
    return {
      driver: this.driver,
      connected: this.driver === 'nats',
      natsUrl: this.natsUrl,
      streamName: this.streamName,
      totalPublished: this.totalPublished,
      bufferedCount: this.memoryBuffer.length,
    };
  }

  private async connectNats(): Promise<void> {
    this.nc = await connect({
      servers: this.natsUrl,
      timeout: 3000,
      maxReconnectAttempts: -1,
      reconnectTimeWait: 2000,
      name: 'lemon-media-hub',
    });
    this.jsm = await this.nc.jetstreamManager();
    this.js = this.nc.jetstream();

    try {
      await this.jsm.streams.info(this.streamName);
    } catch {
      await this.jsm.streams.add({
        name: this.streamName,
        subjects: ['lemon.>'],
        retention: RetentionPolicy.Limits,
        storage: StorageType.File,
        max_age: 7 * 24 * 60 * 60 * 1_000_000_000,
        duplicate_window: 120 * 1_000_000_000,
        allow_direct: true,
      });
    }
  }
}
