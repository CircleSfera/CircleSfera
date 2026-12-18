import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type INestApplication,
  Injectable,
  type OnApplicationShutdown,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STOP_SIGNALS, useShutdownHooks } from './shutdown.config.js';

const steps: string[] = [];
let server: { listening: boolean } | undefined;

// Notes whether the server still takes requests at each step: queue workers
// finish their jobs in onModuleDestroy, and the database and Redis close in
// onApplicationShutdown.
@Injectable()
class Recorder implements OnModuleDestroy, OnApplicationShutdown {
  onModuleDestroy(): void {
    steps.push(`destroy, serving: ${server?.listening}`);
  }

  onApplicationShutdown(signal?: string): void {
    steps.push(`shutdown ${signal}, serving: ${server?.listening}`);
  }
}

type Listener = (signal: NodeJS.Signals) => Promise<void> | void;

function listenersOf(signal: NodeJS.Signals): Listener[] {
  return process.listeners(signal) as Listener[];
}

describe('useShutdownHooks', () => {
  let app: INestApplication;
  let before: Map<NodeJS.Signals, Listener[]>;
  let exit: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    steps.length = 0;
    before = new Map(STOP_SIGNALS.map((s) => [s, listenersOf(s)]));
    exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    const moduleRef = await Test.createTestingModule({
      providers: [Recorder],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    useShutdownHooks(app);
    await app.listen(0, '127.0.0.1');
    server = app.getHttpServer();
  });

  afterEach(async () => {
    // A test that did not stop the app removes what it added.
    for (const signal of STOP_SIGNALS) {
      for (const listener of listenersOf(signal)) {
        if (!before.get(signal)?.includes(listener)) {
          process.removeListener(signal, listener);
        }
      }
    }
    if (app.getHttpServer().listening) await app.close();
    exit.mockRestore();
  });

  function addedListener(signal: NodeJS.Signals): Listener {
    const added = listenersOf(signal).filter(
      (l) => !before.get(signal)?.includes(l),
    );
    expect(added).toHaveLength(1);
    return added[0];
  }

  it.each(STOP_SIGNALS)(
    'on %s serves while the workers finish, then stops taking requests before the connections close, and exits with code 0',
    async (signal) => {
      expect(server?.listening).toBe(true);

      await addedListener(signal)(signal);

      expect(steps).toEqual([
        'destroy, serving: true',
        `shutdown ${signal}, serving: false`,
      ]);
      expect(exit).toHaveBeenCalledWith(0);
    },
  );

  it('listens to SIGTERM and SIGINT', () => {
    for (const signal of STOP_SIGNALS) addedListener(signal);
  });
});

describe('main.ts', () => {
  it('sets up the shutdown hooks before the server listens', () => {
    const main = readFileSync(
      join(import.meta.dirname, '../../main.ts'),
      'utf8',
    );
    const hooks = main.indexOf('useShutdownHooks(app);');
    expect(hooks).toBeGreaterThan(-1);
    expect(hooks).toBeLessThan(main.indexOf('await app.listen('));
  });
});
