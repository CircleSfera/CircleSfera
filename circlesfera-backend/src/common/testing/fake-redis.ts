// In-memory stand-in for the ioredis commands the spam protection uses, for
// unit tests. Expiry is tracked against Date.now(), so fake timers apply.
type Entry = { value: string | Set<string>; expiresAt: number | null };

export class FakeRedis {
  private readonly store = new Map<string, Entry>();
  failing = false;

  private live(key: string): Entry | undefined {
    const entry = this.store.get(key);
    if (entry?.expiresAt !== null && entry && entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    return entry;
  }

  private check(): void {
    if (this.failing) throw new Error('redis down');
  }

  keys(): string[] {
    return [...this.store.keys()].filter((k) => this.live(k));
  }

  async incr(key: string): Promise<number> {
    this.check();
    return this.incrBy(key, 1);
  }

  async incrby(key: string, by: number): Promise<number> {
    this.check();
    return this.incrBy(key, by);
  }

  async decrby(key: string, by: number): Promise<number> {
    this.check();
    return this.incrBy(key, -by);
  }

  async decr(key: string): Promise<number> {
    this.check();
    return this.incrBy(key, -1);
  }

  private incrBy(key: string, by: number): number {
    const entry = this.live(key);
    const next = Number(entry?.value ?? 0) + by;
    this.store.set(key, {
      value: String(next),
      expiresAt: entry?.expiresAt ?? null,
    });
    return next;
  }

  // NX (Redis 7): only a key that has no expiry yet gets one, so a fixed
  // window starts with the first hit and later hits do not move it.
  async expire(key: string, seconds: number, mode?: 'NX'): Promise<number> {
    this.check();
    const entry = this.live(key);
    if (!entry) return 0;
    if (mode === 'NX' && entry.expiresAt !== null) return 0;
    entry.expiresAt = Date.now() + seconds * 1000;
    return 1;
  }

  // Seconds left, rounded to the nearest one as Redis 7 does
  // ((ms + 500) / 1000 in whole numbers: 200 ms gives 0, 1400 ms gives 1);
  // -1 for a key without expiry, -2 for no key.
  async ttl(key: string): Promise<number> {
    const left = await this.pttl(key);
    return left < 0 ? left : Math.floor((left + 500) / 1000);
  }

  // Milliseconds left; -1 for a key without expiry, -2 for no key.
  async pttl(key: string): Promise<number> {
    this.check();
    const entry = this.live(key);
    if (!entry) return -2;
    if (entry.expiresAt === null) return -1;
    return entry.expiresAt - Date.now();
  }

  // Lua cannot run here: a test gives the fake what a script does, in the
  // fake's own commands, and proves the script itself against real Redis.
  private readonly scripts = new Map<
    string,
    (keys: string[], args: string[]) => Promise<unknown>
  >();

  defineScript(
    source: string,
    run: (keys: string[], args: string[]) => Promise<unknown>,
  ): void {
    this.scripts.set(source, run);
  }

  async eval(
    source: string,
    numKeys: number,
    ...rest: (string | number)[]
  ): Promise<unknown> {
    this.check();
    const run = this.scripts.get(source);
    if (!run) throw new Error('FakeRedis: script not defined');
    const values = rest.map(String);
    return run(values.slice(0, numKeys), values.slice(numKeys));
  }

  async get(key: string): Promise<string | null> {
    this.check();
    const entry = this.live(key);
    return typeof entry?.value === 'string' ? entry.value : null;
  }

  async set(
    key: string,
    value: string,
    ...args: (string | number)[]
  ): Promise<'OK' | null> {
    this.check();
    let expiresAt: number | null = null;
    for (let i = 0; i < args.length; i++) {
      if (args[i] === 'EX') expiresAt = Date.now() + Number(args[i + 1]) * 1000;
      if (args[i] === 'PX') expiresAt = Date.now() + Number(args[i + 1]);
    }
    if (args.includes('NX') && this.live(key)) return null;
    this.store.set(key, { value, expiresAt });
    return 'OK';
  }

  async del(key: string): Promise<number> {
    this.check();
    return this.store.delete(key) ? 1 : 0;
  }

  // The value, taken: read and deleted in one step (Redis 6.2).
  async getdel(key: string): Promise<string | null> {
    this.check();
    const entry = this.live(key);
    this.store.delete(key);
    return typeof entry?.value === 'string' ? entry.value : null;
  }

  async exists(key: string): Promise<number> {
    this.check();
    return this.live(key) ? 1 : 0;
  }

  async sadd(key: string, member: string): Promise<number> {
    this.check();
    const entry = this.live(key);
    const set = entry?.value instanceof Set ? entry.value : new Set<string>();
    const added = set.has(member) ? 0 : 1;
    set.add(member);
    this.store.set(key, { value: set, expiresAt: entry?.expiresAt ?? null });
    return added;
  }

  async scard(key: string): Promise<number> {
    this.check();
    const entry = this.live(key);
    return entry?.value instanceof Set ? entry.value.size : 0;
  }

  async smembers(key: string): Promise<string[]> {
    this.check();
    const entry = this.live(key);
    return entry?.value instanceof Set ? [...entry.value] : [];
  }

  multi() {
    const ops: Array<() => Promise<unknown>> = [];
    const queue = (op: () => Promise<unknown>) => {
      ops.push(op);
      return chain;
    };
    const chain = {
      incr: (k: string) => queue(() => this.incr(k)),
      incrby: (k: string, n: number) => queue(() => this.incrby(k, n)),
      expire: (k: string, s: number, mode?: 'NX') =>
        queue(() => this.expire(k, s, mode)),
      sadd: (k: string, m: string) => queue(() => this.sadd(k, m)),
      scard: (k: string) => queue(() => this.scard(k)),
      exec: async (): Promise<[Error | null, unknown][]> => {
        this.check();
        const out: [Error | null, unknown][] = [];
        for (const op of ops) out.push([null, await op()]);
        return out;
      },
    };
    return chain;
  }
}
