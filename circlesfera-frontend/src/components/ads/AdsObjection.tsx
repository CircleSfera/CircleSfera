import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import {
  ADS_CONSENT_QUERY_KEY,
  adsConsentApi,
} from '../../services/adsConsent.service';
import { apiErrorMessage } from '../../utils/apiErrorMessage';
import { Switch } from '../ui';

/**
 * Settings → Ads: the objection to ads chosen by the topic of what the person
 * is watching, their country and their interests. On until they turn it off,
 * with no reason asked. Someone who is shown no ads has nothing to object to,
 * unless they already did: then they can take it back. While the answer is
 * loading, or failed to load, the section above it says so for both.
 */
export default function AdsObjection() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();

  const { data } = useQuery({
    queryKey: ADS_CONSENT_QUERY_KEY,
    queryFn: adsConsentApi.status,
    retry: false,
  });

  const object = useMutation({
    mutationFn: (objects: boolean) => adsConsentApi.object(objects),
    onSuccess: async (status) => {
      // A status read still on its way was asked before this: it is dropped,
      // or it would show the switch as it was when it lands.
      await queryClient.cancelQueries({ queryKey: ADS_CONSENT_QUERY_KEY });
      queryClient.setQueryData(ADS_CONSENT_QUERY_KEY, status);
      toast.success(t('adsObjection.saved'));
    },
    onError: (error) => {
      toast.error(apiErrorMessage(error, t, 'adsObjection.save_error'));
    },
  });

  if (!data) return null;
  const since = data.contextObjectedAt;
  if (!data.personalisationAllowed && !since) return null;

  // What was asked for shows at once, and goes back if it is not saved.
  const objects = object.isPending ? object.variables : !!since;

  return (
    <section
      className="max-w-3xl space-y-4"
      aria-labelledby="ads-objection-title"
      data-testid="ads-objection"
    >
      <div className="space-y-2">
        <h2
          id="ads-objection-title"
          className="text-lg font-semibold text-white tracking-tight"
        >
          {t('adsObjection.title')}
        </h2>
        <p className="text-sm text-white/60 leading-relaxed max-w-xl">
          {t('adsObjection.description')}
        </p>
      </div>
      <div className="max-w-xl rounded-2xl border border-white/10 bg-white/5 p-4 space-y-2">
        <Switch
          label={t('adsObjection.label')}
          checked={!objects}
          disabled={object.isPending}
          onChange={(event) => object.mutate(!event.target.checked)}
          data-testid="ads-objection-switch"
        />
        {since ? (
          <p
            className="text-sm text-white/60"
            data-testid="ads-objection-since"
          >
            {t('adsObjection.objected', {
              date: new Date(since).toLocaleDateString(
                i18n.resolvedLanguage ?? i18n.language,
                { day: 'numeric', month: 'long', year: 'numeric' },
              ),
            })}
          </p>
        ) : null}
      </div>
    </section>
  );
}
