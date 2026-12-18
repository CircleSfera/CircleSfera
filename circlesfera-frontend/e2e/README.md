# Frontend Playwright (`circlesfera-frontend/e2e`)

SPA journeys against the Vite app. The UI, i18n catalogs, and fixtures are real. Nest is not —
`helpers/session.ts` stubs `**/api/v1/**` (plus CSRF). This is the same isolation as the composer
slice, not the repo-root `e2e/` suite (that one hits Postgres).

| Spec | Journey |
| --- | --- |
| `smoke.spec.ts` | Guest `/` loads (`#root`, title). |
| `login.spec.ts` | Guest submits `/accounts/login` → Home nav. |
| `composer-smoke.spec.ts` / `composer-visual.spec.ts` | Post/Frame composer. [COMPOSER_QA.md](./COMPOSER_QA.md) |
| `editor-control-sizes.spec.ts` | Every screen of the content editor at 390×844: no button under 44 px, no text field under 48 px. Runs in CI on every pull request. |
| `feed.spec.ts` | Post composer → caption visible on Home. |
| `profile.spec.ts` | Own profile → Settings → bio save → bio on profile. |
| `search.spec.ts` | Explore grid pin + people search (`es` placeholder). |
| `messages.spec.ts` | Inbox thread → send text. |
| `profile-switch.spec.ts` | Create a second Profile in Settings → Profiles (it shares the sign-in), the app starts again as it (the navigation, its own profile page and the switcher name it), back to the first Profile from the switcher of the own profile page and to the second from the list in Settings, at 390×844 and 1280×800. A small server in the page keeps the account's Profiles and refuses a switch to any other id (`PROFILE_SWITCH_SHOTS=dir` saves captures). |
| `restrict.spec.ts` | Restrict from a profile's menu, restrict from a comment, approve a comment waiting for approval, unrestrict in Settings, at 390×844 and 1280×800 (`RESTRICT_SHOTS=dir` saves captures). |
| `change-password.spec.ts` | Change the password in Settings → Security: fields 48–52 px and buttons 44–48 px, a wrong current password said next to its field without ending the session, and a change that says the other sessions were signed out and reads the sessions again, at 390×844 and 1280×800 (`CHANGE_PASSWORD_SHOTS=dir` saves captures). |
| `media-session.spec.ts` | A post's stored photo refused while the session is being renewed (a tab that comes back after its access cookie ran out) is asked for once more and shows; a photo refused for itself is asked for twice at most, at 390×844 and 1280×800. |
| `mention-tag-message-controls.spec.ts` | Choose who can mention, tag or message you in Settings → Privacy, approve a waiting tag and remove yourself from a post in Settings → Tags, and the notice when an account takes no message requests, at 390×844 and 1280×800 (`MENTION_TAG_SHOTS=dir` saves captures). |

Locale is `es` (`i18nextLng`). Viewport for feed/composer is **390×844**; other specs use the
Playwright project default (Desktop Chrome).

```bash
npm run test:e2e              # all specs in this folder
npm run test:e2e:composer     # composer smoke + visual only
npm run test:e2e:sizes        # control sizes of the content editor
```
