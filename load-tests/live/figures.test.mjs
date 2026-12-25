import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judge, lossOf, perUnit } from './figures.mjs';

const ended = (row) =>
  `Subscriber summaries:\n│ Tester │ Tracks │ Bitrate │ Total Pkt. Loss │ Error │\n│ ${row} │\n`;

test('what every crowd received is added up, whatever its unit', () => {
  assert.deepEqual(
    lossOf([
      ended('Total │ 10/10 │ 8.5mbps (1.7mbps avg) │ 12 (0.5%) │ 0'),
      ended('Total │ 2/2 │ 500.0kbps (250.0kbps avg) │ 0 (0%) │ 0'),
      'nobody was watching',
    ]),
    { mbps: 9, arrived: 12, expected: 12, lost: 0.5, silent: 0 },
  );
  assert.equal(lossOf(['nobody']).lost, null);
});

test('who could not come in, or received nothing, is told', () => {
  assert.deepEqual(
    lossOf([ended('Total │ 2/200 │ 1.7mbps (8.5kbps avg) │ 0 (0%) │ 199')]),
    { mbps: 1.7, arrived: 2, expected: 200, lost: 0, silent: 0 },
  );
  assert.deepEqual(
    lossOf([ended('Total │ 0/10 │ NaNmbps (NaNmbps avg) │  -  │ 5')]),
    { mbps: 0, arrived: 0, expected: 10, lost: null, silent: 1 },
  );
});

test('a crowd that was let in and received nothing does not hide', () => {
  const { silent } = lossOf([
    ended('Total │ 10/10 │ 8.5mbps (1.7mbps avg) │ 0 (0%) │ 0'),
    ended('Total │ 10/10 │ 0bps (0bps avg) │  -  │ 0'),
  ]);
  assert.equal(silent, 1);
});

test('a scene is raised until something falls short', () => {
  const fine = {
    machine: 0.5,
    liveCores: 1,
    liveHeld: 0,
    recorderCores: 1,
    recorderHeld: 0,
    arrived: 10,
    expected: 10,
    lost: 0.1,
    silent: 0,
    failed: 0,
    refused: 0,
    broken: 0,
  };
  assert.equal(judge(fine), null);
  assert.equal(judge({ ...fine, lost: null }), null);
  for (const [short, why] of [
    [{ failed: 1 }, /could not go on/],
    [{ refused: 1 }, /refused 1/],
    [{ broken: 1 }, /recordings did not go on/],
    [{ arrived: 9 }, /1 of 10 .* never arrived/],
    [{ silent: 1 }, /received nothing/],
    [{ lost: 3 }, /lost/],
    [{ liveHeld: 0.2 }, /live service/],
    [{ liveCores: 1.9 }, /live service/],
    [{ recorderHeld: 0.2 }, /recorder/],
    [{ recorderCores: 3.7 }, /recorder/],
    [{ machine: 0.95 }, /machine/],
  ])
    assert.match(judge({ ...fine, ...short }), why);
});

test('what each person costs is told apart from what each one watching does', () => {
  const scene = (lives, onScreen, watching) => ({
    lives,
    onScreen,
    watching,
    recorded: 0,
    liveCores: lives * onScreen * (0.02 + 0.005 * (watching + onScreen - 1)),
  });
  const recording = { lives: 2, onScreen: 1, watching: 0, recorded: 2 };
  const each = perUnit([
    scene(4, 1, 5),
    scene(1, 1, 100),
    scene(2, 4, 10),
    { ...recording, recorderCores: 1.8, recorderMb: 150 },
    // At its ceiling, a scene seems to take less.
    { ...scene(1, 1, 900), liveCores: 1.5, stop: 'the ceiling' },
    { ...recording, recorderCores: 0.2, recorderMb: 9, stop: 'refused' },
  ]);
  assert.ok(Math.abs(each.onScreen - 0.02) < 1e-9);
  assert.ok(Math.abs(each.sent - 0.005) < 1e-9);
  assert.equal(each.recorded, 0.9);
  assert.equal(each.recordedMb, 75);
});
