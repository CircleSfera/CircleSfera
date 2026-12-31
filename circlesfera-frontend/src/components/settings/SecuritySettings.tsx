import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../../stores/authStore';
import { TwoFactorSettings } from '../TwoFactorSettings';
import { ActiveSessionsSettings } from './ActiveSessionsSettings';
import { ChangePasswordSettings } from './ChangePasswordSettings';
import PasskeySettings from './PasskeySettings';
import SettingsSection from './SettingsSection';

export default function SecuritySettings() {
  const { t } = useTranslation();
  // A changed password signs out the other sessions, so their list is mounted
  // again to read them anew, and ends a second step being set up.
  const [passwordVersion, setPasswordVersion] = useState(0);
  // A session working on a Profile as a team member cannot change the
  // account's password (the server refuses it): the section is left out.
  const asTeamMember = useAuthStore((state) => !!state.profile?.memberRole);

  return (
    <div className="max-w-xl space-y-5">
      <SettingsSection
        title={t('settings.security.title')}
        description={t('settings.security.subtitle')}
        card={false}
      >
        <div className="space-y-4">
          {asTeamMember ? null : (
            <div className="rounded-xl border border-white/5 bg-white/[0.02] p-4">
              <ChangePasswordSettings
                onChanged={() => setPasswordVersion((version) => version + 1)}
              />
            </div>
          )}
          <div className="rounded-xl border border-white/5 bg-white/[0.02] p-4">
            <ActiveSessionsSettings key={passwordVersion} />
          </div>
          <div className="rounded-xl border border-white/5 bg-white/[0.02] p-4">
            <PasskeySettings />
          </div>
          <div className="rounded-xl border border-white/5 bg-white/[0.02] p-4">
            <TwoFactorSettings passwordVersion={passwordVersion} />
          </div>
        </div>
      </SettingsSection>
    </div>
  );
}
