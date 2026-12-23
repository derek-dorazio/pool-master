/**
 * The unit of work's in-process rules (#3005), over a stand-in client: what runs after a commit and
 * after a rollback, what a client hands out with no unit open, and what a savepoint undoes. That
 * the rows themselves commit together is the integration suite's (`unit-of-work.integration.ts`).
 */
import type { PrismaClient } from '@prisma/client';
import {
  afterCommit, afterUnitOfWork, inUnitOfWork, JOB_UNIT_OF_WORK, keepWhateverTheOutcome, logUnitOfWorkFailuresTo, mayFailOnConstraint,
  outsideUnitOfWork, storeFromRead, unitOfWork, unitOfWorkClient, writesCommitOneByOne,
} from '../../../packages/core-api/src/core/unit-of-work';
import { asPrismaClient } from '../../support/prisma-double';
import { leavingTheProcess } from '../../../packages/core-api/src/core/outbound';

/** A client whose transaction runs its work on `tx` and records each statement and model call, by where it ran. */
function standInClient() {
  const calls: string[] = [];
  const model = (where: string) => ({
    findMany: () => { calls.push(`${where} read`); return Promise.resolve([]); },
    deleteMany: () => { calls.push(`${where} write`); return Promise.resolve({ count: 0 }); },
  });
  const raw = (where: string) => (strings: TemplateStringsArray) => { calls.push(`${where} ${strings[0].trim().split(' ').slice(0, 3).join(' ')}`); return Promise.resolve(0); };
  const tx = { league: model('tx'), $queryRaw: raw('tx'), $executeRaw: raw('tx') };
  const base = {
    league: model('base'),
    $queryRaw: raw('base'),
    $executeRaw: raw('base'),
    $transaction: async (work: ReadonlyArray<Promise<unknown>> | ((client: typeof tx) => Promise<unknown>)) => {
      if (typeof work !== 'function') return Promise.all(work);
      calls.push('begin');
      try {
        const result: unknown = await work(tx);
        calls.push('commit');
        return result;
      } catch (error) {
        calls.push('rollback');
        throw error;
      }
    },
  };
  return { client: asPrismaClient(base), calls };
}

const run = <T>(client: PrismaClient, work: () => Promise<T>) => unitOfWork(client, work, JOB_UNIT_OF_WORK);

describe('a unit of work\'s hooks', () => {
  it('runs an afterCommit hook once the unit commits, after an afterUnitOfWork hook, and at once when no unit is open', async () => {
    const { client, calls } = standInClient();

    await run(client, async () => {
      afterCommit(() => calls.push('after commit'));
      afterUnitOfWork(() => calls.push('after end'));
      calls.push(`in unit: ${String(inUnitOfWork())}`);
    });
    afterCommit(() => calls.push('after commit, no unit'));
    afterUnitOfWork(() => calls.push('after end, no unit'));

    expect(calls).toEqual(['begin', 'tx SELECT set_config(\'lock_timeout\',', 'in unit: true', 'commit', 'after end', 'after commit', 'after commit, no unit', 'after end, no unit']);
    expect(inUnitOfWork()).toBe(false);
  });

  it('never runs an afterCommit hook of a unit that rolls back, and still runs its afterUnitOfWork hook', async () => {
    const { client, calls } = standInClient();

    await expect(run(client, async () => {
      afterCommit(() => calls.push('after commit'));
      afterUnitOfWork(() => calls.push('after end'));
      throw new Error('the work fails');
    })).rejects.toThrow('the work fails');

    expect(calls.slice(-2)).toEqual(['rollback', 'after end']);
  });

  it('reports a hook that throws and still runs the hooks after it, answering the work\'s result', async () => {
    const { client, calls } = standInClient();
    const error = jest.fn();
    logUnitOfWorkFailuresTo({ error });

    await expect(run(client, async () => {
      afterCommit(() => { throw new Error('the purge fails'); });
      afterCommit(() => calls.push('second hook'));
      return 'answered';
    })).resolves.toBe('answered');

    expect(calls.at(-1)).toBe('second hook');
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ action: 'unitOfWork.afterCommit.failed' }), expect.any(String));
  });

  it('joins the open unit of work rather than opening a second, so an inner failure fails the whole', async () => {
    const { client, calls } = standInClient();

    await run(client, () => run(client, async () => { calls.push('inner'); }));

    expect(calls.filter((call) => call === 'begin')).toHaveLength(1);
  });
});

describe('a write kept whatever the outcome', () => {
  it('is written in a unit of its own after the open unit rolls back, and the work\'s error is the one thrown', async () => {
    const { client, calls } = standInClient();

    await expect(run(client, async () => {
      await keepWhateverTheOutcome(async () => { calls.push(`kept, in unit: ${String(inUnitOfWork())}`); });
      throw new Error('the work fails');
    })).rejects.toThrow('the work fails');

    expect(calls.filter((call) => !call.startsWith('tx SELECT'))).toEqual(['begin', 'rollback', 'begin', 'kept, in unit: true', 'commit']);
  });

  it('is written after the open unit commits too, and at once when none is open', async () => {
    const { client, calls } = standInClient();

    await run(client, () => keepWhateverTheOutcome(async () => { calls.push('kept'); }));
    await keepWhateverTheOutcome(async () => { calls.push('kept, no unit'); });

    expect(calls.filter((call) => !call.startsWith('tx SELECT'))).toEqual(['begin', 'commit', 'begin', 'kept', 'commit', 'kept, no unit']);
  });

  it('reports a kept write that fails and still answers the work\'s result', async () => {
    const { client } = standInClient();
    const error = jest.fn();
    logUnitOfWorkFailuresTo({ error });

    await expect(run(client, async () => {
      await keepWhateverTheOutcome(() => Promise.reject(new Error('the record fails')));
      return 'answered';
    })).resolves.toBe('answered');

    expect(error).toHaveBeenCalledWith(expect.objectContaining({ action: 'unitOfWork.keptWrite.failed' }), expect.any(String));
  });
});

