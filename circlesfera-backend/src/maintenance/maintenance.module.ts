import { Module } from '@nestjs/common';
import { CreatorModule } from '../creator/creator.module.js';
import { PostsModule } from '../posts/posts.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { StoriesModule } from '../stories/stories.module.js';
import { UploadsModule } from '../uploads/uploads.module.js';
import { DueChangesService } from './due-changes.service.js';
import { EndedPromotionsService } from './ended-promotions.service.js';
import { MediaRecoveryService } from './media-recovery.service.js';
import { RecordRetentionService } from './record-retention.service.js';
import { RemovedContentErasureService } from './removed-content-erasure.service.js';

@Module({
  // CreatorModule: the refund of a promotion's unspent budget.
  imports: [
    PrismaModule,
    UploadsModule,
    StoriesModule,
    PostsModule,
    CreatorModule,
  ],
  providers: [
    EndedPromotionsService,
    MediaRecoveryService,
    DueChangesService,
    RecordRetentionService,
    RemovedContentErasureService,
  ],
})
export class MaintenanceModule {}
