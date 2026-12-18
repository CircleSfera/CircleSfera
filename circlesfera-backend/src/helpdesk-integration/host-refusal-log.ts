import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';

/** Why a call was refused, as the log names it: never what it carried. */
export type HostRefusal =
  | 'organization'
  | 'no-signature'
  | 'no-body'
  | 'malformed'
  | 'stale'
  | 'mismatch'
  | 'replay';

/** How long refusals of one kind are counted before one line says how many. */
export const REFUSAL_LOG_WINDOW_MS = 60_000;

/**
 * The log of the calls the Help Desk's routes refused, kept small whatever
 * comes in: anyone can send unsigned calls, and the routes take many a
 * minute for the Help Desk. The first refusal of a kind opens a window of a
 * minute; the refusals of that kind are counted in it, and one line at its
 * end says the kind and how many. At most one line per kind per minute, in
 * this process. Never a header, a body or a contract's data.
 */
@Injectable()
export class HostRefusalLog implements OnModuleDestroy {
  private readonly logger = new Logger('HelpdeskHost');
  private readonly counts = new Map<HostRefusal, number>();
  private readonly windows = new Map<HostRefusal, NodeJS.Timeout>();

  note(kind: HostRefusal): void {
    this.counts.set(kind, (this.counts.get(kind) ?? 0) + 1);
    if (this.windows.has(kind)) return;
    const window = setTimeout(() => this.write(kind), REFUSAL_LOG_WINDOW_MS);
    // A window still open never keeps the process alive.
    window.unref();
    this.windows.set(kind, window);
  }

  /** Writes what every open window counted so far, and closes them. */
  flush(): void {
    for (const kind of [...this.counts.keys()]) this.write(kind);
  }

  // What was counted is written when the application stops, not lost.
  onModuleDestroy(): void {
    this.flush();
  }

  private write(kind: HostRefusal): void {
    clearTimeout(this.windows.get(kind));
    this.windows.delete(kind);
    const count = this.counts.get(kind) ?? 0;
    this.counts.delete(kind);
    if (count > 0) {
      this.logger.warn(`Help Desk calls refused as ${kind}: ${count}`);
    }
  }
}
