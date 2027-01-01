import { Module } from '@nestjs/common';
import { AIModule } from '../ai/ai.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { UploadsModule } from '../uploads/uploads.module.js';
import { UsersModule } from '../users/users.module.js';
import { OwnProfilesService } from './own-profiles.service.js';
import { ProfileEditingService } from './profile-editing.service.js';
import { ProfileNamesService } from './profile-names.service.js';
import { ProfilesController } from './profiles.controller.js';
import { ProfilesService } from './profiles.service.js';

@Module({
  imports: [UploadsModule, AIModule, UsersModule, AuthModule],
  controllers: [ProfilesController],
  providers: [
    ProfilesService,
    OwnProfilesService,
    ProfileEditingService,
    ProfileNamesService,
  ],
  exports: [ProfilesService],
})
export class ProfilesModule {}
