import {
  AD_DESTINATION_URL_MAX_LENGTH,
  AD_NAME_MAX_LENGTH,
  AD_PAYER_NAME_MAX_LENGTH,
  type AdCampaignView,
  type AdPostView,
  type AdView,
} from '@circlesfera/shared';
import { Image as ImageIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  isDraft,
  useAdvertisablePosts,
  useCampaignChange,
} from '../../../hooks/useCampaigns';
import {
  type CreativeInput,
  campaignsApi,
} from '../../../services/campaigns.service';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import MediaThumb, { postThumbShape } from '../../common/MediaThumb';
import { ErrorState } from '../../ErrorEmptyStates';
import { Button, Dialog, Input } from '../../ui';
import { CreatorViewChoice } from '../CreatorPieces';
import {
  Choice,
  Field,
  FormActions,
  Hint,
  RowsLoading,
} from './CampaignPieces';

// What is seen of the post chosen for the ad.
type ChosenPost = AdPostView & { id: string };

interface Props {
  campaign: AdCampaignView;
  adSetId: string;
  // The ad to change; without one, a new one is made.
  ad?: AdView;
  onClose: () => void;
  onSaved: () => void;
  onRemove?: () => void;
}

// An ad: a published post of the Profile, where it leads, who pays for it and
// whether it is political, which is always asked and never answered for them.
export default function CreativeForm({
  campaign,
  adSetId,
  ad,
  onClose,
  onSaved,
  onRemove,
}: Props) {
  const { t } = useTranslation();
  const leadsSomewhere = campaign.objective === 'LINK_CLICKS';
  const [post, setPost] = useState<ChosenPost | null>(
    ad?.postId && ad.post ? { id: ad.postId, ...ad.post } : null,
  );
  const [name, setName] = useState(ad?.name ?? '');
  const [destination, setDestination] = useState(ad?.destinationUrl ?? '');
  const [otherPays, setOtherPays] = useState(!!ad?.payerName);
  const [payer, setPayer] = useState(ad?.payerName ?? '');
  const [political, setPolitical] = useState<'' | 'yes' | 'no'>(
    ad ? (ad.political ? 'yes' : 'no') : '',
  );
  const save = useCampaignChange(
    (input: CreativeInput) =>
      ad
        ? campaignsApi.updateCreative(ad.id, input)
        : campaignsApi.createCreative(adSetId, input),
    onSaved,
  );

  const titleOf = (one: { caption: string | null }) =>
    one.caption || t('creator.post.untitled');
  const choose = (one: ChosenPost) => {
    setPost(one);
    // The name is only for whoever writes the campaign: the words of the post
    // will do until they give another, in one line as every name.
    if (!name) {
      setName(
        titleOf(one)
          .replace(/[\s\p{Cc}]+/gu, ' ')
          .trim()
          .slice(0, 40)
          .trim(),
      );
    }
  };

  const removal = onRemove ? (
    <Button
      type="button"
      variant="ghost"
      className="button-alone"
      onClick={onRemove}
    >
      {t('creator.campaigns.creative_form.remove')}
    </Button>
  ) : null;

  if (!post) {
    return (
      <Dialog
        isOpen
        onClose={onClose}
        title={t('creator.campaigns.creative_form.choose_title')}
        className="max-h-[90vh]"
      >
        <div className="space-y-5">
          <PostChooser onChoose={choose} titleOf={titleOf} />
          {/* One whose post is gone can be removed without another post. */}
          {removal}
        </div>
      </Dialog>
    );
  }

  const ready =
    name.trim() !== '' &&
    political !== '' &&
    // A draft may lack it for now: it says so before it is paid, and its
    // objective changes only once its ads lead nowhere.
    (!leadsSomewhere || isDraft(campaign) || destination.trim() !== '') &&
    (!otherPays || payer.trim() !== '');

  return (
    <Dialog
      isOpen
      onClose={onClose}
      title={t(
        ad
          ? 'creator.campaigns.creative_form.edit_title'
          : 'creator.campaigns.creative_form.new_title',
      )}
      className="max-h-[90vh]"
    >
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate({
            name: name.trim(),
            postId: post.id,
            destinationUrl: (leadsSomewhere && destination.trim()) || null,
            payerName: otherPays ? payer.trim() : null,
            political: political === 'yes',
          });
        }}
      >
        {isDraft(campaign) ? null : (
          <p className="text-sm text-white/80 leading-relaxed">
            {t('creator.campaigns.reviewed_again')}
          </p>
        )}
        <div className="flex items-center gap-3">
          <MediaThumb
            src={post.thumbnailUrl}
            shape={postThumbShape(post.type)}
            fallback={<ImageIcon size={18} aria-hidden />}
          />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-white truncate">
              {titleOf(post)}
            </p>
            <button
              type="button"
              onClick={() => setPost(null)}
              className="min-h-11 -my-2 text-sm text-brand-primary-text hover:text-white transition-colors"
            >
              {t('creator.promote.change_post')}
            </button>
          </div>
        </div>
        <Field
          label={t('creator.campaigns.form.name')}
          hint={t('creator.campaigns.form.name_hint')}
        >
          {({ id, describedBy }) => (
            <Input
              id={id}
              aria-describedby={describedBy}
              value={name}
              maxLength={AD_NAME_MAX_LENGTH}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        {leadsSomewhere ? (
          <Field
            label={t('creator.campaigns.creative_form.destination')}
            hint={t('creator.campaigns.creative_form.destination_hint')}
          >
            {({ id, describedBy }) => (
              <Input
                id={id}
                aria-describedby={describedBy}
                type="url"
                inputMode="url"
                placeholder="https://"
                value={destination}
                maxLength={AD_DESTINATION_URL_MAX_LENGTH}
                onChange={(e) => setDestination(e.target.value)}
              />
            )}
          </Field>
        ) : null}
        <Choice label={t('creator.campaigns.creative_form.payer')}>
          <CreatorViewChoice
            wrap
            label={t('creator.campaigns.creative_form.payer')}
            items={[
              {
                value: 'us',
                label: t('creator.campaigns.creative_form.payer_us'),
              },
              {
                value: 'other',
                label: t('creator.campaigns.creative_form.payer_other'),
              },
            ]}
            value={otherPays ? 'other' : 'us'}
            onChange={(value) => setOtherPays(value === 'other')}
          />
        </Choice>
        {otherPays ? (
          <Field
            label={t('creator.campaigns.creative_form.payer_name')}
            hint={t('creator.campaigns.creative_form.payer_hint')}
          >
            {({ id, describedBy }) => (
              <Input
                id={id}
                aria-describedby={describedBy}
                value={payer}
                maxLength={AD_PAYER_NAME_MAX_LENGTH}
                onChange={(e) => setPayer(e.target.value)}
              />
            )}
          </Field>
        ) : null}
        <Choice
          label={t('creator.campaigns.creative_form.political')}
          hint={t('creator.campaigns.creative_form.political_hint')}
        >
          <CreatorViewChoice<'' | 'yes' | 'no'>
            wrap
            label={t('creator.campaigns.creative_form.political')}
            items={[
              { value: 'no', label: t('admin.creatives.no') },
              { value: 'yes', label: t('admin.creatives.yes') },
            ]}
            value={political}
            onChange={setPolitical}
          />
        </Choice>
        {political === 'yes' ? (
          <p role="alert" className="text-sm text-white/80 leading-relaxed">
            {t('creator.campaigns.problems.POLITICAL_AD')}
          </p>
        ) : null}
        <FormActions
          onCancel={onClose}
          label={t('creator.campaigns.save')}
          ready={ready}
          isSaving={save.isPending}
        />
        {removal}
      </form>
    </Dialog>
  );
}

