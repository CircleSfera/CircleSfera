// A button is as wide as its label (src/components/ui/buttonWidth.ts). Fails
// on a button stretched to fill its row with `flex-1`, or made full width on a
// phone only with `max-sm:w-full`: a pair of actions uses BUTTON_PAIR, a lone
// one BUTTON_FIT. Two kinds of button are not actions and keep the width of
// their container: a row of a list (its words to the left, or spread with
// `justify-between`), and one choice of a segmented control or a tab bar,
// which says whether it is chosen (`role="tab"`, `aria-pressed`,
// `aria-checked`, `aria-selected`).
// A shared button, and a box to write in or to choose from, has one height that
// its screen does not change: a Button takes no height, padding, text size or weight
// (a round one with only an icon apart), and a box is 48 px (`h-12`).
// An action is drawn by the shared Button, or by `buttonLook` when it is a link:
// one that draws its own background, border and padding is refused, but for the
// few in DRAWN_BY_HAND, which are not actions.
// Runs with `npm run lint`; kept out of the test suite so it does not count
// towards coverage.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../src',
);

// Full width on purpose, as the platform does it.
const ALLOWED = new Map([
  [
    'components/story/StoryShareRow.tsx',
    'on a phone, Your story and Close friends fill the bar under a new story',
  ],
]);

