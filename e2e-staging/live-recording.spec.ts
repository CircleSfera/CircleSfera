import { expect, test } from '@playwright/test';
import { HOST, signIn } from './session.js';

// A broadcast on this environment is recorded and becomes its host's replay,
// as one video too, and a post once they share it.
// The recorder writes its file in a folder the backend then reads: a folder
// the recorder cannot write in leaves every recording FAILED.
test('a broadcast is recorded and its host shares it as a post', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const host = await signIn(browser, HOST);
  // A broadcast left open by an earlier run is ended first.
  await host.post('/live/end');

  let streamId = '';
  let postId = '';
  host.page.on('response', async (response) => {
    if (response.url().endsWith('/api/v1/live/start') && response.ok()) {
      streamId = ((await response.json()) as { stream: { id: string } }).stream
        .id;
    }
  });

  await host.page.goto('/live/broadcast');
  await host.page.getByRole('button', { name: 'Go live' }).click();
  const end = host.page.getByRole('button', { name: 'End livestream' });
  await end.waitFor({ timeout: 30_000 });
  // Long enough for the recorder to join and write both tracks.
  await host.page.waitForTimeout(15_000);
  await end.click();
  await host.page
    .getByRole('dialog')
    .getByRole('button', { name: 'End livestream' })
    .click();
  await expect(
    host.page.getByRole('heading', { name: 'Your live has ended' }),
  ).toBeVisible({ timeout: 30_000 });
  expect(streamId).not.toBe('');

  try {
    await expect
      .poll(
        async () => {
          const recording = (await (
            await host.get(`/live-recordings/${streamId}`)
          ).json()) as { recordingStatus: string };
          return recording.recordingStatus;
        },
        { timeout: 240_000, intervals: [5_000] },
      )
      .toMatch(/^(READY|FAILED|SKIPPED_LIMIT|NONE)$/);

    const recording = (await (
      await host.get(`/live-recordings/${streamId}`)
    ).json()) as {
      recordingStatus: string;
      recordingDurationMs: number | null;
      replayUrl: string | null;
      audience?: string;
    };
    expect(recording.recordingStatus).toBe('READY');
    expect(recording.replayUrl).toBeTruthy();
    expect(recording.recordingDurationMs ?? 0).toBeGreaterThan(5_000);
    // On a pull request this environment still runs the version before it,
    // which may not share recordings yet. After a deploy it always does.
    if (
      process.env.GITHUB_EVENT_NAME === 'pull_request' &&
      recording.audience === undefined
    ) {
      return;
    }
    const video = `${recording.replayUrl?.replace('/master.m3u8', '')}.mp4`;
    expect((await host.page.request.get(video)).ok()).toBe(true);

    const shared = await host.post(`/live-recordings/${streamId}/publish`);
    expect(shared.ok()).toBe(true);
    postId = ((await shared.json()) as { postId: string }).postId;
    const post = (await (await host.get(`/posts/${postId}`)).json()) as {
      type: string;
      media: { standardUrl: string | null }[];
    };
    expect(post.type).toBe('FRAME');
    expect(post.media[0].standardUrl).toBe(recording.replayUrl);
  } finally {
    // Each run leaves nothing behind on the Test Account.
    if (postId) await host.delete(`/posts/${postId}`);
    else await host.delete(`/live-recordings/${streamId}`);
    await host.context.close();
  }
});
