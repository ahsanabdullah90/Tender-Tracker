/**
 * Time-bomb sweep (audit F-1 / D1-4): moves the clock forward by `TT_TIME_SHIFT_DAYS` days so a test whose
 * fixture date was only "in the future" when it was written fails now instead of next week.
 *
 * Run with `npm run test:timesweep -- 30` (any number of days, default 30). It shifts
 *  - JavaScript `Date` (and `Date.now()`), and
 *  - the modification time `fs.statSync` reports (and `fs.utimesSync` stores, so a time a test sets reads back
 *    unchanged), and
 *  - SQLite's `'now'` (rewritten to `'now','+N days'` in every prepared statement), which a Vitest fake clock
 *    never reaches.
 * `CURRENT_TIMESTAMP` defaults are shifted the same way, so rows the code inserts agree with the shifted `'now'`.
 */
import fs from 'fs';
import Database from 'better-sqlite3';

const days = Number(process.env.TT_TIME_SHIFT_DAYS ?? '30');
if (Number.isFinite(days) && days !== 0) {
  const shiftMs = days * 24 * 60 * 60 * 1000;
  const RealDate = Date;

  class ShiftedDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(RealDate.now() + shiftMs);
      else super(...(args as [string]));
    }
    static override now(): number {
      return RealDate.now() + shiftMs;
    }
  }
  (globalThis as { Date: DateConstructor }).Date = ShiftedDate as unknown as DateConstructor;

  // File times are real while `Date.now()` is shifted, so a file written a moment ago would look `days` old to code
  // that ages files by modification time (the 90-day safety copy rule). Report modification times shifted too.
  const realStatSync = fs.statSync;
  (fs as unknown as { statSync: unknown }).statSync = (...args: unknown[]) => {
    const stats = (realStatSync as (...a: unknown[]) => fs.Stats | undefined)(...args);
    if (stats && typeof stats.mtimeMs === 'number') {
      const mtimeMs = stats.mtimeMs + shiftMs;
      Object.defineProperty(stats, 'mtimeMs', { value: mtimeMs, configurable: true, writable: true });
      Object.defineProperty(stats, 'mtime', { value: new RealDate(mtimeMs), configurable: true, writable: true });
    }
    return stats;
  };

  // A time set by a test or by the app is already in shifted time: store it as real time, so the shift above does not
  // add it a second time.
  const realUtimesSync = fs.utimesSync;
  const toRealTime = (time: fs.TimeLike): Date =>
    new RealDate((time instanceof RealDate ? time.getTime() : Number(time) * 1000) - shiftMs);
  (fs as unknown as { utimesSync: unknown }).utimesSync = (file: fs.PathLike, atime: fs.TimeLike, mtime: fs.TimeLike) =>
    realUtimesSync(file, toRealTime(atime), toRealTime(mtime));

  // CURRENT_TIMESTAMP (column defaults and updates) becomes datetime('now'), then every 'now' gets the shift.
  const rewrite = (sql: string): string =>
    sql
      .replace(/DEFAULT\s+CURRENT_TIMESTAMP/gi, "DEFAULT (datetime('now'))")
      .replace(/CURRENT_TIMESTAMP/gi, "datetime('now')")
      .replace(/'now'/gi, `'now','${days >= 0 ? '+' : ''}${days} days'`);
  const proto = Database.prototype as unknown as {
    prepare: (sql: string) => unknown;
    exec: (sql: string) => unknown;
  };
  const realPrepare = proto.prepare;
  const realExec = proto.exec;
  proto.prepare = function (this: unknown, sql: string) {
    return realPrepare.call(this, rewrite(sql));
  };
  proto.exec = function (this: unknown, sql: string) {
    return realExec.call(this, rewrite(sql));
  };
}
