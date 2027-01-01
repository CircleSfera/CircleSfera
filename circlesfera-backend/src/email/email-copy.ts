import type { Locale } from '@prisma/client';

// Every text of the transactional emails, in each supported language.
// Placeholders are filled by the templates; values from people (names, staff
// notes, support replies) are HTML-escaped before they are inserted.

interface SecondStepResetText {
  subject: string;
  title: string;
  body: string;
  button: string;
  footer: string;
}

export interface EmailCopy {
  htmlLang: string;
  footer: string;
  automated: string;
  // In place of the line above, on an email that can be answered.
  replyable: string;
  buttonFallback: string;
  privacy: string;
  // The footer link of a newsletter that leaves it in one step.
  unsubscribe: string;
  // The one that leaves the Waitlist.
  waitlistLeave: string;
  waitlistOpen: {
    subject: string;
    title: string;
    body: string;
    // While sign-ups are closed to everyone else.
    firstTitle: string;
    firstBody: string;
    button: string;
    footer: string;
  };
  verification: {
    subject: string;
    title: string;
    body: string;
    button: string;
    footer: string;
  };
  passwordReset: {
    subject: string;
    title: string;
    body: string;
    button: string;
    footer: string;
  };
  // The password of a sign-in was changed from the settings, and what to do
  // if it was not the person.
  passwordChanged: {
    subject: string;
    title: string;
    body: string;
    button: string;
    footer: string;
  };
  // A recovery code took the place of the authenticator app, to sign in or
  // to turn two-step verification off, and what to do if it was not the
  // person.
  recoveryCodeUsed: {
    subject: string;
    title: string;
    signedIn: string;
    turnedOff: string;
    button: string;
    footer: string;
    // Its footer when it was turned off: a new password is not enough.
    turnedOffFooter: string;
  };
  // New recovery codes took the place of those a sign-in had.
  recoveryCodesMade: {
    subject: string;
    title: string;
    body: string;
    button: string;
    footer: string;
  };
  // Someone came in from a device the account had not been used from.
  newSignIn: {
    subject: string;
    title: string;
    body: string;
    device: string;
    unknownDevice: string;
    when: string;
    closing: string;
    button: string;
    footer: string;
  };
  // A way to sign in was changed in the settings, and what to do if it was
  // not the person.
  signInChanged: Record<
    'secondStepOn' | 'secondStepOff' | 'passkeyAdded' | 'profileMoved',
    {
      subject: string;
      title: string;
      body: string;
      button: string;
      footer: string;
    }
  >;
  // Staff started to take two-step verification off for whoever lost the app
  // and the codes: to be confirmed from here; confirmed, and when it will be;
  // done; and one that could not be done.
  secondStepReset: {
    asked: SecondStepResetText;
    waiting: SecondStepResetText;
    done: SecondStepResetText;
    notDone: SecondStepResetText;
    // The same for one that removes the passkeys too, and that somebody in a
    // session stopped it.
    askedPasskeys: SecondStepResetText;
    waitingPasskeys: SecondStepResetText;
    donePasskeys: SecondStepResetText;
    notDonePasskeys: SecondStepResetText;
    objected: SecondStepResetText;
  };
  // A link that lets a member of staff enrol the authenticator of their
  // staff access.
  staffEnrolment: {
    subject: string;
    title: string;
    body: string;
    button: string;
    footer: string;
  };
  companyDomainCode: {
    subject: string;
    title: string;
    body: string;
    footer: string;
  };
  // The body is the notice the person also reads in the app.
  companyDecided: {
    approvedSubject: string;
    approvedTitle: string;
    rejectedSubject: string;
    rejectedTitle: string;
  };
  accountBanned: { subject: string; title: string; body: string };
  // A notice of illegal content: its receipt, and the decision on it.
  noticeReceived: { subject: string; title: string; body: string };
  noticeDecided: {
    subject: string;
    title: string;
    actioned: string;
    noAction: string;
    reasons: string;
  };
  // Closed automatically: the identity check showed an age under 16.
  underMinimumAge: { subject: string; title: string; body: string };
  postRemoved: { subject: string; title: string; body: string; button: string };
  postsRemoved: { subject: string; title: string; body: string };
  appealApproved: { subject: string; title: string; body: string };
  appealRejected: { subject: string; title: string; body: string };
  appealDefaultNotes: string;
  moderationReason: string;
  contactSupport: string;
  dataExportReady: {
    subject: string;
    title: string;
    body: string;
    button: string;
  };
  supportReply: { subject: string; title: string; button: string };
  supportReminder: {
    subject: string;
    title: string;
    body: string;
    button: string;
  };
  supportUnmatched: {
    subject: string;
    title: string;
    body: string;
    button: string;
  };
  // A request sent without signing in. Its address was typed by anyone, so
  // nothing the sender wrote is ever put in these emails: only the
  // reference, and the answer the team wrote.
  supportGuestReceived: { subject: string; title: string; body: string };
  supportGuestReply: {
    subject: string;
    title: string;
    // How to go on without an account: no page of the request to open.
    next: string;
    button: string;
  };
  supportGuestReminder: {
    subject: string;
    title: string;
    body: string;
    button: string;
  };
  subscriptionReceipt: {
    subject: string;
    title: string;
    body: string;
    button: string;
  };
  // The plan is a higher-priced one from today.
  planChanged: {
    subject: string;
    title: string;
    body: string;
    button: string;
  };
  // A lower-priced plan comes at the next renewal.
  planChangeComing: {
    subject: string;
    title: string;
    body: string;
    button: string;
  };
  planCancelled: {
    subject: string;
    title: string;
    body: string;
    button: string;
  };
  planResumed: {
    subject: string;
    title: string;
    body: string;
    // When a lower-priced plan comes that day instead.
    bodyNext: string;
    button: string;
  };
  // The person withdrew from the contract within 14 days: the plan ended at
  // once and the unused part was refunded (or nothing was left to refund).
  planWithdrawn: {
    subject: string;
    title: string;
    body: string;
    refunded: string;
    nothingToRefund: string;
    // The part paid from the account balance or a credit, which the team
    // returns.
    byTeam: string;
    button: string;
  };
  greeting: string;
  fallbackName: string;
}

