/**
 * The nightly copy of the media (backup-media.sh): copies share what did not
 * change, keep what they held, and are kept only when they are whole.
 *
 * With MEDIA_IMAGE set, the media is read inside a container of that image, as
 * on the server, whose find, stat and tar are not those of the host.
 */

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const slashes = (path) => path.replaceAll('\\', '/');
const SCRIPT = slashes(
  fileURLToPath(new URL('./backup-media.sh', import.meta.url)),
);
const IMAGE = process.env.MEDIA_IMAGE;
const DAY = 24 * 60 * 60;

describe('backup-media.sh', () => {
  let folder;
  let reach;
  let container;
  let clock;

  const media = (name) => join(folder, 'media', name);
  const inCopies = (...name) => join(folder, 'copies', 'uploads', ...name);
  const copies = () =>
    readdirSync(inCopies())
      .filter((name) => name.startsWith('uploads_'))
      .toSorted();

  // Each file written is newer than the one before, whatever the clock says.
  const put = (name, text) => {
    mkdirSync(dirname(media(name)), { recursive: true });
    writeFileSync(media(name), text);
    clock += 60;
    utimesSync(media(name), clock, clock);
  };

  const run = (args = [], env = {}) =>
    spawnSync('bash', [SCRIPT, ...args.map(slashes)], {
      encoding: 'utf8',
      env: {
        ...process.env,
        BACKUP_DIR: slashes(join(folder, 'copies')),
        MEDIA_DIR: container ? '/media' : slashes(join(folder, 'media')),
        MEDIA_REACH: reach,
        ...env,
      },
    });

  // Tonight's copy, given the name of a night of its own.
  const copy = (as) => {
    const done = run();
    assert.equal(done.status, 0, done.stderr);
    renameSync(inCopies(copies().at(-1)), inCopies(as));
    return done.stdout;
  };

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'media-copies-'));
    chmodSync(folder, 0o755);
    clock = Math.floor(Date.now() / 1000) - 10 * DAY;
    mkdirSync(join(folder, 'media'));
    reach = '';
    if (IMAGE) {
      const volume = `${join(folder, 'media')}:/media:ro`;
      container = execFileSync(
        'docker',
        [
          'run',
          '-d',
          '--rm',
          '-v',
          volume,
          '--entrypoint',
          'sleep',
          IMAGE,
          '300',
        ],
        { encoding: 'utf8' },
      ).trim();
      reach = `docker exec -i ${container}`;
    }
    put('image/one.jpg', 'one');
    put('image/a name with spaces.jpg', 'two');
    put('video/three.mp4', 'three');
  });

  afterEach(() => {
    if (container) execFileSync('docker', ['kill', container]);
    container = undefined;
    rmSync(folder, { recursive: true, force: true });
  });

  it('holds every file, and shares with the copy before what did not change', () => {
    assert.match(copy('uploads_1'), /3 files, 3 of them new/);
    put('video/four.mp4', 'four');
    assert.match(copy('uploads_2'), /4 files, 1 of them new/);

    assert.equal(
      readFileSync(
        inCopies('uploads_2', 'image/a name with spaces.jpg'),
        'utf8',
      ),
      'two',
    );
    assert.equal(
      statSync(inCopies('uploads_1', 'video/three.mp4')).ino,
      statSync(inCopies('uploads_2', 'video/three.mp4')).ino,
    );
    assert.ok(!existsSync(inCopies('uploads_1', 'video/four.mp4')));
  });

  it('leaves the copies before as they were when a file changes or goes', () => {
    copy('uploads_1');
    put('image/one.jpg', 'changed');
    rmSync(media('video'), { recursive: true });
    assert.match(copy('uploads_2'), /2 files, 1 of them new/);

    const text = (night) =>
      readFileSync(inCopies(night, 'image/one.jpg'), 'utf8');
    assert.equal(text('uploads_1'), 'one');
    assert.equal(text('uploads_2'), 'changed');
    assert.ok(existsSync(inCopies('uploads_1', 'video/three.mp4')));
    assert.ok(!existsSync(inCopies('uploads_2', 'video')));
  });

  it('deletes the copies and the archives past their days, and no other', () => {
    copy('uploads_1');
    copy('uploads_2');
    writeFileSync(inCopies('uploads_0.tar'), 'an old archive');
    writeFileSync(inCopies('uploads_9.tar'), 'a recent one');
    const old = Date.now() / 1000 - 32 * DAY;
    for (const name of ['uploads_0.tar', 'uploads_1', 'uploads_2'])
      utimesSync(inCopies(name), old, old);

    // Tonight's begins as the copy of an old one, and is not taken for it.
    assert.equal(run().status, 0);
    const left = copies();
    assert.equal(left.length, 2);
    assert.ok(left.includes('uploads_9.tar'));
  });

  it('keeps no copy that is not whole, and the last good one stays', () => {
    copy('uploads_1');
    put('video/four.mp4', 'four'.repeat(50_000));
    // The connection to the container is lost while the files come.
    const cut = join(folder, 'cut.sh');
    writeFileSync(
      cut,
      `case "$3" in *"tar -cf"*) ${reach} "$@" | head -c 20000 ;; *) ${reach} "$@" ;; esac\n`,
    );
    const broken = run([], { MEDIA_REACH: `bash ${slashes(cut)}` });
    assert.equal(broken.status, 1);
    assert.match(broken.stderr, /1 files did not reach the copy/);
    assert.deepEqual(copies(), ['uploads_1']);

    // Nor one of a container that does not answer, or of no media at all.
    const silent = run([], { MEDIA_REACH: 'false' });
    assert.equal(silent.status, 1);
    assert.match(silent.stderr, /Not all of the media could be read/);
    rmSync(media('image'), { recursive: true });
    rmSync(media('video'), { recursive: true });
    assert.equal(run().status, 1);
    assert.deepEqual(copies(), ['uploads_1']);
  });

  it('is restored whole, and says when a file of it is damaged', () => {
    copy('uploads_1');
    put('video/four.mp4', 'four');
    const good = run(['check', join(folder, 'restored')]);
    assert.equal(good.status, 0, good.stdout + good.stderr);
    assert.match(good.stdout, /files +3 +4/);
    assert.match(good.stdout, /3 the same, 0 different/);
    assert.equal(
      readFileSync(join(folder, 'restored', 'video/three.mp4'), 'utf8'),
      'three',
    );

    const file = inCopies('uploads_1', 'video/three.mp4');
    const { mtimeMs } = statSync(file);
    chmodSync(file, 0o600);
    writeFileSync(file, 'thr33');
    utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
    const bad = run(['check', join(folder, 'again')]);
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /2 the same, 1 different/);

    // The next copy has it as it is in the media, and the one before as it was.
    assert.match(copy('uploads_2'), /4 files, 2 of them new/);
    const three = (night) =>
      readFileSync(inCopies(night, 'video/three.mp4'), 'utf8');
    assert.equal(three('uploads_2'), 'three');
    assert.equal(three('uploads_1'), 'thr33');
    assert.equal(run(['check', join(folder, 'last')]).status, 0);
    assert.match(copy('uploads_3'), /4 files, 0 of them new/);
  });

  it('goes on when a file is deleted while they are copied, and names none', () => {
    const gone = join(folder, 'gone.sh');
    writeFileSync(
      gone,
      `case "$3" in *"tar -cf"*) rm "${slashes(media('image/one.jpg'))}" ;; esac\n${reach} "$@"\n`,
    );
    const done = run([], { MEDIA_REACH: `bash ${slashes(gone)}` });
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stdout, /2 files/);
    assert.doesNotMatch(done.stdout + done.stderr, /jpg|mp4/);
  });

  // Whoever runs it as root reads everything, and Windows has no such folders.
  const readsAll = process.platform === 'win32' || process.getuid?.() === 0;
  it('keeps no copy when a folder cannot be read', { skip: readsAll }, () => {
    copy('uploads_1');
    chmodSync(media('video'), 0o000);
    try {
      const done = run();
      assert.equal(done.status, 1);
      assert.match(done.stderr, /Not all of the media could be read/);
      assert.deepEqual(copies(), ['uploads_1']);
    } finally {
      chmodSync(media('video'), 0o755);
    }
  });

  it('clears what a night cut short left, and never begins from it', () => {
    copy('uploads_1');
    mkdirSync(inCopies('uploads_2.partial'));
    assert.match(copy('uploads_3'), /3 files, 0 of them new/);
    assert.deepEqual(copies(), ['uploads_1', 'uploads_3']);
  });

  it('says when there is nothing to restore', () => {
    assert.equal(run(['check', join(folder, 'restored')]).status, 1);
  });
});
