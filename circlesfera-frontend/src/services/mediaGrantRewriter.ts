import { App } from '@capacitor/app';
import { useAuthStore } from '../stores/authStore';
import {
  askGrant,
  freshGrant,
  grantedAddress,
  isNativeApp,
  type MediaGrant,
  RENEW_BEFORE_MS,
  requestGrant,
  storedFilePath,
} from './mediaGrants';
import { retryMediaAfterRenewal } from './mediaSession';

// Every image, video, sound and poster of the native apps that names a
// stored file is given its granted address (mediaGrants), from one place:
// most components pass the server's /uploads/... address straight through.
//
// The address is replaced where it is written, before the element has it:
// setAttribute, removeAttribute and the src, srcset and poster properties of
// images, videos, sounds and sources, and the Audio constructor. React
// writes an element's attributes before it is in the page, and an image or a
// video starts loading as soon as it has an address, in the page or not; a
// MutationObserver would only see the address after that. A MutationObserver
// is still kept for what no setter sees (markup parsed into the page, a
// clone, an attribute set by another route).
//
// With a grant on hand the granted address is written at once. Otherwise the
// address is held in a data-grant-<attribute> attribute, and the element has
// none until the grant comes: an element with no address loads nothing and
// reports no error (an empty one would report one, and a component would
// show its fallback), and the held address says why the element is empty.
// When the server gives no grant, the address it was given is written as it
// is: the element shows the error it would have shown before. When the grant
// could not be asked for, the element waits and is asked for again later.

type MediaAttribute = 'src' | 'srcset' | 'poster';

const ATTRIBUTES: Record<string, readonly MediaAttribute[]> = {
  IMG: ['src', 'srcset'],
  VIDEO: ['src', 'poster'],
  AUDIO: ['src'],
  SOURCE: ['src', 'srcset'],
};
const OBSERVED: MediaAttribute[] = ['src', 'srcset', 'poster'];
const SELECTOR = 'img, video, audio, source';

/** How often the videos and sounds on grants are checked for renewal. */
export const RENEWAL_CHECK_MS = 30_000;

/** What was written for an attribute, for the address it was given. */
interface Written {
  /** The address the element was given. */
  given: string;
  /** What is in the attribute now: null while its grant is awaited. */
  written: string | null;
  /** The stored files it names. */
  paths: string[];
  /** Whether `written` is granted (rather than the given address, refused). */
  granted: boolean;
  /** When the first grant in `written` expires: the element's own, which
   * the grants held for its files may have outlived. */
  until: number;
}

const records = new WeakMap<
  Element,
  Partial<Record<MediaAttribute, Written>>
>();

// The DOM's own methods, which write without passing through here.
const setAttributeOf = Element.prototype.setAttribute;
const removeAttributeOf = Element.prototype.removeAttribute;

const heldAttribute = (attribute: MediaAttribute) => `data-grant-${attribute}`;

function attributeOf(
  element: Element,
  name: string,
): MediaAttribute | undefined {
  const attribute = name.toLowerCase() as MediaAttribute;
  return ATTRIBUTES[element.tagName]?.includes(attribute)
    ? attribute
    : undefined;
}

interface Candidate {
  url: string;
  descriptor: string;
}

// The image candidates of a srcset: an address, then what describes it up to
// the next comma. An address may hold commas itself; one at its end ends it.
function candidatesOf(srcset: string): Candidate[] {
  const candidates: Candidate[] = [];
  let at = 0;
  while (at < srcset.length) {
    while (at < srcset.length && /[\s,]/.test(srcset[at])) at += 1;
    if (at >= srcset.length) break;
    const start = at;
    while (at < srcset.length && !/\s/.test(srcset[at])) at += 1;
    let url = srcset.slice(start, at);
    let descriptor = '';
    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '');
    } else {
      const from = at;
      let depth = 0;
      while (at < srcset.length && (depth > 0 || srcset[at] !== ',')) {
        if (srcset[at] === '(') depth += 1;
        if (srcset[at] === ')') depth = Math.max(0, depth - 1);
        at += 1;
      }
      descriptor = srcset.slice(from, at).trim();
    }
    candidates.push({ url, descriptor });
  }
  return candidates;
}

