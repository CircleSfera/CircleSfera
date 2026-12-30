import {
  SECOND_STEP_RESET_CONFIRM_HOURS,
  SECOND_STEP_RESET_WAIT_HOURS,
} from '@circlesfera/shared';
import type { Locale } from '@prisma/client';
import { deviceName } from '../common/utils/device-name.util.js';
import {
  AD_NEXT,
  type AdAfterAppeal,
  inMadrid,
} from '../notifications/notice-copy.js';
import { EMAIL_COPY, type EmailCopy, escapeHtml, fill } from './email-copy.js';

// Transactional emails in the CircleSfera identity: dark surfaces, the coral
// to purple brand gradient, the logo mark and the app's type scale. Built for
// email clients: tables, inline styles, no web fonts or external CSS, and a
// solid colour behind every gradient for clients that drop gradients.

const BRAND = {
  primary: '#884cff',
  gradient: 'linear-gradient(90deg, #ff5757 0%, #884cff 100%)',
  // The main button of the app: silver under dark text.
  action: '#dedee4',
  actionGradient: 'linear-gradient(180deg, #f4f4f6 0%, #cdcdd4 100%)',
  onAction: '#0a0a0a',
  surfaceBase: '#030303',
  surfaceElevated: '#0a0a0a',
  surfaceRaised: '#1c1c1c',
  border: '#262626',
  text: '#ffffff',
  textBody: '#d4d4d8',
  textMuted: '#a1a1aa',
  textSubtle: '#71717a',
  font: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
} as const;

export interface EmailContext {
  locale: Locale;
  // Public web origin, for links and the hosted logo.
  frontendUrl: string;
}

export interface RenderedEmail {
  subject: string;
  html: string;
}

interface LayoutOptions {
  title: string;
  // Body HTML. Values from people must already be escaped.
  content: string;
  button?: { text: string; url: string };
  // A secondary note under the body (expiry, "ignore if not you").
  note?: string;
  // The email has an address to answer to; otherwise it says it has none.
  canReply?: boolean;
  // The link in the footer that leaves what sent the email, in one step.
  leave?: { text: string; url: string };
}

