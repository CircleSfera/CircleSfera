import type {
  AdCampaignFigures,
  AdCampaignView,
  AdPaymentView,
  AdSetView,
  AdView,
} from '@circlesfera/shared';
import { AD_TERMS_VERSION } from '@circlesfera/shared';
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { campaignsApi } from '../../services/campaigns.service';
import { renderWithProviders } from '../../test/test-utils';
import { universalDay } from '../../utils/universalDay';
import CreatorAdsTab from './CreatorAdsTab';

const sells = vi.hoisted(() => ({ value: true }));
vi.mock('../../utils/sellsInApp', () => ({ sellsInApp: () => sells.value }));
const prompt = vi.hoisted(() => vi.fn());
vi.mock('../../utils/identityVerification', () => ({
  promptIdentityVerification: prompt,
}));
vi.mock('./CreatorPromotionsTab', () => ({
  default: () => <p>the promotions</p>,
}));
vi.mock('../../services/campaigns.service', () => ({
  campaignsApi: {
    access: vi.fn(),
    list: vi.fn(),
    posts: vi.fn(),
    get: vi.fn(),
    figures: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    createSet: vi.fn(),
    updateSet: vi.fn(),
    removeSet: vi.fn(),
    createCreative: vi.fn(),
    updateCreative: vi.fn(),
    removeCreative: vi.fn(),
    pay: vi.fn(),
    raiseBudget: vi.fn(),
    giveUpPayment: vi.fn(),
    cancel: vi.fn(),
    invoice: vi.fn(),
    creditNote: vi.fn(),
  },
}));

const api = vi.mocked(campaignsApi);
const AT = '2026-03-10T12:00:00.000Z';

const ad = (over: Partial<AdView> = {}): AdView => ({
  id: 'ad-1',
  name: 'Coats',
  postId: 'post-1',
  post: { type: 'POST', caption: 'New coats', thumbnailUrl: 'https://m/1.jpg' },
  destinationUrl: null,
  payerName: null,
  political: false,
  politicalDeclaredAt: AT,
  review: null,
  createdAt: AT,
  updatedAt: AT,
  ...over,
});
const adSet = (over: Partial<AdSetView> = {}): AdSetView => ({
  id: 'set-1',
  name: 'Cities',
  budgetType: 'DAILY',
  budgetCents: 1000,
  startsOn: universalDay(-2),
  endsOn: universalDay(4),
  days: 7,
  costCents: 7000,
  countries: ['ES'],
  languages: ['es'],
  topics: ['fashion'],
  placements: ['FEED'],
  createdAt: AT,
  updatedAt: AT,
  ads: [ad()],
  ...over,
});
const payment = (over: Partial<AdPaymentView> = {}): AdPaymentView => ({
  id: 'pay-1',
  status: 'PAID',
  budgetCents: 7000,
  raises: [],
  vatCents: 1470,
  totalCents: 8470,
  paidAt: AT,
  dispute: null,
  refund: null,
  createdAt: AT,
  ...over,
});
const campaign = (over: Partial<AdCampaignView> = {}): AdCampaignView => ({
  id: 'c-1',
  name: 'Winter',
  objective: 'REACH',
  status: 'DRAFT',
  costCents: 7000,
  problems: [],
  beingPaid: false,
  disputed: false,
  adSetCount: 1,
  adCount: 1,
  createdAt: AT,
  updatedAt: AT,
  adSets: [adSet()],
  payments: [],
  ...over,
});

const figures = (over: Partial<AdCampaignFigures> = {}): AdCampaignFigures => {
  const group = { views: 1200, clicks: 34, spentCents: 600 };
  return {
    ...group,
    people: 850,
    byAd: [{ adId: 'ad-1', people: 850, figures: group }],
    byPlacement: [{ placement: 'FRAMES', figures: group }],
    byDay: Array.from({ length: 9 }, (_, n) => ({
      day: universalDay(-n),
      figures: n === 0 ? null : group,
    })),
    ...over,
  };
};

const goTo = vi.fn();
const onToast = vi.fn();
const LIST = '/creator/ads?view=campaigns';

