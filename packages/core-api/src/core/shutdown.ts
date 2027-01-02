/**
 * How a core-api task stops (#4685). ECS asks with SIGTERM on every deploy and every task it
 * replaces, and kills the process 30 seconds later. The process is the container's first, which
 * Linux does not stop on a signal it has no handler for, so without these handlers the app's own
 * closing never runs.
 */

import type { FastifyBaseLogger, FastifyInstance } from 'fastify';

/** What ECS sends (SIGTERM), and Ctrl+C in a terminal (SIGINT). */
const STOP_SIGNALS = ['SIGTERM', 'SIGINT'] as const;

/** How often a closing server looks for connections that have gone idle. */
const IDLE_CONNECTION_CHECK_MS = 100;

/** What a stop closes: the app, whose `onClose` hooks end everything it started. */
export interface StoppableApp {
  close(): Promise<unknown>;
  readonly log: FastifyBaseLogger;
}

/** The part of Node's `process` a stop uses. */
export interface StoppableProcess {
  on(signal: (typeof STOP_SIGNALS)[number], listener: () => void): unknown;
  exit(code: number): void;
}

/**
 * Closes the app once on the first stop signal, then exits: 0 when it closed, 1 when closing failed
 * or passed `limitMs`, which ends it while the log can still say so. A second signal exits at once.
 */
export function stopOnSignal(app: StoppableApp, limitMs: number, runningProcess: StoppableProcess = process): void {
  let stopping = false;
  const stop = async (signal: string): Promise<void> => {
    if (stopping) {
      app.log.warn({ action: 'shutdown.forced', signal }, 'Told to stop again while stopping; exiting now');
      runningProcess.exit(1);
      return;
    }
    stopping = true;
    app.log.info({ action: 'shutdown.start', signal }, 'Told to stop: closing');
    const limit = setTimeout(() => {
      app.log.error({ action: 'shutdown.timedOut', limitMs }, 'Closing took too long; exiting with work unfinished');
      runningProcess.exit(1);
    }, limitMs);
    try {
      await app.close();
      app.log.info({ action: 'shutdown.finished' }, 'Closed; exiting');
      runningProcess.exit(0);
    } catch (err) {
      app.log.error({ action: 'shutdown.failed', err }, 'Closing failed; exiting');
      runningProcess.exit(1);
    } finally {
      clearTimeout(limit);
    }
  };
  for (const signal of STOP_SIGNALS) runningProcess.on(signal, () => { void stop(signal); });
}

/**
 * Lets a closing server end as soon as its last request is answered. Node closes the connections
 * that are idle when closing starts, but one still answering a request then stays open, idle, for
 * the whole keep-alive time (72 seconds), and the server waits for it.
 */
export function closeConnectionsOnceIdle(app: FastifyInstance): void {
  let check: ReturnType<typeof setInterval> | undefined;
  app.addHook('preClose', (done) => {
    check = setInterval(() => { app.server.closeIdleConnections(); }, IDLE_CONNECTION_CHECK_MS);
    done();
  });
  app.addHook('onClose', (_app, done) => {
    clearInterval(check);
    done();
  });
}
