import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { RedisModule } from '../../redis/redis.module';
import { SceneCaseAdminController, SceneCaseController } from './scene-case.controller';
import { SceneCaseFilesService } from './scene-case-files.service';
import { SceneCaseQueueService } from './scene-case-queue.service';
import { SceneCaseService } from './scene-case.service';

@Module({
  imports: [PrismaModule, RedisModule],
  controllers: [SceneCaseController, SceneCaseAdminController],
  providers: [SceneCaseService, SceneCaseFilesService, SceneCaseQueueService],
})
export class SceneCaseModule {}
