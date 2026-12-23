import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { countryOptions } from '../../utils/countries';
import ChipPicker from './ChipPicker';

interface Props {
  id: string;
  value: string[];
  onChange: (countries: string[]) => void;
  describedBy?: string;
}

// The countries a promotion or a campaign is aimed at, chosen from the closed
// list. None chosen reaches everywhere.
export default function CountryPicker(props: Props) {
  const { t, i18n } = useTranslation();
  const options = useMemo(() => countryOptions(i18n.language), [i18n.language]);
  return (
    <ChipPicker
      {...props}
      options={options}
      addLabel={t('creator.promote.countries_add')}
      removeLabel={(name) => t('creator.promote.countries_remove', { name })}
      noneLabel={t('creator.promote.countries_everywhere')}
    />
  );
}
