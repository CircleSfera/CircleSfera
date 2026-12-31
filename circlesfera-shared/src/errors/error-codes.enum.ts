export enum ErrorCode {
  // General Errors
  INTERNAL_SERVER_ERROR = 'INTERNAL_SERVER_ERROR',
  NOT_FOUND = 'NOT_FOUND',
  BAD_REQUEST = 'BAD_REQUEST',
  UNAUTHORIZED = 'UNAUTHORIZED',
  FORBIDDEN_ACCESS = 'FORBIDDEN_ACCESS',
  INVALID_INPUT = 'INVALID_INPUT',

  // Users / Profiles
  USER_NOT_FOUND = 'USER_NOT_FOUND',
  REPORT_NOT_FOUND = 'REPORT_NOT_FOUND',
  PROFILE_NOT_FOUND = 'PROFILE_NOT_FOUND',
  CANNOT_FOLLOW_SELF = 'CANNOT_FOLLOW_SELF',
  CANNOT_BLOCK_SELF = 'CANNOT_BLOCK_SELF',
  CANNOT_MUTE_SELF = 'CANNOT_MUTE_SELF',
  CANNOT_RESTRICT_SELF = 'CANNOT_RESTRICT_SELF',
  // The recipient takes message requests only from Profiles it follows.
  MESSAGE_REQUESTS_OFF = 'MESSAGE_REQUESTS_OFF',
  FOLLOW_REQUEST_NOT_FOUND = 'FOLLOW_REQUEST_NOT_FOUND',
  // Staff: another admin already claimed the report; details carry who.
  REPORT_ALREADY_CLAIMED = 'REPORT_ALREADY_CLAIMED',
  // A per-Profile cap on follows, message requests or comments was reached;
  // details carry the action and when it can be retried.
  ACTION_LIMIT_REACHED = 'ACTION_LIMIT_REACHED',
  // More than six months have passed since the person was told of the
  // decision; details carry the last day it could be appealed.
  APPEAL_WINDOW_CLOSED = 'APPEAL_WINDOW_CLOSED',
  // The decision was already appealed; each decision is appealed once.
  APPEAL_ALREADY_MADE = 'APPEAL_ALREADY_MADE',
  // No strike or restriction of the person has this id.
  APPEAL_DECISION_NOT_FOUND = 'APPEAL_DECISION_NOT_FOUND',
  // Whoever cannot sign in appeals with a pass that lasts a few minutes: it
  // ran out, and signing in again gives another.
  APPEAL_FORM_EXPIRED = 'APPEAL_FORM_EXPIRED',
  // The Profile is paused because somebody else got into it: that is no
  // sanction, and support gives it back.
  PROFILE_PAUSED_TO_PROTECT = 'PROFILE_PAUSED_TO_PROTECT',

  // Payments
  INSUFFICIENT_FUNDS = 'INSUFFICIENT_FUNDS',
  PLAN_NOT_FOUND = 'PLAN_NOT_FOUND',
  // The Profile in use has no plan the person pays.
  SUBSCRIPTION_NOT_FOUND = 'SUBSCRIPTION_NOT_FOUND',
  // The 14 days to withdraw from a plan have passed; details carry the
  // last moment it could be withdrawn from. It can still be cancelled at
  // the end of its period.
  WITHDRAWAL_PERIOD_ENDED = 'WITHDRAWAL_PERIOD_ENDED',
  PRICE_NOT_FOUND = 'PRICE_NOT_FOUND',
  ACTIVE_SUBSCRIPTION_EXISTS = 'ACTIVE_SUBSCRIPTION_EXISTS',
  // A change of plan costs more today than the payer was shown, or no longer
  // goes the same way (now, or at the next renewal).
  PLAN_CHANGE_OUTDATED = 'PLAN_CHANGE_OUTDATED',
  // The plan already changes at its next renewal: that is taken back first.
  PLAN_CHANGE_COMING = 'PLAN_CHANGE_COMING',
  // Another request is changing the plan, or a charge of that change may
  // still go through.
  PLAN_CHANGE_IN_PROGRESS = 'PLAN_CHANGE_IN_PROGRESS',
  // The plan is about to renew, or its renewal is not paid yet: it is changed
  // after that.
  PLAN_RENEWING = 'PLAN_RENEWING',
  // The plan is meant for another type of Profile; details carry which.
  PLAN_NOT_FOR_PROFILE_TYPE = 'PLAN_NOT_FOR_PROFILE_TYPE',
  STRIPE_CUSTOMER_MISSING = 'STRIPE_CUSTOMER_MISSING',
  PROMOTION_ID_MISSING = 'PROMOTION_ID_MISSING',
  // The creator tools are for Creator and Business Profiles.
  CREATOR_ACCOUNT_REQUIRED = 'CREATOR_ACCOUNT_REQUIRED',
  // Business statistics are for Business Profiles.
  BUSINESS_ACCOUNT_REQUIRED = 'BUSINESS_ACCOUNT_REQUIRED',
  // Content is promoted once automatic moderation has checked it.
  CONTENT_UNDER_REVIEW = 'CONTENT_UNDER_REVIEW',
  // Staff paused new payments (the payments_enabled setting is off).
  PAYMENTS_PAUSED = 'PAYMENTS_PAUSED',
  // Promotions are not on sale (the promotions_on_sale setting is off).
  PROMOTIONS_NOT_ON_SALE = 'PROMOTIONS_NOT_ON_SALE',
  // Only a public post of a public Profile is promoted.
  PROMOTION_CONTENT_NOT_PUBLIC = 'PROMOTION_CONTENT_NOT_PUBLIC',
  // Paying for anything needs a verified identity of someone 18 or older.
  PAYER_UNDER_AGE = 'PAYER_UNDER_AGE',
  // Staff rejected a promotion because whoever paid was under 18: a document
  // shows the age before anything else is paid for.
  PAYER_AGE_PROOF_REQUIRED = 'PAYER_AGE_PROOF_REQUIRED',

  // Posts & Media
  POST_NOT_FOUND = 'POST_NOT_FOUND',
  STORY_NOT_FOUND = 'STORY_NOT_FOUND',
  CONTENT_CHANGED_SINCE_REVIEW = 'CONTENT_CHANGED_SINCE_REVIEW',
  MEDIA_NOT_FOUND = 'MEDIA_NOT_FOUND',
  COMMENT_NOT_FOUND = 'COMMENT_NOT_FOUND',
  // A post already has the most pinned comments it can have.
  COMMENT_PINS_FULL = 'COMMENT_PINS_FULL',
  // A hidden word that is empty or too long, or one past the most a
  // Profile can hide.
  HIDDEN_WORD_INVALID = 'HIDDEN_WORD_INVALID',
  HIDDEN_WORDS_FULL = 'HIDDEN_WORDS_FULL',
  // A Profile already has the most posts it can pin to its profile.
  PROFILE_PINS_FULL = 'PROFILE_PINS_FULL',
  // GIFs are not offered: the server has no GIPHY key.
  GIFS_UNAVAILABLE = 'GIFS_UNAVAILABLE',
  // GIPHY does not know the GIF, or does not show it at the app's rating.
  GIF_NOT_FOUND = 'GIF_NOT_FOUND',
  // A Profile already has the most chats it can pin at the top of its inbox.
  CHAT_PINS_FULL = 'CHAT_PINS_FULL',
  // A Profile already has the most Favorites it can keep.
  FAVORITES_FULL = 'FAVORITES_FULL',
  // Only a Profile one follows can be a Favorite.
  FAVORITE_NOT_FOLLOWED = 'FAVORITE_NOT_FOLLOWED',
  // Only a public post that is shown can carry a collaborator, and
  // never its own author.
  COLLAB_NOT_ALLOWED = 'COLLAB_NOT_ALLOWED',
  // A post already has its one collaborator, invited or accepted.
  COLLABORATOR_EXISTS = 'COLLABORATOR_EXISTS',
  // There is no invitation, or collaboration, of this Profile on the post.
  COLLAB_NOT_FOUND = 'COLLAB_NOT_FOUND',
  // A post with a collaborator stays public.
  COLLAB_REQUIRES_PUBLIC = 'COLLAB_REQUIRES_PUBLIC',
  MESSAGE_NOT_FOUND = 'MESSAGE_NOT_FOUND',
  // A notice from the app in a chat, such as someone becoming admin: it
  // cannot be edited, deleted, reacted to, replied to or reported.
  MESSAGE_IS_NOTICE = 'MESSAGE_IS_NOTICE',
  // Only a member's text or a shared post can be forwarded: never a deleted
  // message, a file, a voice note or a story.
  MESSAGE_NOT_FORWARDABLE = 'MESSAGE_NOT_FORWARDABLE',
  // The member named to be a group admin may not be one: not in the group,
  // has not accepted it, or their account is not active.
  GROUP_ADMIN_NOT_ELIGIBLE = 'GROUP_ADMIN_NOT_ELIGIBLE',
  INVALID_MEDIA_PATH = 'INVALID_MEDIA_PATH',
  CONTENT_BLOCKED_BY_MODERATION = 'CONTENT_BLOCKED_BY_MODERATION',
  MEDIA_ACCESS_DENIED = 'MEDIA_ACCESS_DENIED',
  // A stored file that the sending Profile did not upload.
  FILE_NOT_OWNED = 'FILE_NOT_OWNED',
  // The cover chosen for a frame is not an image of this storage: a file
  // from elsewhere, or not a picture.
  FRAME_COVER_IMAGE_INVALID = 'FRAME_COVER_IMAGE_INVALID',

  // Collections & Highlights
  COLLECTION_NOT_FOUND = 'COLLECTION_NOT_FOUND',
  HIGHLIGHT_NOT_FOUND = 'HIGHLIGHT_NOT_FOUND',
  EDIT_PROJECT_NOT_FOUND = 'EDIT_PROJECT_NOT_FOUND',
  EDIT_CLIP_NOT_FOUND = 'EDIT_CLIP_NOT_FOUND',
  AI_SERVICE_UNAVAILABLE = 'AI_SERVICE_UNAVAILABLE',
  PAYMENT_PROVIDER_UNAVAILABLE = 'PAYMENT_PROVIDER_UNAVAILABLE',
  FEATURE_DISABLED = 'FEATURE_DISABLED',

  // Ads consent
  // Personalised advertising is never used for anyone under 18; details
  // carry the minimum age.
  AD_PERSONALISATION_UNDER_AGE = 'AD_PERSONALISATION_UNDER_AGE',
  // The answer was given to texts that are no longer the current ones: the
  // app shows the current texts and asks again.
  AD_CONSENT_TEXT_OUTDATED = 'AD_CONSENT_TEXT_OUTDATED',

  // Interactive (Polls, QnA)
  INTERACTIVE_NOT_FOUND = 'INTERACTIVE_NOT_FOUND',
  MISSING_POST_OR_STORY_ID = 'MISSING_POST_OR_STORY_ID',
  POLL_ALREADY_EXISTS = 'POLL_ALREADY_EXISTS',
  QNA_ALREADY_EXISTS = 'QNA_ALREADY_EXISTS',
  INVALID_POLL_OPTION = 'INVALID_POLL_OPTION',
  EMPTY_ANSWER_TEXT = 'EMPTY_ANSWER_TEXT',

  // Live Streams
  STREAM_NOT_FOUND = 'STREAM_NOT_FOUND',
  STREAM_NOT_ACTIVE = 'STREAM_NOT_ACTIVE',
  ONLY_HOST_CAN_INVITE = 'ONLY_HOST_CAN_INVITE',
  ONLY_HOST_CAN_REMOVE = 'ONLY_HOST_CAN_REMOVE',
  CANNOT_INVITE_SELF = 'CANNOT_INVITE_SELF',
  NOT_A_COHOST = 'NOT_A_COHOST',
  // A live has as many guests invited or on air as it may.
  LIVE_GUESTS_FULL = 'LIVE_GUESTS_FULL',
  // The Profile is already invited to the live, or on air in it.
  LIVE_GUEST_ALREADY_INVITED = 'LIVE_GUEST_ALREADY_INVITED',
  // The Profile is not invited to the live, or not on air in it.
  NOT_A_LIVE_GUEST = 'NOT_A_LIVE_GUEST',
  // The host asks to watch their own live, where they are on air.
  ALREADY_ON_AIR = 'ALREADY_ON_AIR',
  CANNOT_RECONNECT_GUEST = 'CANNOT_RECONNECT_GUEST',
  LIVE_STREAMS_DISABLED = 'LIVE_STREAMS_DISABLED',
  // The broadcast is still on, or its recording is not ready (or gone).
  RECORDING_NOT_READY = 'RECORDING_NOT_READY',
  // A scheduled live starts too soon; details carry the earliest (minutes
  // from now).
  LIVE_SCHEDULE_TIME_INVALID = 'LIVE_SCHEDULE_TIME_INVALID',
  // A scheduled live is for everyone or for close friends, never a practice.
  LIVE_SCHEDULE_AUDIENCE_INVALID = 'LIVE_SCHEDULE_AUDIENCE_INVALID',
  // No upcoming scheduled live with this id that the Profile may see.
  SCHEDULED_LIVE_NOT_FOUND = 'SCHEDULED_LIVE_NOT_FOUND',
  // The host asks to be reminded of their own scheduled live.
  LIVE_REMINDER_OWN_LIVE = 'LIVE_REMINDER_OWN_LIVE',

  // Sign-in
  // The one answer to an identifier that names nobody and to a wrong
  // password: which of the two it was is never told.
  SIGN_IN_REFUSED = 'SIGN_IN_REFUSED',
  // The one answer to a passkey that is not taken, to sign in or to confirm
  // it is the person: what failed is never told.
  PASSKEY_REFUSED = 'PASSKEY_REFUSED',
  // A new passkey was not taken: its request ran out, was answered already
  // or is of another session, or the person was not verified.
  PASSKEY_NOT_ADDED = 'PASSKEY_NOT_ADDED',
  // No passkey of the session's sign-in has this id.
  PASSKEY_NOT_FOUND = 'PASSKEY_NOT_FOUND',
  // The second step could not be checked: the code or its setup.
  TWO_FACTOR_NOT_CHECKED = 'TWO_FACTOR_NOT_CHECKED',
  // Setting up the second step while it is on: it is turned off first.
  TWO_FACTOR_ALREADY_ON = 'TWO_FACTOR_ALREADY_ON',
  // The set-up of the second step that was begun is over: another is begun.
  TWO_FACTOR_SETUP_ENDED = 'TWO_FACTOR_SETUP_ENDED',
  // Too many wrong codes of the second step for the sign-in in a short time.
  TWO_FACTOR_TRIES_SPENT = 'TWO_FACTOR_TRIES_SPENT',
  // Taking the second step off for whoever lost it. To the person: the link
  // of its emails was used, stopped, ran out or never existed, one answer to
  // all; too many wrong passwords; or it ended already.
  SECOND_STEP_RESET_LINK_INVALID = 'SECOND_STEP_RESET_LINK_INVALID',
  PASSWORD_TRIES_SPENT = 'PASSWORD_TRIES_SPENT',
  SECOND_STEP_RESET_ENDED = 'SECOND_STEP_RESET_ENDED',
  // To whoever is in a session: they objected already, and support went on
  // after looking at it. The settings do not stop it.
  SECOND_STEP_RESET_DECIDED = 'SECOND_STEP_RESET_DECIDED',
  // Support has a request open to remove the passkeys of the sign-in: until it
  // ends none is added, and no Profile leaves that sign-in.
  PASSKEYS_IN_QUESTION = 'PASSKEYS_IN_QUESTION',
  // Nor do they prove who somebody is, and not for a time after an objection
  // to removing them: the password does.
  PASSKEYS_PROVE_NOTHING = 'PASSKEYS_PROVE_NOTHING',
  // To staff, why it cannot be started: the second step is off, one is open
  // already, the person has staff access, the account is not in use, it has no
  // date of birth to compare, or its password has to be reset first.
  SECOND_STEP_RESET_NOT_ON = 'SECOND_STEP_RESET_NOT_ON',
  SECOND_STEP_RESET_OPEN = 'SECOND_STEP_RESET_OPEN',
  // Someone in the account objected to removing its passkeys: only a member of
  // staff other than the one who asked then may ask again.
  SECOND_STEP_RESET_OTHER_STAFF = 'SECOND_STEP_RESET_OTHER_STAFF',
  SECOND_STEP_RESET_STAFF = 'SECOND_STEP_RESET_STAFF',
  SECOND_STEP_RESET_ACCOUNT = 'SECOND_STEP_RESET_ACCOUNT',
  SECOND_STEP_RESET_NO_BIRTH_DATE = 'SECOND_STEP_RESET_NO_BIRTH_DATE',
  SECOND_STEP_RESET_PASSWORD_FIRST = 'SECOND_STEP_RESET_PASSWORD_FIRST',
  // To staff: the date of birth the person gave is not the one of the account;
  // or too many were not, and no other is compared until `until`, right or
  // wrong. Neither says a date.
  SECOND_STEP_RESET_CHECK_FAILED = 'SECOND_STEP_RESET_CHECK_FAILED',
  SECOND_STEP_RESET_CHECKS_SPENT = 'SECOND_STEP_RESET_CHECKS_SPENT',
  // To both: its password was reset by email a short time ago. The details
  // say until when it has to wait (`until`).
  SECOND_STEP_RESET_PASSWORD_RECENT = 'SECOND_STEP_RESET_PASSWORD_RECENT',
  // The account is suspended, deactivated or on its way to being deleted:
  // which of them is told when signing in.
  ACCOUNT_NOT_ACTIVE = 'ACCOUNT_NOT_ACTIVE',
  // Signing up: an account or a sign-in already holds the email.
  EMAIL_ALREADY_REGISTERED = 'EMAIL_ALREADY_REGISTERED',
  // A new username, signing up or for a Profile: another Profile has it, in
  // any case, or it is the name of an address of the site.
  USERNAME_TAKEN = 'USERNAME_TAKEN',
  USERNAME_RESERVED = 'USERNAME_RESERVED',
  // Signing up: under the age to have an account; details carry it.
  SIGN_UP_UNDER_AGE = 'SIGN_UP_UNDER_AGE',
  // The link that confirms an email, or the one that sets a new password,
  // was used, replaced by a newer one, ran out or never existed.
  VERIFICATION_LINK_INVALID = 'VERIFICATION_LINK_INVALID',
  RESET_LINK_INVALID = 'RESET_LINK_INVALID',
  // The account already has as many passkeys as it may register; details
  // carry the limit.
  PASSKEY_LIMIT_REACHED = 'PASSKEY_LIMIT_REACHED',
  // Creating or removing a way to sign in asks for the password of the
  // session's sign-in or one of its passkeys; none was sent.
  SIGN_IN_PROOF_REQUIRED = 'SIGN_IN_PROOF_REQUIRED',
  // The password or the passkey sent as proof is not the right one.
  SIGN_IN_PROOF_INVALID = 'SIGN_IN_PROOF_INVALID',
  // The email is already the email of a sign-in.
  SIGN_IN_EMAIL_TAKEN = 'SIGN_IN_EMAIL_TAKEN',
  // The Profile already has a sign-in of its own.
  SIGN_IN_ALREADY_OWN = 'SIGN_IN_ALREADY_OWN',
  // The Profile or the sign-in named is not one of the person's.
  SIGN_IN_NOT_FOUND = 'SIGN_IN_NOT_FOUND',
  // The new password is in the list of known leaked passwords.
  PASSWORD_LEAKED = 'PASSWORD_LEAKED',
  // The code of the authenticator app is wrong, or was already used.
  TWO_FACTOR_CODE_INVALID = 'TWO_FACTOR_CODE_INVALID',
  // A staff password that is the password of a CircleSfera account.
  STAFF_PASSWORD_IS_ACCOUNT_PASSWORD = 'STAFF_PASSWORD_IS_ACCOUNT_PASSWORD',
  // Too many new sign-ins in a short time; details carry when to try again.
  SIGN_IN_LIMIT_REACHED = 'SIGN_IN_LIMIT_REACHED',
  // Changing the password: the current password sent is not the one of the
  // session's sign-in.
  CURRENT_PASSWORD_INCORRECT = 'CURRENT_PASSWORD_INCORRECT',
  // Changing the password: the new password is the current one.
  PASSWORD_UNCHANGED = 'PASSWORD_UNCHANGED',
  // The sign-in's password may no longer be used, not even to change it:
  // only the email password reset sets a new one.
  PASSWORD_RESET_REQUIRED = 'PASSWORD_RESET_REQUIRED',
  // Changing the password: too many attempts for the sign-in in a short
  // time; details carry when to try again.
  PASSWORD_CHANGE_LIMIT_REACHED = 'PASSWORD_CHANGE_LIMIT_REACHED',
  // The request does not say which open session it comes from, or that
  // session is already closed.
  SESSION_NOT_KNOWN = 'SESSION_NOT_KNOWN',

  // System
  MAINTENANCE_MODE = 'MAINTENANCE_MODE',
  REGISTRATION_CLOSED = 'REGISTRATION_CLOSED',
  CONTENT_POSTING_DISABLED = 'CONTENT_POSTING_DISABLED',
  EMAIL_NOT_VERIFIED = 'EMAIL_NOT_VERIFIED',
  // A purchase from an account whose identity is not verified yet.
  IDENTITY_VERIFICATION_REQUIRED = 'IDENTITY_VERIFICATION_REQUIRED',
  // The action is part of a platform plan the Profile does not have.
  PLAN_REQUIRED = 'PLAN_REQUIRED',
  // Team access to a Business Profile.
  // The Profile already has 5 members, counting those invited.
  TEAM_FULL = 'TEAM_FULL',
  // The person is already invited to, or a member of, the Profile.
  TEAM_ALREADY_MEMBER = 'TEAM_ALREADY_MEMBER',
  // The owner cannot invite themselves.
  TEAM_INVITE_SELF = 'TEAM_INVITE_SELF',
  // Accepting needs two-step verification on the sign-in in use.
  TEAM_TWO_FACTOR_REQUIRED = 'TEAM_TWO_FACTOR_REQUIRED',
  // The invitation or the member does not exist, or is not the person's.
  TEAM_MEMBER_NOT_FOUND = 'TEAM_MEMBER_NOT_FOUND',
  // A team member's session reached something their role does not open.
  TEAM_MEMBER_NOT_ALLOWED = 'TEAM_MEMBER_NOT_ALLOWED',
  // Company verification of a Business Profile.
  // There is no application of the Profile to act on.
  COMPANY_VERIFICATION_NOT_FOUND = 'COMPANY_VERIFICATION_NOT_FOUND',
  // The application was sent and can no longer be changed.
  COMPANY_VERIFICATION_LOCKED = 'COMPANY_VERIFICATION_LOCKED',
  // The application lacks a step; details name the steps missing.
  COMPANY_VERIFICATION_INCOMPLETE = 'COMPANY_VERIFICATION_INCOMPLETE',
  // The tax ID is not a valid CIF (company) or NIF/NIE (sole trader) in
  // Spain, nor a VAT number of the member state elsewhere in the EU; or the
  // tax or registration number outside the EU is missing or not valid.
  // Details name the field.
  COMPANY_TAX_ID_INVALID = 'COMPANY_TAX_ID_INVALID',
  // Outside Spain, the number given is a personal identity number.
  COMPANY_PERSONAL_ID_NOT_ACCEPTED = 'COMPANY_PERSONAL_ID_NOT_ACCEPTED',
  // Outside the EU, the day the registry document was issued is missing, in
  // the future, or more than 12 months ago; details carry the limit.
  COMPANY_REGISTRY_DATE_INVALID = 'COMPANY_REGISTRY_DATE_INVALID',
  // The domain is not a public host name, or a company gave none.
  COMPANY_DOMAIN_INVALID = 'COMPANY_DOMAIN_INVALID',
  // Neither the DNS record nor the meta tag with the code was found.
  COMPANY_DOMAIN_NOT_PROVED = 'COMPANY_DOMAIN_NOT_PROVED',
  // The code sent to the address on the domain is wrong or expired.
  COMPANY_EMAIL_CODE_INVALID = 'COMPANY_EMAIL_CODE_INVALID',
  // No tries are left for the code: a new one has to be sent.
  COMPANY_EMAIL_CODE_TRIES = 'COMPANY_EMAIL_CODE_TRIES',
  // A new code was asked too soon, or too many today; details carry when.
  COMPANY_EMAIL_CODE_WAIT = 'COMPANY_EMAIL_CODE_WAIT',
  // A document of a type or size that is not accepted, or one too many.
  COMPANY_DOCUMENT_INVALID = 'COMPANY_DOCUMENT_INVALID',
  COMPANY_DOCUMENTS_FULL = 'COMPANY_DOCUMENTS_FULL',
  CAPTCHA_FAILED = 'CAPTCHA_FAILED',
  CAPTCHA_REQUIRED = 'CAPTCHA_REQUIRED',

  // Interests for ads
  // Interests are never chosen nor used for anyone under 18 or without a
  // date of birth; details carry the minimum age and whether it is missing.
  AD_INTERESTS_UNDER_AGE = 'AD_INTERESTS_UNDER_AGE',
  // Not a set of topics from the list: an unknown key, `other`, a repeated
  // one or more than the most allowed; details carry the most.
  AD_INTERESTS_INVALID = 'AD_INTERESTS_INVALID',

  // Ads Manager
  // It is closed (the ads_on_sale setting is off).
  ADS_NOT_OPEN = 'ADS_NOT_OPEN',
  // The Profile is banned or suspended.
  ADS_PROFILE_RESTRICTED = 'ADS_PROFILE_RESTRICTED',
  // Staff withdrew the person's access to advertising.
  ADS_ACCESS_WITHDRAWN = 'ADS_ACCESS_WITHDRAWN',
  // There is no withdrawal in force to undo.
  AD_ACCESS_NOT_WITHDRAWN = 'AD_ACCESS_NOT_WITHDRAWN',
  // Only a Business Profile advertises.
  ADS_BUSINESS_PROFILE_REQUIRED = 'ADS_BUSINESS_PROFILE_REQUIRED',
  // The Profile does not show the verified company mark now.
  ADS_COMPANY_NOT_VERIFIED = 'ADS_COMPANY_NOT_VERIFIED',
  // No campaign, ad set or ad with this id is of the Profile.
  AD_CAMPAIGN_NOT_FOUND = 'AD_CAMPAIGN_NOT_FOUND',
  AD_SET_NOT_FOUND = 'AD_SET_NOT_FOUND',
  AD_NOT_FOUND = 'AD_NOT_FOUND',
  // Only a draft is changed or deleted.
  AD_CAMPAIGN_NOT_DRAFT = 'AD_CAMPAIGN_NOT_DRAFT',
  // Only a paid campaign that is not over is cancelled, or gets a larger
  // budget.
  AD_CAMPAIGN_NOT_RUNNING = 'AD_CAMPAIGN_NOT_RUNNING',
  // The Profile has as many drafts, the campaign as many ad sets, or the ad
  // set as many ads as it may; details carry the most.
  AD_CAMPAIGN_DRAFTS_FULL = 'AD_CAMPAIGN_DRAFTS_FULL',
  AD_SETS_FULL = 'AD_SETS_FULL',
  ADS_FULL = 'ADS_FULL',
  // The days of an ad set: it starts before today or too far ahead, ends
  // before it starts, or runs too long. Details carry the most days ahead
  // and the most days it runs.
  AD_SET_DATES_INVALID = 'AD_SET_DATES_INVALID',
  // The budget is under the least or over the most a day; details carry the
  // least and the most for that kind of budget and those days, in cents and
  // in euros.
  AD_SET_BUDGET_INVALID = 'AD_SET_BUDGET_INVALID',
  // All the ad sets together cost more than a campaign may; details carry
  // the most, in cents and in euros.
  AD_CAMPAIGN_COST_OVER_LIMIT = 'AD_CAMPAIGN_COST_OVER_LIMIT',
  // The destination is not a public https address.
  AD_DESTINATION_INVALID = 'AD_DESTINATION_INVALID',
  // A destination was sent in a campaign that is not for clicks on a link.
  AD_DESTINATION_NOT_ALLOWED = 'AD_DESTINATION_NOT_ALLOWED',
  // The objective cannot change to one without a destination while ads of
  // the campaign have one.
  AD_OBJECTIVE_HAS_DESTINATIONS = 'AD_OBJECTIVE_HAS_DESTINATIONS',
  // A payment of the campaign is open: the draft changes again once it is
  // given up or its page expires.
  AD_CAMPAIGN_BEING_PAID = 'AD_CAMPAIGN_BEING_PAID',
  // The draft lacks something or has what it may not; details carry the
  // problems (AD_CAMPAIGN_PROBLEMS).
  AD_CAMPAIGN_NOT_READY = 'AD_CAMPAIGN_NOT_READY',
  // The terms accepted are no longer the current ones: the app shows the
  // current text and asks again.
  AD_TERMS_OUTDATED = 'AD_TERMS_OUTDATED',
  // The bank disputes, or took back, an earlier advertising payment of the
  // person: nothing more is bought until it is settled.
  AD_PAYMENT_DISPUTED = 'AD_PAYMENT_DISPUTED',
  // The bank took back an advertising payment of the person: they buy nothing,
  // plans and promotions included, until it is settled with them.
  PAYMENT_TAKEN_BACK = 'PAYMENT_TAKEN_BACK',
  // Staff write down a refund they made by hand: somebody did already, what is
  // owed is no longer what they saw, the bank is still deciding a dispute of
  // the payment, or it is more than what is owed.
  REFUND_ALREADY_SETTLED = 'REFUND_ALREADY_SETTLED',
  REFUND_OWED_CHANGED = 'REFUND_OWED_CHANGED',
  REFUND_WAITS_FOR_BANK = 'REFUND_WAITS_FOR_BANK',
  REFUND_ABOVE_OWED = 'REFUND_ABOVE_OWED',
  // A dispute that was not lost, or that was settled already.
  DISPUTE_NOT_TO_SETTLE = 'DISPUTE_NOT_TO_SETTLE',
  // Another request is opening a payment of the campaign, or it was just
  // paid and the campaign has not taken it yet.
  AD_PAYMENT_IN_PROGRESS = 'AD_PAYMENT_IN_PROGRESS',
  AD_PAYMENT_NOT_APPLIED = 'AD_PAYMENT_NOT_APPLIED',
  // The VAT cannot be worked out for the company's address.
  AD_BILLING_ADDRESS_INVALID = 'AD_BILLING_ADDRESS_INVALID',
  // No paid payment with this id is of the campaign.
  AD_PAYMENT_NOT_FOUND = 'AD_PAYMENT_NOT_FOUND',
  // The payment provider has not made the invoice yet.
  AD_INVOICE_NOT_READY = 'AD_INVOICE_NOT_READY',
  // The days of a campaign do not change once it is paid, and its budget only
  // grows, with another payment.
  AD_CAMPAIGN_ALREADY_PAID = 'AD_CAMPAIGN_ALREADY_PAID',
  // A budget to be made larger is not larger than it was, or all of it costs
  // less than a payment may; details carry the least, in cents and in euros.
  AD_BUDGET_NOT_RAISED = 'AD_BUDGET_NOT_RAISED',
  // The last day of the ad set has passed.
  AD_SET_ENDED = 'AD_SET_ENDED',
  // The ad changed since the member of staff looked at it.
  AD_CHANGED_SINCE_REVIEW = 'AD_CHANGED_SINCE_REVIEW',
  // Its campaign is over, or not paid, or the ad was decided already.
  AD_REVIEW_CLOSED = 'AD_REVIEW_CLOSED',
  // It cannot be approved now; details carry why (AD_APPROVAL_BLOCKERS).
  AD_NOT_APPROVABLE = 'AD_NOT_APPROVABLE',
  // A Spanish company was charged no VAT: its address is checked first.
  AD_ADDRESS_UNCHECKED = 'AD_ADDRESS_UNCHECKED',
  // Whoever took the decision does not decide its appeal while somebody else
  // of the staff can.
  APPEAL_NEEDS_ANOTHER_REVIEWER = 'APPEAL_NEEDS_ANOTHER_REVIEWER',

  // A file or a video the server cannot take now; an image carries the most
  // megapixels it may have.
  IMAGE_TOO_MANY_PIXELS = 'IMAGE_TOO_MANY_PIXELS',
  VOICE_NOTE_TOO_LARGE = 'VOICE_NOTE_TOO_LARGE',

  // A video that cannot be taken now: many are being prepared, of everybody
  // or of the person, or it cannot be read, or a Frame lacks its own.
  VIDEO_QUEUE_FULL = 'VIDEO_QUEUE_FULL',
  OWN_VIDEOS_BEING_PREPARED = 'OWN_VIDEOS_BEING_PREPARED',
  MEDIA_DURATION_PROBE_FAILED = 'MEDIA_DURATION_PROBE_FAILED',
  FRAME_MEDIA_REQUIRED = 'FRAME_MEDIA_REQUIRED',
  FRAME_VIDEO_ONLY = 'FRAME_VIDEO_ONLY',

  // What a post or a story carries is no longer there.
  AUDIO_NOT_FOUND = 'AUDIO_NOT_FOUND',
  PLACE_NOT_FOUND = 'PLACE_NOT_FOUND',
  MENTIONED_PROFILE_NOT_FOUND = 'MENTIONED_PROFILE_NOT_FOUND',
  SHARED_POST_NOT_FOUND = 'SHARED_POST_NOT_FOUND',
  POST_SHARING_TURNED_OFF = 'POST_SHARING_TURNED_OFF',

  // What a story may carry.
  TOO_MANY_STICKERS = 'TOO_MANY_STICKERS',
  ONE_LOCATION_STICKER_PER_STORY = 'ONE_LOCATION_STICKER_PER_STORY',
  ONE_MUSIC_STICKER_PER_STORY = 'ONE_MUSIC_STICKER_PER_STORY',
  ONE_POST_STICKER_PER_STORY = 'ONE_POST_STICKER_PER_STORY',
  ONE_LINK_STICKER_PER_STORY = 'ONE_LINK_STICKER_PER_STORY',

  // A link of a story that is refused.
  LINK_INVALID = 'LINK_INVALID',
  LINK_HTTPS_ONLY = 'LINK_HTTPS_ONLY',
  LINK_IP_NOT_ALLOWED = 'LINK_IP_NOT_ALLOWED',
  LINK_HOST_NOT_ALLOWED = 'LINK_HOST_NOT_ALLOWED',
  LINK_DOMAIN_BLOCKED = 'LINK_DOMAIN_BLOCKED',
  LINKS_PER_DAY_REACHED = 'LINKS_PER_DAY_REACHED',

  // A story longer than a day, on a Profile whose plan does not include it.
  STORY_LENGTH_NEEDS_PLAN = 'STORY_LENGTH_NEEDS_PLAN',

  // An answer to a story that no longer takes it.
  STORY_EXPIRED = 'STORY_EXPIRED',
  COUNTDOWN_ENDED = 'COUNTDOWN_ENDED',
  CANNOT_ANSWER_OWN_STICKER = 'CANNOT_ANSWER_OWN_STICKER',

  // The author takes no comments on the post.
  COMMENTS_TURNED_OFF = 'COMMENTS_TURNED_OFF',

  // A copy of the data of the account; details carry how many may be asked
  // for in 24 hours.
  DATA_EXPORT_IN_PROGRESS = 'DATA_EXPORT_IN_PROGRESS',
  DATA_EXPORT_LIMIT_REACHED = 'DATA_EXPORT_LIMIT_REACHED',

  // What a promotion no longer allows.
  PROMOTION_NOT_FOUND = 'PROMOTION_NOT_FOUND',
  PROMOTION_ENDED = 'PROMOTION_ENDED',
  PROMOTION_NOT_ACTIVE = 'PROMOTION_NOT_ACTIVE',
  PROMOTION_NOT_PAUSED = 'PROMOTION_NOT_PAUSED',
  PROMOTION_NO_BUDGET = 'PROMOTION_NO_BUDGET',
  PROMOTION_CHANGED = 'PROMOTION_CHANGED',
  PROMOTION_CLOSED = 'PROMOTION_CLOSED',
  PROMOTION_END_DATE_PAST = 'PROMOTION_END_DATE_PAST',
  PROMOTION_REFUND_FAILED = 'PROMOTION_REFUND_FAILED',

  // A story with too little time left to be promoted, or less than the days
  // chosen.
  PROMOTION_STORY_ENDING_SOON = 'PROMOTION_STORY_ENDING_SOON',
  PROMOTION_LONGER_THAN_STORY = 'PROMOTION_LONGER_THAN_STORY',

  // Staff panel. The domains no link may point to: what was typed is not the
  // name of a domain, it is blocked already, or it is no longer on the list.
  DOMAIN_INVALID = 'DOMAIN_INVALID',
  DOMAIN_ALREADY_BLOCKED = 'DOMAIN_ALREADY_BLOCKED',
  BLOCKED_DOMAIN_NOT_FOUND = 'BLOCKED_DOMAIN_NOT_FOUND',
  // A member of staff: there is none with this id, or there is one already
  // with the email.
  OPERATOR_NOT_FOUND = 'OPERATOR_NOT_FOUND',
  OPERATOR_ALREADY_EXISTS = 'OPERATOR_ALREADY_EXISTS',
  // Nobody disables their own access nor changes when it ends.
  OPERATOR_IS_YOURSELF = 'OPERATOR_IS_YOURSELF',
  // Why no link or code to set up the access is given: there is an
  // authenticator already, the access is disabled, or whoever had access
  // before is only given a code in person.
  OPERATOR_HAS_AUTHENTICATOR = 'OPERATOR_HAS_AUTHENTICATOR',
  OPERATOR_NOT_ACTIVE = 'OPERATOR_NOT_ACTIVE',
  OPERATOR_HAD_ACCESS = 'OPERATOR_HAD_ACCESS',
  // Everybody has a role, and an external reviewer that one alone.
  OPERATOR_ROLE_REQUIRED = 'OPERATOR_ROLE_REQUIRED',
  REVIEWER_ROLE_ALONE = 'REVIEWER_ROLE_ALONE',
  // The end of an access has passed already; that of an external reviewer is
  // too far, and details carry the most days, or was left out.
  OPERATOR_ACCESS_END_PAST = 'OPERATOR_ACCESS_END_PAST',
  REVIEWER_ACCESS_TOO_LONG = 'REVIEWER_ACCESS_TOO_LONG',
  REVIEWER_NEEDS_ACCESS_END = 'REVIEWER_NEEDS_ACCESS_END',
  // The role of an account opens no staff site.
  STAFF_ACCESS_FROM_OPERATORS = 'STAFF_ACCESS_FROM_OPERATORS',
  // A feature that is turned on for some: its key cannot be written like
  // that, or there is none with it.
  FEATURE_FLAG_KEY_INVALID = 'FEATURE_FLAG_KEY_INVALID',
  FEATURE_FLAG_NOT_FOUND = 'FEATURE_FLAG_NOT_FOUND',
  // The people of this test are taken by chance, never put in by hand.
  EXPERIMENT_PEOPLE_BY_CHANCE = 'EXPERIMENT_PEOPLE_BY_CHANCE',
  // An event of the payment provider that is not processed again: it is not
  // kept, it was processed, or nothing here processes it.
  WEBHOOK_EVENT_NOT_FOUND = 'WEBHOOK_EVENT_NOT_FOUND',
  WEBHOOK_EVENT_ALREADY_PROCESSED = 'WEBHOOK_EVENT_ALREADY_PROCESSED',
  WEBHOOK_REPLAY_NOT_SUPPORTED = 'WEBHOOK_REPLAY_NOT_SUPPORTED',
  // Suspending a Profile that is banned, or ending a suspension that is over.
  PROFILE_ALREADY_BANNED = 'PROFILE_ALREADY_BANNED',
  PROFILE_NOT_SUSPENDED = 'PROFILE_NOT_SUSPENDED',
  // A case of the spam detector: there is none with this id, or somebody
  // decided it already.
  RISK_CASE_NOT_FOUND = 'RISK_CASE_NOT_FOUND',
  RISK_CASE_ALREADY_RESOLVED = 'RISK_CASE_ALREADY_RESOLVED',
  // A rule of the moderation firewall: it was deleted, or its phrase has one.
  FIREWALL_RULE_NOT_FOUND = 'FIREWALL_RULE_NOT_FOUND',
  FIREWALL_RULE_EXISTS = 'FIREWALL_RULE_EXISTS',
  HASHTAG_NOT_FOUND = 'HASHTAG_NOT_FOUND',
  // Only whoever claimed a report lets it go; details carry who.
  REPORT_CLAIMED_BY_OTHER = 'REPORT_CLAIMED_BY_OTHER',
  // The member of staff a report is given to has no access now.
  REPORT_ASSIGNEE_NOT_ACTIVE = 'REPORT_ASSIGNEE_NOT_ACTIVE',
  // The reported message is gone, so its sender is not penalised from here.
  REPORTED_MESSAGE_GONE = 'REPORTED_MESSAGE_GONE',
  EMAIL_ALREADY_ON_WAITLIST = 'EMAIL_ALREADY_ON_WAITLIST',
  // The server sends no emails, so nobody can be told by one.
  EMAIL_SENDING_OFF = 'EMAIL_SENDING_OFF',
  // A newsletter: there is none with this id, or it is not being sent any more.
  NEWSLETTER_NOT_FOUND = 'NEWSLETTER_NOT_FOUND',
  NEWSLETTER_NOT_SENDING = 'NEWSLETTER_NOT_SENDING',
  // Somebody took the entry off the Waitlist first.
  WAITLIST_ENTRY_NOT_FOUND = 'WAITLIST_ENTRY_NOT_FOUND',
  // Where a song starts in a post: before it, after it ends, or in a song
  // whose length is not known.
  AUDIO_START_INVALID = 'AUDIO_START_INVALID',
  AUDIO_START_OUT_OF_RANGE = 'AUDIO_START_OUT_OF_RANGE',
  AUDIO_DURATION_UNKNOWN = 'AUDIO_DURATION_UNKNOWN',
  // A notice of illegal content: there is none with this id, or the address
  // it gives is not of content on CircleSfera.
  ILLEGAL_NOTICE_NOT_FOUND = 'ILLEGAL_NOTICE_NOT_FOUND',
  ILLEGAL_NOTICE_ADDRESS_INVALID = 'ILLEGAL_NOTICE_ADDRESS_INVALID',
  // A request to support: there is none with this id for who asks, or what
  // was written in it is blank.
  TICKET_NOT_FOUND = 'TICKET_NOT_FOUND',
  TICKET_MESSAGE_EMPTY = 'TICKET_MESSAGE_EMPTY',
  // Only a solved request is rated, only an open one goes to moderation, and
  // a closed one is not answered.
  TICKET_NOT_SOLVED = 'TICKET_NOT_SOLVED',
  TICKET_NOT_OPEN = 'TICKET_NOT_OPEN',
  TICKET_CLOSED = 'TICKET_CLOSED',
  // Moderation has it until its report is decided.
  TICKET_WITH_MODERATION = 'TICKET_WITH_MODERATION',
  // Moderation takes a request only from an account: this one was sent
  // without one, or the account is gone.
  TICKET_WITHOUT_ACCOUNT = 'TICKET_WITHOUT_ACCOUNT',
  TICKET_ACCOUNT_GONE = 'TICKET_ACCOUNT_GONE',
  // Only who leads the team gives a request to somebody else, and only to
  // somebody who can answer it.
  TICKET_ASSIGNED_BY_LEAD = 'TICKET_ASSIGNED_BY_LEAD',
  // Somebody else took it first.
  TICKET_ALREADY_TAKEN = 'TICKET_ALREADY_TAKEN',
  TICKET_AGENT_NOT_AVAILABLE = 'TICKET_AGENT_NOT_AVAILABLE',
  // Too many requests without an account, from one address or from everybody.
  TICKETS_LIMIT_REACHED = 'TICKETS_LIMIT_REACHED',
  // A reply the team keeps to use again.
  SAVED_REPLY_NOT_FOUND = 'SAVED_REPLY_NOT_FOUND',
  SAVED_REPLY_INCOMPLETE = 'SAVED_REPLY_INCOMPLETE',
  SAVED_REPLY_SHARED_BY_LEAD = 'SAVED_REPLY_SHARED_BY_LEAD',
  // An article of the help centre. The languages with no title or text go in
  // the details of the one that cannot be published.
  ARTICLE_NOT_FOUND = 'ARTICLE_NOT_FOUND',
  ARTICLE_ADDRESS_TAKEN = 'ARTICLE_ADDRESS_TAKEN',
  ARTICLE_TITLE_REQUIRED = 'ARTICLE_TITLE_REQUIRED',
  ARTICLE_LANGUAGE_INVALID = 'ARTICLE_LANGUAGE_INVALID',
  ARTICLE_LANGUAGE_MISSING = 'ARTICLE_LANGUAGE_MISSING',
  ARTICLE_IS_PUBLISHED = 'ARTICLE_IS_PUBLISHED',
}
