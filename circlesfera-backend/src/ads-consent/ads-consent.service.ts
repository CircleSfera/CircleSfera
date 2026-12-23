import {
  AD_CONSENT_NO_REASK_MONTHS,
  AD_CONSENT_TEXT_VERSION,
  AD_PERSONALISATION_MIN_AGE,
  ADS_CONSENT_FLAG,
  type AdChoice,
  type AdConsentSource,
  type AdConsentStatus,
  ErrorCode,
} from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import type { Locale } from '@prisma/client';
import { AppException } from '../common/errors/app.exception.js';
import { type AdAge, adAgeOf } from '../common/utils/ad-age.util.js';
import { ExperimentsService } from '../experiments/experiments.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

interface LatestAnswer {
  choice: AdChoice;
  textVersion: string;
  createdAt: Date;
}

export interface AdConsentAnswer {
  choice: AdChoice;
  textVersion: string;
  locale: Locale;
  source: AdConsentSource;
}

/**
 * The moment AD_CONSENT_NO_REASK_MONTHS calendar months before `now`. A day
 * the target month does not have is the last day it has (31 August → 28 or
 * 29 February), never a day of the month after, which would ask too soon.
 */
export function noReaskSince(now: Date): Date {
  const since = new Date(now);
  const day = since.getUTCDate();
  since.setUTCDate(1);
  since.setUTCMonth(since.getUTCMonth() - AD_CONSENT_NO_REASK_MONTHS);
  const lastDay = new Date(
    Date.UTC(since.getUTCFullYear(), since.getUTCMonth() + 1, 0),
  ).getUTCDate();
  since.setUTCDate(Math.min(day, lastDay));
  return since;
}

/**
 * Whether the screen must be shown, by the rules of advertising consent (Notion →
 * Product → Product Specifications → Advertising: Pixel, Conversions and
 * Audiences, section 3): never under 18; once to whoever never answered;
 * again only when the texts changed, and after a "no" not before
 * AD_CONSENT_NO_REASK_MONTHS have passed.
 */
export function shouldAsk(
  latest: LatestAnswer | null,
  ofAge: boolean,
  now: Date = new Date(),
): boolean {
  if (!ofAge) return false;
  if (!latest) return true;
  if (latest.textVersion === AD_CONSENT_TEXT_VERSION) return false;
  if (latest.choice === 'GENERAL') {
    return latest.createdAt <= noReaskSince(now);
  }
  return true;
}

/**
 * What applies: PERSONALISED only for someone 18 or older whose last answer was
 * PERSONALISED to the texts in force, and who does not object to ads chosen by
 * context: whoever asks for less than general ads is never given more.
 */
export function effectiveChoice(
  latest: LatestAnswer | null,
  ofAge: boolean,
  objects: boolean,
): AdChoice {
  return ofAge &&
    !objects &&
    latest?.choice === 'PERSONALISED' &&
    latest.textVersion === AD_CONSENT_TEXT_VERSION
    ? 'PERSONALISED'
    : 'GENERAL';
}

/**
 * The person's consent to personalised advertising, and their objection to ads
 * chosen by context. Both belong to the User, not to a Profile: one answer for every Profile of the person.
 * While the ads_consent flag is off nobody is asked and no answer is taken;
 * the age and text rules apply whatever the flag says. An objection is taken
 * always.
 */