const en: EmailCopy = {
  htmlLang: 'en',
  footer: '© {year} CircleSfera. All rights reserved.',
  automated: 'This is an automated email, please do not reply to it.',
  replyable: 'You can answer this email: your answer is added to your request.',
  buttonFallback:
    'If the button does not work, copy and paste this link into your browser:',
  privacy: 'Privacy policy',
  unsubscribe: 'Unsubscribe from the CircleSfera newsletter',
  waitlistLeave: 'Leave the CircleSfera Waitlist',
  waitlistOpen: {
    subject: 'You can create your CircleSfera account',
    title: 'The door is open',
    body: 'You are on the CircleSfera Waitlist to know when you could create your account. You can now. You must be 16 or older.',
    firstTitle: 'It is your turn',
    firstBody:
      'The Waitlist comes in first: you can create your account and choose your username before we open to everyone. This link is yours alone and creates one account, with this email address. You must be 16 or older.',
    button: 'Create my account',
    footer:
      'If you did not ask for it, or would rather not, use the link below and we will delete this address.',
  },
  verification: {
    subject: 'Verify your CircleSfera account',
    title: 'Verify your email',
    body: 'To keep your account secure and join the community, please verify your email address.',
    button: 'Verify email',
    footer:
      'This link works for 7 days. If you did not create this account, you can safely ignore this email.',
  },
  companyDecided: {
    approvedSubject: 'Your company is verified on CircleSfera',
    approvedTitle: 'Company verified',
    rejectedSubject: 'Your CircleSfera company verification',
    rejectedTitle: 'Company verification not approved',
  },
  companyDomainCode: {
    subject: 'Your CircleSfera company verification code',
    title: 'Confirm this address',
    body: 'Someone is verifying a company on CircleSfera with this address. Type this code in CircleSfera to confirm that the company receives email here. It is valid for 30 minutes.',
    footer:
      'If you did not expect it, ignore this email: without the code, nothing is confirmed.',
  },
  staffEnrolment: {
    subject: 'Set up your CircleSfera staff access',
    title: 'Set up your staff access',
    body: 'You have been given staff access to CircleSfera. Open the link below and choose a password for staff access: it is not the password of any CircleSfera account, and you do not need one. You then set up an authenticator app on your phone, whose code staff access always asks for.',
    button: 'Set up my access',
    footer:
      'This link works once and expires in 24 hours. If you were not expecting it, ignore this email and tell the person who gave you access.',
  },
  passwordReset: {
    subject: 'Reset your CircleSfera password',
    title: 'Reset your password',
    body: 'We received a request to reset the password of your account. If it was you, use the button below.',
    button: 'Reset password',
    footer:
      'This link expires in 1 hour for security reasons. If you did not ask for this change, ignore this email.',
  },
  passwordChanged: {
    subject: 'Your CircleSfera password was changed',
    title: 'Your password was changed',
    body: 'The password you use with this email to sign in to CircleSfera was just changed in the settings. Your other sessions with this email were signed out.<br><br>If it was you, there is nothing else to do.',
    button: 'Reset my password',
    footer:
      'If it was not you, reset your password now with the button above: the link to reset it goes only to this email. Then write to support@circlesfera.com so we can help you secure your account.',
  },
  recoveryCodeUsed: {
    subject: 'One of your CircleSfera recovery codes was used',
    title: 'A recovery code was used',
    signedIn:
      'Someone just signed in to CircleSfera with this email, your password and one of your recovery codes. That code no longer works. Codes you have left: {left}.<br><br>If it was you, there is nothing else to do. If you are running out of codes, make new ones in Settings → Security.',
    turnedOff:
      'Two-step verification was just turned off for this email with one of your recovery codes. The other codes no longer work either.<br><br>If it was you, turn it on again in Settings → Security when you have your new phone: you will get new codes.',
    button: 'Reset my password',
    footer:
      'If it was not you, reset your password now with the button above: the link to reset it goes only to this email. Then write to support@circlesfera.com so we can help you secure your account.',
    turnedOffFooter:
      'If it was not you, reset your password now with the button above: the link to reset it goes only to this email. With the new password, sign in and turn two-step verification on again in Settings → Security. Then write to support@circlesfera.com so we can help you secure your account.',
  },
  recoveryCodesMade: {
    subject: 'You have new CircleSfera recovery codes',
    title: 'New recovery codes',
    body: 'New recovery codes were just made in the settings for this email. The ones you had no longer work.<br><br>If it was you, keep the new ones somewhere safe: there is nothing else to do.',
    button: 'Reset my password',
    footer:
      'If it was not you, reset your password now with the button above: the link to reset it goes only to this email. Then write to support@circlesfera.com so we can help you secure your account.',
  },
  newSignIn: {
    subject: 'New sign-in to CircleSfera',
    title: 'New sign-in',
    body: 'Someone just signed in to CircleSfera with this email from a device we do not recognise.',
    device: 'Device: {device}',
    unknownDevice: 'unknown',
    when: 'When: {when} (Madrid time)',
    closing: 'If it was you, there is nothing else to do.',
    button: 'Reset my password',
    footer:
      'If it was not you, reset your password now with the button above: the link to reset it goes only to this email. When you choose the new one, tick “Also remove the passkeys of this email”. Then write to support@circlesfera.com so we can help you secure your account.',
  },
  signInChanged: {
    secondStepOn: {
      subject: 'Two-step verification is on in CircleSfera',
      title: 'Two-step verification is on',
      body: 'Two-step verification was just turned on in the settings for this email. From now on, signing in with your password also takes a code of your authenticator app.<br><br>If it was you, keep your recovery codes somewhere safe: there is nothing else to do.',
      button: 'Reset my password',
      footer:
        'If it was not you, reset your password now with the button above: the link to reset it goes only to this email. When you choose the new one, tick “Also remove the passkeys of this email”. A new password does not turn two-step verification off: write to support@circlesfera.com straight away. We check who you are before turning it off, and it takes several days.',
    },
    secondStepOff: {
      subject: 'Two-step verification is off in CircleSfera',
      title: 'Two-step verification is off',
      body: 'Two-step verification was just turned off in the settings for this email. Your password is now enough to sign in, and your recovery codes no longer work.<br><br>If it was you, there is nothing else to do. You can turn it on again in Settings → Security.',
      button: 'Reset my password',
      footer:
        'If it was not you, reset your password now with the button above: the link to reset it goes only to this email. With the new password, sign in and turn two-step verification on again in Settings → Security. Then write to support@circlesfera.com so we can help you secure your account.',
    },
    passkeyAdded: {
      subject: 'A passkey was added to your CircleSfera account',
      title: 'New passkey',
      body: 'A passkey was just added in the settings for this email. Whoever has it can sign in without your password.<br><br>If it was you, there is nothing else to do.',
      button: 'Reset my password',
      footer:
        'If it was not you, reset your password now with the button above: the link to reset it goes only to this email. When you choose the new one, tick “Also remove the passkeys of this email”: a new password alone does not remove them. Then write to support@circlesfera.com so we can help you secure your account.',
    },
    profileMoved: {
      subject: 'A profile no longer signs in to CircleSfera with this email',
      title: 'A profile changed its email',
      body: '@{username} no longer signs in to CircleSfera with this email: it was just changed in the settings.<br><br>If it was you, there is nothing else to do.',
      button: 'Reset my password',
      footer:
        'If it was not you, write to support@circlesfera.com straight away so we can help you get the profile back. If you still sign in with this email, reset its password too with the button above: the link to reset it goes only to this email.',
    },
  },
  secondStepReset: {
    asked: {
      subject: 'Confirm that you want to turn off two-step verification',
      title: 'Turn off two-step verification?',
      body: 'We were told that you can no longer use your authenticator app or your recovery codes to sign in to CircleSfera with this email.<br><br>If it was you, open the link and confirm with your password. We will turn off two-step verification {wait} hours later. If you had asked us to delete your account, confirming this cancels it.',
      button: 'Confirm or stop it',
      footer:
        'If it was not you, open the link and choose to stop it: no password is needed. If you do nothing, nothing changes: the link expires in {confirm} hours.',
    },
    waiting: {
      subject: 'Two-step verification will be turned off on {when}',
      title: 'We will turn off two-step verification',
      body: 'Someone confirmed with your password that you lost your authenticator app and your recovery codes. We will turn off two-step verification for this email on {when} (Madrid time).<br><br>If it was you, there is nothing else to do: from then on you will sign in with your password only. If you had asked us to delete your account, it will no longer be deleted: you can ask again in Settings.',
      button: 'Stop it',
      footer:
        'If it was not you, stop it now with the button above. Then reset your password, because someone knows it, and write to support@circlesfera.com. It also stops if you sign in with your app, a recovery code or a passkey.',
    },
    done: {
      subject: 'Two-step verification is off on CircleSfera',
      title: 'Two-step verification is off',
      body: 'We turned off two-step verification for this email, as you confirmed. Your old recovery codes no longer work, and we signed out every device that was using this email.<br><br>Sign in with your password and turn it on again in Settings → Security: you will get new codes. Keep them somewhere other than your phone.',
      button: 'Sign in',
      footer:
        'If it was not you, reset your password now from the sign-in page: the link to reset it goes only to this email. Then write to support@circlesfera.com so we can help you secure your account.',
    },
    notDone: {
      subject: 'We did not turn off two-step verification',
      title: 'Two-step verification stays on',
      body: 'You asked us to turn off two-step verification for this email, and we could not do it. It stays on, and nothing else has changed.<br><br>If you still cannot sign in, write to support and we will help you.',
      button: 'Write to support',
      footer:
        'If you did not ask for this, reset your password: someone may know it.',
    },
    askedPasskeys: {
      subject: 'Confirm that you want to secure your account',
      title: 'Turn off two-step verification and remove the passkeys?',
      body: 'We were told that you can no longer use your authenticator app or your recovery codes to sign in to CircleSfera with this email, and that you do not recognise its passkeys.<br><br>If it was you, open the link and confirm with your password. {wait} hours later we will turn off two-step verification and remove every passkey of this email. If you had asked us to delete your account, confirming this cancels it.',
      button: 'Confirm or stop it',
      footer:
        'If it was not you, open the link and choose to stop it: no password is needed. If you do nothing, nothing changes: the link expires in {confirm} hours.',
    },
    waitingPasskeys: {
      subject: 'Your passkeys will be removed on {when}',
      title: 'We will turn off two-step verification and remove the passkeys',
      body: 'Someone confirmed with your password that you lost your authenticator app and your recovery codes, and that you do not recognise the passkeys of this email. We will turn off two-step verification and remove them all on {when} (Madrid time).<br><br>If it was you, there is nothing else to do: from then on you will sign in with your password only. If you had asked us to delete your account, it will no longer be deleted: you can ask again in Settings.',
      button: 'Stop it',
      footer:
        'If it was not you, stop it now with the button above. Then reset your password, because someone knows it, and write to support@circlesfera.com. Signing in with a passkey does not stop it.',
    },
    donePasskeys: {
      subject: 'We removed the passkeys of your CircleSfera account',
      title: 'We turned off two-step verification and removed the passkeys',
      body: 'We turned off two-step verification and removed every passkey of this email, as you confirmed. Your old recovery codes no longer work, and we signed out every device that was using this email.<br><br>Sign in with your password and turn two-step verification on again in Settings → Security: you will get new codes. You can also add a new passkey there.',
      button: 'Sign in',
      footer:
        'If it was not you, reset your password now from the sign-in page: the link to reset it goes only to this email. Then write to support@circlesfera.com so we can help you secure your account.',
    },
    notDonePasskeys: {
      subject: 'We did not remove your passkeys',
      title: 'We have not made the change you asked for',
      body: 'You asked us to turn off two-step verification and remove the passkeys of this email, and it was not done. We have not removed or turned off anything.<br><br>If you can sign in, remove the passkeys you do not recognise in Settings → Security. If you cannot, write to support and we will help you.',
      button: 'Write to support',
      footer:
        'If you did not ask for this, reset your password: someone may know it.',
    },
    objected: {
      subject: 'We have not removed your passkeys',
      title: 'Someone in your account stopped it',
      body: 'You asked us to turn off two-step verification and remove the passkeys of this email. Someone who is signed in to the account stopped it, so we have not removed or turned off anything.<br><br>If it was not you, write to support: another member of the team will look at your case.',
      button: 'Write to support',
      footer:
        'If you did not ask for this, reset your password: someone may know it.',
    },
  },
  noticeReceived: {
    subject: 'We received your notice of illegal content',
    title: 'Notice received',
    body: 'We received your notice about {url}. Our team will review it and email you the decision. Reference: {ref}.',
  },
  noticeDecided: {
    subject: 'Decision on your notice of illegal content',
    title: 'Decision on your notice',
    actioned: 'We reviewed your notice about {url} and acted on the content.',
    noAction:
      'We reviewed your notice about {url} and did not act on the content.',
    reasons: 'Reasons:',
  },
  underMinimumAge: {
    subject: 'Your CircleSfera account has been deactivated',
    title: 'Account deactivated',
    body: 'Hello {name},<br><br>The identity check you completed shows a date of birth under 16. CircleSfera is for people aged 16 and over, so your account has been deactivated.<br><br>This decision was taken automatically, from the date of birth in your identity document. If you think it is a mistake, write to support@circlesfera.com and a person will review it.',
  },
  accountBanned: {
    subject: 'Your CircleSfera account was suspended',
    title: 'Account suspended',
    body: 'Hello {name},<br><br>Your account was suspended by our moderation team for violating the Terms of Service.<br><br>If you think this is a mistake, you can appeal from the sign-in screen once, within six months. You can also turn to a certified out-of-court dispute settlement body or to the courts.',
  },
  postRemoved: {
    subject: 'Your post was removed',
    title: 'Your post was removed',
    body: 'Hello {name},<br><br>One of your posts was removed by our moderation team for breaking the community guidelines.<br><br><strong>Reason:</strong> {reason}<br><br>You can appeal this decision once, within six months, from Settings → Appeals. You can also turn to a certified out-of-court dispute settlement body or to the courts.',
    button: 'Read the guidelines',
  },
  postsRemoved: {
    subject: '{count} of your posts were removed',
    title: 'Your posts were removed',
    body: 'Hello {name},<br><br>{count} of your posts were removed by our moderation team for breaking the community guidelines.<br><br><strong>Reason:</strong> {reason}<br><br>You can appeal each removal once, within six months, from Settings → Appeals. You can also turn to a certified out-of-court dispute settlement body or to the courts.',
  },
  appealApproved: {
    subject: 'Your appeal was approved',
    title: 'Appeal approved',
    body: 'Hello {name},<br><br>We reviewed your appeal and reversed the decision.<br><br><strong>Notes:</strong> {notes}',
  },
  appealRejected: {
    subject: 'Your appeal was reviewed',
    title: 'Decision upheld',
    body: 'Hello {name},<br><br>We reviewed your appeal and the decision stays in place.<br><br><strong>Notes:</strong> {notes}<br><br>Each decision can be appealed once, so this one cannot be appealed again. You can still turn to a certified out-of-court dispute settlement body or to the courts.',
  },
  appealDefaultNotes: 'Your appeal was reviewed under our Terms of Service.',
  moderationReason: 'Violation of the community guidelines',
  contactSupport: 'Contact support',
  dataExportReady: {
    subject: 'Your data export is ready',
    title: 'Hello {name}',
    body: 'The export of your data you requested is ready to download. For security reasons, the link expires in 7 days.',
    button: 'Download my data',
  },
  supportReply: {
    subject: 'Re: {subject} - CircleSfera Support',
    title: 'Reply to your request',
    button: 'See your request',
  },
  supportReminder: {
    subject: 'Do you still need help? {subject} - CircleSfera Support',
    title: 'Do you still need help?',
    body: 'We answered your request #{reference}, <strong>{subject}</strong>, and have not heard back from you.<br><br>If you still need help, answer in the request. If we do not hear from you in {days} days, we will mark it as solved.',
    button: 'See your request',
  },
  supportUnmatched: {
    subject: 'We could not add your email to a request - CircleSfera Support',
    title: 'Your email did not reach a request',
    body: 'This address only receives answers to support requests, sent from the address that opened the request.<br><br>If you need help, open a request from the support page. If you were answering one, answer from the email address of your account, or write in the request itself.',
    button: 'Go to support',
  },
  supportGuestReceived: {
    subject: 'We received your request #{reference} - CircleSfera Support',
    title: 'Request received',
    body: 'We received your support request #{reference}. Our team will answer by email at this address.<br><br>If you did not write to CircleSfera, ignore this email.',
  },
  supportGuestReply: {
    subject: 'Reply to your request #{reference} - CircleSfera Support',
    title: 'Reply to your request',
    next: 'To continue, send the support form again and mention request #{reference}, or sign in if you can.',
    button: 'Go to support',
  },
  supportGuestReminder: {
    subject:
      'Do you still need help? Request #{reference} - CircleSfera Support',
    title: 'Do you still need help?',
    body: 'We answered your request #{reference} and have not heard back from you.<br><br>If you still need help, send the support form again and mention request #{reference}, or sign in if you can. If we do not hear from you in {days} days, we will mark it as solved.',
    button: 'Go to support',
  },
  subscriptionReceipt: {
    subject: 'Subscription receipt - {plan}',
    title: 'Subscription receipt',
    body: 'Thank you for subscribing to CircleSfera.<br><br>You now have the <strong>{plan}</strong> plan.<br>The charge of <strong>{amount}</strong> was processed and your plan features are active.',
    button: 'Manage my plan',
  },
  planChanged: {
    subject: 'Your plan is now {plan}',
    title: 'Plan changed',
    body: 'The plan of @{username} is <strong>{plan}</strong> from today. What was left of the period you had paid for was taken off its price.<br><br>It renews on <strong>{date}</strong> for <strong>{price}</strong>. You can withdraw from this change until <strong>{withdrawUntil}</strong>, in Settings → Subscription.<br><br>If you did not change it, write to support@circlesfera.com.',
    button: 'See my plan',
  },
  planChangeComing: {
    subject: 'Your plan changes to {next}',
    title: 'Your plan will change',
    body: 'The plan of @{username} changes from <strong>{plan}</strong> to <strong>{next}</strong> on <strong>{date}</strong>, when it renews, for <strong>{price}</strong>. Until then you keep {plan} and pay nothing more.<br><br>You can keep {plan} before that day in Settings → Subscription. If you did not ask for this change, write to support@circlesfera.com.',
    button: 'See my plan',
  },
  planCancelled: {
    subject: 'Your {plan} plan is cancelled',
    title: 'Plan cancelled',
    body: 'You cancelled the <strong>{plan}</strong> plan of @{username}.<br><br>You keep every feature of the plan until <strong>{date}</strong>, the end of the period you already paid. The plan will not renew.<br><br>If you did not cancel it, write to support@circlesfera.com.',
    button: 'See my plan',
  },
  planResumed: {
    subject: 'Your {plan} plan continues',
    title: 'Plan resumed',
    body: 'You resumed the <strong>{plan}</strong> plan of @{username}. It is no longer cancelled: it renews on <strong>{date}</strong> as before, and nothing was charged today.<br><br>If you did not resume it, write to support@circlesfera.com.',
    bodyNext:
      'You resumed the plan of @{username}, <strong>{plan}</strong>. It is no longer cancelled: on <strong>{date}</strong> it moves to <strong>{next}</strong>, as you asked, and nothing was charged today.<br><br>If you did not resume it, write to support@circlesfera.com.',
    button: 'See my plan',
  },
  planWithdrawn: {
    subject: 'You withdrew from your {plan} plan',
    title: 'Withdrawal confirmed',
    body: 'You withdrew from the contract of the <strong>{plan}</strong> plan of @{username}. The plan has ended and its features stopped today.<br><br>{refund}<br><br>If you did not withdraw, write to support@circlesfera.com.',
    refunded:
      'A refund of <strong>{amount}</strong>, the part of the period you had not used, is on its way to the card you paid with. It can take 5 to 10 days to show on your statement.',
    nothingToRefund:
      'Nothing was left to refund: no part of the period paid was unused.',
    byTeam:
      'The other <strong>{amount}</strong>, paid from your account balance, is returned to you by the CircleSfera team.',
    button: 'See my plan',
  },
  greeting: 'Hello',
  fallbackName: 'there',
};

