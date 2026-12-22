import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Controller, Get, UseGuards } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Throttle, ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { RequestThrottlerGuard } from '../guards/request-throttler.guard.js';

// The throttler guard is registered for the whole application. A controller
// or a route that adds it again runs it twice, and each run counts the
// request against the same limit: a route allowing 5 a minute would refuse
// the third. Each limit must be counted once per request.

const SRC = join(import.meta.dirname, '..', '..');

function controllerFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.controller.ts'))
    .map((file) => join(dir, file));
}

function guardsOf(target: object): unknown[] {
  return (Reflect.getMetadata(GUARDS_METADATA, target) as unknown[]) ?? [];
}

/** The throttler guard, or a guard built on it, given as a class or an instance. */
function throttles(guards: unknown[]): boolean {
  return guards.some(
    (guard) =>
      guard instanceof ThrottlerGuard ||
      (typeof guard === 'function' &&
        (guard === ThrottlerGuard ||
          guard.prototype instanceof ThrottlerGuard)),
  );
}

@Controller('once')
class OnceController {
  @Get()
  @Throttle({ short: { limit: 5, ttl: 60_000 } })
  hit() {
    return 'ok';
  }
}

@Controller('twice')
@UseGuards(ThrottlerGuard)
class TwiceController {
  @Get()
  @Throttle({ short: { limit: 5, ttl: 60_000 } })
  hit() {
    return 'ok';
  }
}

/** How many of ten requests in a row the route lets through. */
async function admitted(path: string): Promise<number> {
  const moduleRef = await Test.createTestingModule({
    imports: [
      ThrottlerModule.forRoot([{ name: 'short', ttl: 1_000, limit: 100 }]),
    ],
    controllers: [OnceController, TwiceController],
    // The one the application registers.
    providers: [{ provide: APP_GUARD, useClass: RequestThrottlerGuard }],
  }).compile();
  const app = moduleRef.createNestApplication();
  await app.init();
  try {
    let passed = 0;
    for (let i = 0; i < 10; i++) {
      const res = await request(app.getHttpServer()).get(path);
      if (res.status === 200) passed++;
    }
    return passed;
  } finally {
    await app.close();
  }
}

describe('throttler guard', () => {
  it('lets a route have its whole limit only when the guard runs once', async () => {
    expect(await admitted('/once')).toBe(5);
    // Added again on the controller, every request counts twice.
    expect(await admitted('/twice')).toBe(2);
  });

  it('is registered once, for the whole application', () => {
    const appModule = readFileSync(join(SRC, 'app.module.ts'), 'utf8');
    expect(appModule).toMatch(
      /provide:\s*APP_GUARD,\s*useClass:\s*RequestThrottlerGuard/,
    );
    expect(throttles([RequestThrottlerGuard])).toBe(true);
  });

  it('is not added again by any controller or route', async () => {
    const files = controllerFiles(SRC);
    expect(files.length).toBeGreaterThan(0);

    const twice: string[] = [];
    for (const file of files) {
      const exported: Record<string, unknown> = await import(
        pathToFileURL(file).href
      );
      for (const [name, value] of Object.entries(exported)) {
        if (typeof value !== 'function') continue;
        const where = `${relative(SRC, file).replaceAll('\\', '/')} ${name}`;
        if (throttles(guardsOf(value))) twice.push(where);
        // Routes defined on the class and on any class it extends.
        let proto = (value as { prototype?: object }).prototype;
        while (proto && proto !== Object.prototype) {
          for (const method of Object.getOwnPropertyNames(proto)) {
            if (method === 'constructor') continue;
            const handler = (proto as Record<string, unknown>)[method];
            if (typeof handler === 'function' && throttles(guardsOf(handler))) {
              twice.push(`${where}.${method}`);
            }
          }
          proto = Object.getPrototypeOf(proto);
        }
      }
    }

    expect(twice).toEqual([]);
  }, 120_000);
});
