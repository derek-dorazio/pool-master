/**
 * Test support for jobs that fetch, then write (#3005): the two steps run back to back, as the
 * runner runs them, for a test that is about what the job does and not about the split.
 */
import type { UnitOfWork } from '@poolmaster/shared/db';
import { ProviderSyncKind, type EventSyncKind, type ProviderSyncRun } from '@poolmaster/shared/domain';
import type { EventFeedSync, EventSyncRequest, FetchedEventFeed, IngestionJobRecord } from '../../packages/core-api/src/modules/ingestion/core/event-feed-sync';
import type { ProviderSyncRunLedger } from '../../packages/core-api/src/modules/ingestion/persistence/provider-sync-run-ledger';
import type { BackgroundJobAnswer } from '../../packages/core-api/src/modules/background-jobs';
import type { FailedJobPart, JobParts } from '../../packages/core-api/src/modules/background-jobs/background-job-runner';
import type { GameBoxScoreRead, GameBoxScoreSync, GameBoxScoreSyncResult } from '../../packages/core-api/src/modules/ingestion/stats/game-box-score-sync';

/** Where the write step runs: nowhere in particular for a test over fakes, the job's unit of work over a database. */
type WriteUnit = Pick<UnitOfWork, 'run'>;
const NO_UNIT: WriteUnit = { run: (work) => work() };

/** A job's fetch, then the write it answers, in `unitOfWork` as the runner runs it in the job's. */
export async function fetchThenWrite(fetching: Promise<() => Promise<BackgroundJobAnswer>>, unitOfWork: WriteUnit = NO_UNIT): Promise<BackgroundJobAnswer> {
  const write = await fetching;
  return unitOfWork.run(write);
}

type SyncGames = (sportLeagueId: string, sportEventId: string, sportEventRoundMatchGameIds: readonly string[]) => Promise<GameBoxScoreSyncResult>;

/** `sync` with a `syncGames` that reads, then writes in `unitOfWork`. */
export function readingThenWriting<Sync extends Pick<GameBoxScoreSync, 'read' | 'write'>>(sync: Sync, unitOfWork: WriteUnit = NO_UNIT): Sync & { syncGames: SyncGames } {
  return Object.assign(sync, { syncGames: async (...args: Parameters<SyncGames>) => { const read = await sync.read(...args); return unitOfWork.run(() => sync.write(read)); } });
}

/**
 * A scripted box score sync: `read` asks `answer`, as the real one asks the provider, so a script
 * that throws fails the fetch; `write` answers what it said.
 */
export function boxScoresAnswering(answer: SyncGames): Pick<GameBoxScoreSync, 'read' | 'write'> {
  const answers = new WeakMap<GameBoxScoreRead, GameBoxScoreSyncResult>();
  return {
    read: async (sportLeagueId, sportEventId, gameIds) => {
      const read: GameBoxScoreRead = { planHasStats: false, provider: { id: 'scripted', code: 'SCRIPTED' as GameBoxScoreRead['provider']['code'] }, sportLeagueId };
      answers.set(read, await answer(sportLeagueId, sportEventId, gameIds));
      return read;
    },
    write: (read) => {
      const answered = answers.get(read);
      if (answered === undefined) throw new Error('This write was given a read this double did not answer');
      return Promise.resolve(answered);
    },
  };
}

type EventFeedRun = EventSyncRequest & { kinds: readonly EventSyncKind[] };

/**
 * A submitted run's feed run whole, as a job's fetch and write run it between them: the run
 * started, `feed`'s record kept as its outcome, or the run failed with what `feed` threw.
 */
export async function executeFeedRun(
  ledger: Pick<ProviderSyncRunLedger, 'startFeedRun' | 'recordFeedRun' | 'failFeedRun'>,
  syncRun: ProviderSyncRun,
  feed: () => Promise<IngestionJobRecord>,
  options: { backgroundJobId?: string } = {},
): Promise<IngestionJobRecord> {
  const startedAt = await ledger.startFeedRun(syncRun, options);
  try {
    const job = await feed();
    await ledger.recordFeedRun(syncRun, startedAt, job);
    return job;
  } catch (error) {
    await ledger.failFeedRun(syncRun, startedAt, error);
    throw error;
  }
}

/** An event feed's read, then its write in `unitOfWork`: the FAILED record of a read the provider failed, or what the write answers. */
export async function readThenWritten(fetching: Promise<FetchedEventFeed>, unitOfWork: WriteUnit = NO_UNIT): Promise<IngestionJobRecord> {
  const fetched = await fetching;
  return 'failed' in fetched ? fetched.failed : unitOfWork.run(fetched.write);
}

/**
 * An event's feeds of the kinds named, one after another, as their jobs run them: each feed's
 * read and then its write (in `unitOfWork`). A read the provider failed answers its FAILED record,
 * and a write that throws rejects, as the job's would.
 */
export async function runEventFeeds(sync: Pick<EventFeedSync, 'fetchEventScores' | 'fetchEventField'>, request: EventFeedRun, unitOfWork: WriteUnit = NO_UNIT): Promise<IngestionJobRecord[]> {
  const { kinds, ...event } = request;
  const jobs: IngestionJobRecord[] = [];
  for (const kind of new Set(kinds)) {
    const read = kind === ProviderSyncKind.FIELD ? sync.fetchEventField.bind(sync) : sync.fetchEventScores.bind(sync);
    jobs.push(await readThenWritten(read(event.sport, event.providerCode, event.eventId, event.sportEventId, event.scope), unitOfWork));
  }
  return jobs;
}

/**
 * An `InParts` job's parts run as the runner runs them (#3005): each part's fetch, then its write in
 * `unitOfWork`; a failed part is kept and the rest still run; then the closing write, told which
 * failed. With any failed, the closing write runs in a unit of its own and the first failure is
 * thrown, so the job fails as that error would fail it. For a test about what the job does; the
 * runner's own handling of parts (leases, logging) is proved in background-job-runner.test.ts.
 */
export async function inParts(planning: Promise<JobParts>, unitOfWork: WriteUnit = NO_UNIT): Promise<BackgroundJobAnswer> {
  const plan = await planning;
  const failed: FailedJobPart[] = [];
  for (const part of plan.parts) {
    try {
      const write = part.fetch === undefined ? part.write : await part.fetch();
      await unitOfWork.run(write);
    } catch (error) {
      failed.push({ name: part.name, error });
    }
  }
  if (failed.length === 0) return unitOfWork.run(() => plan.close(failed));
  await unitOfWork.run(() => plan.close(failed));
  throw failed[0].error;
}