function pathsIn(attribute: MediaAttribute, value: string): string[] {
  const urls =
    attribute === 'srcset'
      ? candidatesOf(value).map(({ url }) => url)
      : [value];
  const paths = urls
    .map((url) => storedFilePath(url))
    .filter((path): path is string => path !== null);
  return [...new Set(paths)];
}

// The value with every stored file at its granted address; a candidate of a
// srcset with no grant is left out. Null when nothing could be granted.
function grantedValue(
  attribute: MediaAttribute,
  value: string,
  grantFor: (path: string) => MediaGrant | null,
): string | null {
  if (attribute !== 'srcset') {
    const path = storedFilePath(value);
    const grant = path ? grantFor(path) : null;
    return grant ? grantedAddress(value, grant) : null;
  }
  let granted = false;
  const candidates = candidatesOf(value).flatMap(({ url, descriptor }) => {
    const path = storedFilePath(url);
    if (!path) return [{ url, descriptor }];
    const grant = grantFor(path);
    if (!grant) return [];
    granted = true;
    return [{ url: grantedAddress(url, grant), descriptor }];
  });
  if (!granted) return null;
  return candidates
    .map(({ url, descriptor }) => (descriptor ? `${url} ${descriptor}` : url))
    .join(', ');
}

function recordOf(
  element: Element,
  attribute: MediaAttribute,
): Written | undefined {
  return records.get(element)?.[attribute];
}

function remember(
  element: Element,
  attribute: MediaAttribute,
  written: Written | undefined,
): void {
  const byAttribute = records.get(element) ?? {};
  if (written) byAttribute[attribute] = written;
  else delete byAttribute[attribute];
  records.set(element, byAttribute);
}

// The media element an element's address plays in: itself, or the video or
// sound of a source.
function mediaOf(element: Element): HTMLMediaElement | null {
  if (element instanceof HTMLMediaElement) return element;
  if (
    element instanceof HTMLSourceElement &&
    element.parentElement instanceof HTMLMediaElement
  ) {
    return element.parentElement;
  }
  return null;
}

// The moment a video or a sound goes back to once its new address has
// loaded; dropped when it is given another file meanwhile.
const pendingSeeks = new WeakMap<
  HTMLMediaElement,
  { time: number; cancel: () => void }
>();

/** Drops the moment `media` was to go back to: it plays another file now. */
export function cancelPendingSeek(media: HTMLMediaElement): void {
  pendingSeeks.get(media)?.cancel();
}

// Where a video or a sound is: the moment it goes back to once loaded.
function placeOf(media: HTMLMediaElement): number {
  return pendingSeeks.get(media)?.time ?? media.currentTime;
}

/**
 * Whether a video or a sound played, for a second at least, since it was
 * last loaded, wherever in it: a failure after that is another one, not the
 * same part failing again.
 */
export function playedSinceLoad(media: HTMLMediaElement): boolean {
  const { played } = media;
  let seconds = 0;
  for (let at = 0; at < (played?.length ?? 0); at += 1) {
    seconds += played.end(at) - played.start(at);
  }
  return seconds > 1;
}

/**
 * Changes what a video or a sound plays and goes on from where it was: at
 * the same moment, playing if it was playing or asked to play. A change
 * made before the last one loaded goes back to the moment that one was to.
 * `change` says whether it changed anything: when it did not, nothing loads
 * again, and no moment is kept that a later change would go back to.
 */
