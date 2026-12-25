// What is made of what the scenes of the live load test say.

const MBPS = { bps: 1e-6, kbps: 1e-3, mbps: 1 };

// What the two containers may use, in processors: past nearly all of it the
// figures are of the ceiling, not of what is asked of them.
const LIVE_CEILING = 2 * 0.9;
const RECORDER_CEILING = 4 * 0.9;

/**
 * What the crowds received, how many of the pictures and sounds sent to them
 * arrived, the most that was lost on the way to one of them, and how many
 * crowds were let in and received nothing. It is all in the row of totals each
 * crowd ends with; one in which nobody watches has none.
 */
export function lossOf(texts) {
  let mbps = 0;
  let arrived = 0;
  let expected = 0;
  let lost = null;
  let silent = 0;
  for (const text of texts) {
    const row = text
      .split('\n')
      .findLast((line) => /\bTotal\b.*\d+\/\d+/.test(line));
    if (!row) continue;
    const [, got, asked] = /(\d+)\/(\d+)/.exec(row);
    arrived += Number(got);
    expected += Number(asked);
    const speed = /([\d.]+)([km]?bps)/.exec(row);
    if (speed) mbps += Number(speed[1]) * MBPS[speed[2]];
    const share = /\(([\d.]+)%\)/.exec(row);
    if (share) lost = Math.max(lost ?? 0, Number(share[1]));
    if (!share || !speed || Number(speed[1]) === 0) silent += 1;
  }
  return { mbps, arrived, expected, lost, silent };
}

/** Why a scene is not to be raised further, or nothing. */
export function judge({
  machine,
  liveCores,
  liveHeld,
  recorderCores,
  recorderHeld,
  arrived,
  expected,
  lost,
  silent,
  failed,
  refused,
  broken,
}) {
  if (failed > 0) return `${failed} of the crowds could not go on`;
  if (refused > 0) return `the recorder refused ${refused}`;
  if (broken > 0) return `${broken} of the recordings did not go on`;
  if (arrived < expected)
    return `${expected - arrived} of ${expected} pictures and sounds never arrived`;
  if (silent > 0) return `${silent} of the crowds received nothing`;
  if (lost !== null && lost > 2) return 'more than 2% was lost on the way';
  if (liveHeld > 0.1 || liveCores > LIVE_CEILING)
    return 'the live service reached its ceiling';
  if (recorderHeld > 0.1 || recorderCores > RECORDER_CEILING)
    return 'the recorder reached its ceiling';
  // The people made up share the machine, and are the ones who fall short.
  if (machine > 0.9) return 'the machine of the test has nothing left';
  return null;
}

/**
 * How much of one processor each thing takes: a person on screen, the picture
 * and sound of one of them sent to one person, and a person recorded, with the
 * memory this last one takes. The first two are told apart by least squares. A
 * scene in which something fell short says less than what it takes, and is
 * left out.
 */
export function perUnit(scenes) {
  const whole = scenes.filter(({ stop }) => !stop);
  let [aa, ab, bb, ay, by] = [0, 0, 0, 0, 0];
  for (const { lives, onScreen, watching, recorded, liveCores } of whole) {
    if (recorded > 0) continue;
    const a = lives * onScreen;
    const b = a * (watching + onScreen - 1);
    aa += a * a;
    ab += a * b;
    bb += b * b;
    ay += a * liveCores;
    by += b * liveCores;
  }
  const between = aa * bb - ab * ab;
  const withRecorded = whole.filter(({ recorded }) => recorded > 0);
  const sum = (pick) =>
    withRecorded.reduce((total, scene) => total + pick(scene), 0);
  const people = sum(({ recorded }) => recorded);
  return {
    onScreen: (ay * bb - by * ab) / between,
    sent: (by * aa - ay * ab) / between,
    recorded: sum(({ recorderCores }) => recorderCores) / people,
    recordedMb: sum(({ recorderMb }) => recorderMb) / people,
  };
}