// Controls that are not actions and draw themselves: how many there are in each
// file, and what they are.
const DRAWN_BY_HAND = new Map([
  ['components/admin/AdminShell.tsx', [1, 'the account menu']],
  ['components/audio/VoicePlayer.tsx', [1, 'the speed of a voice message']],
  [
    'components/audio/VoiceRecorder.tsx',
    [1, 'the microphone of the message box'],
  ],
  ['components/chat/AudioPlayer.tsx', [1, 'the speed of a voice message']],
  [
    'components/chat/ChatPreferences.tsx',
    [1, 'how long to mute, one of several'],
  ],
  [
    'components/chat/NewChatModal.tsx',
    [1, 'a chosen person, taken off with a tap'],
  ],
  [
    'components/frames/FrameOverlayInfo.tsx',
    [1, 'the template of a frame, over its picture'],
  ],
  ['components/interactive/QnaWidget.tsx', [1, 'send, inside a sticker']],
  [
    'components/marketing/LegalSubscreen.tsx',
    [1, 'navigation between legal pages'],
  ],
  ['components/story/panels/StoryPollPanel.tsx', [1, 'suggested words']],
  ['components/story/panels/StoryQnaPanel.tsx', [1, 'suggested words']],
  [
    'components/story/panels/StoryStickersPanel.tsx',
    [1, 'the stickers to choose from'],
  ],
  ['components/studio/editor/EditorToolbar.tsx', [1, 'a tool of the rail']],
  ['components/navigation/Sidebar.tsx', [1, 'navigation, to the plans']],
  ['pages/FeaturesPage.tsx', [1, 'links to the sections of the page']],
]);
const OWN_SURFACE = /(^|[\s`'"])(bg-|border(?=[\s`'"-]|$))/;
const OWN_PADDING = /(^|[\s`'"])px-\d/;
const NOT_AN_ACTION = /\b(absolute|items-start)\b/;
const CHOICE_ROLE = /\brole=("|\{')(tab|radio|option|switch)/;

// `flex-1` at any breakpoint (`sm:flex-1`, `md:flex-1` too).
const STRETCHED =
  /(^|[\s`'"])((?:[a-z0-9-]+:)*flex-1|max-sm:w-full)(?=[\s`'"]|$)/;
// A size of its own on a shared button.
const SIZED =
  /(^|[\s`'"])((?:[a-z0-9-]+:)*(?:(?:min-h|h|py|px|p)-[\w.[\]]+|text-(?:xs|sm|base|lg)|font-(?:black|bold|semibold|medium)|uppercase))(?=[\s`'"]|$)/;
const ICON_ONLY = /size=("icon"|\{)/;
// A box of one line with any height but 48 px.
const BOX_HEIGHT =
  /(^|[\s`'"])((?:[a-z0-9-]+:)*(?:min-h|h)-(?!12(?=[\s`'"]|$))(?:9|1\d|\[[^\]]+\]))(?=[\s`'"]|$)/;
const NOT_A_BOX = /type="(checkbox|radio|range|color|file|hidden)"/;
const LIST_ROW = /\b(text-left|text-start|justify-between)\b/;
const CHOICE = /\b(role="tab"|aria-pressed=|aria-checked=|aria-selected=)/;

function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const child = path.join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(child);
    return /\.tsx$/.test(e.name) && !/\.test\.tsx$/.test(e.name) ? [child] : [];
  });
}

// The opening tag from `<button` or `<Button` to its `>`, skipping the `>` of
// an arrow function or a comparison inside braces and strings.
function openingTag(text, from) {
  let depth = 0;
  let quote = null;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote && text[i - 1] !== '\\') quote = null;
    } else if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '>' && depth === 0) return text.slice(from, i);
  }
  return text.slice(from);
}

const files = sourceFiles(src);
const stretched = [];
const resized = [];
const drawn = [];
for (const file of files) {
  const rel = path.relative(src, file).split(path.sep).join('/');
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(/<(Button|Input|Select|input|select)\b/g)) {
    if (rel.startsWith('components/ui/')) break;
    // What stands inside a box (the button that shows a password) is not it.
    const tag = openingTag(text, m.index).replace(
      /rightElement=\{[\s\S]*\}/,
      '',
    );
    const classes = tag.match(/className=(\{[\s\S]*\}|"[^"]*")/)?.[1] ?? '';
    const wrong =
      m[1] === 'Button'
        ? !ICON_ONLY.test(tag) && SIZED.test(classes)
        : !NOT_A_BOX.test(tag) && BOX_HEIGHT.test(classes);
    if (wrong) {
      resized.push(`${rel}:${text.slice(0, m.index).split('\n').length}`);
    }
  }
  if (!rel.startsWith('components/ui/')) {
    const own = [];
    for (const m of text.matchAll(/<(button|Link|a|motion\.button)\b/g)) {
      const tag = openingTag(text, m.index);
      const classes = tag.match(/className=(\{[\s\S]*\}|"[^"]*")/)?.[1] ?? '';
      if (
        (OWN_SURFACE.test(classes) || /\bbackground:/.test(tag)) &&
        OWN_PADDING.test(classes) &&
        !NOT_AN_ACTION.test(classes) &&
        !LIST_ROW.test(classes) &&
        !CHOICE.test(tag) &&
        !CHOICE_ROLE.test(tag)
      ) {
        own.push(`${rel}:${text.slice(0, m.index).split('\n').length}`);
      }
    }
    if (own.length !== (DRAWN_BY_HAND.get(rel)?.[0] ?? 0)) drawn.push(...own);
  }
  if (ALLOWED.has(rel)) continue;
  for (const m of text.matchAll(/<(button|Button)\b/g)) {
    const tag = openingTag(text, m.index);
    const classes = tag.match(/className=(\{[\s\S]*\}|"[^"]*")/)?.[1] ?? '';
    if (
      STRETCHED.test(classes) &&
      !LIST_ROW.test(classes) &&
      !CHOICE.test(tag)
    ) {
      const line = text.slice(0, m.index).split('\n').length;
      stretched.push(`${rel}:${line}`);
    }
  }
}

if (stretched.length) {
  console.error(
    `Buttons stretched across their row (use BUTTON_PAIR or BUTTON_FIT):\n  ${stretched.join('\n  ')}`,
  );
  process.exit(1);
}
if (resized.length) {
  console.error(
    `Buttons or boxes with a size of their own (leave it to src/components/ui):\n  ${resized.join('\n  ')}`,
  );
  process.exit(1);
}
if (drawn.length) {
  console.error(
    `Buttons drawn by hand (use Button, or buttonLook for a link):\n  ${drawn.join('\n  ')}`,
  );
  process.exit(1);
}
console.log(
  `button width: ${files.length} files checked, no button stretched across its row, no button or box resized, no action drawn by hand.`,
);
