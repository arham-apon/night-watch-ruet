import type { AppConfig } from '../config.js';
import type { DB } from '../db/client.js';
import type { Repo } from '../db/repo.js';
import { log } from '../log.js';
import { ApiError } from '../validation/validate.js';
import type { CompileResult } from './compiler/index.js';
import { processEventTxn } from './processor.js';
import type { HttpResult, NormEvent, RulesetIn } from './types.js';

export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const h = setTimeout(fn, ms);
    h.unref?.();
    return h;
  },
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
};

interface Pending {
  seq: number;
  canon: string;
  event: NormEvent;
  precompiled?: Promise<CompileResult>;
  waiters: Array<(r: HttpResult) => void>;
  arrivedAt: number;
}

interface Runtime {
  sessionId: string;
  gapTimeoutMs: number;
  /** Lowest seq neither completed nor given up. */
  nextSeq: number;
  inFlight: Pending | null;
  buffer: Map<number, Pending>;
  /** seq → clock deadline (D7: shared detection time). */
  missingDeadline: Map<number, number>;
  timer: unknown;
  pumping: boolean;
  chain: Promise<void>;
  lastActivity: number;
}

export interface SequencerDeps {
  db: DB;
  repo: Repo;
  cfg: AppConfig;
  clock: Clock;
  compile: (rules: RulesetIn) => Promise<CompileResult>;
}

const err = (status: number, code: 'PAYLOAD_MISMATCH' | 'STALE_SEQ'): HttpResult => ({
  status,
  body: new ApiError(status, code).body,
});

export class Sequencer {
  private runtimes = new Map<string, Runtime>();
  private watchdog: NodeJS.Timeout | null = null;

  constructor(private readonly d: SequencerDeps) {}

  startWatchdog(intervalMs = 500): void {
    if (this.watchdog) return;
    this.watchdog = setInterval(() => this.runWatchdog(), intervalMs);
    this.watchdog.unref?.();
  }

  stop(): void {
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
    for (const rt of this.runtimes.values()) if (rt.timer) this.d.clock.clearTimeout(rt.timer);
  }

  /** A SESSION_START that is accepted but not yet applied (compiling or in flight). */
  pendingStart(sessionId: string): NormEvent | undefined {
    const rt = this.runtimes.get(sessionId);
    if (!rt) return undefined;
    if (rt.inFlight?.event.type === 'SESSION_START') return rt.inFlight.event;
    const p = rt.buffer.get(1);
    return p?.event.type === 'SESSION_START' ? p.event : undefined;
  }

  /** Step E plus ordering. Resolves with the event's own response. */
  submit(e: NormEvent, canon: string): Promise<HttpResult> {
    const rt = this.runtime(e);
    rt.lastActivity = this.d.clock.now();

    const stored = this.d.repo.getDelivery(e.sessionId, e.seq);
    if (stored) {
      return Promise.resolve(
        stored.payload_canonical === canon
          ? { status: stored.status_code, body: stored.response_json }
          : err(409, 'PAYLOAD_MISMATCH'),
      );
    }
    const pending = rt.inFlight?.seq === e.seq ? rt.inFlight : rt.buffer.get(e.seq);
    if (pending) {
      if (pending.canon !== canon) return Promise.resolve(err(409, 'PAYLOAD_MISMATCH'));
      return new Promise((res) => pending.waiters.push(res));
    }
    if (e.seq < rt.nextSeq) return Promise.resolve(err(409, 'STALE_SEQ'));

    const p: Pending = { seq: e.seq, canon, event: e, waiters: [], arrivedAt: this.d.clock.now() };
    const promise = new Promise<HttpResult>((res) => p.waiters.push(res));
    if (e.type === 'SESSION_START' || e.type === 'RULES_UPDATE') {
      const rules = (e.type === 'SESSION_START'
        ? (e.raw.config as { rules: RulesetIn }).rules
        : e.raw.rules) as RulesetIn;
      p.precompiled = this.d.compile(rules); // eager: runs even while parked
      p.precompiled.catch(() => undefined);
    }
    rt.buffer.set(e.seq, p);
    this.noteGaps(rt);
    this.pump(rt);
    return promise;
  }

  private runtime(e: NormEvent): Runtime {
    let rt = this.runtimes.get(e.sessionId);
    if (rt) return rt;
    const row = this.d.repo.getSession(e.sessionId);
    const gap = row
      ? row.gap_timeout_ms
      : Number((e.raw.config as { gap_timeout_ms?: number } | undefined)?.gap_timeout_ms ?? 1500);
    rt = {
      sessionId: e.sessionId,
      gapTimeoutMs: gap,
      nextSeq: row ? row.next_expected_seq : 1,
      inFlight: null,
      buffer: new Map(),
      missingDeadline: new Map(),
      timer: null,
      pumping: false,
      chain: Promise.resolve(),
      lastActivity: this.d.clock.now(),
    };
    this.runtimes.set(e.sessionId, rt);
    return rt;
  }