function PostChooser({
  onChoose,
  titleOf,
}: {
  onChoose: (post: ChosenPost) => void;
  titleOf: (post: { caption: string | null }) => string;
}) {
  const { t } = useTranslation();
  const {
    posts,
    error,
    isLoading,
    refetch,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
  } = useAdvertisablePosts();

  if (isLoading) return <RowsLoading />;
  if (error && posts.length === 0) {
    return (
      <ErrorState
        message={apiErrorMessage(
          error,
          t,
          'creator.campaigns.creative_form.posts_failed',
        )}
        onRetry={() => void refetch()}
      />
    );
  }
  if (posts.length === 0) {
    return (
      <p className="py-8 text-center text-sm text-white/60">
        {t('creator.campaigns.creative_form.no_posts')}
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <Hint>{t('creator.campaigns.creative_form.choose_hint')}</Hint>
      <ul className="-mx-2 space-y-1">
        {posts.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              onClick={() => onChoose(item)}
              className="w-full flex items-center gap-3 p-2 rounded-xl text-left hover:bg-white/5 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/50"
            >
              <MediaThumb
                src={item.thumbnailUrl}
                shape={postThumbShape(item.type)}
                fallback={<ImageIcon size={18} aria-hidden />}
              />
              <span className="flex-1 min-w-0 text-sm font-medium text-white truncate">
                {titleOf(item)}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {hasNextPage ? (
        <Button
          variant="ghost"
          className="button-alone"
          onClick={() => void fetchNextPage()}
          isLoading={isFetchingNextPage}
        >
          {t('creator.campaigns.more')}
        </Button>
      ) : null}
    </div>
  );
}
