import type {
  AdAccessWithdrawalReason,
  AdRejectionRule,
  CompanyRejectionReason,
  Locale,
  ReportReason,
  SuspensionCause,
} from '@prisma/client';
import type { NotShownNotice } from '../common/promotions/promotion-not-shown.js';

// In-app notices and push texts, written in the recipient account's
// language when the notice is created. Social notices hold only the action
// ("liked your post"): the app and the push title show who did it.

type ContentType =
  'post' | 'comment' | 'story' | 'message' | 'live' | 'account';

// What is left before an ad whose appeal was won is shown: staff check it, or
// its campaign, whose payment was given back, is paid again. Or why it is not
// shown: the campaign has ended, or the person may not advertise.
// The last two are of a promotion, which ended when it was rejected: with money
// to give back, and with none.
export type AdAfterAppeal =
  | 'REVIEW'
  | 'PAY_AGAIN'
  | 'OVER'
  | 'NO_ACCESS'
  | 'PROMOTE_REFUNDED'
  | 'PROMOTE_AGAIN';

export const AD_NEXT = {
  en: {
    REVIEW:
      'We still have to check your ad before it is shown. We will tell you when that is done.',
    PAY_AGAIN:
      'The payment of its campaign was given back, so the campaign is a draft again. Pay for it to show your ad.',
    OVER: 'Its campaign has ended, so your ad is not shown again.',
    NO_ACCESS: 'You cannot advertise at the moment, so your ad is not shown.',
    PROMOTE_AGAIN:
      'Your promotion is not shown again by itself. You can promote the post once more.',
    PROMOTE_REFUNDED:
      'What your promotion did not spend goes back to you, so it is not shown again. You can promote the post once more.',
  },
  es: {
    REVIEW:
      'Aún tenemos que comprobar tu anuncio antes de mostrarlo. Te avisaremos cuando esté hecho.',
    PAY_AGAIN:
      'Se devolvió el pago de su campaña, así que vuelve a ser un borrador. Págala para mostrar tu anuncio.',
    OVER: 'Su campaña ya ha terminado, así que tu anuncio no vuelve a mostrarse.',
    NO_ACCESS:
      'Ahora mismo no puedes anunciarte, así que tu anuncio no se muestra.',
    PROMOTE_AGAIN:
      'Tu promoción no vuelve a mostrarse por sí sola. Puedes promocionar la publicación otra vez.',
    PROMOTE_REFUNDED:
      'Te devolvemos lo que tu promoción no gastó, así que no vuelve a mostrarse. Puedes promocionar la publicación otra vez.',
  },
} as const satisfies Record<string, Record<AdAfterAppeal, string>>;

// Why a promotion that runs is shown to nobody, and what can be done.
const NOT_SHOWN = {
  en: {
    POST_NOT_FOUND:
      'the post is no longer available. If you cancel the campaign, the budget it did not use goes back to you.',
    STORY_NOT_FOUND:
      'the story is no longer available. If you cancel the campaign, the budget it did not use goes back to you.',
    PROMOTION_CONTENT_NOT_PUBLIC:
      'the post or the profile is not public. Make them public and it will be shown again, or cancel the campaign and the budget it did not use goes back to you.',
    CONTENT_UNDER_REVIEW:
      'we are reviewing the post. It will be shown again if it passes before the campaign ends.',
    PROFILE_SUSPENDED:
      'the profile is suspended. It will be shown again when the suspension ends, if the campaign has not ended by then. If you cancel the campaign, the budget it did not use goes back to you.',
    PAYMENT_DISPUTED:
      'the bank is disputing its payment. If the payment stands, the campaign can go on or, if it has ended by then, the budget it did not use goes back to you.',
    PAID_ONCE_ENDED:
      'we had rejected it, or you had cancelled it, when your payment arrived. What you paid goes back to you.',
  },
  es: {
    POST_NOT_FOUND:
      'la publicación ya no está disponible. Si cancelas la campaña, te devolvemos el presupuesto que no se ha usado.',
    STORY_NOT_FOUND:
      'la historia ya no está disponible. Si cancelas la campaña, te devolvemos el presupuesto que no se ha usado.',
    PROMOTION_CONTENT_NOT_PUBLIC:
      'la publicación o el perfil no son públicos. Hazlos públicos para que vuelva a mostrarse, o cancela la campaña y te devolvemos el presupuesto que no se ha usado.',
    CONTENT_UNDER_REVIEW:
      'estamos revisando la publicación. Volverá a mostrarse si pasa la revisión antes de que acabe la campaña.',
    PROFILE_SUSPENDED:
      'el perfil está suspendido. Volverá a mostrarse cuando acabe la suspensión, si la campaña no ha acabado para entonces. Si cancelas la campaña, te devolvemos el presupuesto que no se ha usado.',
    PAYMENT_DISPUTED:
      'el banco tiene su pago en disputa. Si el pago se mantiene, la campaña podrá seguir o, si para entonces ya ha acabado, te devolvemos el presupuesto que no se ha usado.',
    PAID_ONCE_ENDED:
      'la habíamos rechazado, o la habías cancelado, cuando nos llegó tu pago. Te devolvemos lo que has pagado.',
  },
} as const satisfies Record<string, Record<NotShownNotice, string>>;

