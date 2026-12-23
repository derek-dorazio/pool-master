/**
 * Test support for jobs that fetch, then write (#3005): the two steps run back to back, as the
 * runner runs them, for a test that is about what the job does and not about the split.
 */
import type { BackgroundJobAnswer } from '../../packages/core-api/src/modules/background-jobs';
import type { GameBoxScoreRead, GameBoxScoreSync, GameBoxScoreSyncResult } from '../../packages/core-api/src/modules/ingestion/stats/game-box-score-sync';

/** A job's fetch, then the write it answers. */
export async function fetchThenWrite(fetching: Promise<() => Promise<BackgroundJobAnswer>>): Promise<BackgroundJobAnswer> {
  return (await fetching)();
}

type SyncGames = (sportLeagueId: string, sportEventId: string, sportEventRoundMatchGameIds: readonly string[]) => Promise<GameBoxScoreSyncResult>;

/** `sync` with a `syncGames` that reads, then writes. */
export function readingThenWriting<Sync extends Pick<GameBoxScoreSync, 'read' | 'write'>>(sync: Sync): Sync & { syncGames: SyncGames } {
  return Object.assign(sync, { syncGames: async (...args: Parameters<SyncGames>) => sync.write(await sync.read(...args)) });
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
