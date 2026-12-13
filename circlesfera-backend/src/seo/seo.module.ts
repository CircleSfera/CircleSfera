import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { UploadsModule } from '../uploads/uploads.module.js';
import { SeoController } from './seo.controller.js';
import { SeoService } from './seo.service.js';

@Module({
  // UploadsModule: which stored files are the server's own, the only ones a
  // card image is drawn from.
  imports: [PrismaModule, UploadsModule],
  controllers: [SeoController],
  providers: [SeoService],
})
export class SeoModule {}