function layout(
  ctx: EmailContext,
  copy: EmailCopy,
  { title, content, button, note, canReply = false, leave }: LayoutOptions,
): string {
  const year = String(new Date().getFullYear());
  const logoUrl = `${ctx.frontendUrl}/email/logo.png`;
  const safeButtonUrl = button ? escapeHtml(button.url) : '';

  const buttonBlock = button
    ? `
          <tr>
            <td style="padding: 8px 0 0 0;">
              <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td align="center" bgcolor="${BRAND.action}" style="border-radius: 12px; background-color: ${BRAND.action}; background-image: ${BRAND.actionGradient};">
                    <a href="${safeButtonUrl}" target="_blank" style="display: inline-block; padding: 14px 28px; font-family: ${BRAND.font}; font-size: 16px; line-height: 20px; font-weight: 600; color: ${BRAND.onAction}; text-decoration: none; border-radius: 12px;">${button.text}</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding: 20px 0 0 0; font-family: ${BRAND.font}; font-size: 12px; line-height: 17px; color: ${BRAND.textSubtle};">
              ${copy.buttonFallback}<br>
              <a href="${safeButtonUrl}" target="_blank" style="color: ${BRAND.primary}; text-decoration: underline; word-break: break-all;">${safeButtonUrl}</a>
            </td>
          </tr>`
    : '';

  const noteBlock = note
    ? `
          <tr>
            <td style="padding: 24px 0 0 0;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td style="padding: 16px; background-color: ${BRAND.surfaceRaised}; border-radius: 12px; font-family: ${BRAND.font}; font-size: 14px; line-height: 21px; color: ${BRAND.textMuted};">${note}</td>
                </tr>
              </table>
            </td>
          </tr>`
    : '';

  return `<!DOCTYPE html>
<html lang="${copy.htmlLang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="dark">
  <meta name="supported-color-schemes" content="dark">
  <title>${title}</title>
</head>
<body style="margin: 0; padding: 0; background-color: ${BRAND.surfaceBase}; -webkit-font-smoothing: antialiased;">
  <div style="display: none; max-height: 0; overflow: hidden; opacity: 0;">${title}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="${BRAND.surfaceBase}" style="background-color: ${BRAND.surfaceBase};">
    <tr>
      <td align="center" style="padding: 32px 16px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width: 560px;">
          <tr>
            <td style="padding: 0 4px 24px 4px;">
              <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td style="vertical-align: middle;"><img src="${logoUrl}" width="40" height="40" alt="" style="display: block; border: 0;"></td>
                  <td style="vertical-align: middle; padding-left: 12px; font-family: ${BRAND.font}; font-size: 20px; line-height: 24px; font-weight: 800; color: ${BRAND.text}; letter-spacing: -0.2px;">CircleSfera</td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td bgcolor="${BRAND.surfaceElevated}" style="background-color: ${BRAND.surfaceElevated}; border: 1px solid ${BRAND.border}; border-radius: 16px; overflow: hidden;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td height="4" bgcolor="${BRAND.primary}" style="height: 4px; line-height: 4px; font-size: 0; background-color: ${BRAND.primary}; background-image: ${BRAND.gradient};">&nbsp;</td>
                </tr>
                <tr>
                  <td style="padding: 32px 28px;">
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                      <tr>
                        <td style="padding: 0 0 16px 0; font-family: ${BRAND.font}; font-size: 24px; line-height: 29px; font-weight: 700; color: ${BRAND.text};">${title}</td>
                      </tr>
                      <tr>
                        <td style="padding: 0 0 24px 0; font-family: ${BRAND.font}; font-size: 16px; line-height: 24px; color: ${BRAND.textBody};">${content}</td>
                      </tr>${buttonBlock}${noteBlock}
                    </table>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding: 24px 16px 0 16px; font-family: ${BRAND.font}; font-size: 12px; line-height: 18px; color: ${BRAND.textSubtle};">
              ${fill(copy.footer, { year })}<br>
              ${canReply ? copy.replyable : copy.automated}<br>
              <a href="${ctx.frontendUrl}/privacy" target="_blank" style="color: ${BRAND.textMuted}; text-decoration: underline;">${copy.privacy}</a>${
                leave
                  ? `<br>
              <a href="${escapeHtml(leave.url)}" target="_blank" style="color: ${BRAND.textMuted}; text-decoration: underline;">${leave.text}</a>`
                  : ''
              }
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

// Each builder returns the subject and HTML in the recipient's language.
// Values from people (names, staff notes, replies) are escaped here.
// What a payer is told when their plan becomes a higher-priced one.
export type PlanChanged = {
  planName: string;
  username: string;
  // What it costs each period, in cents.
  priceCents: number;
  currency: string;
  renewsAt: Date;
  withdrawableUntil: Date;
};

// What a payer is told when a lower-priced plan comes at the next renewal.
export type PlanChangeComing = {
  planName: string;
  nextPlanName: string;
  username: string;
  priceCents: number;
  currency: string;
  startsAt: Date;
};

function moneyText(ctx: EmailContext, cents: number, currency: string): string {
  return new Intl.NumberFormat(ctx.locale === 'es' ? 'es-ES' : 'en-GB', {
    style: 'currency',
    currency: currency.toUpperCase(),
  }).format(cents / 100);
}

function dayText(ctx: EmailContext, date: Date): string {
  return date.toLocaleDateString(ctx.locale === 'es' ? 'es-ES' : 'en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

// What was changed of how a person signs in.
export type SignInChange = keyof EmailCopy['signInChanged'];

export const EmailTemplates = {
  waitlistOpen: (
    ctx: EmailContext,
    {
      signUpUrl,
      leaveUrl,
      beforeEveryone,
    }: { signUpUrl: string; leaveUrl: string; beforeEveryone: boolean },
  ): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    return {
      subject: copy.waitlistOpen.subject,
      html: layout(ctx, copy, {
        title: beforeEveryone
          ? copy.waitlistOpen.firstTitle
          : copy.waitlistOpen.title,
        content: beforeEveryone
          ? copy.waitlistOpen.firstBody
          : copy.waitlistOpen.body,
        button: { text: copy.waitlistOpen.button, url: signUpUrl },
        note: copy.waitlistOpen.footer,
        leave: { text: copy.waitlistLeave, url: leaveUrl },
      }),
    };
  },

  verification: (ctx: EmailContext, url: string): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    return {
      subject: copy.verification.subject,
      html: layout(ctx, copy, {
        title: copy.verification.title,
        content: copy.verification.body,
        button: { text: copy.verification.button, url },
        note: copy.verification.footer,
      }),
    };
  },

  staffEnrolment: (ctx: EmailContext, url: string): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    return {
      subject: copy.staffEnrolment.subject,
      html: layout(ctx, copy, {
        title: copy.staffEnrolment.title,
        content: copy.staffEnrolment.body,
        button: { text: copy.staffEnrolment.button, url },
        note: copy.staffEnrolment.footer,
      }),
    };
  },

  // A decision on a company verification; the text is the notice, escaped.
  companyDecided: (
    ctx: EmailContext,
    approved: boolean,
    text: string,
  ): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale].companyDecided;
    return {
      subject: approved ? copy.approvedSubject : copy.rejectedSubject,
      html: layout(ctx, EMAIL_COPY[ctx.locale], {
        title: approved ? copy.approvedTitle : copy.rejectedTitle,
        content: escapeHtml(text),
      }),
    };
  },

  // A code of digits only, shown large.
  companyDomainCode: (ctx: EmailContext, code: string): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    const digits = code.replace(/\D/g, '');
    return {
      subject: copy.companyDomainCode.subject,
      html: layout(ctx, copy, {
        title: copy.companyDomainCode.title,
        content: `${copy.companyDomainCode.body}<p style="margin: 20px 0 0 0; font-size: 32px; line-height: 40px; font-weight: 700; letter-spacing: 6px;">${digits}</p>`,
        note: copy.companyDomainCode.footer,
      }),
    };
  },

  passwordReset: (ctx: EmailContext, url: string): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    return {
      subject: copy.passwordReset.subject,
      html: layout(ctx, copy, {
        title: copy.passwordReset.title,
        content: copy.passwordReset.body,
        button: { text: copy.passwordReset.button, url },
        note: copy.passwordReset.footer,
      }),
    };
  },

  // The password was changed: a button to reset it, and support, for when
  // it was not the person. It carries no password and no token.
  passwordChanged: (ctx: EmailContext, resetUrl: string): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    return {
      subject: copy.passwordChanged.subject,
      html: layout(ctx, copy, {
        title: copy.passwordChanged.title,
        content: copy.passwordChanged.body,
        button: { text: copy.passwordChanged.button, url: resetUrl },
        note: copy.passwordChanged.footer,
      }),
    };
  },

  // A recovery code was used to sign in (`left` says how many remain) or to
  // turn two-step verification off (none does: `null`). It carries no code.
  recoveryCodeUsed: (
    ctx: EmailContext,
    resetUrl: string,
    left: number | null,
  ): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    return {
      subject: copy.recoveryCodeUsed.subject,
      html: layout(ctx, copy, {
        title: copy.recoveryCodeUsed.title,
        content:
          left === null
            ? copy.recoveryCodeUsed.turnedOff
            : fill(copy.recoveryCodeUsed.signedIn, { left: String(left) }),
        button: { text: copy.recoveryCodeUsed.button, url: resetUrl },
        note:
          left === null
            ? copy.recoveryCodeUsed.turnedOffFooter
            : copy.recoveryCodeUsed.footer,
      }),
    };
  },

  // New recovery codes were made in the settings. It carries none of them.
  recoveryCodesMade: (ctx: EmailContext, resetUrl: string): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    return {
      subject: copy.recoveryCodesMade.subject,
      html: layout(ctx, copy, {
        title: copy.recoveryCodesMade.title,
        content: copy.recoveryCodesMade.body,
        button: { text: copy.recoveryCodesMade.button, url: resetUrl },
        note: copy.recoveryCodesMade.footer,
      }),
    };
  },

  // Someone came in from a device the account had not been used from: which,
  // as far as it says, and when.
  newSignIn: (
    ctx: EmailContext,
    resetUrl: string,
    { userAgent, at }: { userAgent?: string | null; at: Date },
  ): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    const text = copy.newSignIn;
    const device = deviceName(userAgent, ctx.locale) ?? text.unknownDevice;
    const when = inMadrid(ctx.locale, at);
    return {
      subject: text.subject,
      html: layout(ctx, copy, {
        title: text.title,
        content: `${text.body}<br><br>${fill(text.device, { device })}<br>${fill(text.when, { when })}<br><br>${text.closing}`,
        button: { text: text.button, url: resetUrl },
        note: text.footer,
      }),
    };
  },

  // A way to sign in was changed in the settings.
  signInChanged: (
    ctx: EmailContext,
    resetUrl: string,
    change: SignInChange,
    username = '',
  ): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    const text = copy.signInChanged[change];
    const content = fill(text.body, { username: escapeHtml(username) });
    return {
      subject: text.subject,
      html: layout(ctx, copy, {
        title: text.title,
        content,
        button: { text: text.button, url: resetUrl },
        note: text.footer,
      }),
    };
  },

  // Taking two-step verification off for whoever lost it: `asked`, with the
  // link that confirms or stops it; `waiting`, with when it will be and the
  // link that stops it; `done`, with a link to sign in; `notDone`, when it
  // could not be, with the way to support.
  secondStepReset: (
    ctx: EmailContext,
    step: keyof EmailCopy['secondStepReset'],
    url: string,
    endsAt?: Date,
  ): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    const text = copy.secondStepReset[step];
    const values = {
      confirm: String(SECOND_STEP_RESET_CONFIRM_HOURS),
      wait: String(SECOND_STEP_RESET_WAIT_HOURS),
      when: endsAt ? inMadrid(ctx.locale, endsAt) : '',
    };
    return {
      subject: fill(text.subject, values),
      html: layout(ctx, copy, {
        title: text.title,
        content: fill(text.body, values),
        button: { text: text.button, url },
        note: fill(text.footer, values),
      }),
    };
  },

  // Staff-written broadcast: subject, title and content are used as written
  // (the content may contain basic HTML by design).
  // A newsletter also carries the link that unsubscribes its reader.
  broadcast: (
    ctx: EmailContext,
    subject: string,
    title: string,
    content: string,
    buttonText?: string,
    buttonUrl?: string,
    unsubscribeUrl?: string,
  ): RenderedEmail => ({
    subject,
    html: layout(ctx, EMAIL_COPY[ctx.locale], {
      title,
      content,
      button:
        buttonText && buttonUrl
          ? { text: buttonText, url: buttonUrl }
          : undefined,
      leave: unsubscribeUrl
        ? { text: EMAIL_COPY[ctx.locale].unsubscribe, url: unsubscribeUrl }
        : undefined,
    }),
  }),

  noticeReceived: (
    ctx: EmailContext,
    url: string,
    ref: string,
  ): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    return {
      subject: copy.noticeReceived.subject,
      html: layout(ctx, copy, {
        title: copy.noticeReceived.title,
        content: fill(copy.noticeReceived.body, {
          url: escapeHtml(url),
          ref: escapeHtml(ref),
        }),
      }),
    };
  },

  noticeDecided: (
    ctx: EmailContext,
    url: string,
    actioned: boolean,
    reasons: string,
  ): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    const outcome = fill(
      actioned ? copy.noticeDecided.actioned : copy.noticeDecided.noAction,
      { url: escapeHtml(url) },
    );
    return {
      subject: copy.noticeDecided.subject,
      html: layout(ctx, copy, {
        title: copy.noticeDecided.title,
        content: `${outcome}<br><br><strong>${copy.noticeDecided.reasons}</strong><br>${escapeHtml(reasons).replace(/\n/g, '<br>')}`,
      }),
    };
  },

  underMinimumAge: (ctx: EmailContext, name: string): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    return {
      subject: copy.underMinimumAge.subject,
      html: layout(ctx, copy, {
        title: copy.underMinimumAge.title,
        content: fill(copy.underMinimumAge.body, { name: escapeHtml(name) }),
        button: {
          text: copy.contactSupport,
          url: 'mailto:support@circlesfera.com',
        },
      }),
    };
  },

  accountBanned: (ctx: EmailContext, name: string): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    return {
      subject: copy.accountBanned.subject,
      html: layout(ctx, copy, {
        title: copy.accountBanned.title,
        content: fill(copy.accountBanned.body, { name: escapeHtml(name) }),
        button: {
          text: copy.contactSupport,
          url: 'mailto:support@circlesfera.com',
        },
      }),
    };
  },

  postRemoved: (
    ctx: EmailContext,
    name: string,
    reason: string | undefined,
  ): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    return {
      subject: copy.postRemoved.subject,
      html: layout(ctx, copy, {
        title: copy.postRemoved.title,
        content: fill(copy.postRemoved.body, {
          name: escapeHtml(name),
          reason: escapeHtml(reason?.trim() || copy.moderationReason),
        }),
        button: {
          text: copy.postRemoved.button,
          url: `${ctx.frontendUrl}/guidelines`,
        },
      }),
    };
  },

  postsRemoved: (
    ctx: EmailContext,
    name: string,
    count: number,
  ): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    const values = {
      name: escapeHtml(name),
      count: String(count),
      reason: escapeHtml(copy.moderationReason),
    };
    return {
      subject: fill(copy.postsRemoved.subject, values),
      html: layout(ctx, copy, {
        title: copy.postsRemoved.title,
        content: fill(copy.postsRemoved.body, values),
        button: {
          text: copy.postRemoved.button,
          url: `${ctx.frontendUrl}/guidelines`,
        },
      }),
    };
  },

  appealDecision: (
    ctx: EmailContext,
    name: string,
    approved: boolean,
    notes: string | undefined,
    adNext?: AdAfterAppeal,
  ): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    const next = adNext ? `<br><br>${AD_NEXT[ctx.locale][adNext]}` : '';
    const text = approved ? copy.appealApproved : copy.appealRejected;
    return {
      subject: text.subject,
      html: layout(ctx, copy, {
        title: text.title,
        content: fill(text.body + next, {
          name: escapeHtml(name),
          notes: escapeHtml(notes?.trim() || copy.appealDefaultNotes),
        }),
      }),
    };
  },

  dataExportReady: (
    ctx: EmailContext,
    name: string,
    url: string,
  ): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    return {
      subject: copy.dataExportReady.subject,
      html: layout(ctx, copy, {
        title: fill(copy.dataExportReady.title, { name: escapeHtml(name) }),
        content: copy.dataExportReady.body,
        button: { text: copy.dataExportReady.button, url },
      }),
    };
  },

  supportReply: (
    ctx: EmailContext,
    originalSubject: string,
    reply: string,
    // Where the requester reads the conversation and answers.
    requestUrl?: string,
    // The email has an address to answer to.
    canReply = false,
  ): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    return {
      subject: fill(copy.supportReply.subject, { subject: originalSubject }),
      html: layout(ctx, copy, {
        canReply,
        title: copy.supportReply.title,
        content: escapeHtml(reply).replace(/\n/g, '<br>'),
        ...(requestUrl && {
          button: { text: copy.supportReply.button, url: requestUrl },
        }),
      }),
    };
  },

  supportReminder: (
    ctx: EmailContext,
    originalSubject: string,
    reference: number,
    solvedInDays: number,
    requestUrl: string,
    canReply = false,
  ): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    return {
      subject: fill(copy.supportReminder.subject, { subject: originalSubject }),
      html: layout(ctx, copy, {
        canReply,
        title: copy.supportReminder.title,
        content: fill(copy.supportReminder.body, {
          subject: escapeHtml(originalSubject),
          reference: String(reference),
          days: String(solvedInDays),
        }),
        button: { text: copy.supportReminder.button, url: requestUrl },
      }),
    };
  },

  supportUnmatched: (ctx: EmailContext, supportUrl: string): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    return {
      subject: copy.supportUnmatched.subject,
      html: layout(ctx, copy, {
        title: copy.supportUnmatched.title,
        content: copy.supportUnmatched.body,
        button: { text: copy.supportUnmatched.button, url: supportUrl },
      }),
    };
  },

  // A request sent without signing in. These take no text of the sender at
  // all, so the form cannot be used to send anyone a text of its own.
  supportGuestReceived: (
    ctx: EmailContext,
    reference: number,
  ): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    const values = { reference: String(reference) };
    return {
      subject: fill(copy.supportGuestReceived.subject, values),
      html: layout(ctx, copy, {
        title: copy.supportGuestReceived.title,
        content: fill(copy.supportGuestReceived.body, values),
      }),
    };
  },

  // The team's answer itself: without an account there is no page of the
  // request to open.
  supportGuestReply: (
    ctx: EmailContext,
    reference: number,
    reply: string,
    supportUrl: string,
    canReply = false,
  ): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    const values = { reference: String(reference) };
    return {
      subject: fill(copy.supportGuestReply.subject, values),
      html: layout(ctx, copy, {
        canReply,
        title: copy.supportGuestReply.title,
        content: escapeHtml(reply).replace(/\n/g, '<br>'),
        note: fill(copy.supportGuestReply.next, values),
        button: { text: copy.supportGuestReply.button, url: supportUrl },
      }),
    };
  },

  supportGuestReminder: (
    ctx: EmailContext,
    reference: number,
    solvedInDays: number,
    supportUrl: string,
    canReply = false,
  ): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    return {
      subject: fill(copy.supportGuestReminder.subject, {
        reference: String(reference),
      }),
      html: layout(ctx, copy, {
        canReply,
        title: copy.supportGuestReminder.title,
        content: fill(copy.supportGuestReminder.body, {
          reference: String(reference),
          days: String(solvedInDays),
        }),
        button: { text: copy.supportGuestReminder.button, url: supportUrl },
      }),
    };
  },

  subscriptionReceipt: (
    ctx: EmailContext,
    planName: string,
    amount: string,
  ): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    return {
      subject: fill(copy.subscriptionReceipt.subject, { plan: planName }),
      html: layout(ctx, copy, {
        title: copy.subscriptionReceipt.title,
        content: fill(copy.subscriptionReceipt.body, {
          plan: escapeHtml(planName),
          amount: escapeHtml(amount),
        }),
        button: {
          text: copy.subscriptionReceipt.button,
          url: `${ctx.frontendUrl}/accounts/billing`,
        },
      }),
    };
  },

  // A cancelled plan: it lasts until the end of the period paid.
  planCancelled: (
    ctx: EmailContext,
    planName: string,
    username: string,
    endsAt: Date,
  ): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    const date = endsAt.toLocaleDateString(
      ctx.locale === 'es' ? 'es-ES' : 'en-GB',
      { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' },
    );
    return {
      subject: fill(copy.planCancelled.subject, { plan: planName }),
      html: layout(ctx, copy, {
        title: copy.planCancelled.title,
        content: fill(copy.planCancelled.body, {
          plan: escapeHtml(planName),
          username: escapeHtml(username),
          date: escapeHtml(date),
        }),
        button: {
          text: copy.planCancelled.button,
          url: `${ctx.frontendUrl}/accounts/billing`,
        },
      }),
    };
  },

  // The plan is a higher-priced one from today. Amounts are in cents.
  planChanged: (ctx: EmailContext, change: PlanChanged): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    return {
      subject: fill(copy.planChanged.subject, { plan: change.planName }),
      html: layout(ctx, copy, {
        title: copy.planChanged.title,
        content: fill(copy.planChanged.body, {
          plan: escapeHtml(change.planName),
          username: escapeHtml(change.username),
          price: escapeHtml(moneyText(ctx, change.priceCents, change.currency)),
          date: escapeHtml(dayText(ctx, change.renewsAt)),
          withdrawUntil: escapeHtml(dayText(ctx, change.withdrawableUntil)),
        }),
        button: {
          text: copy.planChanged.button,
          url: `${ctx.frontendUrl}/accounts/billing`,
        },
      }),
    };
  },

  // A lower-priced plan comes at the next renewal; the one held lasts until
  // then.
  planChangeComing: (
    ctx: EmailContext,
    change: PlanChangeComing,
  ): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    return {
      subject: fill(copy.planChangeComing.subject, {
        next: change.nextPlanName,
      }),
      html: layout(ctx, copy, {
        title: copy.planChangeComing.title,
        content: fill(copy.planChangeComing.body, {
          plan: escapeHtml(change.planName),
          next: escapeHtml(change.nextPlanName),
          username: escapeHtml(change.username),
          price: escapeHtml(moneyText(ctx, change.priceCents, change.currency)),
          date: escapeHtml(dayText(ctx, change.startsAt)),
        }),
        button: {
          text: copy.planChangeComing.button,
          url: `${ctx.frontendUrl}/accounts/billing`,
        },
      }),
    };
  },

  // A resumed plan: it renews on its date again.
  planResumed: (
    ctx: EmailContext,
    planName: string,
    username: string,
    renewsAt: Date,
    nextPlanName?: string,
  ): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    const date = renewsAt.toLocaleDateString(
      ctx.locale === 'es' ? 'es-ES' : 'en-GB',
      { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' },
    );
    return {
      subject: fill(copy.planResumed.subject, { plan: planName }),
      html: layout(ctx, copy, {
        title: copy.planResumed.title,
        content: fill(
          nextPlanName ? copy.planResumed.bodyNext : copy.planResumed.body,
          {
            next: escapeHtml(nextPlanName ?? ''),
            plan: escapeHtml(planName),
            username: escapeHtml(username),
            date: escapeHtml(date),
          },
        ),
        button: {
          text: copy.planResumed.button,
          url: `${ctx.frontendUrl}/accounts/billing`,
        },
      }),
    };
  },

  // A plan withdrawn from within 14 days: it ended at once, and the unused
  // part of what was paid is refunded. The amount is in cents.
  planWithdrawn: (
    ctx: EmailContext,
    planName: string,
    username: string,
    refundCents: number,
    currency: string,
    // The part paid from the account balance, which the team returns.
    owedByTeamCents = 0,
  ): RenderedEmail => {
    const copy = EMAIL_COPY[ctx.locale];
    const money = (cents: number) =>
      escapeHtml(
        new Intl.NumberFormat(ctx.locale === 'es' ? 'es-ES' : 'en-GB', {
          style: 'currency',
          currency: currency.toUpperCase(),
        }).format(cents / 100),
      );
    const parts: string[] = [];
    if (refundCents > 0) {
      parts.push(
        fill(copy.planWithdrawn.refunded, { amount: money(refundCents) }),
      );
    }
    if (owedByTeamCents > 0) {
      parts.push(
        fill(copy.planWithdrawn.byTeam, { amount: money(owedByTeamCents) }),
      );
    }
    const refund = parts.length
      ? parts.join(' ')
      : copy.planWithdrawn.nothingToRefund;
    return {
      subject: fill(copy.planWithdrawn.subject, { plan: planName }),
      html: layout(ctx, copy, {
        title: copy.planWithdrawn.title,
        content: fill(copy.planWithdrawn.body, {
          plan: escapeHtml(planName),
          username: escapeHtml(username),
          refund,
        }),
        button: {
          text: copy.planWithdrawn.button,
          url: `${ctx.frontendUrl}/accounts/billing`,
        },
      }),
    };
  },
};
