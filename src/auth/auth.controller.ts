import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsNotEmpty, IsOptional, IsString, Max, Min } from 'class-validator';
import { Request, Response } from 'express';
import { MediaCaller, PublicRoute, RequireAdmin } from './auth.decorators';
import { AuthService } from './auth.service';
import { MediaCallerContext } from './auth.types';

class LoginDto {
  @IsString()
  @IsNotEmpty()
  username!: string;

  @IsString()
  @IsNotEmpty()
  password!: string;
}

class CreateDeviceTokenDto {
  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsOptional()
  @IsString()
  platform?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  ttlDays?: number;
}

class CreatePairCodeDto {
  @IsOptional()
  @IsString()
  lanUrl?: string;

  @IsOptional()
  @IsString()
  tailscaleUrl?: string;

  @IsOptional()
  @IsString()
  publicUrl?: string;
}

class ExchangePairCodeDto {
  @IsString()
  @IsNotEmpty()
  code!: string;

  @IsOptional()
  @IsString()
  deviceName?: string;

  @IsOptional()
  @IsString()
  platform?: string;
}

@ApiTags('Auth')
@Controller('api/auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('login')
  @PublicRoute()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Authenticate as the single global Admin user' })
  login(@Body() dto: LoginDto, @Res({ passthrough: true }) res: Response) {
    const valid = this.authService.verifyAdminCredentials(dto.username, dto.password);
    if (!valid) {
      throw new UnauthorizedException('Invalid admin username or password');
    }

    const token = this.authService.signAdminToken(dto.username);
    res.cookie(this.authService.getCookieName(), token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: this.authService.getTokenTtlSeconds() * 1000,
    });

    return {
      accessToken: token,
      admin: {
        username: dto.username,
        role: 'admin',
      },
    };
  }

  @Post('logout')
  @PublicRoute()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Clear admin session cookie' })
  logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie(this.authService.getCookieName(), { path: '/' });
    return { success: true };
  }

  @Get('me')
  @RequireAdmin()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Check current admin or mobile device session' })
  me(@MediaCaller() caller: MediaCallerContext) {
    return caller;
  }

  @Get('devices')
  @RequireAdmin()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List paired mobile devices (DeviceTokens)' })
  listDevices() {
    return this.authService.listDevices();
  }

  @Post('devices')
  @RequireAdmin()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create a long-lived mobile DeviceToken' })
  createDevice(@Body() dto: CreateDeviceTokenDto) {
    return this.authService.createDeviceToken(dto);
  }

  @Delete('devices/:id')
  @RequireAdmin()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoke a paired mobile device token' })
  async revokeDevice(@Param('id') id: string) {
    const ok = await this.authService.revokeDevice(id);
    if (!ok) throw new NotFoundException(`Device '${id}' not found`);
    return { success: true };
  }

  @Post('pair-code')
  @RequireAdmin()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Generate a 5-minute one-time pairing code + QR payload for mobile app' })
  createPairCode(@Body() dto: CreatePairCodeDto, @Req() req: Request) {
    const host = req.get('host');
    const proto = req.protocol || 'http';
    const fallbackOrigin = host ? `${proto}://${host}` : undefined;
    return this.authService.createPairCode({
      lanUrl: dto.lanUrl,
      tailscaleUrl: dto.tailscaleUrl,
      publicUrl: dto.publicUrl,
      fallbackOrigin,
    });
  }

  @Post('pair-exchange')
  @PublicRoute()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Exchange a one-time pairing code for a long-lived mobile DeviceToken' })
  async exchangePairCode(@Body() dto: ExchangePairCodeDto) {
    const result = await this.authService.exchangePairCode(dto);
    if (!result) {
      throw new UnauthorizedException('Pairing code is invalid or expired');
    }
    return result;
  }
}
