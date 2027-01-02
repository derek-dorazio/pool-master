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

import type { GamePlayerStatRepository, SportEventRepository, SportLeagueParticipantProviderMappingRepository } from '@poolmaster/shared/db';
import type { Clock } from '../../../core/clock';
import { CodedError, SyncWriteDisposition, SyncWriteSubject, syncProviderOf, ProviderSyncKind, eventFeedRef, feedEventIdOf, ProviderSyncFindingKind, ProviderSyncFindingSeverity, providerRowOf, type ProviderRowRef } from '@poolmaster/shared/domain';
import { type ProviderSeasonScheduleReader } from '../../events/provider-season-schedule-reader';
import type { ProviderPlayerGameStats } from '../core/provider-interface';
import type { ChampionshipYearFrozenRead } from '../../championship/year-open';
import { mergeSyncWriteDiagnostics, summarizeSyncWriteRows, type FailedSyncRow } from '../core/sync-write-diagnostics';
import type { ProviderSyncFindingService } from '../findings/provider-sync-finding-service';
import { GamePlayerStatWriter, type GamePlayerStatWrite, type GamePlayerStatWriterOptions } from './game-player-stat-writer';
import type { SportLeagueSyncReads } from '../../sport-catalog/sport-league-sync-reader';

export interface GameBoxScoreSyncOptions {
  sportLeagues: Pick<SportLeagueSyncReads, 'findSyncProvidersOf'>;
  /** The Games' event and its feed scope: the id its reads are asked with (`feedEventIdOf`). */
  sportEvents: Pick<SportEventRepository, 'findFeedReference' | 'findFeedScope'>;
  boxScoreSource: Pick<ProviderSeasonScheduleReader, 'listBoxScores'>;
  stats: Pick<GamePlayerStatRepository, 'findStatGames' | 'findProviderGameIds' | 'findPlayerLine' | 'findGameStats' | 'emptyStatValue' | 'replaceGameStats'>;
  mappings: Pick<SportLeagueParticipantProviderMappingRepository, 'findOfKindInLeague'>;
  playerPickContests: GamePlayerStatWriterOptions['playerPickContests'];
  /** The event's lock, taken by the write before it reads the Games it decides on: score writers and an admin's corrections write those Game facts under it. */
  eventRows: Pick<SportEventRepository, 'lockForWrite'>;
  /** Whether the event's championship year takes no change any more (#4017), read under that lock. */
  years: ChampionshipYearFrozenRead;
  findings: Pick<ProviderSyncFindingService, 'raise' | 'raiseOfProvider' | 'raiseUnmappedParticipants' | 'resolveOfLeagueOfProvider' | 'resolveMovedSubjectsOfProvider' | 'resolveOfEventValuesOfProvider' | 'raiseOverrideFlags' | 'resolveOfClosedOverrides'>;
  /** The event's standing stat overrides, which the feed's write decides its held rows by (#3284). */
  overrides: GamePlayerStatWriterOptions['overrides'];
  /** The one scorer of players' Game points, run in the write's unit of work (#3118). */
  scores: GamePlayerStatWriterOptions['scores'];
  unitOfWork: GamePlayerStatWriterOptions['unitOfWork'];
  now: Clock;
}

/**
 * What the provider answered for some Games, before anything is written: its plan has no player
 * stats (said by its Provider row, or by its refusal of the read), or the Games' lines.
 */
export type GameBoxScoreRead =
  | { planHasStats: false; provider: ProviderRowRef; sportLeagueId: string }
  | {
      planHasStats: true;
      provider: ProviderRowRef;
      sportLeagueId: string;
      /** The Games' event, whose lock the write takes. */
      sportEventId: string;
      /** The Games asked for, by id: the write reads them again, as they stand when it runs. */
      sportEventRoundMatchGameIds: readonly string[];
      lines: ProviderPlayerGameStats[];
      /** Each Game whose box score could not be read (#4494): its stored lines stay as they are. */
      failedRows: FailedSyncRow[];
      /** When the read began: a Game final before it was read after its final (#2670). */
      readStartedAt: Date;
    };

/** What a box score read did: nothing, for a plan without stats, or the writer's counts and rows. */
export type GameBoxScoreSyncResult =
  | { planHasStats: false }
  | ({ planHasStats: true; /** How many Games' box scores were read whole. */ usedRows: number } & GamePlayerStatWrite);

class GameBoxScoreSyncError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GameBoxScoreSyncError';
  }
}

/** What a closed championship year's box scores answer (#4017): nothing written, one row for each Game the provider sent lines for. */
function unwrittenOfClosedYear(provider: ProviderRowRef, lines: readonly ProviderPlayerGameStats[]): GamePlayerStatWrite {
  const providerGameIds = [...new Set(lines.map((line) => line.providerGameId))];
  return {
    gamesRead: providerGameIds.length,
    playersNotInGame: 0,
    playersNotInGameTeamUnmapped: 0,
    playersUnmapped: 0,
    gamesChangedAfterSettlement: 0,
    writeDiagnostics: summarizeSyncWriteRows(providerGameIds.map((externalId) => ({
      entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME_PLAYER_STAT, disposition: SyncWriteDisposition.YEAR_CLOSED, providerCode: provider.code, externalId,
    }))),
  };
}