@Injectable()
export class AdsConsentService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ExperimentsService)
    private readonly experiments: ExperimentsService,
  ) {}

  /**
   * The person's answer and whether the app must ask. `shownTextVersion` is
   * the version of the texts the asking app carries: an app built with other
   * texts (an older bundle on a phone or in a service worker) is not asked
   * until it updates, so it never shows a screen whose answer would be
   * refused.
   */
  async status(
    userId: string,
    shownTextVersion?: string,
  ): Promise<AdConsentStatus> {
    const [age, latest, flagOn, objection] = await Promise.all([
      this.age(userId),
      this.latest(userId),
      this.flagOn(userId),
      this.objection(userId),
    ]);
    return {
      choice: latest?.choice ?? null,
      decidedAt: latest?.createdAt.toISOString() ?? null,
      textVersion: latest?.textVersion ?? null,
      currentTextVersion: AD_CONSENT_TEXT_VERSION,
      personalisationAllowed: age.ofAge,
      dateOfBirthMissing: age.missing,
      effectiveChoice: effectiveChoice(latest, age.ofAge, !!objection),
      contextObjectedAt: objection?.createdAt.toISOString() ?? null,
      askNow:
        flagOn &&
        shownTextVersion === AD_CONSENT_TEXT_VERSION &&
        shouldAsk(latest, age.ofAge),
    };
  }

  /**
   * Records an answer as a new row: the proof of what was chosen, when, and
   * which texts were shown. Withdrawing is the same call as giving.
   */
  async answer(userId: string, answer: AdConsentAnswer) {
    if (!(await this.flagOn(userId))) {
      // Not offered yet (Ads 0, the legal review, is pending): nothing is
      // stored that nobody was shown.
      throw AppException.Forbidden(
        ErrorCode.FEATURE_DISABLED,
        'Choosing how ads are picked is not available yet.',
      );
    }
    if (answer.textVersion !== AD_CONSENT_TEXT_VERSION) {
      // The app showed texts that are no longer in force: what it shows now
      // is asked instead, so the record never names texts nobody saw.
      throw AppException.Conflict(
        ErrorCode.AD_CONSENT_TEXT_OUTDATED,
        'These texts are no longer the current ones.',
        { currentTextVersion: AD_CONSENT_TEXT_VERSION },
      );
    }
    if (answer.choice === 'PERSONALISED') {
      const age = await this.age(userId);
      if (!age.ofAge) {
        throw AppException.Forbidden(
          ErrorCode.AD_PERSONALISATION_UNDER_AGE,
          `Personalised ads are only for people ${AD_PERSONALISATION_MIN_AGE} or older.`,
          {
            minAge: AD_PERSONALISATION_MIN_AGE,
            dateOfBirthMissing: age.missing,
          },
        );
      }
    }
    await this.prisma.adConsent.create({
      data: {
        userId,
        choice: answer.choice,
        textVersion: answer.textVersion,
        locale: answer.locale,
        source: answer.source,
      },
    });
    // Answered to the texts in force, which is what the app showed.
    return this.status(userId, AD_CONSENT_TEXT_VERSION);
  }

  /**
   * Objects to ads chosen by context, or stops objecting. Nothing is asked in
   * return: not the flag, nor the age, nor a reason. Objecting again keeps the
   * first date.
   */
  async objectToContext(
    userId: string,
    objects: boolean,
    shownTextVersion?: string,
  ): Promise<AdConsentStatus> {
    if (objects) {
      await this.prisma.adContextObjection.upsert({
        where: { userId },
        create: { userId },
        update: {},
      });
    } else {
      await this.prisma.adContextObjection.deleteMany({ where: { userId } });
    }
    return this.status(userId, shownTextVersion);
  }

  /**
   * Whether ads for this person may be chosen by the topic of what they are
   * watching and by their country. For the ad server.
   */
  async allowsContextualAds(userId: string): Promise<boolean> {
    return !(await this.objection(userId));
  }

  /**
   * Whether ads for this person may use their activity on advertisers'
   * websites and apps and advertisers' audiences. For the ad server: false
   * unless someone 18 or older said yes to the texts in force and does not
   * object to ads chosen by context.
   */
  async allowsPersonalisedAds(userId: string): Promise<boolean> {
    const [age, latest, objection] = await Promise.all([
      this.age(userId),
      this.latest(userId),
      this.objection(userId),
    ]);
    return effectiveChoice(latest, age.ofAge, !!objection) === 'PERSONALISED';
  }

  private flagOn(userId: string): Promise<boolean> {
    return this.experiments.isFeatureEnabled(ADS_CONSENT_FLAG, userId);
  }

  private age(userId: string): Promise<AdAge> {
    return adAgeOf(this.prisma, userId, AD_PERSONALISATION_MIN_AGE);
  }

  private objection(userId: string): Promise<{ createdAt: Date } | null> {
    return this.prisma.adContextObjection.findUnique({
      where: { userId },
      select: { createdAt: true },
    });
  }

  private latest(userId: string): Promise<LatestAnswer | null> {
    return this.prisma.adConsent.findFirst({
      where: { userId },
      // By the order of writing, not the clock: two answers in one
      // millisecond still have a last one.
      orderBy: { seq: 'desc' },
      select: { choice: true, textVersion: true, createdAt: true },
    });
  }
}