export function keepingPlace(
  media: HTMLMediaElement,
  change: () => boolean,
): void {
  const earlier = pendingSeeks.get(media);
  const time = placeOf(media);
  const playing = !media.paused;
  const speed = media.playbackRate;
  if (!change()) return;
  // Loading puts the speed back to the normal one.
  media.playbackRate = speed;
  earlier?.cancel();
  if (time > 0) {
    const seek = () => {
      pendingSeeks.delete(media);
      media.currentTime = time;
    };
    media.addEventListener('loadedmetadata', seek, { once: true });
    pendingSeeks.set(media, {
      time,
      cancel: () => {
        pendingSeeks.delete(media);
        media.removeEventListener('loadedmetadata', seek);
      },
    });
  }
  if (playing) void media.play()?.catch(() => {});
}

// The grants given until the watcher stops: an answer that comes after it
// stopped changes nothing.
let installation: object | null = null;

// When the first of the grants an address is written with expires.
function untilOf(
  paths: string[],
  grantFor: (path: string) => MediaGrant | null,
): number {
  let until = Number.POSITIVE_INFINITY;
  for (const path of paths) {
    const grant = grantFor(path);
    if (grant) until = Math.min(until, grant.expiresAt);
  }
  return until;
}

// What is kept to be given new grants before the old ones expire: the videos
// and sounds playing granted addresses, and the pictures on grants that have
// not loaded yet (one further down the page loads only when scrolled to).
// Elements waiting for a grant that could not be asked for are asked for
// again. All are looked at regularly and as soon as the app is back in the
// foreground: its timers do not run in the background, for longer than a
// grant lasts.
const playingOnGrants = new Set<WeakRef<HTMLMediaElement>>();
const picturesOnGrants = new Set<WeakRef<HTMLImageElement>>();
const keptPictures = new WeakSet<HTMLImageElement>();
interface Waiting {
  element: WeakRef<Element>;
  attribute: MediaAttribute;
  record: Written;
}
const waiting = new Set<Waiting>();
// What else waits for a grant that could not be asked for (a stream's).
const askingAgain = new Set<() => void>();
let renewalTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Runs `again` once, at the next regular check or as soon as the app is
 * back in the foreground or online, as for the elements that wait: for a
 * grant that could not be asked for. Only while stored files are watched
 * (always, in the native apps). Returns the function that cancels it.
 */
export function askAgainLater(again: () => void): () => void {
  if (installation === null) return () => {};
  askingAgain.add(again);
  keepChecking();
  return () => {
    askingAgain.delete(again);
  };
}

function runAskingAgain(): void {
  const due = [...askingAgain];
  askingAgain.clear();
  for (const again of due) again();
}

function keepChecking(): void {
  if (installation === null) return;
  renewalTimer ??= setInterval(checkGrants, RENEWAL_CHECK_MS);
}

function track(element: Element, attribute: MediaAttribute): void {
  if (attribute === 'poster' || installation === null) return;
  if (element instanceof HTMLImageElement) {
    if (keptPictures.has(element)) return;
    keptPictures.add(element);
    picturesOnGrants.add(new WeakRef(element));
    keepChecking();
    return;
  }
  const media = mediaOf(element);
  if (!media) return;
  media.addEventListener('play', onPlay);
  media.addEventListener('error', onErrorOutOfPage);
  for (const ref of playingOnGrants) {
    if (ref.deref() === media) return;
  }
  playingOnGrants.add(new WeakRef(media));
  keepChecking();
}

// An element whose grant could not be asked for waits. One in the page is
// asked for again at the next regular check; one out of it (a picture
// loading before it is shown) when the app comes back to the foreground or
// online, or once the server answers another request.
function wait(element: Element, attribute: MediaAttribute, record: Written) {
  if (installation === null) return;
  waiting.add({ element: new WeakRef(element), attribute, record });
  keepChecking();
}

