import { Global, Module } from '@nestjs/common';
import { MediaEventsController } from './media-events.controller';
import { MediaEventsService } from './media-events.service';
import { MediaStackBusService } from './media-stack-bus.service';

@Global()
@Module({
  controllers: [MediaEventsController],
  providers: [MediaStackBusService, MediaEventsService],
  exports: [MediaStackBusService, MediaEventsService],
})
export class MediaEventsModule {}
