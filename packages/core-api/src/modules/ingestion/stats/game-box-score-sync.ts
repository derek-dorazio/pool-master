/**
 * A league's box score read for some of its Games (#2026): the
 * Games' provider ids at the league's selected provider, that provider's box scores for them, and
 * the box score writer.
 *
 * A league whose box scores are read must be on a provider plan with player stats. When its
 * Provider row says the plan has none (`hasPlayerStats` off), nothing is read; when the provider
 * refuses the league's stats reads anyway, nothing is written. Either raises one
 * PROVIDER_PLAN_HAS_NO_STATS error for the league, which the next read that succeeds resolves.
 *
 * Which Games are read, and when, is the caller's: the BOX_SCORES sync (`EventBoxScoreSync`) reads
 * the Games a contest picking players covers; a rating window's Games join it with #2028.
 */

import type { GamePlayerStatRepository, SportEventRepository, SportLeagueRepository } from '@poolmaster/shared/db';
import type { Clock } from '../../../core/clock';
import { syncProviderOf, ProviderSyncKind, eventFeedRef, feedEventIdOf, ProviderSyncFindingKind, ProviderSyncFindingSeverity, providerRowOf, type ProviderRowRef } from '@poolmaster/shared/domain';
import { ProviderSeasonScheduleError, type ProviderSeasonScheduleReader } from '../../events/provider-season-schedule-reader';
import type { ProviderPlayerGameStats } from '../core/provider-interface';
import type { ProviderSyncFindingService } from '../findings/provider-sync-finding-service';
import { GamePlayerStatWriter, type GamePlayerStatWrite, type GamePlayerStatWriterOptions } from './game-player-stat-writer';

export interface GameBoxScoreSyncOptions {
  sportLeagues: Pick<SportLeagueRepository, 'findById'>;
  /** The Games' event and its feed scope: the id its reads are asked with (`feedEventIdOf`). */
  sportEvents: Pick<SportEventRepository, 'findById' | 'findFeedScope'>;
  boxScoreSource: Pick<ProviderSeasonScheduleReader, 'listBoxScores'>;
  stats: GamePlayerStatRepository;
  findings: Pick<ProviderSyncFindingService, 'raise' | 'raiseOfProvider' | 'raiseUnmappedParticipants' | 'resolveOfLeagueOfProvider' | 'resolveMovedSubjectsOfProvider' | 'resolveOfEventValuesOfProvider' | 'raiseOverrideFlags' | 'resolveOfClosedOverrides'>;
  /** The event's standing stat overrides, which the feed's write decides its held rows by (#3284). */
  overrides: GamePlayerStatWriterOptions['overrides'];
  /** The one scorer of players' Game points, run in the write's unit of work (#3118). */
  scores: GamePlayerStatWriterOptions['scores'];
  unitOfWork: GamePlayerStatWriterOptions['unitOfWork'];
  now: Clock;
}

/** What a box score read did: nothing, for a plan without stats, or the writer's counts and rows. */
export type GameBoxScoreSyncResult =
  | { planHasStats: false }
  | ({ planHasStats: true } & GamePlayerStatWrite);

class GameBoxScoreSyncError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GameBoxScoreSyncError';
  }
}

/**
 * Reads some of a league's Games' box scores from its selected provider and hands them to the box
 * score writer.
 */
export class GameBoxScoreSync {
  private readonly writer: GamePlayerStatWriter;

  constructor(private readonly options: GameBoxScoreSyncOptions) {
    this.writer = new GamePlayerStatWriter({ stats: options.stats, findings: options.findings, scores: options.scores, unitOfWork: options.unitOfWork, overrides: options.overrides });
  }

  /** Reads and writes the box scores of these Games of the league's event; a Game its provider has no id for is not read. */
  async syncGames(sportLeagueId: string, sportEventId: string, sportEventRoundMatchGameIds: readonly string[]): Promise<GameBoxScoreSyncResult> {
    const sportLeague = await this.options.sportLeagues.findById(sportLeagueId);
    if (!sportLeague) throw new GameBoxScoreSyncError(`Sport league ${sportLeagueId} was not found.`);
    const mapping = syncProviderOf(sportLeague, ProviderSyncKind.BOX_SCORES);
    if (mapping === null) throw new GameBoxScoreSyncError(`No provider syncs ${sportLeague.name}, so it has no box scores.`);

    // Whether the plan has player stats is read with the league (#3383).
    if (!mapping.providerHasPlayerStats) {
      await this.raisePlanHasNoStats(providerRowOf(mapping), sportLeagueId);
      return { planHasStats: false };
    }

    // A Game final before the read began is read after its final (#2670).
    const readStartedAt = this.options.now();
    const games = await this.options.stats.findStatGames({ sportLeagueId, providerCode: mapping.providerCode, sportEventRoundMatchGameIds });
    const providerGameIds = games.flatMap((game) => (game.providerGameId === null ? [] : [game.providerGameId]));
    const eventReadId = await this.eventReadIdOf(sportEventId);
    let lines: ProviderPlayerGameStats[];
    try {
      lines = await this.options.boxScoreSource.listBoxScores(sportLeagueId, eventReadId, providerGameIds);
    } catch (error) {
      if (error instanceof ProviderSeasonScheduleError && error.code === 'PROVIDER_LEAGUE_REFUSED') {
        await this.raisePlanHasNoStats(providerRowOf(mapping), sportLeagueId);
        return { planHasStats: false };
      }
      throw error;
    }
    await this.options.findings.resolveOfLeagueOfProvider(providerRowOf(mapping), { kind: ProviderSyncFindingKind.PROVIDER_PLAN_HAS_NO_STATS, sportLeagueId });
    const written = await this.writer.write({ sportLeagueId, providerCode: mapping.providerCode, providerRowId: mapping.providerRowId, games, lines, readStartedAt });
    return { planHasStats: true, ...written };
  }

  /** The id the event's reads are asked with at its league's provider; an event nothing reads there fails the sync. */
  private async eventReadIdOf(sportEventId: string): Promise<string> {
    const event = await this.options.sportEvents.findById(sportEventId);
    const feedRef = event === null ? undefined : eventFeedRef(event, ProviderSyncKind.BOX_SCORES);
    const eventReadId = feedRef === undefined ? null : feedEventIdOf(feedRef, await this.options.sportEvents.findFeedScope(sportEventId, feedRef.providerCode, ProviderSyncKind.BOX_SCORES));
    if (eventReadId === null) throw new GameBoxScoreSyncError(`Sport event ${sportEventId} has no id its provider reads it by, so it has no box scores.`);
    return eventReadId;
  }

  private raisePlanHasNoStats(provider: ProviderRowRef, sportLeagueId: string): Promise<void> {
    return this.options.findings.raiseOfProvider(provider, [{
      kind: ProviderSyncFindingKind.PROVIDER_PLAN_HAS_NO_STATS,
      severity: ProviderSyncFindingSeverity.ERROR,
      sportLeagueId,
      sportEventId: null,
      providerValue: null,
      providerValueName: null,
    }]);
  }
}