// Writes the value an attribute was given, granted when it can be.
function assign(
  element: Element,
  attribute: MediaAttribute,
  given: string,
): void {
  removeAttributeOf.call(element, heldAttribute(attribute));
  // Another file: the moment the last one was to go back to is not its own.
  const media = attribute === 'poster' ? null : mediaOf(element);
  if (media) cancelPendingSeek(media);
  const paths = pathsIn(attribute, given);
  if (paths.length === 0) {
    remember(element, attribute, undefined);
    setAttributeOf.call(element, attribute, given);
    return;
  }
  // Signed out there is no grant to ask for: written as given, and marked
  // as written here, so the observer does not take it up again.
  if (!useAuthStore.getState().isAuthenticated) {
    remember(element, attribute, {
      given,
      written: given,
      paths,
      granted: false,
      until: Number.POSITIVE_INFINITY,
    });
    setAttributeOf.call(element, attribute, given);
    return;
  }

  const now = Date.now();
  const held = (path: string) => freshGrant(path, now);
  const atOnce = grantedValue(attribute, given, held);
  if (atOnce !== null && paths.every(held)) {
    remember(element, attribute, {
      given,
      written: atOnce,
      paths,
      granted: true,
      until: untilOf(paths, held),
    });
    setAttributeOf.call(element, attribute, atOnce);
    track(element, attribute);
    return;
  }

  const record: Written = {
    given,
    written: null,
    paths,
    granted: false,
    until: Number.POSITIVE_INFINITY,
  };
  remember(element, attribute, record);
  removeAttributeOf.call(element, attribute);
  setAttributeOf.call(element, heldAttribute(attribute), given);
  const asOf = installation;
  void Promise.all(paths.map((path) => askGrant(path))).then((outcomes) => {
    // The watcher stopped, or the element was written again or taken away
    // meanwhile: that stands.
    if (asOf !== installation || recordOf(element, attribute) !== record) {
      return;
    }
    // The session the grants were asked for ended: asked for as the one
    // signed in now, if any.
    if (outcomes.some(({ ended }) => ended)) {
      assign(element, attribute, given);
      return;
    }
    // A grant that could not be asked for (no connection, a busy server) is
    // asked for again later; the element waits with nothing to load.
    if (outcomes.some(({ grant, refused }) => grant === null && !refused)) {
      wait(element, attribute, record);
      return;
    }
    // The server answers again: what waited is asked for now.
    if (waiting.size > 0) askAgainForWaiting(false);
    const byPath = new Map(paths.map((path, at) => [path, outcomes[at].grant]));
    const grantFor = (path: string) => byPath.get(path) ?? null;
    const granted = grantedValue(attribute, given, grantFor);
    removeAttributeOf.call(element, heldAttribute(attribute));
    record.written = granted ?? given;
    record.granted = granted !== null;
    record.until = untilOf(paths, grantFor);
    // A video or a sound with nothing to play: asked to play meanwhile, it
    // plays what it now has. A source written after its video looked for
    // one is only read when the video loads again. A source may have been
    // put in its video since it was written.
    const player = attribute === 'poster' ? null : mediaOf(element);
    const empty =
      player !== null &&
      (player.networkState === HTMLMediaElement.NETWORK_EMPTY ||
        player.networkState === HTMLMediaElement.NETWORK_NO_SOURCE);
    const asked = player !== null && empty && !player.paused;
    setAttributeOf.call(element, attribute, record.written);
    if (player && empty && element !== player) player.load();
    if (player && asked) void player.play()?.catch(() => {});
    if (record.granted) track(element, attribute);
  });
}

/**
 * The address an element's attribute was given, when what it holds now is
 * that address granted, awaiting its grant, or written back as given; null
 * when the attribute is not this file's to rewrite. An element on a grant
 * reads its granted address back, or none while it waits.
 */
export function givenAddress(
  element: Element,
  attribute: MediaAttribute,
): string | null {
  const record = recordOf(element, attribute);
  if (!record || element.getAttribute(attribute) !== record.written) {
    return null;
  }
  return record.given;
}

function forget(element: Element, attribute: MediaAttribute): void {
  const media = attribute === 'poster' ? null : mediaOf(element);
  if (media) cancelPendingSeek(media);
  remember(element, attribute, undefined);
  removeAttributeOf.call(element, heldAttribute(attribute));
}

