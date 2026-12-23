import {
  ADS_PER_AD_SET_MAX,
  type AdView,
  ErrorCode,
} from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import { askForReview, settleAdReview } from '../common/ads/ad-review.js';
import { AppException } from '../common/errors/app.exception.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AD_SELECT, type AdRow, adView } from './ad-campaign-view.js';
import { destinationFor } from './ad-destination.js';
import { holdAd, holdAdSet, holdEditable } from './ad-drafts.js';
import { assertAdvertisable } from './ad-post.js';
import { AdsAccessService, type Advertiser } from './ads-access.service.js';

export type AdInput = {
  name: string;
  postId: string;
  destinationUrl?: string | null;
  payerName?: string | null;
  political: boolean;
};

// What staff review of an ad: a change of any of it is reviewed again.
const REVIEWED = [
  'postId',
  'destinationUrl',
  'payerName',
  'political',
] as const satisfies Array<keyof AdRow>;

// The ads of an ad set: each shows a published post of the Profile. Whoever
// writes one says whether it is political; the answer is stored with who
// gave it and when, a yes too. A paid ad may change as a draft does.
@Injectable()
export class AdsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AdsAccessService) private readonly access: AdsAccessService,
  ) {}

  async create(
    who: Advertiser,
    adSetId: string,
    input: AdInput,
  ): Promise<AdView> {
    await this.access.assertMayWrite(who);
    const ad = await this.prisma.$transaction(async (tx) => {
      const { campaign } = await holdAdSet(tx, who, adSetId);
      const count = await tx.ad.count({ where: { adSetId } });
      if (count >= ADS_PER_AD_SET_MAX) {
        throw AppException.Conflict(
          ErrorCode.ADS_FULL,
          `An ad set has at most ${ADS_PER_AD_SET_MAX} ads`,
          { max: ADS_PER_AD_SET_MAX },
        );
      }
      const destinationUrl = destinationFor(
        campaign.objective,
        input.destinationUrl,
      );
      await assertAdvertisable(tx, who.profileId, input.postId);
      return tx.ad.create({
        data: {
          adSetId,
          name: input.name,
          postId: input.postId,
          destinationUrl,
          payerName: input.payerName || null,
          political: input.political,
          politicalDeclaredAt: new Date(),
        },
        select: AD_SELECT,
      });
    });
    return adView(ad);
  }

  async update(
    who: Advertiser,
    id: string,
    input: Partial<AdInput>,
  ): Promise<AdView> {
    await this.access.assertMayWrite(who);
    const ad = await this.prisma.$transaction(async (tx) => {
      const { campaign, ad: current } = await holdAd(tx, who, id, holdEditable);
      // An ad whose post is no longer available can still be renamed.
      if (input.postId && input.postId !== current.postId) {
        await assertAdvertisable(tx, who.profileId, input.postId);
      }
      const newAnswer =
        input.political !== undefined && input.political !== current.political;
      const changed = await tx.ad.update({
        where: { id },
        data: {
          name: input.name,
          postId: input.postId,
          ...(input.destinationUrl !== undefined && {
            destinationUrl: destinationFor(
              campaign.objective,
              input.destinationUrl,
            ),
          }),
          ...(input.payerName !== undefined && {
            payerName: input.payerName || null,
          }),
          ...(newAnswer && {
            political: input.political,
            politicalDeclaredAt: new Date(),
          }),
        },
        select: AD_SELECT,
      });
      if (REVIEWED.every((field) => changed[field] === current[field])) {
        return changed;
      }
      await askForReview(tx, { id }, campaign.status);
      await settleAdReview(tx, campaign.id);
      return tx.ad.findUniqueOrThrow({ where: { id }, select: AD_SELECT });
    });
    return adView(ad);
  }

  async remove(who: Advertiser, id: string) {
    await this.prisma.$transaction(async (tx) => {
      await holdAd(tx, who, id);
      await tx.ad.delete({ where: { id } });
    });
    return { success: true };
  }
}
