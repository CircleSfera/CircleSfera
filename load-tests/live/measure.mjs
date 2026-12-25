#!/usr/bin/env node

/**
 * What lives take of a server: processor, memory and bandwidth.
 *
 * The live service and the recorder run beside this script, from the very
 * images production runs and under the same ceilings, and people made up by
 * the official tool (`lk perf load-test`) broadcast and watch. Each scene is
 * held a while and what the two containers used of the processor meanwhile is
 * read from the kernel. Nothing here reaches production or staging.
 *
 * What it says is of the machine it runs on. The time a fixed piece of work
 * takes is printed with it, so that it can be carried to another processor.
 *
 * Usage: node load-tests/live/measure.mjs, with the containers named in
 * LIVE_CONTAINER and RECORDER_CONTAINER up, `lk` in the path and
 * LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET set.
 */

import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism, cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { judge, lossOf, perUnit } from './figures.mjs';

const run = promisify(execFile);
const LIVE = process.env.LIVE_CONTAINER ?? 'live';
const RECORDER = process.env.RECORDER_CONTAINER ?? 'recorder';
const HOLD_SECONDS = Number(process.env.HOLD_SECONDS ?? 30);
const SETTLE_SECONDS = 10;
const JOINS_PER_SECOND = 10;
const OUT = process.env.OUT_DIR ?? join(tmpdir(), 'live-load');
mkdirSync(OUT, { recursive: true });

// Each scene: how many lives, how many people on screen and watching in each,
// and how many people are recorded in all. A family is raised step by step.
const FAMILIES = [
  {
    name: 'Lives of one person with 5 watching',
    steps: [8, 16, 24, 36].map((lives) => ({
      lives,
      onScreen: 1,
      watching: 5,
    })),
  },
  {
    name: 'One live, more and more watching',
    steps: [50, 100, 200, 300].map((watching) => ({
      lives: 1,
      onScreen: 1,
      watching,
    })),
  },
  {
    name: 'Lives of four people with 10 watching',
    steps: [1, 2, 4, 6].map((lives) => ({ lives, onScreen: 4, watching: 10 })),
  },
  {
    name: 'People recorded',
    steps: [4, 8, 16, 24, 32, 40].map((recorded) => ({
      lives: recorded,
      onScreen: 1,
      watching: 0,
      recorded,
    })),
  },
];

const idOf = (container) =>
  execFileSync('docker', ['inspect', '-f', '{{.Id}}', container], {
    encoding: 'utf8',
  }).trim();
const groupOf = (container) =>
  `/sys/fs/cgroup/system.slice/docker-${idOf(container)}.scope`;
const groups = { live: groupOf(LIVE), recorder: groupOf(RECORDER) };

const stat = (group, name) =>
  Number(
    new RegExp(`^${name} (\\d+)`, 'm').exec(
      readFileSync(join(group, 'cpu.stat'), 'utf8'),
    )[1],
  );
const memoryMb = (group) =>
  Number(readFileSync(join(group, 'memory.current'), 'utf8')) / 1024 ** 2;

// The whole machine: past a point, the people made up are the ones in need.
function machineTimes() {
  const all = cpus().map(({ times }) => times);
  const sum = (pick) => all.reduce((total, times) => total + pick(times), 0);
  return {
    idle: sum((times) => times.idle),
    total: sum((t) => t.user + t.nice + t.sys + t.idle + t.irq),
  };
}

const reading = () => ({
  at: Date.now(),
  live: stat(groups.live, 'usage_usec'),
  liveHeld: stat(groups.live, 'throttled_usec'),
  recorder: stat(groups.recorder, 'usage_usec'),
  recorderHeld: stat(groups.recorder, 'throttled_usec'),
  machine: machineTimes(),
});

/** Asks the live service something, as the backend does. */
async function ask(method, body) {
  const part = (value) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const claims = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({
    iss: process.env.LIVEKIT_API_KEY,
    nbf: now - 10,
    exp: now + 600,
    video: { roomAdmin: true, roomRecord: true, room: body.room },
  })}`;
  const signed = createHmac('sha256', process.env.LIVEKIT_API_SECRET)
    .update(claims)
    .digest('base64url');
  const answer = await fetch(
    `${process.env.LIVEKIT_URL.replace(/^ws/, 'http')}/twirp/livekit.${method}`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${claims}.${signed}`,
      },
      body: JSON.stringify(body),
    },
  );
  const said = await answer.json();
  if (!answer.ok) throw new Error(JSON.stringify(said));
  return said;
}

/**
 * Records whoever is on screen in a room as the app does: their camera and
 * their microphone in a file each, as they are sent.
 */
async function record(room) {
  const { participants } = await ask('RoomService/ListParticipants', { room });
  const { tracks } = participants.find(({ tracks: own }) => own?.length > 0);
  const jobs = [];
  for (const { sid, type } of tracks)
    jobs.push(
      await ask('Egress/StartEgress', {
        room_name: room,
        media:
          type === 'VIDEO'
            ? { video_track_id: sid }
            : { audio: { routes: [{ track_id: sid }] } },
        preset: 'PASSTHROUGH',
        outputs: [
          { file: { filepath: `/out/${room}-${sid}`, disable_manifest: true } },
        ],
      }),
    );
  return JSON.stringify(jobs);
}

/** How many files the recorder is writing now. */
async function filesGoingOn() {
  const { stdout } = await run('lk', ['egress', 'list', '--active', '--json']);
  return (JSON.parse(stdout) ?? []).filter(
    ({ status }) => status === 'EGRESS_ACTIVE' || status === 1,
  ).length;
}

