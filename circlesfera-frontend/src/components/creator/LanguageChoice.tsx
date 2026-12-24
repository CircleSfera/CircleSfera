import { AD_LANGUAGES, type AdLanguage } from '@circlesfera/shared';
import { useTranslation } from 'react-i18next';
import { aimedLanguages } from '../../utils/languages';
import { CreatorViewChoice } from './CreatorPieces';

interface Props {
  value: AdLanguage[];
  onChange: (languages: AdLanguage[]) => void;
}

// The language people use the app in to see a promotion or an ad: one of
// them, or all.
export default function LanguageChoice({ value, onChange }: Props) {
  const { t } = useTranslation();
  const [one] = aimedLanguages(value);
  return (
    <CreatorViewChoice<AdLanguage | 'ALL'>
      wrap
      label={t('creator.promote.language')}
      items={[
        ...AD_LANGUAGES.map((code) => ({
          value: code,
          label: t(`creator.promote.languages.${code}`),
        })),
        { value: 'ALL', label: t('creator.promote.languages.ALL') },
      ]}
      value={one ?? 'ALL'}
      onChange={(chosen) =>
        onChange(chosen === 'ALL' ? [...AD_LANGUAGES] : [chosen])
      }
    />
  );
}
