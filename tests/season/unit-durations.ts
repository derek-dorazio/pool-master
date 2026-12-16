/**
 * How long the season server's units of work ran, and which ended on a lock (#3071): read from
 * the app's own log lines, which the harness takes from the server child's output. Report only;
 * nothing here fails a run. The table goes on #3071, and any job type over 60 s gets a ticket of
 * its own to split by fan-out.
 *
 * - The longest unit per job type: `backgroundJobs.succeeded` and `backgroundJobs.discarded` carry
 *   the job's type and the run's `durationMs`.
 * - Units that ended in a lock timeout, by how: a lock read (`BUSY_TRY_AGAIN`, which the app maps by
 *   code) or a model call (a 500 whose error names Postgres `55P03`; Prisma 6 gives such a call no
 *   code, so this report, and only this report, reads the message). A model call here is fixed by a
 *   lock read at the start of its unit (`RowLocks`), never by matching text in the app.
 */

import { z } from 'zod';

/** Pino's numeric levels, by the names `LOG_LEVEL` takes. */
export const LOG_LEVELS: ReadonlyMap<string, number> = new Map([['trace', 10], ['debug', 20], ['info', 30], ['warn', 40], ['error', 50], ['fatal', 60]]);

/** The fields of an app log record this report reads; the rest are dropped. */
const LogLineSchema = z.object({
  action: z.string().optional(),
  errorCode: z.string().optional(),
  statusCode: z.number().optional(),
  err: z.object({ message: z.string().optional() }).optional(),
  data: z.object({ type: z.string().optional(), durationMs: z.number().optional(), error: z.string().optional() }).optional(),
});

const LOCK_TIMEOUT = /55P03|lock timeout/;

export class UnitDurations {
  private readonly longest = new Map<string, number>();
  private readonly lockTimeouts = { jobLockRead: 0, jobModelCall: 0, routeLockReadOrConnection: 0, routeModelCall: 0 };

  /** One line of the server's output; a line that is not a log record is ignored. */
  record(line: string): void {
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      return;
    }
    const read = LogLineSchema.safeParse(json);
    if (!read.success) return;
    const parsed = read.data;
    const { action, data } = parsed;
    if ((action === 'backgroundJobs.succeeded' || action === 'backgroundJobs.discarded') && data?.type && typeof data.durationMs === 'number') {
      this.longest.set(data.type, Math.max(this.longest.get(data.type) ?? 0, data.durationMs));
    }
    if ((action === 'backgroundJobs.retry' || action === 'backgroundJobs.failed') && data?.error) {
      if (data.error.includes('BUSY_TRY_AGAIN') || data.error.includes('The server is busy')) this.lockTimeouts.jobLockRead += 1;
      else if (LOCK_TIMEOUT.test(data.error)) this.lockTimeouts.jobModelCall += 1;
    }
    if (action === 'http.request.failed.unexpected' || action === 'http.request.failed.expected') {
      if (parsed.errorCode === 'BUSY_TRY_AGAIN') this.lockTimeouts.routeLockReadOrConnection += 1;
      else if (parsed.statusCode === 500 && LOCK_TIMEOUT.test(parsed.err?.message ?? '')) this.lockTimeouts.routeModelCall += 1;
    }
  }

  /** The report, longest first: a Markdown table ready for the ticket. */
  report(): string {
    const rows = [...this.longest.entries()].sort(([, left], [, right]) => right - left)
      .map(([type, ms]) => `| ${type} | ${(ms / 1000).toFixed(1)} |${ms > 60_000 ? ' over 60 s |' : ' |'}`);
    const { jobLockRead, jobModelCall, routeLockReadOrConnection, routeModelCall } = this.lockTimeouts;
    return [
      'Longest unit of work per job type (season suite, #3071)',
      '',
      '| Job type | Longest (s) | |',
      '|---|---|---|',
      ...rows,
      '',
      'Units that ended in a lock timeout',
      '',
      '| Where | Lock read or connection wait (BUSY_TRY_AGAIN) | Model call (500) |',
      '|---|---|---|',
      `| Job attempts | ${String(jobLockRead)} | ${String(jobModelCall)} |`,
      `| Routes | ${String(routeLockReadOrConnection)} | ${String(routeModelCall)} |`,
    ].join('\n');
  }
}

/** The run's one report, kept across the server's restarts. */
export const unitDurations = new UnitDurations();
