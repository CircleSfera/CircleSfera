import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const SCENE = path.join(
  import.meta.dirname,
  '..',
  'fixtures',
  'camera-9x16.jpg',
);

/**
 * How to start the browser with a camera that sees a drawn scene, so that
 * what is recorded looks like a real clip and not like a test pattern. The
 * browser takes the camera from a file of pictures one after the other,
 * made here from a single one.
 */
export function cameraWithScene(): { args: string[] } {
  const picture = fs.readFileSync(SCENE);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'circlesfera-camera-'));
  process.once('exit', () =>
    fs.rmSync(folder, { recursive: true, force: true }),
  );
  const film = path.join(folder, 'scene.mjpeg');
  fs.writeFileSync(film, Buffer.concat(Array(10).fill(picture)));
  return {
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-video-capture=${film}`,
    ],
  };
}
