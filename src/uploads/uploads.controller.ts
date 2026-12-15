import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { MediaVisibility } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsArray, IsEnum, IsInt, IsNotEmpty, IsOptional, IsString, Min } from 'class-validator';
import { Request } from 'express';
import { MediaCaller, RequireScope } from '../auth/auth.decorators';
import { MediaCallerContext } from '../auth/auth.types';
import { UploadsService } from './uploads.service';

class InitUploadDto {
  @IsString()
  @IsNotEmpty()
  filename!: string;

  @IsOptional()
  @IsString()
  mimeType?: string;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  totalBytes!: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(65536)
  chunkSize?: number;

  @IsOptional()
  @IsString()
  folderPath?: string;

  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];

  @IsOptional()
  @IsEnum(MediaVisibility)
  visibility?: MediaVisibility;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  allowedClients?: string[];
}

@ApiTags('Uploads')
@ApiBearerAuth()
@Controller('api/uploads')
export class UploadsController {
  constructor(private readonly uploadsService: UploadsService) {}

  @Post('init')
  @RequireScope('media:write')
  @ApiOperation({ summary: 'Initialize a chunked resumable upload session (mobile / Tailscale friendly)' })
  async initUpload(@MediaCaller() caller: MediaCallerContext, @Body() dto: InitUploadDto) {
    return this.uploadsService.initSession(caller, dto);
  }

  @Get(':uploadId')
  @RequireScope('media:write')
  @ApiOperation({ summary: 'Inspect chunked upload session progress & received chunk indices' })
  async getStatus(@Param('uploadId') uploadId: string) {
    return this.uploadsService.getSessionStatus(uploadId);
  }

  @Patch(':uploadId/chunk')
  @RequireScope('media:write')
  @UseInterceptors(FileInterceptor('chunk'))
  @ApiOperation({ summary: 'Upload a single chunk (multipart field "chunk" or raw octet-stream body)' })
  async uploadChunk(
    @Param('uploadId') uploadId: string,
    @Query('index') indexRaw: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Req() req: Request,
  ) {
    const index = Number(indexRaw);
    if (!Number.isInteger(index) || index < 0) {
      throw new BadRequestException('Query param "index" must be a non-negative integer');
    }

    let buf: Buffer;
    if (file?.buffer) {
      buf = file.buffer;
    } else if (Buffer.isBuffer(req.body)) {
      buf = req.body;
    } else {
      throw new BadRequestException('Chunk binary payload is required');
    }

    return this.uploadsService.writeChunk(uploadId, index, buf);
  }

  @Post(':uploadId/complete')
  @RequireScope('media:write')
  @ApiOperation({ summary: 'Assemble uploaded chunks and register asset in Lemon Media Hub' })
  async completeUpload(
    @MediaCaller() caller: MediaCallerContext,
    @Param('uploadId') uploadId: string,
  ) {
    return this.uploadsService.completeSession(caller, uploadId);
  }

  @Delete(':uploadId')
  @RequireScope('media:write')
  @ApiOperation({ summary: 'Abort and clean up a chunked upload session' })
  async abortUpload(@Param('uploadId') uploadId: string) {
    return this.uploadsService.cleanupSession(uploadId);
  }
}