let scene = 0;

async function measure({ lives, onScreen, watching, recorded = 0 }) {
  scene += 1;
  // Whoever is on screen watches the others there, which the people made up do
  // not: as many as they are, less one, watch in their place.
  const receiving = watching + onScreen - 1;
  const joining = Math.ceil((onScreen + receiving) / JOINS_PER_SECOND);
  const seconds = SETTLE_SECONDS + HOLD_SECONDS + 10;
  const crowds = Array.from({ length: lives }, (_, index) => {
    const room = `scene-${scene}-${index}`;
    const child = spawn(
      'lk',
      [
        'perf',
        'load-test',
        `--room=${room}`,
        `--identity-prefix=${room}`,
        `--video-publishers=${onScreen}`,
        `--audio-publishers=${onScreen}`,
        `--subscribers=${receiving}`,
        '--video-codec=vp8',
        // The app sends everybody the whole picture. The tool asks for it of
        // one person only, so with several each sends no smaller ones.
        '--layout=speaker',
        ...(onScreen > 1 ? ['--no-simulcast'] : []),
        `--num-per-second=${JOINS_PER_SECOND}`,
        `--duration=${seconds}s`,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let said = '';
    for (const pipe of [child.stdout, child.stderr])
      pipe.on('data', (chunk) => {
        said += chunk;
      });
    const ended = new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, said, room }));
    });
    return { room, ended };
  });
  await wait((joining + SETTLE_SECONDS) * 1000);

  const jobs = [];
  let refused = 0;
  for (const { room } of crowds.slice(0, recorded)) {
    try {
      jobs.push(await record(room));
    } catch (error) {
      refused += 1;
      jobs.push(String(error));
    }
  }
  if (recorded > 0) await wait(5000);

  const before = reading();
  await wait((recorded > 0 ? HOLD_SECONDS - 8 : HOLD_SECONDS) * 1000);
  const after = reading();
  const memory = {
    live: memoryMb(groups.live),
    recorder: memoryMb(groups.recorder),
  };
  // A camera and a microphone each.
  const goingOn = recorded > 0 ? (await filesGoingOn()) / 2 : 0;
  const ends = await Promise.all(crowds.map(({ ended }) => ended));
  writeFileSync(
    join(OUT, `scene-${scene}.txt`),
    [...jobs, ...ends.map(({ said }) => said)].join('\n'),
  );

  const took = (after.at - before.at) * 1000;
  const cores = (what) => (after[what] - before[what]) / took;
  const machine =
    1 -
    (after.machine.idle - before.machine.idle) /
      (after.machine.total - before.machine.total);
  return {
    lives,
    onScreen,
    watching,
    recorded,
    liveCores: cores('live'),
    liveHeld: cores('liveHeld'),
    liveMb: memory.live,
    recorderCores: cores('recorder'),
    recorderHeld: cores('recorderHeld'),
    recorderMb: memory.recorder,
    machine,
    ...lossOf(ends.map(({ said }) => said)),
    failed: ends.filter(({ code }) => code !== 0).length,
    refused,
    broken: recorded - refused - goingOn,
  };
}

/** Seconds a fixed piece of work takes on one processor of this machine. */
function pace() {
  const from = process.hrtime.bigint();
  execFileSync('bash', [
    '-c',
    'i=0; x=0; while [ $i -lt 2000000 ]; do x=$(((x + i * 7) % 1000003)); i=$((i + 1)); done',
  ]);
  return Number(process.hrtime.bigint() - from) / 1e9;
}

const say = (text) => {
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
};

say(
  `## What lives take\n\n${availableParallelism()} processors, ${cpus()[0].model}; the fixed piece of work takes ${pace().toFixed(2)} s.\n`,
);
const all = [];
for (const { name, steps } of FAMILIES) {
  say(
    `### ${name}\n\n| Lives | On screen | Watching each | Recorded | Live service: processors | memory | Recorder: processors | memory | Whole machine | Received, Mbps | Arrived | Lost |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`,
  );
  for (const step of steps) {
    const got = await measure(step);
    const stop = judge(got);
    all.push({ family: name, stop, ...got });
    say(
      `| ${got.lives} | ${got.onScreen} | ${got.watching} | ${got.recorded} | ${got.liveCores.toFixed(2)} | ${got.liveMb.toFixed(0)} MB | ${got.recorderCores.toFixed(2)} | ${got.recorderMb.toFixed(0)} MB | ${(got.machine * 100).toFixed(0)}% | ${got.mbps.toFixed(1)} | ${got.arrived} of ${got.expected} | ${got.lost === null ? '-' : `${got.lost.toFixed(2)}%`} |`,
    );
    if (stop) {
      say(`\nNot raised further: ${stop}.`);
      break;
    }
    await wait(5000);
  }
  say('');
}
writeFileSync(join(OUT, 'figures.json'), JSON.stringify(all, null, 2));
const each = perUnit(all);
const said = (value, digits) =>
  Number.isFinite(value) ? value.toFixed(digits) : 'not known';
say(
  `### Of one processor of this machine\n\n- Each person on screen: ${said(each.onScreen, 4)}\n- Each picture and sound sent to someone watching: ${said(each.sent, 4)}\n- Each person recorded: ${said(each.recorded, 2)}, and ${said(each.recordedMb, 0)} MB`,
);