// The granted attributes of an element, and the files they name.
function grantedOf(
  element: Element,
  attributes: readonly MediaAttribute[],
): { attributes: MediaAttribute[]; paths: string[] } {
  const granted = attributes.filter(
    (attribute) => recordOf(element, attribute)?.granted,
  );
  const paths = granted.flatMap(
    (attribute) => recordOf(element, attribute)?.paths ?? [],
  );
  return { attributes: granted, paths: [...new Set(paths)] };
}

// Grants for `paths`: `renew` asks the server even for grants that look
// good (a file refused with one).
async function grantsFor(
  paths: string[],
  renew: boolean,
): Promise<(path: string) => MediaGrant | null> {
  const found = await Promise.all(
    paths.map((path) => requestGrant(path, { renew })),
  );
  const byPath = new Map(paths.map((path, at) => [path, found[at]]));
  return (path) => byPath.get(path) ?? null;
}

// Writes new grants for the attributes of `element` named, when they still
// show what was written for them: true when anything was written. The server
// gives the same grant for some minutes: with `again` (a file that failed)
// its address is written once more, which loads the file again.
function rewrite(
  element: Element,
  attributes: MediaAttribute[],
  grantFor: (path: string) => MediaGrant | null,
  again: boolean,
): boolean {
  let changed = false;
  for (const attribute of attributes) {
    const record = recordOf(element, attribute);
    if (
      !record?.granted ||
      element.getAttribute(attribute) !== record.written
    ) {
      continue;
    }
    const next = grantedValue(attribute, record.given, grantFor);
    if (next === null || (next === record.written && !again)) continue;
    record.written = next;
    record.until = untilOf(record.paths, grantFor);
    setAttributeOf.call(element, attribute, next);
    changed = true;
  }
  return changed;
}

const IMAGE_ATTRIBUTES = ['src', 'srcset'] as const;

// What of a video or a sound plays on grants: itself and its sources.
function grantedParts(
  media: HTMLMediaElement,
): Array<{ element: Element; attributes: MediaAttribute[]; paths: string[] }> {
  return [media, ...Array.from(media.querySelectorAll('source'))]
    .map((element) => ({ element, ...grantedOf(element, IMAGE_ATTRIBUTES) }))
    .filter(({ attributes }) => attributes.length > 0);
}

// Gives the parts of a video or a sound new grants and plays on from the
// same moment: true when anything changed.
async function renewMedia(
  media: HTMLMediaElement,
  renew: boolean,
): Promise<boolean> {
  const parts = grantedParts(media);
  const paths = [...new Set(parts.flatMap(({ paths }) => paths))];
  if (paths.length === 0) return false;
  const asOf = installation;
  const grantFor = await grantsFor(paths, renew);
  if (asOf !== installation) return false;
  let changed = false;
  keepingPlace(media, () => {
    let sources = false;
    for (const { element, attributes } of parts) {
      if (rewrite(element, attributes, grantFor, renew)) {
        changed = true;
        if (element !== media) sources = true;
      }
    }
    if (sources) media.load();
    return changed;
  });
  return changed;
}

// Gives a picture new grants for what it shows: true when anything changed.
async function renewPicture(
  picture: HTMLImageElement,
  renew: boolean,
): Promise<boolean> {
  const { attributes, paths } = grantedOf(picture, IMAGE_ATTRIBUTES);
  if (paths.length === 0) return false;
  const asOf = installation;
  const grantFor = await grantsFor(paths, renew);
  if (asOf !== installation) return false;
  return rewrite(picture, attributes, grantFor, renew);
}

const renewing = new WeakSet<Element>();

// Whether the grant written into a granted attribute of `element` is no
// longer good for long. The grant held for its file may be newer (another
// element asked for it): that one is written then, with no request.
function expiring(
  element: Element,
  attributes: readonly MediaAttribute[],
  now: number,
): boolean {
  return attributes.some((attribute) => {
    const record = recordOf(element, attribute);
    return record?.granted === true && now >= record.until - RENEW_BEFORE_MS;
  });
}