  private noteGaps(rt: Runtime): void {
    if (rt.buffer.size === 0) return;
    const maxBuffered = Math.max(...rt.buffer.keys());
    const now = this.d.clock.now();
    for (let m = rt.nextSeq; m < maxBuffered; m++) {
      if (!rt.buffer.has(m) && rt.inFlight?.seq !== m && !rt.missingDeadline.has(m))
        rt.missingDeadline.set(m, now + rt.gapTimeoutMs);
    }
    this.armTimer(rt);
  }

  private armTimer(rt: Runtime): void {
    if (rt.timer) this.d.clock.clearTimeout(rt.timer);
    rt.timer = null;
    const h = rt.nextSeq;
    const deadline = rt.missingDeadline.get(h);
    if (rt.inFlight === null && !rt.buffer.has(h) && deadline !== undefined) {
      rt.timer = this.d.clock.setTimeout(() => this.onGapTimer(rt), Math.max(0, deadline - this.d.clock.now()));
    }
  }

  private onGapTimer(rt: Runtime, now = this.d.clock.now()): void {
    rt.timer = null;
    while (rt.inFlight === null && !rt.buffer.has(rt.nextSeq)) {
      const deadline = rt.missingDeadline.get(rt.nextSeq);
      if (deadline === undefined || deadline > now) break;
      this.giveUp(rt, rt.nextSeq);
    }
    this.pump(rt);
    this.armTimer(rt);
  }

  private giveUp(rt: Runtime, seq: number): void {
    const { repo, db } = this.d;
    db.transaction(() => {
      repo.insertSkipped(rt.sessionId, seq);
      repo.setNextSeq(rt.sessionId, seq + 1);
    }).immediate();
    log.info('gave up on missing seq', { session: rt.sessionId, seq });
    rt.missingDeadline.delete(seq);
    rt.nextSeq = seq + 1;
  }

  private pump(rt: Runtime): void {
    if (rt.pumping || !rt.buffer.has(rt.nextSeq)) return;
    rt.pumping = true;
    rt.chain = rt.chain
      .then(async () => {
        while (rt.buffer.has(rt.nextSeq)) {
          const p = rt.buffer.get(rt.nextSeq)!;
          rt.buffer.delete(p.seq);
          rt.inFlight = p;
          rt.missingDeadline.delete(p.seq);
          if (rt.timer) {
            this.d.clock.clearTimeout(rt.timer);
            rt.timer = null;
          }
          let result: HttpResult;
          try {
            const compiled = p.precompiled ? await p.precompiled : undefined;
            result = processEventTxn(this.d.db, this.d.repo, this.d.cfg, p.event, p.canon, compiled);
            rt.nextSeq = p.seq + 1;
          } catch (e) {
            log.error('event processing failed; giving up its seq', {
              session: rt.sessionId,
              seq: p.seq,
              error: String((e as Error)?.stack ?? e),
            });
            result = { status: 500, body: '{"error":"INTERNAL"}' };
            try {
              this.giveUp(rt, p.seq);
            } catch {
              rt.nextSeq = p.seq + 1;
            }
          }
          rt.inFlight = null;
          for (const w of p.waiters) w(result);
        }
      })
      .catch((e) => log.error('pump failure', { error: String(e) }))
      .finally(() => {
        rt.pumping = false;
        this.armTimer(rt);
        if (rt.buffer.has(rt.nextSeq)) this.pump(rt);
      });
  }

  /** Forces progress if a waiter has been parked for WATCHDOG_MS (should never fire). */
  runWatchdog(): void {
    const now = this.d.clock.now();
    for (const [sid, rt] of this.runtimes) {
      if (rt.buffer.size === 0 && rt.inFlight === null) {
        if (now - rt.lastActivity > 10 * 60 * 1000) this.runtimes.delete(sid);
        continue;
      }
      if (rt.inFlight !== null) continue;
      const oldest = Math.min(...[...rt.buffer.values()].map((p) => p.arrivedAt));
      if (now - oldest < this.d.cfg.watchdogMs) continue;
      log.error('watchdog forcing progress', { session: sid, nextSeq: rt.nextSeq });
      const minBuffered = Math.min(...rt.buffer.keys());
      while (rt.nextSeq < minBuffered) this.giveUp(rt, rt.nextSeq);
      this.pump(rt);
      this.armTimer(rt);
    }
  }
}