// The same reasons, said of a story.
const STORY_NOT_SHOWN: Record<
  'en' | 'es',
  Partial<Record<NotShownNotice, string>>
> = {
  en: {
    PROMOTION_CONTENT_NOT_PUBLIC:
      'not everyone can see the story. If your profile is private, make it public and it will be shown again, or cancel the campaign and the budget it did not use goes back to you.',
    CONTENT_UNDER_REVIEW:
      'we are reviewing the story. It will be shown again if it passes before the campaign ends.',
  },
  es: {
    PROMOTION_CONTENT_NOT_PUBLIC:
      'no todo el mundo puede ver la historia. Si tu perfil es privado, hazlo público para que vuelva a mostrarse, o cancela la campaña y te devolvemos el presupuesto que no se ha usado.',
    CONTENT_UNDER_REVIEW:
      'estamos revisando la historia. Volverá a mostrarse si pasa la revisión antes de que acabe la campaña.',
  },
};

const notShown = (
  locale: 'en' | 'es',
  { reason, ofStory }: { reason: NotShownNotice; ofStory?: true },
): string =>
  (ofStory && STORY_NOT_SHOWN[locale][reason]) || NOT_SHOWN[locale][reason];

export type Notice =
  | { key: 'post_liked' }
  | { key: 'comment_liked' }
  | { key: 'post_commented' }
  | { key: 'comment_replied' }
  | { key: 'mentioned_in_comment' }
  | { key: 'mentioned_in_post' }
  | { key: 'tagged_in_post' }
  | { key: 'tag_pending' }
  | { key: 'collab_invited' }
  | { key: 'collab_accepted' }
  | { key: 'mentioned_in_story' }
  | { key: 'countdown_ended'; title: string }
  | { key: 'followed' }
  | { key: 'follow_requested' }
  | { key: 'follow_accepted' }
  | { key: 'likes_aggregated'; name: string; target: 'post' | 'comment' }
  | {
      key: 'content_moderated';
      contentType: string;
      status: 'restored' | 'hidden' | 'removed' | 'flagged';
      note?: string;
      automated?: boolean;
    }
  | { key: 'report_updated'; reportType: string; status: string }
  | {
      key: 'appeal_decided';
      outcome: string;
      notes?: string;
      adNext?: AdAfterAppeal;
    }
  | { key: 'account_suspended'; until: Date; reason?: string }
  | { key: 'account_warned'; reason?: string }
  | { key: 'live_host_warned'; reason: string }
  | { key: 'bot_labeled' }
  | { key: 'promotion_approved' }
  | { key: 'promotion_not_shown'; reason: NotShownNotice; ofStory?: true }
  | {
      key: 'promotion_rejected';
      rule: AdRejectionRule;
      reason: string;
      ofStory?: true;
      // Refunded now; or, not made yet, under way.
      refunded?: boolean;
      refundUnderWay?: boolean;
    }
  | {
      key: 'profile_warning';
      rule: ReportReason;
      expires: Date;
    }
  | {
      key: 'profile_strike';
      rule: ReportReason;
      expires: Date;
      count: number;
      max: number;
      consequence: 'NONE' | 'SUSPENDED' | 'BANNED';
      suspendedUntil?: Date;
    }
  | { key: 'profile_banned' }
  | { key: 'profile_suspended_activity'; until: Date }
  | { key: 'profile_suspended_cause'; until: Date; cause: SuspensionCause }
  | {
      key: 'profile_restricted';
      by: 'automated' | 'staff';
      hours: number;
      days: number;
    }
  // The app shows it as coming from Support, like a sender.
  | { key: 'support_answered'; subject: string }
  // Sent by the Business Profile to the person invited to its team.
  | { key: 'team_invited'; role: 'ADMINISTRATOR' | 'EDITOR' }
  // Sent by the person to the Business Profile they joined.
  | { key: 'team_accepted'; role: 'ADMINISTRATOR' | 'EDITOR' }
  | { key: 'live_started' }
  // To a Profile that asked to be reminded of a scheduled live.
  | { key: 'live_starting_soon'; title: string }
  | { key: 'scheduled_live_started'; title: string }
  // Staff reviewed the ads of a campaign.
  | { key: 'ad_campaign_approved'; campaign: string }
  | {
      key: 'ad_rejected';
      ad: string;
      rule: AdRejectionRule;
      reason: string;
      // Whether the whole campaign was rejected with it.
      campaignRejected: boolean;
    }
  // Staff took the access to advertising from the person, or gave it back.
  | {
      key: 'ad_access_withdrawn';
      reason: AdAccessWithdrawalReason;
      explanation: string;
    }
  | { key: 'ad_access_restored' }
  // Someone who saw what the Profile shared is worried about it.
  | { key: 'support_resources' }
  // Someone confirmed that the second step of the sign-in is to be taken off,
  // its passkeys with it or not. After an objection, the settings do not stop
  // it.
  | {
      key: 'second_step_reset';
      endsAt: Date;
      removesPasskeys?: boolean;
      afterObjection?: boolean;
    }
  // Staff decided on the Profile's company verification.
  | { key: 'company_verified' }
  | {
      key: 'company_rejected';
      reason: CompanyRejectionReason;
      note?: string | null;
    };

export type NoticeKey = Notice['key'];

