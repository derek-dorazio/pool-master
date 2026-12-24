/**
 * Fails the test during which the app's client refused a write (#3697; rules/testing-rules.md §9A
 * *A refused write fails its test*).
 *
 * The client reports a write made with no unit of work open before it throws
 * (`unitOfWork.writeOutside`, to the sink `logUnitOfWorkFailuresTo` names). A `catch` in the app
 * that absorbs the error would otherwise let the test pass with the write silently missing. This
 * file is in the integration suite's `setupFilesAfterEnv`, so every file has it and none can leave
 * it out: it listens on whatever sink is named (the test app's logger, a test's own fake), so
 * naming another sink does not turn it off.
 *
 * A refusal is charged to the test running when it fired. One fired by work that outlives its test
 * (a timer, a queued callback) is still in the list at the next test's end, which fails, or at the
 * file's end, which fails the file: none is dropped between tests.
 */
import * as unitOfWorkModule from '../../packages/core-api/src/core/unit-of-work';
import type { UnitOfWorkFailureLog } from '../../packages/core-api/src/core/unit-of-work';

/** A refused write: the Prisma model (`$raw` for a raw statement), the method, and where it was called. */
export interface RefusedWrite {
  model: string;
  operation: string;
  stack: string;
}

const REFUSED_ACTION = 'unitOfWork.writeOutside';
const refused: RefusedWrite[] = [];

function refusedWriteOf(err: unknown): RefusedWrite {
  const text = (key: string): string => {
    const value: unknown = typeof err === 'object' && err !== null ? Reflect.get(err, key) : undefined;
    return typeof value === 'string' ? value : 'unknown';
  };
  return { model: text('model'), operation: text('operation'), stack: text('stack') };
}

/** `log`, with each refused write also noted here. */
function hearing(log: UnitOfWorkFailureLog): UnitOfWorkFailureLog {
  return {
    error(bindings, message) {
      if (bindings.action === REFUSED_ACTION) refused.push(refusedWriteOf(bindings.err));
      log.error(bindings, message);
    },
    warn(bindings, message) {
      log.warn(bindings, message);
    },
  };
}

const nameSink = unitOfWorkModule.logUnitOfWorkFailuresTo;
// Every later naming of the sink (the app at start-up, a test of what the unit reports) is heard too.
const hooked = Reflect.set(unitOfWorkModule, 'logUnitOfWorkFailuresTo', (log: UnitOfWorkFailureLog) => { nameSink(hearing(log)); });
// A module whose export cannot be replaced would leave the app's sink unheard, silently: refuse to run instead.
if (!hooked || unitOfWorkModule.logUnitOfWorkFailuresTo === nameSink) throw new Error('refused-write-collector could not hook logUnitOfWorkFailuresTo');
nameSink(hearing({ error: () => undefined, warn: () => undefined }));

function failOnRefusedWrites(when: string): void {
  const fired = refused.splice(0);
  if (fired.length === 0) return;
  const lines = fired.map((write) => `${write.model}.${write.operation}\n${write.stack}`);
  throw new Error(`${fired.length} write(s) were refused with no unit of work open ${when}. A write runs in its caller's unit of work (rules/testing-rules.md §9A):\n\n${lines.join('\n\n')}`);
}

afterEach(() => { failOnRefusedWrites('during this test, or in work an earlier test left running'); });
afterAll(() => { failOnRefusedWrites('after the file\'s last test, in work a test left running'); });

/**
 * For a test of the guard itself, and nothing else: runs `work`, which must make the client
 * refuse exactly the one write named, and takes that refusal off the list. Any other refusal, a
 * second one, or none fails. `work` settles either way; what it threw is answered, so the test
 * asserts on the error too.
 */
export async function expectingRefusedWrite(expected: { model: string; operation: string }, work: () => unknown): Promise<unknown> {
  const before = refused.length;
  let thrown: unknown;
  try {
    await work();
  } catch (error) {
    thrown = error;
  }
  const fired = refused.splice(before);
  const named = fired.map((write) => `${write.model}.${write.operation}`);
  if (named.length !== 1 || named[0] !== `${expected.model}.${expected.operation}`) {
    throw new Error(`Expected the client to refuse exactly ${expected.model}.${expected.operation}; it refused: ${named.length === 0 ? 'nothing' : named.join(', ')}`);
  }
  return thrown;
}
