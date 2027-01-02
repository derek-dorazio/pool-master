/**
 * The first-game read (#2142, slice 26.4): a Season competition matched by calendar week dates its
 * weeks by the one global week rule from its first game (`SportLeagueSeasonCompetition.firstGameAt`),
 * a fact the feed gives, never one inferred from the Season's span. Each events sync reads it for
 * the competitions of the league's current and previous Season (the Seasons a rating window
 * reads) that do not have it yet.
 *
 * The read asks the provider forward from the Season's start, one week a request, for the regular
 * season's games alone, so a play-in or postseason game is never the anchor. The first week holding
 * any game ends the read: when that week's earliest game is completed, its start is written, once;
 * when it is not, the read waits for a later sync, as nothing needs a week date before a week is
 * played. The read stops after `FIRST_GAME_READ_WEEKS` weeks: with no game in any of them, the
 * competition's weeks stay undated and a FIRST_GAME_NOT_FOUND WARNING is raised, which the read that
 * finds the game resolves. A week that has not begun yet is not asked for, and no finding is raised
 * before every week of the read has begun.
 *
 * A competition at the cap is read again on each sync, up to `FIRST_GAME_READ_WEEKS` requests,
 * until its game is found. The cost is accepted: it falls only on a Season whose regular season the
 * provider lists no game of in eight weeks, a feed failure the WARNING puts in front of a root
 * admin; at most two competitions a league are read (the current and previous Season's); and the
 * sync that follows the provider's late listing finds the game, which a read skipped for an ended
 * Season would miss for good.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { FirstGameCompetition, SportLeagueSeasonRepository } from '@poolmaster/shared/db';
import { ProviderSyncFindingKind, ProviderSyncFindingSeverity, DAY_MS, FIRST_GAME_READ_WEEKS } from '@poolmaster/shared/domain';
import type { ChampionshipYearFrozenRead } from '../championship/year-open';
import type { ProviderRegularSeasonGame } from '../ingestion/core/provider-interface';
import type { FailedSyncRow } from '../ingestion/core/sync-write-diagnostics';
import type { ProviderSyncFindingService } from '../ingestion/findings/provider-sync-finding-service';
import type { ProviderSeasonScheduleReader } from './provider-season-schedule-reader';

const WEEK_MS = 7 * DAY_MS;

interface SeasonFirstGameReadDeps {
  seasons: Pick<SportLeagueSeasonRepository, 'findCompetitionsAwaitingFirstGame' | 'recordFirstGame'>;
  /** Whether a competition's Season is in a championship year that takes no change any more (#4017). */
  years: ChampionshipYearFrozenRead;
  schedule: Pick<ProviderSeasonScheduleReader, 'listRegularSeasonGames'>;
  findings: Pick<ProviderSyncFindingService, 'raise' | 'resolveOfSeasonSlot'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

/** What one read did for one competition. */
type FirstGameReadOutcome = 'RECORDED' | 'WAITING' | 'NOT_FOUND' | 'YEAR_CLOSED';

/**
 * What the provider answered for one competition still without a first game (#3005): the games of
 * the first week that holds any, WAITING, or NONE. The write decides on it.
 */
export interface FirstGameRead {
  competition: FirstGameCompetition;
  found: readonly ProviderRegularSeasonGame[] | 'WAITING' | 'NONE';
  /** The games its weeks' reads could not read, as their FAILED rows (#4602). */
  failedRows: readonly FailedSyncRow[];
}

/**
 * The read fetches, then writes (#3005): `read` asks the provider, with no unit of work open, for
 * each competition still without its first game, and `write` records each in the events sync's
 * unit of work.
 */
export class SeasonFirstGameRead {
  constructor(private readonly deps: SeasonFirstGameReadDeps) {}