function Address() {
  const { pathname, search } = useLocation();
  return <output data-testid="address">{pathname + search}</output>;
}
function show(initialRoute = LIST) {
  return renderWithProviders(
    <>
      <CreatorAdsTab onToast={onToast} />
      <Address />
    </>,
    { routerProps: { initialEntries: [initialRoute], useTransitions: false } },
  );
}
async function showCampaign(over: Partial<AdCampaignView> = {}) {
  api.get.mockResolvedValue(campaign(over));
  show(`${LIST}&id=c-1`);
  await screen.findByRole('heading', { name: 'Winter' });
}
const press = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole('button', { name }));
const write = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const dialog = () => within(screen.getByRole('dialog'));

describe('CreatorAdsTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sells.value = true;
    vi.stubGlobal('location', {
      ...window.location,
      assign: goTo,
    });
    api.access.mockResolvedValue({
      open: true,
      allowed: true,
      reason: null,
      withdrawal: null,
    });
    api.list.mockResolvedValue({ data: [campaign()] });
    api.figures.mockResolvedValue(figures());
    api.posts.mockResolvedValue({
      data: [
        {
          id: 'post-9',
          type: 'POST',
          caption: 'Umbrellas',
          thumbnailUrl: 'https://m/9.jpg',
        },
      ],
    });
  });

  describe('what is shown', () => {
    it('a list that could not be loaded is not an empty one', async () => {
      api.list.mockRejectedValue(new Error('down'));
      show();
      expect(
        await screen.findByText('We could not load your campaigns.'),
      ).toBeInTheDocument();
      expect(screen.queryByText('No campaigns yet')).not.toBeInTheDocument();
      api.list.mockResolvedValue({ data: [campaign()] });
      fireEvent.click(screen.getByRole('button', { name: /again/i }));
      expect(await screen.findByText('Winter')).toBeInTheDocument();
    });

    it('says so too while the Ads Manager is closed, and leaves once there are none', async () => {
      api.access.mockResolvedValue({
        open: false,
        allowed: true,
        reason: null,
        withdrawal: null,
      });
      api.list.mockRejectedValue(new Error('down'));
      show();
      expect(
        await screen.findByText('We could not load your campaigns.'),
      ).toBeInTheDocument();
      api.list.mockResolvedValue({ data: [] });
      fireEvent.click(screen.getByRole('button', { name: /again/i }));
      expect(await screen.findByText('the promotions')).toBeInTheDocument();
    });

    it('only the promotions while the Ads Manager is closed', async () => {
      api.access.mockResolvedValue({
        open: false,
        allowed: true,
        reason: null,
        withdrawal: null,
      });
      api.list.mockResolvedValue({ data: [] });
      show();
      expect(await screen.findByText('the promotions')).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Campaigns' }),
      ).not.toBeInTheDocument();
    });

    it('the campaigns there are, though it has closed since, with no way to write more', async () => {
      api.access.mockResolvedValue({
        open: false,
        allowed: true,
        reason: null,
        withdrawal: null,
      });
      show();
      expect(await screen.findByText('Winter')).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'New campaign' }),
      ).not.toBeInTheDocument();
    });

    it('both, once it is open, and the address says which', async () => {
      show('/creator/ads');
      expect(await screen.findByText('the promotions')).toBeInTheDocument();
      fireEvent.click(await screen.findByRole('button', { name: 'Campaigns' }));
      expect(await screen.findByText('Winter')).toBeInTheDocument();
      expect(screen.queryByText('the promotions')).not.toBeInTheDocument();
      press('Promotions');
      expect(await screen.findByText('the promotions')).toBeInTheDocument();
    });

    it.each([
      ['COMPANY_NOT_VERIFIED', 'Verify my company'],
      ['BUSINESS_PROFILE_REQUIRED', 'See the plans'],
    ] as const)('what is missing to advertise: %s', async (reason, button) => {
      api.access.mockResolvedValue({
        open: true,
        allowed: false,
        reason,
        withdrawal: null,
      });
      api.list.mockResolvedValue({ data: [] });
      show();
      expect(
        await screen.findByRole('button', { name: button }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'New campaign' }),
      ).not.toBeInTheDocument();
    });

    it('why staff withdrew the access, and the way to appeal it', async () => {
      api.access.mockResolvedValue({
        open: true,
        allowed: false,
        reason: 'ACCESS_WITHDRAWN',
        withdrawal: {
          id: 'w-1',
          reason: 'FRAUD',
          explanation: 'Three cards that were stolen',
          withdrawnAt: '2026-12-20T10:00:00.000Z',
        },
      });
      show();
      expect(
        await screen.findByText(
          'We have withdrawn your access to advertising. Reason: Signs of fraud. Three cards that were stolen',
        ),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'New campaign' }),
      ).not.toBeInTheDocument();
      press('Appeal');
      expect(await screen.findByTestId('address')).toHaveTextContent(
        '/accounts/appeals?targetType=AD_ACCESS&targetId=w-1',
      );
    });

    it.each([
      ['the Ads Manager is closed', false, true],
      ['nothing is sold, as in the apps', true, false],
    ])(
      'the withdrawal of the access and its appeal, also when %s',
      async (_case, open, selling) => {
        sells.value = selling;
        api.list.mockResolvedValue({ data: [campaign()] });
        api.access.mockResolvedValue({
          open,
          allowed: false,
          reason: 'ACCESS_WITHDRAWN',
          withdrawal: {
            id: 'w-1',
            reason: 'FRAUD',
            explanation: 'Three cards that were stolen',
            withdrawnAt: '2026-12-20T10:00:00.000Z',
          },
        });
        show();
        expect(
          await screen.findByRole('button', { name: 'Appeal' }),
        ).toBeInTheDocument();
        expect(
          screen.queryByRole('button', { name: 'New campaign' }),
        ).not.toBeInTheDocument();
      },
    );

    it('in the apps, nothing to buy: what there is, and its end', async () => {
      sells.value = false;
      await showCampaign({ status: 'ACTIVE' });
      expect(
        screen.queryByRole('button', { name: 'Raise the budget' }),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Cancel the campaign' }),
      ).toBeInTheDocument();
    });

    it('the campaign that comes back from the payment page, and says nothing was paid when it was not', async () => {
      api.get.mockResolvedValue(campaign());
      show('/creator/ads?campaign=unpaid&id=c-1');
      expect(
        await screen.findByRole('heading', { name: 'Winter' }),
      ).toBeInTheDocument();
      expect(onToast).toHaveBeenCalledTimes(1);
      expect(onToast).toHaveBeenCalledWith(
        'You have not paid. Your campaign is as it was.',
        'info',
      );
    });
  });

  describe('a draft', () => {
    it('is made with a name and an objective, and opens', async () => {
      api.create.mockResolvedValue(campaign());
      api.get.mockResolvedValue(campaign());
      show();
      fireEvent.click(
        await screen.findByRole('button', { name: 'New campaign' }),
      );
      expect(dialog().getByRole('button', { name: 'Next' })).toBeDisabled();
      write('Name', ' Winter ');
      press('Clicks on a link');
      press('Next');
      await screen.findByRole('heading', { name: 'Winter' });
      expect(api.create.mock.calls[0][0]).toEqual({
        name: 'Winter',
        objective: 'LINK_CLICKS',
      });
    });

    it('says what it lacks, and is not paid until it lacks nothing', async () => {
      await showCampaign({
        adSets: [],
        adSetCount: 0,
        problems: ['NO_AD_SETS'],
      });
      expect(
        screen.getByText('Choose the days and the budget.'),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Pay for the campaign' }),
      ).toBeDisabled();
    });

    it('takes an ad set, with what it costs in sight, and goes on to its first ad', async () => {
      api.createSet.mockResolvedValue(adSet({ id: 'set-9' }));
      api.createCreative.mockResolvedValue(ad());
      await showCampaign({ adSets: [], adSetCount: 0 });
      press('Add days and budget');
      write('Euros a day', '12,50');
      write('First day', universalDay(1));
      write('Last day', universalDay(4));
      expect(dialog().getByText('€50.00 + VAT')).toBeInTheDocument();
      expect(dialog().getByText('Up to 10,000 views')).toBeInTheDocument();
      press('Stories');
      write('Countries (optional)', 'PT');
      write('Topics (optional)', 'travel');
      press('Next');
      fireEvent.click(await screen.findByText('Umbrellas'));
      expect(api.createSet).toHaveBeenCalledWith('c-1', {
        name: 'Ad set 1',
        budgetType: 'DAILY',
        budgetCents: 1250,
        startsOn: universalDay(1),
        endsOn: universalDay(4),
        countries: ['PT'],
        languages: ['en'],
        topics: ['travel'],
        placements: ['FEED', 'FRAMES'],
      });

      // Whether it is political is asked, never answered for them.
      expect(screen.getByLabelText('Name')).toHaveValue('Umbrellas');
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
      press('No');
      press('Another person or company');
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
      write('Name of who pays', 'Acme Group');
      press('Save');
      await waitFor(() =>
        expect(api.createCreative).toHaveBeenCalledWith('set-9', {
          name: 'Umbrellas',
          postId: 'post-9',
          destinationUrl: null,
          payerName: 'Acme Group',
          political: false,
        }),
      );
    });

    it('keeps a first day that has passed, and takes no other from the past', async () => {
      await showCampaign();
      press('Edit Cities');
      expect(screen.getByLabelText('First day')).toBeValid();
      write('First day', universalDay(-1));
      expect(screen.getByLabelText('First day')).toBeInvalid();
    });

    it('removes an ad whose post is gone without choosing another', async () => {
      await showCampaign({
        adSets: [adSet({ ads: [ad({ postId: null, post: null })] })],
      });
      press('Edit the ad Coats');
      fireEvent.click(
        await dialog().findByRole('button', { name: 'Remove the ad' }),
      );
      press('Remove');
      await waitFor(() => expect(api.removeCreative).toHaveBeenCalled());
    });

    it('names the ad after the words of its post, in one line', async () => {
      const [umbrellas] = (await api.posts()).data;
      api.posts.mockResolvedValue({
        data: [{ ...umbrellas, caption: 'New\n\n  coats\tfor winter' }],
      });
      await showCampaign();
      press('Add an ad');
      fireEvent.click(await screen.findByText(/for winter/));
      expect(screen.getByLabelText('Name')).toHaveValue('New coats for winter');
    });

    it('says when the posts could not be loaded, and tries again', async () => {
      const posts = await api.posts();
      api.posts.mockRejectedValue(new Error('down'));
      await showCampaign();
      press('Add an ad');
      expect(
        await screen.findByText('We could not load your posts.'),
      ).toBeInTheDocument();
      expect(screen.queryByText(/You have no posts/)).not.toBeInTheDocument();
      api.posts.mockResolvedValue(posts);
      fireEvent.click(dialog().getByRole('button', { name: /again/i }));
      expect(await screen.findByText('Umbrellas')).toBeInTheDocument();
    });

    it('lets a draft leave the page of an ad for later, a paid one never', async () => {
      api.updateCreative.mockResolvedValue(ad());
      const adSets = [
        adSet({ ads: [ad({ destinationUrl: 'https://shop.example.com' })] }),
      ];
      await showCampaign({ objective: 'LINK_CLICKS', adSets });
      press('Edit the ad Coats');
      write('Page it leads to', '');
      press('Save');
      await waitFor(() =>
        expect(api.updateCreative).toHaveBeenCalledWith(
          'ad-1',
          expect.objectContaining({ destinationUrl: null }),
        ),
      );
    });

    it('asks each ad for its page only when it is for clicks', async () => {
      api.updateCreative.mockResolvedValue(ad());
      await showCampaign({ objective: 'LINK_CLICKS', status: 'ACTIVE' });
      press('Edit the ad Coats');
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
      write('Page it leads to', 'https://shop.example.com');
      press('Save');
      await waitFor(() =>
        expect(api.updateCreative).toHaveBeenCalledWith(
          'ad-1',
          expect.objectContaining({
            postId: 'post-1',
            destinationUrl: 'https://shop.example.com',
          }),
        ),
      );
    });

    it('is paid with the address and the terms accepted, on the page of the provider', async () => {
      api.pay.mockResolvedValue({ paymentId: 'p', url: 'https://pay/1' });
      await showCampaign();
      press('Pay for the campaign');
      write('Street and number', 'Main Street 1');
      write('City', 'Valencia');
      write('Postal code', '46001');
      const go = dialog().getByRole('button', { name: 'Go to payment' });
      expect(go).toBeDisabled();
      fireEvent.click(dialog().getByRole('checkbox'));
      fireEvent.click(go);
      await waitFor(() => expect(goTo).toHaveBeenCalledWith('https://pay/1'));
      expect(api.pay).toHaveBeenCalledWith('c-1', {
        termsVersion: AD_TERMS_VERSION,
        address: {
          line1: 'Main Street 1',
          city: 'Valencia',
          postalCode: '46001',
        },
      });
    });

    it('closes and offers to verify the identity when the age has to be shown before paying', async () => {
      const refusal = {
        status: 403,
        data: { errorCode: 'PAYER_AGE_PROOF_REQUIRED' },
      };
      api.pay.mockRejectedValue(refusal);
      await showCampaign();
      press('Pay for the campaign');
      write('Street and number', 'Main Street 1');
      write('City', 'Valencia');
      fireEvent.click(dialog().getByRole('checkbox'));
      fireEvent.click(dialog().getByRole('button', { name: 'Go to payment' }));
      await waitFor(() =>
        expect(prompt).toHaveBeenCalledWith(expect.any(Function), refusal),
      );
      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
      );
    });

    it('does not change while its payment is open, which can be given up', async () => {
      api.giveUpPayment.mockResolvedValue(campaign());
      await showCampaign({ beingPaid: true });
      expect(
        screen.queryByRole('button', { name: /Edit|Add|Pay|Delete/ }),
      ).not.toBeInTheDocument();
      press('Cancel the payment');
      await waitFor(() =>
        expect(api.giveUpPayment).toHaveBeenCalledWith('c-1'),
      );
    });

    it('is deleted only when it is confirmed', async () => {
      api.remove.mockResolvedValue({});
      await showCampaign();
      press('Delete the draft');
      expect(api.remove).not.toHaveBeenCalled();
      press('Remove');
      // Back to the list, once it is gone.
      expect(
        await screen.findByRole('button', { name: 'New campaign' }),
      ).toBeInTheDocument();
      expect(api.remove).toHaveBeenCalledWith('c-1');
    });

    it('paid once, warns that its invoices go with it', async () => {
      await showCampaign({ payments: [payment()] });
      press('Delete the draft');
      expect(
        dialog().getByText(/Download its invoices first/),
      ).toBeInTheDocument();
    });

    it.each([
      ['Edit Cities', 'Remove the ad set', 'removeSet', 'set-1'],
      ['Edit the ad Coats', 'Remove the ad', 'removeCreative', 'ad-1'],
    ] as const)('%s, then removes it', async (edit, remove, method, id) => {
      api[method].mockResolvedValue({});
      await showCampaign();
      press(edit);
      press(remove);
      expect(api[method]).not.toHaveBeenCalled();
      press('Remove');
      await waitFor(() =>
        expect(vi.mocked(api[method]).mock.calls[0][0]).toBe(id),
      );
    });
  });

  describe('what a campaign got for its money', () => {
    const result = () =>
      within(
        screen.getByRole('heading', { name: 'Results' }).parentElement
          ?.parentElement as HTMLElement,
      );

    it('is not asked of a draft', async () => {
      await showCampaign();
      expect(api.figures).not.toHaveBeenCalled();
    });

    it.each(['IN_REVIEW', 'REJECTED'] as const)(
      'is told of one that ran before, and not of one that never did: %s',
      async (status) => {
        await showCampaign({ status });
        expect(
          await screen.findByRole('heading', { name: 'Results' }),
        ).toBeInTheDocument();
        expect(result().getByText('850')).toBeInTheDocument();
        cleanup();
        api.figures.mockResolvedValue(figures({ views: 0 }));
        await showCampaign({ status });
        await waitFor(() => expect(api.figures).toHaveBeenCalledTimes(2));
        expect(
          screen.queryByRole('heading', { name: 'Results' }),
        ).not.toBeInTheDocument();
      },
    );

    it('is its totals, and the same by ad, by place and by day', async () => {
      await showCampaign({ status: 'ACTIVE' });
      expect(await result().findByText('850')).toBeInTheDocument();
      expect(result().getByText('1,200')).toBeInTheDocument();
      expect(result().getByText('34')).toBeInTheDocument();
      expect(
        result().getByText('€6.00', { selector: 'p' }),
      ).toBeInTheDocument();
      expect(result().getByText(ad().name)).toBeInTheDocument();
      expect(result().getByText('850 people')).toBeInTheDocument();
      press('By place');
      expect(result().getByText('Frames')).toBeInTheDocument();
      expect(result().getByText('1,200 views')).toBeInTheDocument();
      press('By day');
      expect(result().getAllByText('1,200 views')).toHaveLength(6);
      press('See every day');
      expect(result().getAllByText('1,200 views')).toHaveLength(8);
    });

    it('says so of a group too small to tell, never a nought', async () => {
      api.figures.mockResolvedValue(
        figures({
          views: 40,
          people: null,
          clicks: null,
          byAd: [{ adId: 'ad-1', people: null, figures: null }],
        }),
      );
      await showCampaign({ status: 'COMPLETED' });
      expect(await result().findByText('40')).toBeInTheDocument();
      expect(result().getAllByText('Kept back to protect people')).toHaveLength(
        3,
      );
      expect(result().queryByText('0')).not.toBeInTheDocument();
    });

    it.each(['IN_REVIEW', 'REJECTED'] as const)(
      'of one that ran before and is %s can be asked for again when they fail',
      async (status) => {
        api.figures.mockRejectedValueOnce(new Error('down'));
        api.figures.mockResolvedValue(figures());
        await showCampaign({ status });
        await screen.findByRole('heading', { name: 'Results' });
        fireEvent.click(result().getByRole('button', { name: /again/i }));
        expect(await result().findByText('Views')).toBeInTheDocument();
      },
    );

    it('says when its people cannot be counted, which is not that they are few', async () => {
      api.figures.mockResolvedValue(figures({ people: null, clicks: 40 }));
      await showCampaign({ status: 'COMPLETED' });
      expect(
        await screen.findByText("Can't be counted in this campaign"),
      ).toBeInTheDocument();
      expect(
        result().queryByText('Kept back to protect people'),
      ).not.toBeInTheDocument();
    });

    it('is nothing yet, or could not be loaded', async () => {
      api.figures.mockRejectedValueOnce(new Error('down'));
      api.figures.mockResolvedValue(figures({ views: 0 }));
      await showCampaign({ status: 'ACTIVE' });
      expect(
        await result().findByText('We could not load the results.'),
      ).toBeInTheDocument();
      fireEvent.click(result().getByRole('button', { name: /again/i }));
      expect(
        await result().findByText(/Nobody has seen it yet/),
      ).toBeInTheDocument();
    });
  });

  describe('a paid campaign', () => {
    it('changes who it is aimed at, never its days nor its budget', async () => {
      api.updateSet.mockResolvedValue(adSet());
      await showCampaign({ status: 'ACTIVE' });
      expect(
        screen.queryByRole('button', { name: /^Add|Edit the campaign/ }),
      ).not.toBeInTheDocument();
      press('Edit Cities');
      expect(screen.queryByLabelText('Euros a day')).not.toBeInTheDocument();
      press('Frames');
      press('Both');
      press('Save');
      await waitFor(() =>
        expect(api.updateSet).toHaveBeenCalledWith('set-1', {
          name: 'Cities',
          countries: ['ES'],
          languages: ['es', 'en'],
          topics: ['fashion'],
          placements: ['FEED', 'FRAMES'],
        }),
      );
    });

    it('takes an ad set that names no language as one for all of them', async () => {
      api.updateSet.mockResolvedValue(adSet());
      await showCampaign({
        status: 'ACTIVE',
        adSets: [adSet({ languages: [] })],
      });
      press('Edit Cities');
      press('Save');
      await waitFor(() =>
        expect(api.updateSet).toHaveBeenCalledWith(
          'set-1',
          expect.objectContaining({ languages: ['es', 'en'] }),
        ),
      );
    });

    it('says why an ad was rejected and where to appeal', async () => {
      await showCampaign({
        status: 'ACTIVE',
        adSets: [
          adSet({
            ads: [
              ad({
                review: {
                  status: 'REJECTED',
                  reviewedAt: AT,
                  rejectionRule: 'MISLEADING',
                  rejectionReason: 'The discount is not on the page.',
                },
              }),
            ],
          }),
        ],
      });
      expect(
        screen.getByText(/The discount is not on the page/),
      ).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Appeal' })).toHaveAttribute(
        'href',
        '/accounts/appeals?targetType=AD_REJECTION&targetId=ad-1',
      );
    });

    it('makes a daily budget larger for the days left, today included', async () => {
      api.raiseBudget.mockResolvedValue({ paymentId: 'p', url: 'https://pay' });
      await showCampaign({
        status: 'ACTIVE',
        adSets: [
          adSet(),
          // Over: its budget does not grow.
          adSet({ id: 'set-2', name: 'Past', endsOn: universalDay(-1) }),
        ],
      });
      press('Raise the budget');
      expect(screen.queryByLabelText('Past')).not.toBeInTheDocument();
      write('Street and number', 'Main Street 1');
      write('City', 'Valencia');
      fireEvent.click(dialog().getByRole('checkbox'));
      const go = dialog().getByRole('button', { name: 'Go to payment' });
      write('Cities', '10');
      expect(go).toBeDisabled();
      write('Cities', '15');
      // Five euros more a day, for today and the four days after it.
      expect(dialog().getByText('€25.00 + VAT')).toBeInTheDocument();
      fireEvent.click(go);
      await waitFor(() =>
        expect(api.raiseBudget).toHaveBeenCalledWith(
          'c-1',
          expect.objectContaining({
            adSets: [{ id: 'set-1', budgetCents: 1500 }],
          }),
        ),
      );
    });

    it('ends for good only when it is confirmed', async () => {
      api.cancel.mockResolvedValue(campaign({ status: 'CANCELLED' }));
      await showCampaign({ status: 'IN_REVIEW' });
      press('Cancel the campaign');
      expect(api.cancel).not.toHaveBeenCalled();
      press('Cancel it');
      await waitFor(() => expect(api.cancel).toHaveBeenCalledWith('c-1'));
    });

    it('stopped by the bank says so, and its budget does not grow', async () => {
      await showCampaign({ status: 'ACTIVE', disputed: true });
      expect(screen.getAllByText('Not shown')).not.toHaveLength(0);
      expect(
        screen.queryByRole('button', { name: 'Raise the budget' }),
      ).not.toBeInTheDocument();
      press('Cancel the campaign');
      expect(
        dialog().getByText(/waits for what the bank decides/),
      ).toBeInTheDocument();
    });

    it('tells of each payment what the bank does with it', async () => {
      const due = {
        status: 'DUE',
        budgetCents: 1000,
        totalCents: null,
        hasCreditNote: false,
      } as const;
      await showCampaign({
        status: 'CANCELLED',
        disputed: true,
        payments: [
          payment({ dispute: 'OPEN', refund: due }),
          payment({ id: 'pay-2', refund: { ...due, budgetCents: 500 } }),
        ],
      });
      expect(
        screen.getByText(/because the bank disputes a payment/),
      ).toBeInTheDocument();
      expect(
        screen.getByText(/The bank disputes this payment/),
      ).toBeInTheDocument();
      // Only the one the bank does not dispute is on its way back.
      expect(screen.getAllByText(/We are refunding/)).toHaveLength(1);
      expect(screen.getByText(/We are refunding €5\.00/)).toBeInTheDocument();
    });

    it('says that it ended once the bank gave a payment back', async () => {
      await showCampaign({
        status: 'CANCELLED',
        disputed: true,
        payments: [payment({ dispute: 'LOST' })],
      });
      expect(
        screen.getByText(/ended because the bank gave you a payment back/),
      ).toBeInTheDocument();
      expect(
        screen.getByText(/gave you money back from this payment/),
      ).toBeInTheDocument();
      expect(
        screen.queryByText(/the bank disputes a payment/),
      ).not.toBeInTheDocument();
    });

    it('lists its payments with what was given back, and opens their papers', async () => {
      api.creditNote.mockResolvedValue({ url: 'https://paper' });
      await showCampaign({
        status: 'COMPLETED',
        payments: [
          payment({ id: 'pay-3', status: 'PENDING' }),
          payment({ id: 'pay-2', status: 'NOT_APPLIED' }),
          payment({
            refund: {
              status: 'MADE',
              budgetCents: 1000,
              totalCents: 1210,
              hasCreditNote: true,
            },
          }),
        ],
      });
      expect(screen.getAllByRole('button', { name: 'Invoice' })).toHaveLength(
        2,
      );
      expect(
        screen.getByText(/This payment was not used for the campaign/),
      ).toBeInTheDocument();
      expect(screen.getByText('We refunded €12.10.')).toBeInTheDocument();
      press('Credit note');
      await waitFor(() => expect(goTo).toHaveBeenCalledWith('https://paper'));
      expect(api.creditNote).toHaveBeenCalledWith('c-1', 'pay-1');
      expect(
        screen.queryByRole('button', { name: /Cancel|Raise|Edit/ }),
      ).not.toBeInTheDocument();
    });
  });
});
