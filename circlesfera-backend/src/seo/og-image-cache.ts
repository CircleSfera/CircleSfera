// The card images drawn by this server, kept in its own memory: never in the
// shared Redis, which the queues need and which anyone asking for many cards
// could otherwise fill. Bounded by the bytes and the number of cards it
// holds; the least recently used goes first, and each is kept a while only.
// `null` is kept for a picture that could not be drawn.
export class OgImageCache {
  private readonly entries = new Map<
    string,
    { image: Buffer | null; size: number; expires: number }
  >();
  private bytes = 0;

  constructor(
    private readonly maxBytes: number,
    private readonly maxEntries: number,
    private readonly ttlMs: number,
  ) {}

  /** The card kept under `key`, `null` if it could not be drawn, or undefined. */
  get(key: string): Buffer | null | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expires <= Date.now()) {
      this.remove(key);
      return undefined;
    }
    // Used now: last to go.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.image;
  }

  set(key: string, image: Buffer | null): void {
    const size = key.length + (image?.length ?? 0);
    this.remove(key);
    // A card larger than the whole cache is not kept.
    if (size > this.maxBytes) return;
    this.entries.set(key, { image, size, expires: Date.now() + this.ttlMs });
    this.bytes += size;
    while (this.bytes > this.maxBytes || this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value as string;
      this.remove(oldest);
    }
  }

  /** How many cards and bytes are kept. */
  get usage(): { entries: number; bytes: number } {
    return { entries: this.entries.size, bytes: this.bytes };
  }

  private remove(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.bytes -= entry.size;
  }
}
