import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judge, lossOf, perUnit } from './figures.mjs';

const ended = (row) =>
  `Subscriber summaries:\n│ Tester │ Tracks │ Bitrate │ Total Pkt. Loss │ Error │\n${row}\n`;

test('what every crowd received is added up, whatever its unit', () => {
  const { mbps, lost } = lossOf([
    ended('│ Total │ 10/10 │ 8.5mbps (1.7mbps avg) │ 12 (0.5%) │ 0 │'),
    ended('│ Total │ 2/2 │ 500.0kbps (250.0kbps avg) │ 0 (0%) │ 0 │'),
    'nobody was watching',
  ]);
  assert.equal(mbps, 9);
  assert.equal(lost, 0.25);
  assert.equal(lossOf(['nobody']).lost, null);
});

test('a scene is raised until something falls short', () => {
  const fine = {
    machine: 0.5,
    liveHeld: 0,
    recorderHeld: 0,
    lost: 0.1,
    failed: 0,
  };
  assert.equal(judge(fine), null);
  assert.equal(judge({ ...fine, lost: null }), null);
  assert.match(judge({ ...fine, failed: 1 }), /could not go on/);
  assert.match(judge({ ...fine, lost: 3 }), /lost/);
  assert.match(judge({ ...fine, liveHeld: 0.2 }), /live service/);
  assert.match(judge({ ...fine, recorderHeld: 0.2 }), /recorder/);
  assert.match(judge({ ...fine, machine: 0.95 }), /machine/);
});

test('what each person costs is told apart from what each one watching does', () => {
  const scene = (lives, onScreen, watching) => ({
    lives,
    onScreen,
    watching,
    recorded: 0,
    liveCores: lives * onScreen * (0.02 + 0.005 * watching),
  });
  const each = perUnit([
    scene(4, 1, 5),
    scene(1, 1, 100),
    scene(2, 4, 10),
    { lives: 2, onScreen: 1, watching: 0, recorded: 2, recorderCores: 1.8 },
  ]);
  assert.ok(Math.abs(each.onScreen - 0.02) < 1e-9);
  assert.ok(Math.abs(each.sent - 0.005) < 1e-9);
  assert.equal(each.recorded, 0.9);
});
