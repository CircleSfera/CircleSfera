// What the API says of the notice of the legal texts a person has seen.
// The column (User.legalNoticeSeenVersion) records LEGAL_NOTICE_SEEN: the
// version, followed by '#' and a revision when a version's texts changed
// after its notice was first shown ('2026-12-27#2').
//
// - legalNoticeSeenVersion: the version alone, as app bundles published
//   before revisions existed compare it (the native apps carry their own,
//   and an installed web app may keep an old one). Given the revision, they
//   would show the notice at every launch.
// - legalNoticeSeen: the whole recorded value, which the app compares now.
//
// A person never told has null in both.
export function legalNoticeSeenFields(recorded: string | null | undefined): {
  legalNoticeSeenVersion: string | null;
  legalNoticeSeen: string | null;
} {
  const seen = recorded ?? null;
  return {
    legalNoticeSeenVersion: seen === null ? null : seen.split('#')[0],
    legalNoticeSeen: seen,
  };
}