const AD_ACCESS_REASON: Record<
  Locale,
  Record<AdAccessWithdrawalReason, string>
> = {
  en: {
    TERMS_BROKEN: 'your ads broke the advertising terms',
    FRAUD: 'there are signs of fraud',
    PAYMENT_TAKEN_BACK: 'your bank took back an advertising payment',
    AUTHORITY: 'an authority ordered it',
  },
  es: {
    TERMS_BROKEN: 'tus anuncios incumplen las condiciones de publicidad',
    FRAUD: 'hay indicios de fraude',
    PAYMENT_TAKEN_BACK: 'tu banco revirtió un pago de publicidad',
    AUTHORITY: 'lo ha ordenado una autoridad',
  },
};

const DATE_LOCALE: Record<Locale, string> = { en: 'en-GB', es: 'es-ES' };

function day(locale: Locale, date: Date): string {
  return date.toLocaleDateString(DATE_LOCALE[locale], {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

// A day and an hour in the zone the text names: whoever reads it may be
// anywhere, and an hour with no zone would be read as theirs.
export function inMadrid(locale: Locale, date: Date): string {
  return date.toLocaleString(DATE_LOCALE[locale], {
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Madrid',
  });
}

function contentType(value: string): ContentType {
  const v = value.toLowerCase();
  if (v === 'comment' || v === 'story' || v === 'message' || v === 'live') {
    return v;
  }
  if (v === 'user' || v === 'account' || v === 'profile') return 'account';
  return 'post';
}

const CONTENT: Record<Locale, Record<ContentType, string>> = {
  en: {
    post: 'post',
    comment: 'comment',
    story: 'story',
    message: 'message',
    live: 'live',
    account: 'account',
  },
  es: {
    post: 'publicación',
    comment: 'comentario',
    story: 'historia',
    message: 'mensaje',
    live: 'directo',
    account: 'cuenta',
  },
};

// The rule of advertising an ad breaks, after "was rejected:".
const AD_RULE: Record<Locale, Record<AdRejectionRule, string>> = {
  en: {
    ILLEGAL: 'it advertises something illegal',
    WEAPONS: 'weapons, ammunition and explosives are not advertised',
    DRUGS: 'drugs and unauthorised substances are not advertised',
    TOBACCO: 'tobacco and electronic cigarettes are not advertised',
    MEDICINES: 'medicines and medical devices are not advertised',
    ALCOHOL: 'alcoholic drinks are not advertised',
    GAMBLING: 'gambling and betting are not advertised',
    SEXUAL: 'sexual content and services are not advertised',
    POLITICAL: 'political and social issue ads are not allowed',
    MISLEADING: 'it is misleading',
    MALWARE: 'it leads to software that spies, harms or deceives',
    IMPERSONATION: 'it uses the identity or the brand of somebody else',
    MINORS: 'it is aimed at people under 18',
    RISKY_FINANCE: 'high-risk financial products are not advertised',
    CRYPTO: 'crypto-assets are not advertised',
    PERSONAL_ATTRIBUTES: 'it suggests sensitive facts about whoever sees it',
    DESTINATION:
      'its link does not work, does not match the ad or asks for data deceptively',
    PAYER: 'it does not say who pays for it',
    COMMUNITY_GUIDELINES: 'it breaks the community guidelines',
    BUYER_UNDER_18: 'only people aged 18 or older can pay for a promotion',
  },
  es: {
    ILLEGAL: 'anuncia algo ilegal',
    WEAPONS: 'no se anuncian armas, munición ni explosivos',
    DRUGS: 'no se anuncian drogas ni sustancias no autorizadas',
    TOBACCO: 'no se anuncian tabaco ni cigarrillos electrónicos',
    MEDICINES: 'no se anuncian medicamentos ni productos sanitarios',
    ALCOHOL: 'no se anuncian bebidas alcohólicas',
    GAMBLING: 'no se anuncian juegos de azar ni apuestas',
    SEXUAL: 'no se anuncian contenido ni servicios sexuales',
    POLITICAL: 'no se permiten anuncios políticos ni sobre asuntos sociales',
    MISLEADING: 'es engañoso',
    MALWARE: 'lleva a un programa que espía, daña o engaña',
    IMPERSONATION: 'usa la identidad o la marca de otra persona o empresa',
    MINORS: 'se dirige a menores de 18 años',
    RISKY_FINANCE: 'no se anuncian productos financieros de alto riesgo',
    CRYPTO: 'no se anuncian criptoactivos',
    PERSONAL_ATTRIBUTES: 'insinúa datos sensibles de quien lo ve',
    DESTINATION:
      'su enlace no funciona, no corresponde al anuncio o pide datos de forma engañosa',
    PAYER: 'no dice quién lo paga',
    COMMUNITY_GUIDELINES: 'incumple las normas de la comunidad',
    BUYER_UNDER_18: 'solo puede pagar una promoción quien tiene 18 años o más',
  },
};

// Spanish article for "una publicación", "un comentario"...
const ES_ARTICLE: Record<ContentType, string> = {
  post: 'una',
  comment: 'un',
  story: 'una',
  message: 'un',
  live: 'un',
  account: 'una',
};

const REPORT_STATUS: Record<Locale, Record<string, string>> = {
  en: {
    PENDING: 'pending',
    REVIEWING: 'under review',
    RESOLVED: 'resolved',
    REJECTED: 'dismissed',
  },
  es: {
    PENDING: 'pendiente',
    REVIEWING: 'en revisión',
    RESOLVED: 'resuelta',
    REJECTED: 'desestimada',
  },
};

const RULES: Record<Locale, Record<ReportReason, string>> = {
  en: {
    SPAM: 'spam',
    HARASSMENT: 'harassment',
    ILLEGAL_CONTENT: 'illegal content',
    VIOLENCE: 'violence',
    HATE_SPEECH: 'hate speech',
    IMPERSONATION: 'impersonation',
    CSAM: 'child sexual abuse material',
    SEXUAL_CONTENT: 'nudity or sexual content',
    SCAM: 'scam',
    SELF_HARM: 'self-harm',
    INTELLECTUAL_PROPERTY: 'an infringement of intellectual property',
    OTHER: 'a community guidelines violation',
  },
  es: {
    SPAM: 'spam',
    HARASSMENT: 'acoso',
    ILLEGAL_CONTENT: 'contenido ilegal',
    VIOLENCE: 'violencia',
    HATE_SPEECH: 'discurso de odio',
    IMPERSONATION: 'suplantación de identidad',
    CSAM: 'material de abuso sexual infantil',
    SEXUAL_CONTENT: 'desnudos o contenido sexual',
    SCAM: 'estafa',
    SELF_HARM: 'autolesión',
    INTELLECTUAL_PROPERTY: 'una infracción de propiedad intelectual',
    OTHER: 'un incumplimiento de las normas de la comunidad',
  },
};

const rule = (locale: Locale, value: ReportReason) => RULES[locale][value];

// The roles of a team member, as a notice says them.
// Why a company verification was rejected, as a full sentence.
const COMPANY_REJECTION: Record<
  Locale,
  Record<CompanyRejectionReason, string>
> = {
  en: {
    DOCUMENTS_UNREADABLE: 'The documents could not be read.',
    DOCUMENTS_NOT_ACCEPTED:
      'The documents are not the ones asked for. Settings says which ones your country needs.',
    DETAILS_DO_NOT_MATCH:
      'The legal name or the number do not match the documents.',
    NAME_NOT_IDENTITY:
      'The name on the documents does not match your verified identity.',
    OTHER: 'It could not be approved.',
  },
  es: {
    DOCUMENTS_UNREADABLE: 'No se pudieron leer los documentos.',
    DOCUMENTS_NOT_ACCEPTED:
      'Los documentos no son los que se piden. En Ajustes verás cuáles hacen falta en tu país.',
    DETAILS_DO_NOT_MATCH:
      'El nombre legal o el número no coinciden con los documentos.',
    NAME_NOT_IDENTITY:
      'El nombre de los documentos no coincide con tu identidad verificada.',
    OTHER: 'No se pudo aprobar.',
  },
};

const TEAM_ROLE: Record<Locale, Record<'ADMINISTRATOR' | 'EDITOR', string>> = {
  en: { ADMINISTRATOR: 'administrator', EDITOR: 'editor' },
  es: { ADMINISTRATOR: 'administrador', EDITOR: 'editor' },
};

// The serious causes of a direct suspension, as the Profile reads them after
// "for" / "por". A compromised Profile has its own sentence.
const SUSPENSION_CAUSES: Record<
  Locale,
  Record<Exclude<SuspensionCause, 'COMPROMISED'>, string>
> = {
  en: {
    CHILD_EXPLOITATION: 'content or conduct that sexually exploits minors',
    VIOLENCE: 'violence or threats',
    ILLEGAL: 'illegal content or activity',
    HATE_SPEECH: 'hate speech',
    HARASSMENT: 'serious harassment',
    SCAM: 'a scam or fraud',
  },
  es: {
    CHILD_EXPLOITATION: 'contenido o conducta de explotación sexual de menores',
    VIOLENCE: 'violencia o amenazas',
    ILLEGAL: 'contenido o actividad ilegal',
    HATE_SPEECH: 'discurso de odio',
    HARASSMENT: 'acoso grave',
    SCAM: 'estafa o fraude',
  },
};

// A note written by staff may end without a full stop; the next sentence
// needs one before it.
const endSentence = (text: string) =>
  /[.!?…]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`;

const withNote = (text: string, label: string, note?: string) =>
  note?.trim() ? `${text} ${label}: ${note.trim()}` : text;

// The other ways to seek redress, named in every decision that can be
// appealed and in a rejected appeal.
const REDRESS: Record<Locale, string> = {
  en: 'You can also turn to a certified out-of-court dispute settlement body or to the courts.',
  es: 'También puedes acudir a un órgano certificado de resolución extrajudicial de litigios o a los tribunales.',
};

// How a decision can be appealed: once, within six months.
const APPEAL: Record<Locale, string> = {
  en: `You can appeal this decision once, within six months. ${REDRESS.en}`,
  es: `Puedes apelar esta decisión una vez, en los seis meses siguientes. ${REDRESS.es}`,
};

// The ways to seek redress when the decision itself cannot be appealed.
const REDRESS_ONLY: Record<Locale, string> = {
  en: 'You can turn to a certified out-of-court dispute settlement body or to the courts.',
  es: 'Puedes acudir a un órgano certificado de resolución extrajudicial de litigios o a los tribunales.',
};

// Why staff removed something, when they wrote no note: the same words the
// removal email uses.
const GENERIC_REASON: Record<Locale, string> = {
  en: 'Violation of the community guidelines',
  es: 'Incumplimiento de las normas de la comunidad',
};

// A note on a removal by staff is its reason, and there always is one.
// Other decisions show the note as it is, and an automated decision never
// shows its assessment.
function moderationNote(
  locale: Locale,
  n: Extract<Notice, { key: 'content_moderated' }>,
): { label: 'note' | 'reason'; note?: string } {
  if (n.status !== 'removed' || n.automated) {
    return { label: 'note', note: n.note };
  }
  return { label: 'reason', note: n.note?.trim() || GENERIC_REASON[locale] };
}

// The redress follows the note as a sentence of its own.
const withRedress = (text: string, redress: string) =>
  redress ? `${endSentence(text)}${redress}` : text;

// What a moderated item's notice says about redress. Only a post can be
// appealed today; a hidden or removed comment or story names the other
// ways to seek redress, and nothing is said when content is restored.
function noticeAppeal(
  locale: Locale,
  status: 'restored' | 'hidden' | 'removed' | 'flagged',
  type: string,
): string {
  if (status !== 'hidden' && status !== 'removed') return '';
  return contentType(type) === 'post'
    ? ` ${APPEAL[locale]}`
    : ` ${REDRESS_ONLY[locale]}`;
}

function renderEn(n: Notice): string {
  switch (n.key) {
    case 'post_liked':
      return 'liked your post';
    case 'comment_liked':
      return 'liked your comment';
    case 'post_commented':
      return 'commented on your post';
    case 'comment_replied':
      return 'replied to your comment';
    case 'mentioned_in_comment':
      return 'mentioned you in a comment';
    case 'mentioned_in_post':
      return 'mentioned you in a post';
    case 'tagged_in_post':
      return 'tagged you in a post';
    case 'tag_pending':
      return 'wants to tag you in a post. Review it in Settings, Tags';
    case 'collab_invited':
      return 'invited you to be a collaborator on a post';
    case 'collab_accepted':
      return 'accepted to be a collaborator on your post';
    case 'mentioned_in_story':
      return 'mentioned you in their story';
    case 'countdown_ended':
      return `countdown “${n.title}” has ended`;
    case 'followed':
      return 'started following you';
    case 'follow_requested':
      return 'requested to follow you';
    case 'follow_accepted':
      return 'accepted your follow request';
    case 'likes_aggregated':
      // The sender may have no name (deleted Profile): no blank subject.
      return n.name
        ? `${n.name} and others liked your ${n.target}`
        : `Several people liked your ${n.target}`;
    case 'content_moderated': {
      const verb = {
        restored: 'restored',
        hidden: 'hid',
        removed: 'removed',
        flagged: 'flagged for review',
      }[n.status];
      const who = n.automated ? 'Automated moderation' : 'Moderation';
      const { label, note } = moderationNote('en', n);
      return withRedress(
        withNote(
          `${who} ${verb} your ${CONTENT.en[contentType(n.contentType)]}.`,
          label === 'reason' ? 'Reason' : 'Note',
          note,
        ),
        noticeAppeal('en', n.status, n.contentType),
      );
    }
    case 'report_updated':
      return `Your report about a ${CONTENT.en[contentType(n.reportType)]} is now ${REPORT_STATUS.en[n.status] ?? n.status.toLowerCase()}.`;
    case 'appeal_decided': {
      const text = withNote(
        n.outcome === 'APPROVED'
          ? `Your appeal was approved.${n.adNext ? ` ${AD_NEXT.en[n.adNext]}` : ''}`
          : n.outcome === 'REJECTED'
            ? 'Your appeal was reviewed and the decision stays in place.'
            : 'Your appeal is pending review again.',
        'Notes',
        n.notes,
      );
      return n.outcome === 'REJECTED'
        ? `${endSentence(text)} ${REDRESS.en}`
        : text;
    }
    case 'account_suspended':
      return `${endSentence(
        withNote(
          `Your account is suspended until ${day('en', n.until)}.`,
          'Reason',
          n.reason,
        ),
      )} ${APPEAL.en}`;
    case 'account_warned':
      return withNote(
        'You received a formal warning for breaking the CircleSfera rules.',
        'Reason',
        n.reason,
      );
    case 'live_host_warned':
      return withNote(
        'The CircleSfera team sent you a warning about your live broadcast.',
        'Reason',
        n.reason,
      );
    case 'bot_labeled':
      return `After a staff review, your account was labeled as possibly automated. ${APPEAL.en}`;
    case 'promotion_approved':
      return 'Your promotion was approved and is now running.';
    case 'promotion_not_shown':
      return `Your promotion is not being shown: ${notShown('en', n)}`;
    case 'promotion_rejected':
      return `${endSentence(`We rejected the ad of your ${n.ofStory ? 'story' : 'post'}: ${AD_RULE.en[n.rule]}. ${n.reason}`)}${n.refunded ? ' What was not spent is refunded.' : n.refundUnderWay ? ' What was not spent is being refunded.' : ''} ${APPEAL.en}`;
    case 'profile_warning':
      return `Warning: this profile broke the community guidelines (${rule('en', n.rule)}). There is no penalty this time. It expires on ${day('en', n.expires)}. ${APPEAL.en}`;
    case 'profile_strike': {
      const base = `Strike ${n.count} of ${n.max} on this profile for breaking the community guidelines (${rule('en', n.rule)}). It expires on ${day('en', n.expires)}.`;
      if (n.consequence === 'BANNED') {
        return `${base} This profile is banned. Your other profiles are not affected. ${APPEAL.en}`;
      }
      if (n.consequence === 'SUSPENDED' && n.suspendedUntil) {
        return `${base} This profile is suspended until ${day('en', n.suspendedUntil)}. ${APPEAL.en}`;
      }
      return `${base} ${APPEAL.en}`;
    }
    case 'profile_banned':
      return `This profile was banned after a report review. Your other profiles are not affected. ${APPEAL.en}`;
    case 'profile_suspended_activity':
      return `This profile is suspended until ${day('en', n.until)} after a review of unusual activity. Your other profiles are not affected. ${APPEAL.en}`;
    case 'profile_suspended_cause':
      return n.cause === 'COMPROMISED'
        ? `This profile is paused until ${day('en', n.until)} because someone else may have got into it. This protects you and is not a sanction. Your other profiles are not affected. Write to support to get it back.`
        : `After a review by our team, this profile is suspended until ${day('en', n.until)} for ${SUSPENSION_CAUSES.en[n.cause]}. Your other profiles are not affected. ${APPEAL.en}`;
    case 'profile_restricted':
      return n.by === 'automated'
        ? `An automated system detected unusual activity on this profile, such as many actions in a short time or repeated messages. Until a person on our team reviews it, for at most ${n.hours} hours, this profile can follow at most 20 accounts and send at most 5 message requests a day. Nothing is hidden or removed. ${APPEAL.en}`
        : `After a review by our team, this profile can follow at most 20 accounts and send at most 5 message requests a day for ${n.days} days, because of unusual activity such as many actions in a short time or repeated messages. Nothing is hidden or removed. ${APPEAL.en}`;
    case 'support_answered':
      return `answered your request "${n.subject}"`;
    case 'team_invited':
      return `invited you to work on this profile as ${TEAM_ROLE.en[n.role]}. Accept from Settings → Teams.`;
    case 'team_accepted':
      return `joined this profile's team as ${TEAM_ROLE.en[n.role]}`;
    case 'live_started':
      return 'started a live';
    case 'live_starting_soon':
      return `is going live soon: "${n.title}"`;
    case 'scheduled_live_started':
      return `started the live you asked to be reminded of: "${n.title}"`;
    case 'ad_campaign_approved':
      return `Your campaign "${n.campaign}" was reviewed and its approved ads can now be shown.`;
    case 'ad_rejected':
      return `${endSentence(`Your ad "${n.ad}" was rejected: ${AD_RULE.en[n.rule]}. ${n.reason}`)}${n.campaignRejected ? ' No ad of its campaign was approved, so the campaign will not run.' : ''} ${APPEAL.en}`;
    case 'ad_access_withdrawn':
      return `${endSentence(`You can no longer advertise on CircleSfera: ${AD_ACCESS_REASON.en[n.reason]}. ${n.explanation}`)} The campaigns you had paid for have ended and we will give back what they did not spend. Your drafts stay, but they cannot be paid for. ${APPEAL.en}`;
    case 'ad_access_restored':
      return 'You can advertise on CircleSfera again. The campaigns that ended do not come back: write a new one when you want.';
    case 'company_verified':
      return 'Your company is verified. This profile shows "Verified company" while it has the Business plan.';
    case 'company_rejected':
      return `Your company verification was not approved. ${COMPANY_REJECTION.en[n.reason]}${n.note ? ` ${n.note}` : ''} You can apply again from Settings.`;
    case 'support_resources':
      return 'Someone who saw what you shared is worried about you. If you are going through something hard, you are not alone. In immediate danger, call 112 or your local emergency number. To talk to someone for free, find a helpline in your country at findahelpline.com.';
    case 'second_step_reset':
      return `${n.removesPasskeys ? 'Two-step verification will be turned off and the passkeys of this sign-in removed' : 'Two-step verification will be turned off'} on ${inMadrid('en', n.endsAt)} (Madrid time). ${n.afterObjection ? 'Support looked at the case after someone stopped it. If the account is yours, change your password to stop it, or write to support.' : 'If you did not ask for it, stop it now in Settings → Security.'}`;
  }
}

function renderEs(n: Notice): string {
  switch (n.key) {
    case 'post_liked':
      return 'le ha gustado tu publicación';
    case 'comment_liked':
      return 'le ha gustado tu comentario';
    case 'post_commented':
      return 'ha comentado tu publicación';
    case 'comment_replied':
      return 'ha respondido a tu comentario';
    case 'mentioned_in_comment':
      return 'te ha mencionado en un comentario';
    case 'mentioned_in_post':
      return 'te ha mencionado en una publicación';
    case 'tagged_in_post':
      return 'te ha etiquetado en una publicación';
    case 'tag_pending':
      return 'quiere etiquetarte en una publicación. Revísalo en Ajustes, Etiquetas';
    case 'collab_invited':
      return 'te ha invitado a colaborar en una publicación';
    case 'collab_accepted':
      return 'ha aceptado colaborar en tu publicación';
    case 'mentioned_in_story':
      return 'te ha mencionado en su historia';
    case 'countdown_ended':
      return `la cuenta atrás «${n.title}» ha terminado`;
    case 'followed':
      return 'ha empezado a seguirte';
    case 'follow_requested':
      return 'ha solicitado seguirte';
    case 'follow_accepted':
      return 'ha aceptado tu solicitud de seguimiento';
    case 'likes_aggregated': {
      const target = n.target === 'post' ? 'publicación' : 'comentario';
      return n.name
        ? `A ${n.name} y a otras personas les ha gustado tu ${target}`
        : `A varias personas les ha gustado tu ${target}`;
    }
    case 'content_moderated': {
      const verb = {
        restored: 'ha restaurado',
        hidden: 'ha ocultado',
        removed: 'ha retirado',
        flagged: 'ha marcado para revisión',
      }[n.status];
      const who = n.automated ? 'La moderación automática' : 'Moderación';
      const { label, note } = moderationNote('es', n);
      return withRedress(
        withNote(
          `${who} ${verb} tu ${CONTENT.es[contentType(n.contentType)]}.`,
          label === 'reason' ? 'Motivo' : 'Nota',
          note,
        ),
        noticeAppeal('es', n.status, n.contentType),
      );
    }
    case 'report_updated': {
      const type = contentType(n.reportType);
      return `Tu denuncia sobre ${ES_ARTICLE[type]} ${CONTENT.es[type]} ahora está ${REPORT_STATUS.es[n.status] ?? n.status.toLowerCase()}.`;
    }
    case 'appeal_decided': {
      const text = withNote(
        n.outcome === 'APPROVED'
          ? `Tu apelación ha sido aprobada.${n.adNext ? ` ${AD_NEXT.es[n.adNext]}` : ''}`
          : n.outcome === 'REJECTED'
            ? 'Hemos revisado tu apelación y la decisión se mantiene.'
            : 'Tu apelación vuelve a estar pendiente de revisión.',
        'Notas',
        n.notes,
      );
      return n.outcome === 'REJECTED'
        ? `${endSentence(text)} ${REDRESS.es}`
        : text;
    }
    case 'account_suspended':
      return `${endSentence(
        withNote(
          `Tu cuenta está suspendida hasta el ${day('es', n.until)}.`,
          'Motivo',
          n.reason,
        ),
      )} ${APPEAL.es}`;
    case 'account_warned':
      return withNote(
        'Has recibido una advertencia formal por incumplir las normas de CircleSfera.',
        'Motivo',
        n.reason,
      );
    case 'live_host_warned':
      return withNote(
        'El equipo de CircleSfera te ha enviado un aviso sobre tu directo.',
        'Motivo',
        n.reason,
      );
    case 'bot_labeled':
      return `Tras una revisión del equipo, tu cuenta se ha marcado como posiblemente automatizada. ${APPEAL.es}`;
    case 'promotion_approved':
      return 'Tu promoción ha sido aprobada y ya está en marcha.';
    case 'promotion_not_shown':
      return `Tu promoción no se está mostrando: ${notShown('es', n)}`;
    case 'promotion_rejected':
      return `${endSentence(
        `Hemos rechazado el anuncio de tu ${n.ofStory ? 'historia' : 'publicación'}: ${AD_RULE.es[n.rule]}. ${n.reason}`,
      )}${
        n.refunded
          ? ' Te devolvemos lo que no se haya gastado.'
          : n.refundUnderWay
            ? ' Te estamos devolviendo lo que no se haya gastado.'
            : ''
      } ${APPEAL.es}`;
    case 'profile_warning':
      return `Advertencia: este perfil ha incumplido las normas de la comunidad (${rule('es', n.rule)}). Esta vez no hay sanción. Caduca el ${day('es', n.expires)}. ${APPEAL.es}`;
    case 'profile_strike': {
      const base = `Strike ${n.count} de ${n.max} en este perfil por incumplir las normas de la comunidad (${rule('es', n.rule)}). Caduca el ${day('es', n.expires)}.`;
      if (n.consequence === 'BANNED') {
        return `${base} Este perfil queda bloqueado. Tus otros perfiles no se ven afectados. ${APPEAL.es}`;
      }
      if (n.consequence === 'SUSPENDED' && n.suspendedUntil) {
        return `${base} Este perfil queda suspendido hasta el ${day('es', n.suspendedUntil)}. ${APPEAL.es}`;
      }
      return `${base} ${APPEAL.es}`;
    }
    case 'profile_banned':
      return `Este perfil ha sido bloqueado tras revisar una denuncia. Tus otros perfiles no se ven afectados. ${APPEAL.es}`;
    case 'profile_suspended_activity':
      return `Este perfil está suspendido hasta el ${day('es', n.until)} tras revisar una actividad inusual. Tus otros perfiles no se ven afectados. ${APPEAL.es}`;
    case 'profile_suspended_cause':
      return n.cause === 'COMPROMISED'
        ? `Este perfil está en pausa hasta el ${day('es', n.until)} porque otra persona puede haber entrado en él. Es una protección para ti, no una sanción. Tus otros perfiles no se ven afectados. Escribe a soporte para recuperarlo.`
        : `Tras una revisión de nuestro equipo, este perfil está suspendido hasta el ${day('es', n.until)} por ${SUSPENSION_CAUSES.es[n.cause]}. Tus otros perfiles no se ven afectados. ${APPEAL.es}`;
    case 'profile_restricted':
      return n.by === 'automated'
        ? `Un sistema automático ha detectado actividad inusual en este perfil, como muchas acciones en poco tiempo o mensajes repetidos. Hasta que una persona de nuestro equipo lo revise, durante un máximo de ${n.hours} horas, este perfil puede seguir como mucho a 20 cuentas y enviar como mucho 5 solicitudes de mensaje al día. No se oculta ni se elimina nada. ${APPEAL.es}`
        : `Tras una revisión de nuestro equipo, durante ${n.days} días este perfil puede seguir como mucho a 20 cuentas y enviar como mucho 5 solicitudes de mensaje al día, por actividad inusual como muchas acciones en poco tiempo o mensajes repetidos. No se oculta ni se elimina nada. ${APPEAL.es}`;
    case 'support_answered':
      return `ha respondido a tu solicitud «${n.subject}»`;
    case 'team_invited':
      return `te ha invitado a trabajar en este perfil como ${TEAM_ROLE.es[n.role]}. Acepta desde Ajustes → Equipos.`;
    case 'team_accepted':
      return `se ha unido al equipo de este perfil como ${TEAM_ROLE.es[n.role]}`;
    case 'live_started':
      return 'ha empezado un directo';
    case 'live_starting_soon':
      return `va a empezar un directo en breve: «${n.title}»`;
    case 'scheduled_live_started':
      return `ha empezado el directo del que pediste que te avisáramos: «${n.title}»`;
    case 'ad_campaign_approved':
      return `Hemos revisado tu campaña «${n.campaign}» y sus anuncios aprobados ya pueden mostrarse.`;
    case 'ad_rejected':
      return `${endSentence(`Hemos rechazado tu anuncio «${n.ad}»: ${AD_RULE.es[n.rule]}. ${n.reason}`)}${n.campaignRejected ? ' No se ha aprobado ningún anuncio de su campaña, así que no se mostrará.' : ''} ${APPEAL.es}`;
    case 'ad_access_withdrawn':
      return `${endSentence(`Ya no puedes anunciarte en CircleSfera: ${AD_ACCESS_REASON.es[n.reason]}. ${n.explanation}`)} Las campañas que habías pagado han terminado y te devolveremos lo que no hayan gastado. Tus borradores siguen ahí, pero no se pueden pagar. ${APPEAL.es}`;
    case 'ad_access_restored':
      return 'Puedes volver a anunciarte en CircleSfera. Las campañas que terminaron no vuelven: crea una nueva cuando quieras.';
    case 'company_verified':
      return 'Tu empresa está verificada. Este perfil muestra «Empresa verificada» mientras tenga el plan Business.';
    case 'company_rejected':
      return `Tu verificación de empresa no se ha aprobado. ${COMPANY_REJECTION.es[n.reason]}${n.note ? ` ${n.note}` : ''} Puedes volver a solicitarla desde Ajustes.`;
    case 'support_resources':
      return 'Alguien que ha visto lo que compartiste se preocupa por ti. Si estás pasando por algo difícil, no estás solo ni sola. Si estás en peligro inmediato, llama al 112. Para hablar con alguien, llama al 024: es gratis, confidencial y atiende a cualquier hora.';
    case 'second_step_reset':
      return `${n.removesPasskeys ? 'La verificación en dos pasos se desactivará y se quitarán las passkeys de este inicio de sesión' : 'La verificación en dos pasos se desactivará'} el ${inMadrid('es', n.endsAt)} (hora de Madrid). ${n.afterObjection ? 'Soporte revisó el caso después de que alguien lo detuviera. Si la cuenta es tuya, cambia tu contraseña para detenerlo o escribe a soporte.' : 'Si no lo has pedido, detenlo ahora en Ajustes → Seguridad.'}`;
  }
}

export function renderNotice(locale: Locale, notice: Notice): string {
  return locale === 'en' ? renderEn(notice) : renderEs(notice);
}

// Push summarising batched likes.
export function renderDigest(
  locale: Locale,
  count: number,
): { title: string; body: string } {
  if (locale === 'en') {
    return {
      title: 'New activity',
      body:
        count === 1
          ? 'You have 1 new interaction on your posts.'
          : `You have ${count} new interactions on your posts.`,
    };
  }
  return {
    title: 'Nueva actividad',
    body:
      count === 1
        ? 'Tienes 1 interacción nueva en tus publicaciones.'
        : `Tienes ${count} interacciones nuevas en tus publicaciones.`,
  };
}

// Push for a new chat message, in the recipient's language. It names the
// sender, never what the message says.
export function renderChatPush(
  locale: Locale,
  senderUsername: string | null | undefined,
): { title: string; body: string } {
  if (locale === 'en') {
    return {
      title: 'New message',
      body: senderUsername
        ? `@${senderUsername} sent you a message`
        : 'You have a new message',
    };
  }
  return {
    title: 'Nuevo mensaje',
    body: senderUsername
      ? `@${senderUsername} te ha enviado un mensaje`
      : 'Tienes un mensaje nuevo',
  };
}
