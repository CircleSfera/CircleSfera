// What is made of what the scenes of the live load test say.

const MBPS = { bps: 1e-6, kbps: 1e-3, mbps: 1 };

/**
 * What the crowds received and what was lost on the way, from the row of
 * totals each one ends with. A crowd in which nobody watches has none.
 */
export function lossOf(texts) {
  let mbps = 0;
  let share = 0;
  let rows = 0;
  for (const text of texts) {
    const row = text
      .split('\n')
      .findLast((line) => /\bTotal\b.*bps/.test(line));
    if (!row) continue;
    const [, amount, unit] = /([\d.]+)([km]?bps)/.exec(row);
    mbps += Number(amount) * MBPS[unit];
    share += Number(/\(([\d.]+)%\)/.exec(row)?.[1] ?? 0);
    rows += 1;
  }
  return { mbps, lost: rows > 0 ? share / rows : null };
}

/** Why a scene is not to be raised further, or nothing. */
export function judge({ machine, liveHeld, recorderHeld, lost, failed }) {
  if (failed > 0) return `${failed} of the crowds could not go on`;
  if (lost !== null && lost > 2) return 'more than 2% was lost on the way';
  if (liveHeld > 0.1) return 'the live service reached its ceiling';
  if (recorderHeld > 0.1) return 'the recorder reached its ceiling';
  // The people made up share the machine, and are the ones who fall short.
  if (machine > 0.9) return 'the machine of the test has nothing left';
  return null;
}

/**
 * How much of one processor each thing takes: a person on screen, the picture
 * and sound of one of them sent to one person, and a person recorded. The
 * first two are told apart by least squares over every scene.
 */
export function perUnit(scenes) {
  let [aa, ab, bb, ay, by] = [0, 0, 0, 0, 0];
  for (const { lives, onScreen, watching, recorded, liveCores } of scenes) {
    if (recorded > 0) continue;
    const a = lives * onScreen;
    const b = a * watching;
    aa += a * a;
    ab += a * b;
    bb += b * b;
    ay += a * liveCores;
    by += b * liveCores;
  }
  const whole = aa * bb - ab * ab;
  const withRecorded = scenes.filter(({ recorded }) => recorded > 0);
  return {
    onScreen: (ay * bb - by * ab) / whole,
    sent: (by * aa - ay * ab) / whole,
    recorded:
      withRecorded.reduce((sum, { recorderCores }) => sum + recorderCores, 0) /
      withRecorded.reduce((sum, { recorded }) => sum + recorded, 0),
  };
}