  /** Asks the provider for the first game of each of the league's competitions still without one. Writes nothing. */
  async read(sportLeagueId: string, sportLeagueProviderMappingId: string): Promise<FirstGameRead[]> {
    const competitions = await this.deps.seasons.findCompetitionsAwaitingFirstGame(sportLeagueId, sportLeagueProviderMappingId);
    const reads: FirstGameRead[] = [];
    for (const competition of competitions) {
      reads.push({ competition, ...await this.firstWeekWithGames(sportLeagueId, competition) });
    }
    return reads;
  }

  /**
   * Records what `read` found: each competition's first game once it is completed, or its finding.
   * Neither for a Season whose championship year is closing or settled (#4017): YEAR_CLOSED.
   */
  async write(sportLeagueId: string, reads: readonly FirstGameRead[]): Promise<FirstGameReadOutcome[]> {
    const outcomes: FirstGameReadOutcome[] = [];
    for (const { competition, found } of reads) {
      outcomes.push(await this.deps.years.isFrozen({ sportLeagueSeasonId: competition.sportLeagueSeasonId })
        ? 'YEAR_CLOSED'
        : await this.writeFirstGame(sportLeagueId, competition, found));
    }
    return outcomes;
  }

  private async writeFirstGame(sportLeagueId: string, competition: FirstGameCompetition, found: FirstGameRead['found']): Promise<FirstGameReadOutcome> {
    const subject = { kind: ProviderSyncFindingKind.FIRST_GAME_NOT_FOUND, seasonSlotId: competition.weekOneSeasonSlotId };
    if (found === 'WAITING') return 'WAITING';
    if (found === 'NONE') {
      await this.deps.findings.raise([{
        ...subject,
        severity: ProviderSyncFindingSeverity.WARNING,
        sportLeagueId,
        sportEventId: null,
        providerId: null,
        providerValue: null,
        providerValueName: null,
      }]);
      this.deps.logger?.warn({ action: 'events.firstGame.notFound', data: { sportLeagueId, ...competition, weeksRead: FIRST_GAME_READ_WEEKS } }, 'Found no first game for a calendar-week competition');
      return 'NOT_FOUND';
    }
    const [first] = [...found].sort((left, right) => left.startsAt.getTime() - right.startsAt.getTime());
    if (first === undefined) throw new Error('A week with games holds at least one game.');
    if (!first.completed) return 'WAITING';
    await this.deps.seasons.recordFirstGame(competition.sportLeagueSeasonCompetitionId, first.startsAt);
    await this.deps.findings.resolveOfSeasonSlot(subject);
    this.deps.logger?.info({ action: 'events.firstGame.recorded', data: { sportLeagueId, ...competition, firstGameAt: first.startsAt } }, 'Read a calendar-week competition\'s first game');
    return 'RECORDED';
  }

  /**
   * The games of the first week from the Season's start that holds any, asked for one week a
   * request: WAITING when a week not yet begun is reached first, NONE when no week of the read
   * holds a game. A week with a game that could not be read is WAITING too (#4602): that game may be
   * the first, and its start is written once.
   */
  private async firstWeekWithGames(sportLeagueId: string, competition: FirstGameCompetition): Promise<Pick<FirstGameRead, 'found' | 'failedRows'>> {
    const now = this.deps.now();
    for (let week = 0; week < FIRST_GAME_READ_WEEKS; week += 1) {
      const startsAt = new Date(competition.seasonStartsAt.getTime() + week * WEEK_MS);
      // A week not begun has no game to show yet.
      if (startsAt > now) return { found: 'WAITING', failedRows: [] };
      // One provider request a week, at most FIRST_GAME_READ_WEEKS, stopping at the first week with a game.
      const { rows: games, failedRows } = await this.deps.schedule.listRegularSeasonGames(sportLeagueId, competition.providerSeasonId, { startsAt, endsAt: new Date(startsAt.getTime() + WEEK_MS) });
      if (failedRows.length > 0) return { found: 'WAITING', failedRows };
      if (games.length > 0) return { found: games, failedRows };
    }
    return { found: 'NONE', failedRows: [] };
  }
}
