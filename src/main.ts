import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import * as fs from 'fs';
import * as path from 'path';
import { AppModule } from './app.module';

async function bootstrap() {
  const logger = new Logger('LemonMediaHub');
  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
    }),
  );

  const corsOrigin = process.env.CORS_ORIGIN || '*';
  app.enableCors({
    origin:
      corsOrigin === '*'
        ? true
        : corsOrigin
            .split(',')
            .map((o) => o.trim())
            .filter(Boolean),
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    exposedHeaders: ['Content-Disposition', 'Content-Length', 'ETag'],
    credentials: true,
  });

  const expressApp = app.getHttpAdapter().getInstance();

  // Serve built Mobile Web PWA (/app/)
  const mobileDir = path.join(process.cwd(), 'dist', 'mobile');
  if (fs.existsSync(mobileDir)) {
    app.useStaticAssets(mobileDir, {
      prefix: '/app/',
    });
    expressApp.get('/app', (_req: any, res: any) => res.redirect('/app/'));
    expressApp.get('/app/*', (req: any, res: any, next: any) => {
      if (req.accepts('html') && !path.extname(req.path)) {
        res.sendFile(path.join(mobileDir, 'index.html'));
      } else {
        next();
      }
    });
  }

  // Serve built Admin UI (/admin/)
  const adminDir = path.join(process.cwd(), 'dist', 'admin');
  if (fs.existsSync(adminDir)) {
    app.useStaticAssets(adminDir, {
      prefix: '/admin/',
    });
    expressApp.get('/', (_req: any, res: any) => res.redirect('/admin/'));
    expressApp.get('/admin', (_req: any, res: any) => res.redirect('/admin/'));
    expressApp.get('/admin/*', (req: any, res: any, next: any) => {
      if (req.accepts('html') && !path.extname(req.path)) {
        res.sendFile(path.join(adminDir, 'index.html'));
      } else {
        next();
      }
    });
  }

  const config = new DocumentBuilder()
    .setTitle('Lemon Media Hub API')
    .setDescription(
      'Global Single-Entry Universal File & Media Storage, Processing, Chunked Uploads, Signed Delivery, and Multi-App Access Control',
    )
    .setVersion('2.1.0')
    .addBearerAuth()
    .addApiKey({ type: 'apiKey', name: 'X-Media-Api-Key', in: 'header' }, 'x-media-api-key')
    .addTag('Auth')
    .addTag('Assets')
    .addTag('Uploads')
    .addTag('Media Delivery')
    .addTag('Folders')
    .addTag('Clients')
    .addTag('Health')
    .build();

  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('docs', app, document);

  const port = Number(process.env.PORT) || 3005;
  await app.listen(port, '0.0.0.0');

  logger.log(`Lemon Media Hub is running at: http://0.0.0.0:${port}`);
  logger.log(`Admin Studio: http://localhost:${port}/admin/ | Mobile PWA: http://localhost:${port}/app/`);
  logger.log(`OpenAPI / Swagger Docs at: http://localhost:${port}/docs`);
}

bootstrap();