function renewPictures(now: number): void {
  for (const ref of picturesOnGrants) {
    const picture = ref.deref();
    // A picture that loaded (or failed, and has its own retry) is done, and
    // one out of the page is not shown: it is taken up again if it comes
    // back.
    if (!picture || picture.complete || !picture.isConnected) {
      picturesOnGrants.delete(ref);
      if (picture) keptPictures.delete(picture);
      continue;
    }
    if (renewing.has(picture)) continue;
    if (!expiring(picture, IMAGE_ATTRIBUTES, now)) continue;
    renewing.add(picture);
    void renewPicture(picture, false).finally(() => renewing.delete(picture));
  }
}

function renewExpiring(now: number): void {
  for (const ref of playingOnGrants) {
    const media = ref.deref();
    const parts = media ? grantedParts(media) : [];
    // Gone, or out of the page and not playing (a sound may play out of it).
    if (!media || parts.length === 0 || (!media.isConnected && media.paused)) {
      playingOnGrants.delete(ref);
      continue;
    }
    if (renewing.has(media)) continue;
    if (
      !parts.some(({ element, attributes }) =>
        expiring(element, attributes, now),
      )
    ) {
      continue;
    }
    renewing.add(media);
    void renewMedia(media, false).finally(() => renewing.delete(media));
  }
}

// A sound may play out of the page (a voice note), where it is not kept
// while it is paused: played again, it is, and a grant that ran out
// meanwhile is renewed at once.
function onPlay(event: Event): void {
  if (!(event.currentTarget instanceof HTMLMediaElement)) return;
  track(event.currentTarget, 'src');
  renewExpiring(Date.now());
}

// The error of a sound out of the page does not reach the document.
function onErrorOutOfPage(event: Event): void {
  if (installation === null) return;
  if ((event.currentTarget as Element).isConnected) return;
  onError(event);
}

// Asks again for the grants of what waits: of what is in the page only, or
// of everything.
function askAgainForWaiting(inPageOnly: boolean): void {
  for (const entry of waiting) {
    const element = entry.element.deref();
    // Written again or taken away meanwhile: nothing waits any more.
    if (!element || recordOf(element, entry.attribute) !== entry.record) {
      waiting.delete(entry);
      continue;
    }
    if (inPageOnly && !element.isConnected) continue;
    waiting.delete(entry);
    assign(element, entry.attribute, entry.record.given);
  }
}

function checkGrants(): void {
  const now = Date.now();
  renewExpiring(now);
  renewPictures(now);
  askAgainForWaiting(true);
  runAskingAgain();
  if (
    playingOnGrants.size === 0 &&
    picturesOnGrants.size === 0 &&
    waiting.size === 0 &&
    askingAgain.size === 0 &&
    renewalTimer !== null
  ) {
    clearInterval(renewalTimer);
    renewalTimer = null;
  }
}

// Back in the foreground, or back online: the grants given before may have
// expired, and a grant that could not be asked for may be asked for now.
function onReturn(): void {
  if (document.visibilityState === 'hidden') return;
  const now = Date.now();
  renewExpiring(now);
  renewPictures(now);
  askAgainForWaiting(false);
  runAskingAgain();
}

// The addresses an element shows now: a video's or a sound's sources too.
function shownBy(owner: Element): string {
  const parts =
    owner instanceof HTMLMediaElement
      ? [owner, ...Array.from(owner.querySelectorAll('source'))]
      : [owner];
  return parts
    .flatMap((part) => IMAGE_ATTRIBUTES.map((name) => part.getAttribute(name)))
    .join('\n');
}

function onExpiringGrant(owner: Element): boolean {
  const now = Date.now();
  return owner instanceof HTMLMediaElement
    ? grantedParts(owner).some(({ element, attributes }) =>
        expiring(element, attributes, now),
      )
    : expiring(owner, IMAGE_ATTRIBUTES, now);
}

