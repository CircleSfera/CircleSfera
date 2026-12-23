import { type CDPSession, expect, type Page, test } from '@playwright/test';
import es from '../src/locales/es.json' with { type: 'json' };
import { cameraWithScene } from './helpers/camera';
import { prepareAuthenticatedSession } from './helpers/session';

test.use({
  permissions: ['camera', 'microphone'],
  launchOptions: cameraWithScene(),
});

type Message = { name: string; data: unknown };

/**
 * Opens the app on one side of a call, with a connection to the server that
 * is played by the test: what it sends comes out through `onMessage`.
 */
async function openSide(page: Page, onMessage: (message: Message) => void) {
  await prepareAuthenticatedSession(page);
  await page.exposeFunction('toServer', (name: string, data: unknown) =>
    onMessage({ name, data }),
  );
  await page.goto('/');
  await expect(page.locator('#main-content')).toBeVisible();
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { useSocketStore } = await load('/src/stores/socketStore.ts');
    const { useCallStore } = await load('/src/stores/useCallStore.ts');
    const { webrtcService } = await load('/src/services/webrtc.service.ts');
    const { realtimeService } = await load('/src/services/realtime.service.ts');
    // Where there is a server, the app's own connection to it would take the
    // place of the one played here.
    realtimeService.disconnect();
    const listeners = new Map<string, Set<(data: unknown) => void>>();
    const { toServer } = window as never as {
      toServer: (name: string, data: unknown) => void;
    };
    const socket = {
      connected: true,
      id: 'line',
      io: { engine: { close: () => undefined } },
      on: (name: string, run: (data: unknown) => void) =>
        listeners.set(name, (listeners.get(name) ?? new Set()).add(run)),
      off: (name: string, run: (data: unknown) => void) =>
        listeners.get(name)?.delete(run),
      emit: (name: string, data: unknown) =>
        toServer(name, JSON.parse(JSON.stringify(data))),
      timeout: () => ({
        emit: (
          _name: string,
          _data: unknown,
          done: (silence: null, answer: { ok: boolean }) => void,
        ) => done(null, { ok: true }),
      }),
    };
    useSocketStore.setState({ socket });
    Object.assign(window, {
      fromServer: (name: string, data: unknown) => {
        for (const run of listeners.get(name) ?? []) run(data);
      },
      inCall: (remoteUser: object, callType: string) =>
        useCallStore.setState({
          status: 'active',
          remoteUser,
          callType,
          pass: { callId: 'c-1', pass: 'mine' },
        }),
      placeCall: (id: string) => webrtcService.startCall(id, 'video'),
      callState: () => useCallStore.getState().connectionStatus,
    });
  });
}

const run = (page: Page, name: string, ...args: unknown[]) =>
  page.evaluate(
    ([what, with_]) =>
      (window as never as Record<string, (...a: unknown[]) => unknown>)[what](
        ...with_,
      ),
    [name, args] as const,
  );

const lose = (session: CDPSession, packetLoss: number) =>
  session.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 0,
    // Fast, yet a limit: without one the browser takes no packets away.
    downloadThroughput: 10_000_000,
    uploadThroughput: 10_000_000,
    packetLoss,
  });

/** Waits until the other person's picture is seen, and moves. */
async function seesTheOther(page: Page) {
  const theirs = page.locator('video.inset-0');
  const at = () =>
    theirs.evaluate((video: HTMLVideoElement) =>
      video.videoWidth > 0
        ? video.getVideoPlaybackQuality().totalVideoFrames
        : 0,
    );
  await expect.poll(at, { timeout: 20_000 }).toBeGreaterThan(0);
  const before = await at();
  await expect.poll(at, { timeout: 20_000 }).toBeGreaterThan(before + 5);
}

test('a call goes on after the connection between the two is lost for a while', async ({
  context,
  page: ana,
}, info) => {
  test.setTimeout(90_000);
  await ana.setViewportSize({ width: 390, height: 844 });
  const bea = await context.newPage();
  await bea.setViewportSize({ width: 1280, height: 800 });
  // The server between them: hands each what the other says.
  const said: string[] = [];
  const pass = (to: () => Page, fromId: string) => (message: Message) => {
    if (message.name !== 'call:signal') return;
    const { signal } = message.data as { signal: { type: string } };
    if (signal.type === 'offer') said.push(fromId);
    void run(to(), 'fromServer', 'call:signal', { signal, fromId });
  };
  await openSide(
    ana,
    pass(() => bea, 'u-ana'),
  );
  await openSide(
    bea,
    pass(() => ana, 'u-bea'),
  );
  const person = (id: string, username: string) => ({
    id,
    profile: { username, avatar: null },
  });
  await run(ana, 'inCall', person('u-bea', 'bea'), 'video');
  await run(bea, 'inCall', person('u-ana', 'ana'), 'video');
  // From before the call: the browser puts it on connections made after.
  const network = await context.newCDPSession(ana);
  await network.send('Network.enable');
  await lose(network, 0);
  await run(ana, 'placeCall', 'u-bea');

  const connected = async () => {
    for (const page of [ana, bea]) {
      await expect
        .poll(() => run(page, 'callState'), { timeout: 30_000 })
        .toBe('connected');
    }
  };
  await connected();
  for (const page of [ana, bea]) await seesTheOther(page);
  const reconnecting = ana.getByText(es.chat.reconnecting);
  await expect(reconnecting).toHaveCount(0);

  // Nothing of the call gets through on one side.
  await lose(network, 100);
  await expect(reconnecting).toBeVisible({ timeout: 20_000 });
  await expect(bea.getByText(es.chat.reconnecting)).toBeVisible({
    timeout: 20_000,
  });
  for (const [name, page] of [
    ['phone', ana],
    ['desktop', bea],
  ] as const) {
    await page.screenshot({ path: info.outputPath(`${name}.png`) });
  }

  await lose(network, 0);
  await expect(reconnecting).toHaveCount(0, { timeout: 30_000 });
  await connected();
  await expect(bea.getByText(es.chat.reconnecting)).toHaveCount(0);
  for (const page of [ana, bea]) await seesTheOther(page);
  // Only who placed the call looked for the way again.
  expect(said.length).toBeGreaterThan(1);
  expect(new Set(said)).toEqual(new Set(['u-ana']));
});