describe('the app\'s client', () => {
  it('refuses a model write and a raw write with no unit of work open, and lets a read through to the base client', async () => {
    const { client, calls } = standInClient();
    const app = unitOfWorkClient(client, 'refuse');

    expect(() => app.league.deleteMany()).toThrow('A write ran outside a unit of work');
    expect(() => app.$executeRaw`DELETE FROM leagues`).toThrow('A write ran outside a unit of work');
    await app.league.findMany();

    expect(calls).toEqual(['base read']);
  });

  it('sends every model call and raw statement to the open unit\'s transaction', async () => {
    const { client, calls } = standInClient();
    const app = unitOfWorkClient(client, 'refuse');

    await run(client, async () => {
      await app.league.deleteMany();
      await app.league.findMany();
      await app.$executeRaw`DELETE FROM leagues`;
      await app.$queryRaw`SELECT 1 FROM leagues`;
    });

    expect(calls.slice(2, -1)).toEqual(['tx write', 'tx read', 'tx DELETE FROM leagues', 'tx SELECT 1 FROM']);
  });

  it('lets a write through with no unit open where writes commit one by one, where a read stores what it derived, and on a client that allows it', async () => {
    const { client, calls } = standInClient();
    const app = unitOfWorkClient(client, 'refuse');

    await writesCommitOneByOne('a batch loop', () => app.league.deleteMany());
    await storeFromRead('a derived store', () => app.league.deleteMany());
    await writesCommitOneByOne('a batch loop', () => app.$executeRaw`DELETE FROM leagues`);
    await unitOfWorkClient(client, 'allow').league.deleteMany();

    expect(calls).toEqual(['base write', 'base write', 'base DELETE FROM leagues', 'base write']);
  });

  it('opens a unit of work for a $transaction callback, joins the open one, and runs a batch on the open transaction in order', async () => {
    const { client, calls } = standInClient();
    const app = unitOfWorkClient(client, 'refuse');

    await app.$transaction(async () => { await app.league.deleteMany(); });
    await run(client, async () => {
      await app.$transaction(async (tx) => { await tx.league.findMany(); });
      await app.$transaction([app.league.deleteMany(), app.league.findMany()]);
    });

    expect(calls.filter((call) => !call.startsWith('tx SELECT'))).toEqual(['begin', 'tx write', 'commit', 'begin', 'tx read', 'tx write', 'tx read', 'commit']);
  });

  it('runs detached work with no unit open, where its write is refused, and refuses a call that leaves the process inside a unit', async () => {
    const { client } = standInClient();
    const app = unitOfWorkClient(client, 'refuse');

    await run(client, async () => {
      expect(outsideUnitOfWork(() => inUnitOfWork())).toBe(false);
      expect(() => outsideUnitOfWork(() => app.league.deleteMany())).toThrow('A write ran outside a unit of work');
      expect(() => leavingTheProcess('a provider read', () => 'called')).toThrow('leaves the process ran inside a unit of work');
    });
    expect(leavingTheProcess('a provider read', () => 'called')).toBe('called');
  });
});

describe('a write that may fail on a constraint', () => {
  it('undoes only itself inside a unit of work: the savepoint rolls back, the hooks it queued are dropped, and the unit still commits', async () => {
    const { client, calls } = standInClient();

    await run(client, async () => {
      afterCommit(() => calls.push('hook before'));
      await expect(mayFailOnConstraint(async () => {
        afterCommit(() => calls.push('hook inside the undone step'));
        throw new Error('the key is taken');
      })).rejects.toThrow('the key is taken');
      await mayFailOnConstraint(async () => { afterCommit(() => calls.push('hook inside a kept step')); });
    });

    expect(calls.filter((call) => !call.startsWith('tx SELECT'))).toEqual([
      'begin', 'tx SAVEPOINT may_fail_on_constraint', 'tx ROLLBACK TO SAVEPOINT', 'tx SAVEPOINT may_fail_on_constraint', 'tx RELEASE SAVEPOINT may_fail_on_constraint',
      'commit', 'hook before', 'hook inside a kept step',
    ]);
  });

  it('just runs with no unit of work open, and refuses to run beside another on the same unit', async () => {
    const { client, calls } = standInClient();

    await expect(mayFailOnConstraint(async () => 'ran')).resolves.toBe('ran');
    expect(calls).toEqual([]);

    await run(client, async () => {
      let release = (): void => undefined;
      const first = mayFailOnConstraint(() => new Promise<void>((resolve) => { release = resolve; }));
      await expect(mayFailOnConstraint(async () => undefined)).rejects.toThrow('ran beside another');
      release();
      await first;
    });
  });
});
