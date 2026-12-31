import { ForbiddenException } from '@nestjs/common';
import { SYSTEM_SETTING_KEYS } from '../system-settings/system-settings.constants.js';
import type { SystemSettingsService } from '../system-settings/system-settings.service.js';

/**
 * While staff have live streams switched off, nobody starts, joins or is
 * invited to be a guest of one.
 */
export async function assertLiveEnabled(
  systemSettings: SystemSettingsService,
): Promise<void> {
  const liveEnabled = await systemSettings.isEnabled(
    SYSTEM_SETTING_KEYS.LIVE_STREAMS_ENABLED,
  );
  if (!liveEnabled) {
    throw new ForbiddenException('LIVE_STREAMS_DISABLED');
  }
}
