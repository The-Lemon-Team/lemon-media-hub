import { Controller, Get } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import * as os from 'os';
import { PublicRoute } from '../auth/auth.decorators';
import { PrismaService } from '../prisma/prisma.service';
import { MediaProcessorService } from '../processing/media-processor.service';
import { ProcessingQueueService } from '../processing/processing-queue.service';

@ApiTags('Health')
@Controller('api/health')
export class HealthController {
  private readonly instanceId: string;
  private readonly lanUrl: string | null;
  private readonly tailscaleUrl: string | null;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly processor: MediaProcessorService,
    private readonly queue: ProcessingQueueService,
  ) {
    this.instanceId =
      this.config.get<string>('HUB_INSTANCE_ID')?.trim() ||
      `lemon-media-hub-${os.hostname().toLowerCase()}`;
    this.lanUrl = this.config.get<string>('PUBLIC_LAN_URL')?.trim() || null;
    this.tailscaleUrl = this.config.get<string>('PUBLIC_TAILSCALE_URL')?.trim() || null;
  }

  @Get()
  @PublicRoute()
  @ApiOperation({ summary: 'Health & subsystem readiness check (includes instanceId for mobile discovery)' })
  async getHealth() {
    let dbOk = false;
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      dbOk = true;
    } catch {
      dbOk = false;
    }

    return {
      status: dbOk ? 'ok' : 'degraded',
      service: 'lemon-media-hub',
      version: '2.1.0',
      instanceId: this.instanceId,
      database: dbOk ? 'connected' : 'disconnected',
      queueReady: this.queue.isReady(),
      ffmpegAvailable: this.processor.isFfmpegAvailable(),
      endpoints: {
        lan: this.lanUrl,
        tailscale: this.tailscaleUrl,
      },
      timestamp: new Date().toISOString(),
    };
  }
}