const es: EmailCopy = {
  htmlLang: 'es',
  footer: '© {year} CircleSfera. Todos los derechos reservados.',
  automated:
    'Este es un correo automático, por favor no respondas directamente.',
  replyable:
    'Puedes responder a este correo: tu respuesta se añade a tu solicitud.',
  buttonFallback:
    'Si el botón no funciona, copia y pega este enlace en tu navegador:',
  privacy: 'Política de privacidad',
  unsubscribe: 'Darse de baja de la newsletter de CircleSfera',
  waitlistLeave: 'Salir de la Waitlist de CircleSfera',
  waitlistOpen: {
    subject: 'Ya puedes crear tu cuenta en CircleSfera',
    title: 'La puerta está abierta',
    body: 'Estás en la Waitlist de CircleSfera para saber cuándo podías crear tu cuenta. Ya puedes. Debes tener 16 años o más.',
    firstTitle: 'Te toca entrar',
    firstBody:
      'La Waitlist entra primero: ya puedes crear tu cuenta y elegir tu nombre de usuario antes de que abramos a todo el mundo. Este enlace es solo tuyo y crea una cuenta, con esta dirección de correo. Debes tener 16 años o más.',
    button: 'Crear mi cuenta',
    footer:
      'Si no lo has pedido tú, o prefieres no hacerlo, usa el enlace de abajo y borramos esta dirección.',
  },
  verification: {
    subject: 'Verifica tu cuenta en CircleSfera',
    title: 'Verifica tu email',
    body: 'Para garantizar la seguridad de tu cuenta y unirte a la comunidad, necesitamos que verifiques tu dirección de correo electrónico.',
    button: 'Verificar email',
    footer:
      'Este enlace sirve durante 7 días. Si no has creado esta cuenta, puedes ignorar este correo de forma segura.',
  },
  companyDecided: {
    approvedSubject: 'Tu empresa está verificada en CircleSfera',
    approvedTitle: 'Empresa verificada',
    rejectedSubject: 'Tu verificación de empresa en CircleSfera',
    rejectedTitle: 'Verificación de empresa no aprobada',
  },
  companyDomainCode: {
    subject: 'Tu código de verificación de empresa en CircleSfera',
    title: 'Confirma esta dirección',
    body: 'Alguien está verificando una empresa en CircleSfera con esta dirección. Escribe este código en CircleSfera para confirmar que la empresa recibe correo aquí. Vale durante 30 minutos.',
    footer:
      'Si no lo esperabas, ignora este correo: sin el código no se confirma nada.',
  },
  staffEnrolment: {
    subject: 'Configura tu acceso de equipo en CircleSfera',
    title: 'Configura tu acceso de equipo',
    body: 'Te han dado acceso de equipo a CircleSfera. Abre el enlace de abajo y elige una contraseña para el acceso de equipo: no es la contraseña de ninguna cuenta de CircleSfera y no necesitas tener una. Después configuras una app de autenticación en el móvil, cuyo código el acceso de equipo pide siempre.',
    button: 'Configurar mi acceso',
    footer:
      'Este enlace funciona una vez y caduca en 24 horas. Si no lo esperabas, ignora este mensaje y avisa a quien te dio el acceso.',
  },
  passwordReset: {
    subject: 'Recupera tu contraseña en CircleSfera',
    title: 'Restablecer contraseña',
    body: 'Hemos recibido una solicitud para restablecer la contraseña de tu cuenta. Si has sido tú, usa el botón de abajo.',
    button: 'Restablecer contraseña',
    footer:
      'Este enlace caduca en 1 hora por motivos de seguridad. Si no has solicitado este cambio, ignora este mensaje.',
  },
  passwordChanged: {
    subject: 'Se ha cambiado tu contraseña de CircleSfera',
    title: 'Se ha cambiado tu contraseña',
    body: 'Se acaba de cambiar en los ajustes la contraseña con la que entras en CircleSfera con este correo. Se han cerrado tus otras sesiones abiertas con este correo.<br><br>Si has sido tú, no tienes que hacer nada más.',
    button: 'Restablecer mi contraseña',
    footer:
      'Si no has sido tú, restablece tu contraseña ahora con el botón de arriba: el enlace para restablecerla llega solo a este correo. Después escribe a support@circlesfera.com para que te ayudemos a proteger tu cuenta.',
  },
  recoveryCodeUsed: {
    subject: 'Se ha usado uno de tus códigos de recuperación de CircleSfera',
    title: 'Se ha usado un código de recuperación',
    signedIn:
      'Alguien acaba de entrar en CircleSfera con este correo, tu contraseña y uno de tus códigos de recuperación. Ese código ya no sirve. Códigos que te quedan: {left}.<br><br>Si has sido tú, no tienes que hacer nada más. Si te quedan pocos, crea otros nuevos en Ajustes → Seguridad.',
    turnedOff:
      'Se acaba de desactivar la verificación en dos pasos de este correo con uno de tus códigos de recuperación. Los demás códigos tampoco sirven ya.<br><br>Si has sido tú, vuelve a activarla en Ajustes → Seguridad cuando tengas el teléfono nuevo: recibirás códigos nuevos.',
    button: 'Restablecer mi contraseña',
    footer:
      'Si no has sido tú, restablece tu contraseña ahora con el botón de arriba: el enlace para restablecerla llega solo a este correo. Después escribe a support@circlesfera.com para que te ayudemos a proteger tu cuenta.',
    turnedOffFooter:
      'Si no has sido tú, restablece tu contraseña ahora con el botón de arriba: el enlace para restablecerla llega solo a este correo. Con la contraseña nueva, entra y vuelve a activar la verificación en dos pasos en Ajustes → Seguridad. Después escribe a support@circlesfera.com para que te ayudemos a proteger tu cuenta.',
  },
  recoveryCodesMade: {
    subject: 'Tienes códigos de recuperación nuevos en CircleSfera',
    title: 'Códigos de recuperación nuevos',
    body: 'Se acaban de crear en los ajustes códigos de recuperación nuevos para este correo. Los que tenías ya no sirven.<br><br>Si has sido tú, guarda los nuevos en un lugar seguro: no tienes que hacer nada más.',
    button: 'Restablecer mi contraseña',
    footer:
      'Si no has sido tú, restablece tu contraseña ahora con el botón de arriba: el enlace para restablecerla llega solo a este correo. Después escribe a support@circlesfera.com para que te ayudemos a proteger tu cuenta.',
  },
  newSignIn: {
    subject: 'Nuevo inicio de sesión en CircleSfera',
    title: 'Nuevo inicio de sesión',
    body: 'Alguien acaba de entrar en CircleSfera con este correo desde un dispositivo que no reconocemos.',
    device: 'Dispositivo: {device}',
    unknownDevice: 'desconocido',
    when: 'Cuándo: {when} (hora de Madrid)',
    closing: 'Si has sido tú, no tienes que hacer nada más.',
    button: 'Restablecer mi contraseña',
    footer:
      'Si no has sido tú, restablece tu contraseña ahora con el botón de arriba: el enlace para restablecerla llega solo a este correo. Al elegir la nueva, marca «Quitar también las passkeys de este correo». Después escribe a support@circlesfera.com para que te ayudemos a proteger tu cuenta.',
  },
  signInChanged: {
    secondStepOn: {
      subject: 'Verificación en dos pasos activada en CircleSfera',
      title: 'Verificación en dos pasos activada',
      body: 'Se acaba de activar en los ajustes la verificación en dos pasos de este correo. A partir de ahora, para entrar con tu contraseña hará falta también un código de tu app de autenticación.<br><br>Si has sido tú, guarda tus códigos de recuperación en un lugar seguro: no tienes que hacer nada más.',
      button: 'Restablecer mi contraseña',
      footer:
        'Si no has sido tú, restablece tu contraseña ahora con el botón de arriba: el enlace para restablecerla llega solo a este correo. Al elegir la nueva, marca «Quitar también las passkeys de este correo». Una contraseña nueva no quita la verificación en dos pasos: escribe enseguida a support@circlesfera.com. Antes de quitarla comprobamos quién eres, y tarda varios días.',
    },
    secondStepOff: {
      subject: 'Verificación en dos pasos desactivada en CircleSfera',
      title: 'Verificación en dos pasos desactivada',
      body: 'Se acaba de desactivar en los ajustes la verificación en dos pasos de este correo. Ahora basta con tu contraseña para entrar, y tus códigos de recuperación ya no sirven.<br><br>Si has sido tú, no tienes que hacer nada más. Puedes volver a activarla en Ajustes → Seguridad.',
      button: 'Restablecer mi contraseña',
      footer:
        'Si no has sido tú, restablece tu contraseña ahora con el botón de arriba: el enlace para restablecerla llega solo a este correo. Con la contraseña nueva, entra y vuelve a activar la verificación en dos pasos en Ajustes → Seguridad. Después escribe a support@circlesfera.com para que te ayudemos a proteger tu cuenta.',
    },
    passkeyAdded: {
      subject: 'Se ha añadido una passkey a tu cuenta de CircleSfera',
      title: 'Passkey nueva',
      body: 'Se acaba de añadir en los ajustes una passkey a este correo. Quien la tenga puede entrar sin tu contraseña.<br><br>Si has sido tú, no tienes que hacer nada más.',
      button: 'Restablecer mi contraseña',
      footer:
        'Si no has sido tú, restablece tu contraseña ahora con el botón de arriba: el enlace para restablecerla llega solo a este correo. Al elegir la nueva, marca «Quitar también las passkeys de este correo»: una contraseña nueva por sí sola no las quita. Después escribe a support@circlesfera.com para que te ayudemos a proteger tu cuenta.',
    },
    profileMoved: {
      subject: 'Un perfil ya no entra en CircleSfera con este correo',
      title: 'Un perfil ha cambiado de correo',
      body: '@{username} ya no entra en CircleSfera con este correo: se acaba de cambiar en los ajustes.<br><br>Si has sido tú, no tienes que hacer nada más.',
      button: 'Restablecer mi contraseña',
      footer:
        'Si no has sido tú, escribe enseguida a support@circlesfera.com para que te ayudemos a recuperar el perfil. Si sigues entrando con este correo, restablece también su contraseña con el botón de arriba: el enlace para restablecerla llega solo a este correo.',
    },
  },
  secondStepReset: {
    asked: {
      subject: 'Confirma que quieres desactivar la verificación en dos pasos',
      title: '¿Desactivar la verificación en dos pasos?',
      body: 'Nos han dicho que ya no puedes usar tu app autenticadora ni tus códigos de recuperación para entrar en CircleSfera con este correo.<br><br>Si has sido tú, abre el enlace y confírmalo con tu contraseña. Desactivaremos la verificación en dos pasos {wait} horas después. Si habías pedido borrar tu cuenta, al confirmarlo ya no se borrará.',
      button: 'Confirmar o detenerlo',
      footer:
        'Si no has sido tú, abre el enlace y elige detenerlo: no hace falta la contraseña. Si no haces nada, no cambia nada: el enlace caduca en {confirm} horas.',
    },
    waiting: {
      subject: 'La verificación en dos pasos se desactivará el {when}',
      title: 'Vamos a desactivar la verificación en dos pasos',
      body: 'Alguien ha confirmado con tu contraseña que has perdido tu app autenticadora y tus códigos de recuperación. Desactivaremos la verificación en dos pasos de este correo el {when} (hora de Madrid).<br><br>Si has sido tú, no tienes que hacer nada más: desde entonces entrarás solo con tu contraseña. Si habías pedido borrar tu cuenta, ya no se borrará: puedes volver a pedirlo en Ajustes.',
      button: 'Detenerlo',
      footer:
        'Si no has sido tú, detenlo ahora con el botón de arriba. Después restablece tu contraseña, porque alguien la sabe, y escribe a support@circlesfera.com. También se detiene si entras con tu app, un código de recuperación o una passkey.',
    },
    done: {
      subject: 'La verificación en dos pasos de CircleSfera está desactivada',
      title: 'La verificación en dos pasos está desactivada',
      body: 'Hemos desactivado la verificación en dos pasos de este correo, como confirmaste. Tus códigos de recuperación ya no sirven y hemos cerrado la sesión en todos los dispositivos que usaban este correo.<br><br>Entra con tu contraseña y vuelve a activarla en Ajustes → Seguridad: recibirás códigos nuevos. Guárdalos fuera del teléfono.',
      button: 'Entrar',
      footer:
        'Si no has sido tú, restablece tu contraseña ahora desde la página para entrar: el enlace para restablecerla llega solo a este correo. Después escribe a support@circlesfera.com para que te ayudemos a proteger tu cuenta.',
    },
    notDone: {
      subject: 'No hemos desactivado la verificación en dos pasos',
      title: 'La verificación en dos pasos sigue activada',
      body: 'Nos pediste desactivar la verificación en dos pasos de este correo y no hemos podido hacerlo. Sigue activada y no ha cambiado nada más.<br><br>Si no puedes entrar, escribe a soporte y te ayudaremos.',
      button: 'Escribir a soporte',
      footer:
        'Si no lo pediste tú, restablece tu contraseña: puede que alguien la sepa.',
    },
    askedPasskeys: {
      subject: 'Confirma que quieres proteger tu cuenta',
      title: '¿Desactivar la verificación en dos pasos y quitar las passkeys?',
      body: 'Nos han dicho que ya no puedes usar tu app autenticadora ni tus códigos de recuperación para entrar en CircleSfera con este correo, y que no reconoces sus passkeys.<br><br>Si has sido tú, abre el enlace y confírmalo con tu contraseña. {wait} horas después desactivaremos la verificación en dos pasos y quitaremos todas las passkeys de este correo. Si habías pedido borrar tu cuenta, al confirmarlo ya no se borrará.',
      button: 'Confirmar o detenerlo',
      footer:
        'Si no has sido tú, abre el enlace y elige detenerlo: no hace falta la contraseña. Si no haces nada, no cambia nada: el enlace caduca en {confirm} horas.',
    },
    waitingPasskeys: {
      subject: 'Quitaremos tus passkeys el {when}',
      title:
        'Vamos a desactivar la verificación en dos pasos y a quitar las passkeys',
      body: 'Alguien ha confirmado con tu contraseña que has perdido tu app autenticadora y tus códigos de recuperación, y que no reconoces las passkeys de este correo. Desactivaremos la verificación en dos pasos y las quitaremos todas el {when} (hora de Madrid).<br><br>Si has sido tú, no tienes que hacer nada más: desde entonces entrarás solo con tu contraseña. Si habías pedido borrar tu cuenta, ya no se borrará: puedes volver a pedirlo en Ajustes.',
      button: 'Detenerlo',
      footer:
        'Si no has sido tú, detenlo ahora con el botón de arriba. Después restablece tu contraseña, porque alguien la sabe, y escribe a support@circlesfera.com. Entrar con una passkey no lo detiene.',
    },
    donePasskeys: {
      subject: 'Hemos quitado las passkeys de tu cuenta de CircleSfera',
      title:
        'Hemos desactivado la verificación en dos pasos y quitado las passkeys',
      body: 'Hemos desactivado la verificación en dos pasos y quitado todas las passkeys de este correo, como confirmaste. Tus códigos de recuperación ya no sirven y hemos cerrado la sesión en todos los dispositivos que usaban este correo.<br><br>Entra con tu contraseña y vuelve a activar la verificación en dos pasos en Ajustes → Seguridad: recibirás códigos nuevos. Ahí también puedes añadir una passkey nueva.',
      button: 'Entrar',
      footer:
        'Si no has sido tú, restablece tu contraseña ahora desde la página para entrar: el enlace para restablecerla llega solo a este correo. Después escribe a support@circlesfera.com para que te ayudemos a proteger tu cuenta.',
    },
    notDonePasskeys: {
      subject: 'No se han quitado tus passkeys',
      title: 'No hemos hecho el cambio que pediste',
      body: 'Nos pediste desactivar la verificación en dos pasos y quitar las passkeys de este correo, y no se ha hecho. No hemos quitado ni desactivado nada.<br><br>Si puedes entrar, quita en Ajustes → Seguridad las passkeys que no reconozcas. Si no puedes, escribe a soporte y te ayudaremos.',
      button: 'Escribir a soporte',
      footer:
        'Si no lo pediste tú, restablece tu contraseña: puede que alguien la sepa.',
    },
    objected: {
      subject: 'No hemos quitado tus passkeys',
      title: 'Alguien que está en tu cuenta lo ha detenido',
      body: 'Nos pediste desactivar la verificación en dos pasos y quitar las passkeys de este correo. Alguien con la sesión abierta en la cuenta lo ha detenido, así que no hemos quitado ni desactivado nada.<br><br>Si no has sido tú, escribe a soporte: otra persona del equipo revisará tu caso.',
      button: 'Escribir a soporte',
      footer:
        'Si no lo pediste tú, restablece tu contraseña: puede que alguien la sepa.',
    },
  },
  noticeReceived: {
    subject: 'Hemos recibido tu aviso de contenido ilegal',
    title: 'Aviso recibido',
    body: 'Hemos recibido tu aviso sobre {url}. Nuestro equipo lo revisará y te enviará la decisión por correo. Referencia: {ref}.',
  },
  noticeDecided: {
    subject: 'Decisión sobre tu aviso de contenido ilegal',
    title: 'Decisión sobre tu aviso',
    actioned:
      'Hemos revisado tu aviso sobre {url} y hemos actuado sobre el contenido.',
    noAction:
      'Hemos revisado tu aviso sobre {url} y no hemos actuado sobre el contenido.',
    reasons: 'Motivos:',
  },
  underMinimumAge: {
    subject: 'Tu cuenta de CircleSfera se ha desactivado',
    title: 'Cuenta desactivada',
    body: 'Hola {name},<br><br>La verificación de identidad que has hecho muestra una fecha de nacimiento de menos de 16 años. CircleSfera es para personas de 16 años o más, así que tu cuenta se ha desactivado.<br><br>Esta decisión se ha tomado de forma automática, a partir de la fecha de nacimiento de tu documento de identidad. Si crees que es un error, escribe a support@circlesfera.com y una persona la revisará.',
  },
  accountBanned: {
    subject: 'Tu cuenta de CircleSfera ha sido suspendida',
    title: 'Cuenta suspendida',
    body: 'Hola {name},<br><br>Nuestro equipo de moderación ha suspendido tu cuenta por incumplir los Términos de Servicio.<br><br>Si crees que es un error, puedes apelar desde la pantalla de inicio de sesión una vez, en los seis meses siguientes. También puedes acudir a un órgano certificado de resolución extrajudicial de litigios o a los tribunales.',
  },
  postRemoved: {
    subject: 'Hemos retirado una publicación tuya',
    title: 'Publicación retirada',
    body: 'Hola {name},<br><br>Nuestro equipo de moderación ha retirado una de tus publicaciones por incumplir las normas de la comunidad.<br><br><strong>Motivo:</strong> {reason}<br><br>Puedes apelar esta decisión una vez, en los seis meses siguientes, desde Ajustes → Apelaciones. También puedes acudir a un órgano certificado de resolución extrajudicial de litigios o a los tribunales.',
    button: 'Leer las normas',
  },
  postsRemoved: {
    subject: 'Hemos retirado {count} publicaciones tuyas',
    title: 'Publicaciones retiradas',
    body: 'Hola {name},<br><br>Nuestro equipo de moderación ha retirado {count} de tus publicaciones por incumplir las normas de la comunidad.<br><br><strong>Motivo:</strong> {reason}<br><br>Puedes apelar cada retirada una vez, en los seis meses siguientes, desde Ajustes → Apelaciones. También puedes acudir a un órgano certificado de resolución extrajudicial de litigios o a los tribunales.',
  },
  appealApproved: {
    subject: 'Tu apelación ha sido aprobada',
    title: 'Apelación aprobada',
    body: 'Hola {name},<br><br>Hemos revisado tu apelación y hemos revertido la decisión.<br><br><strong>Notas:</strong> {notes}',
  },
  appealRejected: {
    subject: 'Hemos revisado tu apelación',
    title: 'Decisión mantenida',
    body: 'Hola {name},<br><br>Hemos revisado tu apelación y la decisión se mantiene.<br><br><strong>Notas:</strong> {notes}<br><br>Cada decisión se puede apelar una vez, así que esta no se puede volver a apelar. Aún puedes acudir a un órgano certificado de resolución extrajudicial de litigios o a los tribunales.',
  },
  appealDefaultNotes:
    'Se ha revisado tu apelación según nuestros Términos de Servicio.',
  moderationReason: 'Incumplimiento de las normas de la comunidad',
  contactSupport: 'Contactar con soporte',
  dataExportReady: {
    subject: 'Tu exportación de datos está lista',
    title: 'Hola {name}',
    body: 'La exportación de tus datos que solicitaste ya se puede descargar. Por seguridad, el enlace caduca en 7 días.',
    button: 'Descargar mis datos',
  },
  supportReply: {
    subject: 'Re: {subject} - Soporte de CircleSfera',
    title: 'Respuesta a tu consulta',
    button: 'Ver tu solicitud',
  },
  supportReminder: {
    subject: '¿Sigues necesitando ayuda? {subject} - Soporte de CircleSfera',
    title: '¿Sigues necesitando ayuda?',
    body: 'Respondimos a tu solicitud n.º {reference}, <strong>{subject}</strong>, y no hemos vuelto a saber de ti.<br><br>Si sigues necesitando ayuda, responde en la solicitud. Si no recibimos respuesta en {days} días, la marcaremos como resuelta.',
    button: 'Ver tu solicitud',
  },
  supportUnmatched: {
    subject:
      'No hemos podido añadir tu correo a una solicitud - Soporte de CircleSfera',
    title: 'Tu correo no ha llegado a ninguna solicitud',
    body: 'Esta dirección solo recibe respuestas a solicitudes de soporte, enviadas desde la dirección que abrió la solicitud.<br><br>Si necesitas ayuda, abre una solicitud desde la página de soporte. Si estabas respondiendo a una, responde desde el correo de tu cuenta o escribe en la propia solicitud.',
    button: 'Ir a soporte',
  },
  supportGuestReceived: {
    subject:
      'Hemos recibido tu solicitud n.º {reference} - Soporte de CircleSfera',
    title: 'Solicitud recibida',
    body: 'Hemos recibido tu solicitud de soporte n.º {reference}. Nuestro equipo te responderá por correo a esta dirección.<br><br>Si no has escrito a CircleSfera, ignora este correo.',
  },
  supportGuestReply: {
    subject:
      'Respuesta a tu solicitud n.º {reference} - Soporte de CircleSfera',
    title: 'Respuesta a tu solicitud',
    next: 'Para continuar, envía de nuevo el formulario de soporte e indica la solicitud n.º {reference}, o inicia sesión si puedes.',
    button: 'Ir a soporte',
  },
  supportGuestReminder: {
    subject:
      '¿Sigues necesitando ayuda? Solicitud n.º {reference} - Soporte de CircleSfera',
    title: '¿Sigues necesitando ayuda?',
    body: 'Respondimos a tu solicitud n.º {reference} y no hemos vuelto a saber de ti.<br><br>Si sigues necesitando ayuda, envía de nuevo el formulario de soporte e indica la solicitud n.º {reference}, o inicia sesión si puedes. Si no recibimos respuesta en {days} días, la marcaremos como resuelta.',
    button: 'Ir a soporte',
  },
  subscriptionReceipt: {
    subject: 'Recibo de suscripción - {plan}',
    title: 'Recibo de suscripción',
    body: 'Gracias por suscribirte a CircleSfera.<br><br>Ya tienes el plan <strong>{plan}</strong>.<br>El cargo de <strong>{amount}</strong> se ha procesado y las funciones de tu plan ya están activas.',
    button: 'Gestionar mi plan',
  },
  planChanged: {
    subject: 'Tu plan ahora es {plan}',
    title: 'Plan cambiado',
    body: 'El plan de @{username} es <strong>{plan}</strong> desde hoy. Lo que quedaba del periodo que habías pagado se ha descontado de su precio.<br><br>Se renueva el <strong>{date}</strong> por <strong>{price}</strong>. Puedes desistir de este cambio hasta el <strong>{withdrawUntil}</strong>, en Ajustes → Suscripción.<br><br>Si no lo has cambiado tú, escribe a support@circlesfera.com.',
    button: 'Ver mi plan',
  },
  planChangeComing: {
    subject: 'Tu plan cambia a {next}',
    title: 'Tu plan va a cambiar',
    body: 'El plan de @{username} pasa de <strong>{plan}</strong> a <strong>{next}</strong> el <strong>{date}</strong>, cuando se renueve, por <strong>{price}</strong>. Hasta entonces mantienes {plan} y no pagas nada más.<br><br>Puedes quedarte con {plan} antes de ese día en Ajustes → Suscripción. Si no has pedido este cambio, escribe a support@circlesfera.com.',
    button: 'Ver mi plan',
  },
  planCancelled: {
    subject: 'Has cancelado tu plan {plan}',
    title: 'Plan cancelado',
    body: 'Has cancelado el plan <strong>{plan}</strong> de @{username}.<br><br>Mantienes todas las funciones del plan hasta el <strong>{date}</strong>, el final del periodo que ya pagaste. El plan no se renovará.<br><br>Si no lo has cancelado tú, escribe a support@circlesfera.com.',
    button: 'Ver mi plan',
  },
  planResumed: {
    subject: 'Tu plan {plan} continúa',
    title: 'Plan reanudado',
    body: 'Has reanudado el plan <strong>{plan}</strong> de @{username}. Ya no está cancelado: se renueva el <strong>{date}</strong> como antes, y hoy no se ha cobrado nada.<br><br>Si no lo has reanudado tú, escribe a support@circlesfera.com.',
    bodyNext:
      'Has reanudado el plan de @{username}, <strong>{plan}</strong>. Ya no está cancelado: el <strong>{date}</strong> pasa a <strong>{next}</strong>, como pediste, y hoy no se ha cobrado nada.<br><br>Si no lo has reanudado tú, escribe a support@circlesfera.com.',
    button: 'Ver mi plan',
  },
  planWithdrawn: {
    subject: 'Has desistido de tu plan {plan}',
    title: 'Desistimiento confirmado',
    body: 'Has desistido del contrato del plan <strong>{plan}</strong> de @{username}. El plan ha terminado y sus funciones se han detenido hoy.<br><br>{refund}<br><br>Si no has desistido tú, escribe a support@circlesfera.com.',
    refunded:
      'Una devolución de <strong>{amount}</strong>, la parte del periodo que no habías usado, está en camino a la tarjeta con la que pagaste. Puede tardar de 5 a 10 días en verse en tu extracto.',
    nothingToRefund:
      'No quedaba nada por devolver: no había ninguna parte del periodo pagado sin usar.',
    byTeam:
      'Los otros <strong>{amount}</strong>, pagados con el saldo de tu cuenta, te los devuelve el equipo de CircleSfera.',
    button: 'Ver mi plan',
  },
  greeting: 'Hola',
  fallbackName: 'Usuario',
};

export const EMAIL_COPY: Record<Locale, EmailCopy> = { en, es };

// Escapes a value from a person before it goes into email HTML.
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Fills {placeholders}. Values must already be safe for HTML.
export function fill(text: string, values: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? values[key] : match,
  );
}

// How an email calls its person: by their name, or as the language calls
// someone whose name is not known.
export function nameOr(
  { locale }: { locale: Locale },
  name: string | null | undefined,
): string {
  return name?.trim() || EMAIL_COPY[locale].fallbackName;
}
