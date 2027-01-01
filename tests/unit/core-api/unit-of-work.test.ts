/**
 * The unit of work's in-process rules (#3005), over a stand-in client: what runs after a commit and
 * after a rollback, what a client hands out with no unit open, and what a savepoint undoes. That
 * the rows themselves commit together is the integration suite's (`unit-of-work.integration.ts`).
 */
import { type AppDatabase, afterCommit, afterUnitOfWork, inUnitOfWork, keepWhateverTheOutcome, logUnitOfWorkFailuresTo, mayFailOnConstraint, namingUnitsOfWork, namingUnitsOfWorkPart, outsideUnitOfWork, refreshStatusesAtClose, rememberStatusLocks, statusLocksTaken, unitOfWork, unitOfWorkClient, writesCommitOneByOne, type StatusMoves, type UnitOfWorkFailureLog } from '../../../packages/core-api/src/core/unit-of-work';
import { asAppClient } from '../../support/prisma-double';
import { leavingTheProcess } from '../../../packages/core-api/src/core/outbound';
import { JOB_UNIT_OF_WORK, ROUTE_UNIT_OF_WORK } from '../../support/system-config';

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
  return { client: asAppClient(base), calls };
}

const run = <T>(client: AppDatabase, work: () => Promise<T>) => unitOfWork(client, work, JOB_UNIT_OF_WORK);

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
    logUnitOfWorkFailuresTo({ error, warn: jest.fn() });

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
    logUnitOfWorkFailuresTo({ error, warn: jest.fn() });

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
    const app = unitOfWorkClient(client, ROUTE_UNIT_OF_WORK);

    expect(() => app.league.deleteMany()).toThrow('A write ran outside a unit of work');
    expect(() => app.$executeRaw`DELETE FROM leagues`).toThrow('A write ran outside a unit of work');
    await app.league.findMany();

    expect(calls).toEqual(['base read']);
  });

  it('sends every model call and raw statement to the open unit\'s transaction', async () => {
    const { client, calls } = standInClient();
    const app = unitOfWorkClient(client, ROUTE_UNIT_OF_WORK);

    await run(client, async () => {
      await app.league.deleteMany();
      await app.league.findMany();
      await app.$executeRaw`DELETE FROM leagues`;
      await app.$queryRaw`SELECT 1 FROM leagues`;
    });

    expect(calls.slice(2, -1)).toEqual(['tx write', 'tx read', 'tx DELETE FROM leagues', 'tx SELECT 1 FROM']);
  });

  it('lets a write through with no unit open where writes commit one by one', async () => {
    const { client, calls } = standInClient();
    const app = unitOfWorkClient(client, ROUTE_UNIT_OF_WORK);

    await writesCommitOneByOne('a batch loop', () => app.league.deleteMany());
    await writesCommitOneByOne('a batch loop', () => app.$executeRaw`DELETE FROM leagues`);

    expect(calls).toEqual(['base write', 'base DELETE FROM leagues']);
  });

  it('opens a unit of work for a $transaction callback, joins the open one, and runs a batch on the open transaction in order', async () => {
    const { client, calls } = standInClient();
    const app = unitOfWorkClient(client, ROUTE_UNIT_OF_WORK);

    await app.$transaction(async () => { await app.league.deleteMany(); });
    await run(client, async () => {
      await app.$transaction(async (tx) => { await tx.league.findMany(); });
      await app.$transaction([app.league.deleteMany(), app.league.findMany()]);
    });

    expect(calls.filter((call) => !call.startsWith('tx SELECT'))).toEqual(['begin', 'tx write', 'commit', 'begin', 'tx read', 'tx write', 'tx read', 'commit']);
  });

  it('runs detached work with no unit open, where its write is refused, and refuses a call that leaves the process inside a unit', async () => {
    const { client } = standInClient();
    const app = unitOfWorkClient(client, ROUTE_UNIT_OF_WORK);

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

  it('forgets a Season competition or phase lock taken inside a step that rolls back, which Postgres released, and keeps one taken before it or in a kept step', async () => {
    const { client } = standInClient();

    await run(client, async () => {
      await expect(mayFailOnConstraint(async () => {
        rememberStatusLocks();
        throw new Error('the key is taken');
      })).rejects.toThrow('the key is taken');
      expect(statusLocksTaken()).toBe(false);

      await mayFailOnConstraint(async () => { rememberStatusLocks(); });
      expect(statusLocksTaken()).toBe(true);

      await expect(mayFailOnConstraint(async () => { throw new Error('the key is taken'); })).rejects.toThrow('the key is taken');
      expect(statusLocksTaken()).toBe(true);
    });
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

/** The threshold the unit of work warns at, as the rule states it: 3 seconds, below a write route's 5 second lock wait. */
const SLOW_AFTER_MS = 3_000;

describe('the status refresh that closes a unit of work (#4068)', () => {
  const moved = (...movedCompetitionIds: string[]): StatusMoves => ({ movedCompetitionIds, finalEventIds: [] });
  const refreshInto = (calls: string[]) => async (moves: readonly StatusMoves[]) => { calls.push(`refresh ${moves.flatMap((each) => each.movedCompetitionIds).join(',')}`); };

  it('runs once, over every report made in the unit and in one joined to it, after the work and before the commit, with no other lock allowed from its start', async () => {
    const { client, calls } = standInClient();
    const refresh = refreshInto(calls);

    await expect(run(client, async () => {
      refreshStatusesAtClose(moved('a'), refresh);
      await run(client, async () => { refreshStatusesAtClose(moved('b'), refresh); });
      calls.push(`work ends, locks closed: ${String(statusLocksTaken())}`);
      refreshStatusesAtClose(moved('a'), refresh);
      return 'answer';
    })).resolves.toBe('answer');
    await run(client, async () => {
      refreshStatusesAtClose(moved('c'), async () => { calls.push(`closing, locks closed: ${String(statusLocksTaken())}`); });
    });

    const setLimit = 'tx SELECT set_config(\'lock_timeout\',';
    expect(calls).toEqual(['begin', setLimit, 'work ends, locks closed: false', 'refresh a,b,a', 'commit', 'begin', setLimit, 'closing, locks closed: true', 'commit']);
  });

  it('rolls the whole unit back when it fails, throwing its error and running no afterCommit hook, and never runs for work that failed', async () => {
    const { client, calls } = standInClient();

    await expect(run(client, async () => {
      afterCommit(() => calls.push('after commit'));
      refreshStatusesAtClose(moved('a'), async () => { throw new Error('the refresh fails'); });
    })).rejects.toThrow('the refresh fails');
    await expect(run(client, async () => {
      refreshStatusesAtClose(moved('a'), refreshInto(calls));
      throw new Error('the work fails');
    })).rejects.toThrow('the work fails');

    expect(calls.filter((call) => !call.startsWith('tx'))).toEqual(['begin', 'rollback', 'begin', 'rollback']);
  });

  it('forgets what a step that rolls back reported, whose slots did not move, keeping what was reported before it, and runs nothing when only that step reported', async () => {
    const { client, calls } = standInClient();
    const refresh = refreshInto(calls);
    const undone = () => mayFailOnConstraint(async () => {
      refreshStatusesAtClose(moved('undone'), refresh);
      throw new Error('refused');
    });

    await run(client, async () => {
      refreshStatusesAtClose(moved('before'), refresh);
      await expect(undone()).rejects.toThrow('refused');
      await mayFailOnConstraint(async () => { refreshStatusesAtClose(moved('kept'), refresh); });
    });
    await run(client, async () => { await expect(undone()).rejects.toThrow('refused'); });

    expect(calls.filter((call) => call.startsWith('refresh'))).toEqual(['refresh before,kept']);
  });

  it('refuses a report with no unit open, which nothing would refresh, and one made while the refresh runs', async () => {
    const { client, calls } = standInClient();

    expect(() => { refreshStatusesAtClose(moved('a'), refreshInto(calls)); }).toThrow('needs an open unit of work');
    await expect(run(client, async () => {
      refreshStatusesAtClose(moved('a'), async () => { refreshStatusesAtClose(moved('b'), refreshInto(calls)); });
    })).rejects.toThrow('after the unit of work began its closing refresh');
  });

  it('refuses a second, different refresh in one unit, which would never run, and rolls the unit back', async () => {
    const { client, calls } = standInClient();

    await expect(run(client, async () => {
      refreshStatusesAtClose(moved('a'), refreshInto(calls));
      refreshStatusesAtClose(moved('b'), refreshInto(calls));
    })).rejects.toThrow('closes with one status refresh');

    expect(calls.slice(-1)).toEqual(['rollback']);
    expect(calls.filter((call) => call.startsWith('refresh'))).toEqual([]);
  });
});

describe('a unit of work that holds its transaction a long time (#3739)', () => {
  afterEach(() => { jest.restoreAllMocks(); });

  /** Runs a unit whose work takes `tookMs` by the process clock, and answers what was warned of. */
  async function warningsOfUnitTaking(tookMs: number, work: () => Promise<unknown> = () => Promise.resolve()) {
    const { client } = standInClient();
    const warn = jest.fn<undefined, Parameters<UnitOfWorkFailureLog['warn']>>();
    logUnitOfWorkFailuresTo({ error: jest.fn(), warn });
    let now = 1_000;
    jest.spyOn(performance, 'now').mockImplementation(() => now);
    const outcome = await run(client, async () => {
      now += tookMs;
      return work();
    }).then(() => 'committed', () => 'rolled back');
    return { warn, outcome };
  }

  it('warns of a unit that ran as long as the threshold, by the route that opened it, with how long it ran', async () => {
    const { warn, outcome } = await namingUnitsOfWork({ entry: 'route', name: 'PATCH /api/v1/games/:gameId/scores' }, () => warningsOfUnitTaking(SLOW_AFTER_MS));

    expect(outcome).toBe('committed');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith({
      action: 'unitOfWork.slow',
      data: { entry: 'route', name: 'PATCH /api/v1/games/:gameId/scores', durationMs: SLOW_AFTER_MS, slowAfterMs: SLOW_AFTER_MS },
    }, expect.any(String));
  });

  it('says nothing of a unit that ended a millisecond inside the threshold', async () => {
    const { warn } = await namingUnitsOfWork({ entry: 'route', name: 'POST /api/v1/leagues' }, () => warningsOfUnitTaking(SLOW_AFTER_MS - 1));

    expect(warn).not.toHaveBeenCalled();
  });

  it('names a slow unit of a job in parts by the job, its part and the ids the job carries', async () => {
    const job = { entry: 'job' as const, name: 'SYNC_EVENT_SCORES', ids: { jobId: 'job-1', sportEventId: 'event-1', sportLeagueId: undefined } };

    const { warn } = await namingUnitsOfWork(job, () => namingUnitsOfWorkPart('game:7', () => warningsOfUnitTaking(4_200)));

    expect(warn).toHaveBeenCalledWith({
      action: 'unitOfWork.slow',
      data: { entry: 'job', name: 'SYNC_EVENT_SCORES', part: 'game:7', jobId: 'job-1', sportEventId: 'event-1', sportLeagueId: undefined, durationMs: 4_200, slowAfterMs: SLOW_AFTER_MS },
    }, expect.any(String));
  });

  it('warns of a slow unit that rolled back too, since it held its locks as long', async () => {
    const { warn, outcome } = await namingUnitsOfWork({ entry: 'sweep', name: 'event lifecycle sweep' }, () => warningsOfUnitTaking(5_000, () => Promise.reject(new Error('the work fails'))));

    expect(outcome).toBe('rolled back');
    expect(warn.mock.calls.map(([said]) => said.data)).toEqual([{ entry: 'sweep', name: 'event lifecycle sweep', durationMs: 5_000, slowAfterMs: SLOW_AFTER_MS }]);
  });

  it('still warns of a slow unit nothing named, as unnamed', async () => {
    const { warn } = await warningsOfUnitTaking(3_500);

    expect(warn.mock.calls.map(([said]) => said.data)).toEqual([{ entry: 'unnamed', name: 'unnamed', durationMs: 3_500, slowAfterMs: SLOW_AFTER_MS }]);
  });
});