/** A write's answer with the Games that could not be read among its rows. */
function answerOf(written: GamePlayerStatWrite, failedRows: FailedSyncRow[]): GameBoxScoreSyncResult {
  return {
    planHasStats: true,
    ...written,
    usedRows: written.gamesRead,
    writeDiagnostics: mergeSyncWriteDiagnostics([written.writeDiagnostics, summarizeSyncWriteRows(failedRows)]),
  };
}

/**
 * Reads some of a league's Games' box scores from its selected provider (`read`, which writes
 * nothing and so runs with no unit of work open) and hands them to the box score writer (`write`,
 * which calls no provider and runs in its caller's unit of work): a job fetches, then writes (#3005).
 */
export class GameBoxScoreSync {
  private readonly writer: GamePlayerStatWriter;

  constructor(private readonly options: GameBoxScoreSyncOptions) {
    this.writer = new GamePlayerStatWriter({ stats: options.stats, mappings: options.mappings, playerPickContests: options.playerPickContests, findings: options.findings, scores: options.scores, unitOfWork: options.unitOfWork, overrides: options.overrides });
  }

  /** Reads the box scores of these Games of the league's event from its provider; a Game its provider has no id for is not read. Writes nothing. */
  async read(sportLeagueId: string, sportEventId: string, sportEventRoundMatchGameIds: readonly string[]): Promise<GameBoxScoreRead> {
    const sportLeague = await this.options.sportLeagues.findSyncProvidersOf(sportLeagueId);
    if (!sportLeague) throw new GameBoxScoreSyncError(`Sport league ${sportLeagueId} was not found.`);
    const mapping = syncProviderOf(sportLeague, ProviderSyncKind.BOX_SCORES);
    if (mapping === null) throw new GameBoxScoreSyncError(`No provider syncs ${sportLeague.name}, so it has no box scores.`);
    const provider = providerRowOf(mapping);

    // Whether the plan has player stats is read with the league (#3383).
    if (!mapping.providerHasPlayerStats) return { planHasStats: false, provider, sportLeagueId };

    // A Game final before the read began is read after its final (#2670).
    const readStartedAt = this.options.now();
    // Only which Games to ask the provider for: the write reads the Games themselves.
    const providerGameIds = await this.options.stats.findProviderGameIds({ sportLeagueId, providerCode: mapping.providerCode, sportEventRoundMatchGameIds });
    const eventReadId = await this.eventReadIdOf(sportEventId);
    try {
      const { rows: lines, failedRows } = await this.options.boxScoreSource.listBoxScores(sportLeagueId, eventReadId, providerGameIds);
      return { planHasStats: true, provider, sportLeagueId, sportEventId, sportEventRoundMatchGameIds, lines, failedRows, readStartedAt };
    } catch (error) {
      if (error instanceof CodedError && error.code === 'PROVIDER_LEAGUE_REFUSED') return { planHasStats: false, provider, sportLeagueId };
      throw error;
    }
  }

  /**
   * Writes what `read` answered, in the caller's unit of work: the stat rows, their scores and the
   * findings land together or not at all. `read` hands over the provider's answer and ids only;
   * every row of ours the write decides on is read here, after the event's lock. A plan without stats raises its one finding; lines
   * resolve it. An event whose championship year is closing or settled has no stat written (#4017): each
   * Game the provider sent lines for is a YEAR_CLOSED row of the run. A Game whose box score could not
   * be read is a FAILED row beside the rest, and nothing of it is written.
   */
  async write(read: GameBoxScoreRead): Promise<GameBoxScoreSyncResult> {
    if (!read.planHasStats) {
      await this.raisePlanHasNoStats(read.provider, read.sportLeagueId);
      return { planHasStats: false };
    }
    const { provider, sportLeagueId, sportEventId, sportEventRoundMatchGameIds, lines, failedRows, readStartedAt } = read;
    // The Games as they stand now, not as the fetch saw them: one may have gone final, had its
    // final cleared by a correction or lost its provider id since, and the write decides on each of
    // those. Their writers hold the event's lock, so the Games are read after it and stay as read
    // until this unit of work ends. It comes before the per-Game stat lock the stat write takes.
    await this.options.eventRows.lockForWrite([sportEventId]);
    if (await this.options.years.isFrozen({ sportEventId })) return answerOf(unwrittenOfClosedYear(provider, lines), failedRows);
    const games = await this.options.stats.findStatGames({ sportLeagueId, providerCode: provider.code, sportEventRoundMatchGameIds });
    await this.options.findings.resolveOfLeagueOfProvider(provider, { kind: ProviderSyncFindingKind.PROVIDER_PLAN_HAS_NO_STATS, sportLeagueId });
    const written = await this.writer.write({ sportLeagueId, providerCode: provider.code, providerRowId: provider.id, games, lines, readStartedAt });
    return answerOf(written, failedRows);
  }

  /** The id the event's reads are asked with at its league's provider; an event nothing reads there fails the sync. */
  private async eventReadIdOf(sportEventId: string): Promise<string> {
    const event = await this.options.sportEvents.findFeedReference(sportEventId);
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