// An element refused on its granted address (a grant that ran out on a
// picture shown late) gets one new grant and one more try. The error is held
// from the page while that try is on its way, or the component would put its
// fallback in place of the file (a picture's default, a video hidden); when
// no try can be made, the element is given the error again, unless it shows
// another file by then, and a video still holds the media error it failed
// with. An error on the address of that one more try reaches the page as it
// is while its grant is good: it is not the grant. That holds also for a
// video that loads and then fails again at the same part, which would
// otherwise be loaded again without end; one that played on is tried again.
interface Try {
  shown: string;
  /** Whether nothing more is tried on that address, whatever its grant. */
  last: boolean;
}
const tried = new WeakMap<Element, Try>();

function onError(event: Event): void {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const media = mediaOf(target);
  const owner = media ?? target;
  const failed = shownBy(owner);
  const before = tried.get(owner);
  if (
    before?.shown === failed &&
    (before.last ||
      (!onExpiringGrant(owner) && !(media && playedSinceLoad(media))))
  ) {
    return;
  }
  let retry: Promise<boolean>;
  if (media) {
    if (grantedParts(media).length === 0) return;
    retry = renewMedia(media, true);
  } else if (
    target instanceof HTMLImageElement &&
    grantedOf(target, IMAGE_ATTRIBUTES).paths.length > 0
  ) {
    retry = renewPicture(target, true);
  } else {
    return;
  }
  tried.set(owner, { shown: failed, last: true });
  event.stopPropagation();
  void retry.then((changed) => {
    if (changed) {
      tried.set(owner, { shown: shownBy(owner), last: false });
    } else if (shownBy(owner) === failed) {
      target.dispatchEvent(new Event('error'));
      // A sound out of the page shows nothing in place of its file: when
      // it is played, and so loaded, again it has its try again.
      if (!owner.isConnected) tried.delete(owner);
    }
  });
}

// An element written by another route than the setters (parsed markup, a
// clone, an element put back in the page): its address, or the one it holds,
// is given again. One with its own granted address is kept renewed again.
function review(element: Element, attribute: MediaAttribute): void {
  const value = element.getAttribute(attribute);
  const record = recordOf(element, attribute);
  if (value === null) {
    const held = element.getAttribute(heldAttribute(attribute));
    if (held !== null && !record) assign(element, attribute, held);
    return;
  }
  if (record && record.written === value) {
    if (record.granted) track(element, attribute);
    return;
  }
  if (pathsIn(attribute, value).length > 0) {
    assign(element, attribute, value);
  } else if (record) {
    // A new address that needs no grant: the one waiting is dropped, so its
    // grant, when it comes, does not replace it.
    forget(element, attribute);
  }
}

function reviewTree(node: Node): void {
  if (!(node instanceof Element)) return;
  const elements = node.matches(SELECTOR)
    ? [node, ...Array.from(node.querySelectorAll(SELECTOR))]
    : Array.from(node.querySelectorAll(SELECTOR));
  for (const element of elements) {
    for (const attribute of ATTRIBUTES[element.tagName] ?? []) {
      review(element, attribute);
    }
  }
}

function onMutations(mutations: MutationRecord[]): void {
  for (const mutation of mutations) {
    if (mutation.type === 'attributes') {
      const attribute =
        mutation.target instanceof Element && mutation.attributeName
          ? attributeOf(mutation.target, mutation.attributeName)
          : undefined;
      if (attribute) review(mutation.target as Element, attribute);
    } else {
      mutation.addedNodes.forEach(reviewTree);
    }
  }
}

interface Patched {
  target: object;
  key: string;
  descriptor: PropertyDescriptor | undefined;
}

function patch(
  target: object,
  key: string,
  descriptor: PropertyDescriptor,
  undo: Patched[],
): void {
  undo.push({
    target,
    key,
    descriptor: Object.getOwnPropertyDescriptor(target, key),
  });
  Object.defineProperty(target, key, { configurable: true, ...descriptor });
}

/**
 * Gives every stored file of the page its granted address, for the native
 * apps; see the top of this file. Returns the function that stops it and
 * puts the DOM's own methods back.
 */
