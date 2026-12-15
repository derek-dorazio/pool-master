import { z } from 'zod';
import type { FastifyBaseLogger } from 'fastify';
import { mockFn } from './mock-fn';

/**
 * `fakeLogger()` — a whole `FastifyBaseLogger` of `jest.fn()`s (#345 Phase 2 PR 3).
 *
 * Before this, eight test files each wrote a local `createLogger()` returning four to six
 * `jest.fn()`s and handed it to the service as `createLogger() as any` — 47 casts, each of
 * which hid that the double was not a logger. A service that called `logger.trace` or
 * `logger.child` would have compiled against it and failed at run time.
 *
 * The literal below is typed `jest.Mocked<FastifyBaseLogger>` and NOT cast, so a method the
 * interface adds is a compile error here, once, the same way `repo-fakes.ts` works for ports.
 * It satisfies every narrower logger type the services declare (`Pick<FastifyBaseLogger, ...>`)
 * as well, and each method stays a `jest.Mock` for `toHaveBeenCalledWith` and `.mock.calls`.
 *
 * `child()` returns the same fake, so a log written through a child logger is asserted on
 * the parent.
 */
export function fakeLogger(): jest.Mocked<FastifyBaseLogger> {
  const logger: jest.Mocked<FastifyBaseLogger> = {
    level: 'info',
    trace: jest.fn(),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    fatal: jest.fn(),
    silent: jest.fn(),
    child: mockFn<FastifyBaseLogger['child']>(() => logger),
  };
  return logger;
}

/** One structured log line's fields as the services write them: `logger.info({ action, data }, message)`. */
const LogEntrySchema = z.looseObject({
  action: z.string().optional(),
  data: z.looseObject({}).optional(),
});
export type LogEntry = z.infer<typeof LogEntrySchema>;

/** A logger method's double, whose calls' first argument is the log line's fields. */
type LogMethodDouble = { mock: { calls: ReadonlyArray<readonly unknown[]> } };

/**
 * The fields of a log line, or undefined for a line written as a bare message. A fields object
 * that does not parse throws, so an "is not logged" assertion cannot pass by skipping it.
 */
function fieldsOf(first: unknown): LogEntry | undefined {
  if (typeof first !== 'object' || first === null) return undefined;
  return LogEntrySchema.parse(first);
}

/**
 * The fields of each line a logger method wrote with a fields object (#2935), parsed rather than
 * cast: `FastifyBaseLogger`'s overloads type a call's first argument `unknown`. A line written as
 * a bare message has no fields and is left out.
 */
export function loggedEntries(method: LogMethodDouble): LogEntry[] {
  return method.mock.calls.flatMap(([first]) => {
    const fields = fieldsOf(first);
    return fields ? [fields] : [];
  });
}

/** The calls of a logger method whose fields name `action`, each with its message. */
export function callsLogging<C extends readonly unknown[]>(method: { mock: { calls: readonly C[] } }, action: string): C[] {
  return method.mock.calls.filter(([first]) => fieldsOf(first)?.action === action);
}

/**
 * A hand-made request's loggers: Fastify's own `log` and the context logger the app's request
 * logging plugin sets on every request (#3313), the same fake for both.
 */
export function requestLoggers(logger: jest.Mocked<FastifyBaseLogger> = fakeLogger()): { log: jest.Mocked<FastifyBaseLogger>; contextLogger: jest.Mocked<FastifyBaseLogger> } {
  return { log: logger, contextLogger: logger };
}