export function grantStoredMedia(root: Document = document): () => void {
  installation = {};
  const undo: Patched[] = [];
  const prototypes = [
    HTMLImageElement.prototype,
    HTMLMediaElement.prototype,
    HTMLSourceElement.prototype,
  ];
  for (const prototype of prototypes) {
    patch(
      prototype,
      'setAttribute',
      {
        writable: true,
        value(this: Element, name: string, value: string) {
          const attribute = attributeOf(this, name);
          if (attribute) assign(this, attribute, String(value));
          else setAttributeOf.call(this, name, value);
        },
      },
      undo,
    );
    patch(
      prototype,
      'removeAttribute',
      {
        writable: true,
        value(this: Element, name: string) {
          const attribute = attributeOf(this, name);
          if (attribute) forget(this, attribute);
          removeAttributeOf.call(this, name);
        },
      },
      undo,
    );
  }

  const properties: Array<[object, string, MediaAttribute]> = [
    [HTMLImageElement.prototype, 'src', 'src'],
    [HTMLImageElement.prototype, 'srcset', 'srcset'],
    [HTMLMediaElement.prototype, 'src', 'src'],
    [HTMLVideoElement.prototype, 'poster', 'poster'],
    [HTMLSourceElement.prototype, 'src', 'src'],
    [HTMLSourceElement.prototype, 'srcset', 'srcset'],
  ];
  for (const [prototype, key, attribute] of properties) {
    const own = Object.getOwnPropertyDescriptor(prototype, key);
    if (!own?.get) continue;
    patch(
      prototype,
      key,
      {
        enumerable: own.enumerable,
        get: own.get,
        set(this: Element, value: string) {
          assign(this, attribute, String(value));
        },
      },
      undo,
    );
  }

  // new Audio(address) sets the address without the setters: the sound is
  // made with none, then given it through them. Called with new, a function
  // that returns an object gives that object.
  const NativeAudio = window.Audio;
  function audioWithGrant(src?: string): HTMLAudioElement {
    const audio = new NativeAudio();
    if (src !== undefined) audio.src = src;
    return audio;
  }
  audioWithGrant.prototype = NativeAudio.prototype;
  patch(
    window,
    'Audio',
    { writable: true, value: audioWithGrant as unknown as typeof Audio },
    undo,
  );

  const observer = new MutationObserver(onMutations);
  observer.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: OBSERVED,
  });
  reviewTree(root.documentElement);

  root.addEventListener('error', onError, true);
  // Back from the background, the grants given before may have expired.
  root.addEventListener('visibilitychange', onReturn);
  window.addEventListener('online', onReturn);
  const appState = isNativeApp()
    ? App.addListener('appStateChange', ({ isActive }) => {
        if (isActive) onReturn();
      }).catch(() => null)
    : null;

  return () => {
    installation = null;
    observer.disconnect();
    root.removeEventListener('error', onError, true);
    root.removeEventListener('visibilitychange', onReturn);
    window.removeEventListener('online', onReturn);
    void appState?.then((listener) => listener?.remove());
    for (const { target, key, descriptor } of undo.reverse()) {
      if (descriptor) Object.defineProperty(target, key, descriptor);
      else delete (target as Record<string, unknown>)[key];
    }
    if (renewalTimer !== null) clearInterval(renewalTimer);
    renewalTimer = null;
    playingOnGrants.clear();
    picturesOnGrants.clear();
    waiting.clear();
    askingAgain.clear();
  };
}

/**
 * Watches the stored files of the page: in the native apps each gets its
 * grant (grantStoredMedia); on the web, where files come with the session
 * cookie, a file refused after the session ran out is asked for again once
 * it is renewed (retryMediaAfterRenewal). Never both: renewing the cookie
 * does nothing for a granted address.
 */
export function watchStoredMedia(native: boolean = isNativeApp()): () => void {
  return native ? grantStoredMedia() : retryMediaAfterRenewal();
}
