/**
 * BoxScoreStatEntry — a root admin's stats for one player in one Game (#3284, epic #3280): a list
 * of stats with one note, written in one unit, through the one route for test and real events
 * alike. On a test event it is the admin's own box score (#2031). On a real event each stat is a
 * correctable fact (rules/domain-model-conventions-rules.md §17 *A fed value and an admin's
 * override*), GAME_PLAYER_STAT, with its own `AdminOverride` on its stat row, opened in the same
 * request as the write with the admin's note: a correction of a value the feed sent, a fill of one
 * it never did. A stat the player already holds at that value is refused, so nothing is written.
 * The box score sync then leaves each stat as entered until the feed agrees or the admin removes
 * its override (`decideAutoWrite`), while the player's other stats follow the feed.
 *
 * The stats go through the one box score writer (`GamePlayerStatWriter.writeAdminStats`), which
 * places the line by its one rule and scores the Game's players with it, once per request.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { AdminOverrideRepository, GamePlayerStatRepository, SportEventRepository, SportLeagueRepository, StatGame } from '@poolmaster/shared/db';
import { adminOverrideKeyOf, AdminOverrideFact, ProviderSyncKind, SportStatOrder, syncProviderOf, type FactSource, type ProviderCode, type SportStat } from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import { AdminEntryRefusal, decideAdminEntry, refusalError, type AdminEntryDecision, type AdminOverrideEntries } from '../admin-overrides/admin-entry';
import type { AdminEntryConsequences, SettledResultEntryConsequence } from '../admin-overrides/admin-entry-consequence';
import { ADMIN_OVERRIDE_FACT_POLICIES } from '../admin-overrides/fact-policies';
import { standingOverridesToWrite } from '../admin-overrides/scope-locks';
import type { GamePlayerStatWriter } from '../ingestion/stats/game-player-stat-writer';
import { handFactSourceOf } from './test-data-source';
import { SportEventError } from './errors';

const GAME_PLAYER_STAT = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_PLAYER_STAT];

/** Where one stat of a player's box score is: its event, Game, player and stat. */
export interface PlayerStatPlace {
  sportEventId: string;
  gameId: string;
  participantId: string;
  stat: SportStat;
}

/** One stat of a player's line, as stored. */
export interface PlayerStatValue {
  stat: SportStat;
  value: number;
}

/** A player's line as stored, in the stats' own order. */
function lineOf(rows: ReadonlyArray<{ stat: SportStat; value: number }>): PlayerStatValue[] {
  return [...rows].sort((a, b) => SportStatOrder.orderIndex[a.stat] - SportStatOrder.orderIndex[b.stat]).map(({ stat, value }) => ({ stat, value }));
}

export interface BoxScoreStatEntryDeps {
  sportEvents: Pick<SportEventRepository, 'findHandEntryState' | 'findById'>;
  stats: Pick<GamePlayerStatRepository, 'findStatGames' | 'findGameStats' | 'findLeagueParticipantIds'>;
  /** Which provider the event's league reads box scores from: whose value the feed's next write of a stat is. */
  sportLeagues: Pick<SportLeagueRepository, 'findById'>;
  writer: Pick<GamePlayerStatWriter, 'writeAdminStats' | 'emptyAdminStat'>;
  overrides: Pick<AdminOverrideRepository, 'standingOverridesToWrite'>;
  entries: Pick<AdminOverrideEntries, 'recordMany' | 'lockFor'>;
  /** What the entry's change does to a settled slot: refused in a closed year, else the Re-settle it is followed by. */
  consequences: Pick<AdminEntryConsequences, 'beforeWrite' | 'afterWrite'>;
  now: Clock;
  logger?: FastifyBaseLogger;
}

export class BoxScoreStatEntry {
  constructor(private readonly deps: BoxScoreStatEntryDeps) {}

  /**
   * Saves the player's stats in the Game, all or none: 400 BAD_REQUEST for a stat named twice; 404
   * EVENT_NOT_FOUND for no such event; 404 BOX_SCORE_GAME_NOT_FOUND for a Game not in the event;
   * 422 BOX_SCORE_PLAYER_NOT_IN_LEAGUE for a player who is not one of the event's league's; 422
   * BOX_SCORE_PLAYER_NOT_IN_GAME for a player who has no rows in the Game and is not a side of it,
   * as the line's side is the writer's rule and the request names no team. On a real event the
   * stats are then the admin's (see the file comment), which needs the admin's note: 422
   * ADMIN_OVERRIDE_NOTE_REQUIRED without one; 409 ADMIN_OVERRIDE_SAME_AS_FEED for a stat the
   * player already holds at that value; 409 ADMIN_OVERRIDE_REMOVE_TO_RESTORE for the feed's value
   * a standing correction holds out; 409 ADMIN_OVERRIDE_YEAR_CLOSED where the change reaches only
   * contests of a closed championship year. Answers the player's line as stored after, and what the
   * entry did to a settled slot on a real event (null on a test event, whose stats open no override).
   */
  async enter(place: Omit<PlayerStatPlace, 'stat'>, stats: ReadonlyArray<{ stat: SportStat; value: number }>, admin: { userId: string; note: string | null }): Promise<{ entry: SettledResultEntryConsequence | null; stats: PlayerStatValue[] }> {
    const { sportEventId, gameId, participantId } = place;
    if (new Set(stats.map((each) => each.stat)).size !== stats.length) {
      throw new SportEventError('The stats name one stat twice; name each stat once.', 'BAD_REQUEST', 400);
    }
    const source = await handFactSourceOf(this.deps.sportEvents, sportEventId, [AdminOverrideFact.GAME_PLAYER_STAT], admin, 'Stats entered on a real event need a note saying why.');
    const game = await this.requireGame(place);
    if (source.kind === 'TEST_DATA') return { entry: null, stats: lineOf(await this.write(game, participantId, stats, source)) };

    // The event's lock first, before the stats are read (#3501): the box score sync's write waits for the entry, or the entry for it.
    const lock = await this.deps.entries.lockFor([AdminOverrideFact.GAME_PLAYER_STAT], { sportEventId });
    const [standing, kept] = await Promise.all([
      standingOverridesToWrite(this.deps.overrides, [AdminOverrideFact.GAME_PLAYER_STAT], { sportEventId }),
      this.deps.stats.findGameStats([gameId]),
    ]);
    const rowOf = (stat: SportStat) => kept.find((row) => row.participantId === participantId && row.stat === stat);
    const decisions = new Map<SportStat, Extract<AdminEntryDecision, { refused: null }>>();
    for (const { stat, value } of stats) {
      const row = rowOf(stat);
      const override = row === undefined ? null : standing.find((each) => each.subjectId === row.id) ?? null;
      // A stat can be unstated: removing an override the feed holds nothing against empties it, so no value is unstated.
      const decision = decideAdminEntry(GAME_PLAYER_STAT, override, row?.value ?? null, value, null);
      if (decision.refused !== null) {
        throw refusalError(decision.refused, {
          [AdminEntryRefusal.SAME_VALUE]: () => new SportEventError(`The player already holds ${stat} at ${String(value)}: send only a stat that changes.`, 'ADMIN_OVERRIDE_SAME_AS_FEED', 409),
          [AdminEntryRefusal.REMOVE_TO_RESTORE]: () => new SportEventError(`The ${stat} entered is the feed's that the standing correction holds out: remove the correction instead.`, 'ADMIN_OVERRIDE_REMOVE_TO_RESTORE', 409),
          // A player's stat may always be corrected.
          [AdminEntryRefusal.FEED_STATES_IT]: () => new Error('A player\'s stat was refused as fed in full, which a correctable fact never is.'),
        });
      }
      decisions.set(stat, decision);
    }
    const prepared = await this.deps.consequences.beforeWrite([{ sportEventId, seasonSlotIds: [game.seasonSlotId], changedGames: [] }]);
    const rows = await this.write(game, participantId, stats, source);
    // Every stat's override in one call, however many the list names: each its own override, with the one note.
    await this.deps.entries.recordMany(lock, stats.map(({ stat }) => {
      const row = rows.find((each) => each.stat === stat);
      const decision = decisions.get(stat);
      if (row === undefined || decision === undefined) throw new Error(`Player ${participantId} has no ${stat} in Game ${gameId} after it was saved.`);
      return { subject: adminOverrideKeyOf({ fact: AdminOverrideFact.GAME_PLAYER_STAT, subjectId: row.id }), decision };
    }), source, this.deps.now());
    this.deps.logger?.info({ sportEventId, gameId, participantId, stats: stats.length }, 'A root admin entered a player\'s box score stats on a real event; the feed leaves them to the admin');
    return { entry: await this.deps.consequences.afterWrite(prepared), stats: lineOf(rows) };
  }

  /**
   * One stat's value written by an override's action (#3284): a correction's or the feed's value
   * written back, through the same writer. Null empties the stat (a removed fill: the feed never
   * sent one): its row stays with the overrides that keyed it, and reads as a stat not stated.
   */
  async writeStat(place: PlayerStatPlace, value: number | null, source: FactSource): Promise<void> {
    const game = await this.requireGame(place);
    if (value !== null) {
      await this.write(game, place.participantId, [{ stat: place.stat, value }], source);
      return;
    }
    const row = (await this.deps.stats.findGameStats([place.gameId])).find((each) => each.participantId === place.participantId && each.stat === place.stat);
    if (row !== undefined) await this.deps.writer.emptyAdminStat({ sportLeagueId: game.sportLeagueId, game, statRowId: row.id });
  }

  /** The provider the event's league reads box scores from; null where none is selected, or the event is gone. */
  async boxScoreProviderOf(sportEventId: string): Promise<ProviderCode | null> {
    const event = await this.deps.sportEvents.findById(sportEventId);
    const league = event === null ? null : await this.deps.sportLeagues.findById(event.sportLeagueId);
    return league === null ? null : syncProviderOf(league, ProviderSyncKind.BOX_SCORES)?.providerCode ?? null;
  }

  /** The place's Game in its event, with the player one of the league's: refused otherwise. */
  private async requireGame({ sportEventId, gameId, participantId }: Omit<PlayerStatPlace, 'stat'>): Promise<StatGame> {
    const event = await this.deps.sportEvents.findById(sportEventId);
    if (event === null) throw new SportEventError(`Sport event ${sportEventId} was not found.`, 'EVENT_NOT_FOUND', 404);
    const [games, inLeague] = await Promise.all([
      this.deps.stats.findStatGames({ sportLeagueId: event.sportLeagueId, providerCode: null, sportEventRoundMatchGameIds: [gameId] }),
      this.deps.stats.findLeagueParticipantIds({ sportLeagueId: event.sportLeagueId, participantIds: [participantId] }),
    ]);
    const game = games.find((each) => each.sportEventId === sportEventId);
    if (game === undefined) throw new SportEventError(`Game ${gameId} is not in event ${sportEventId}.`, 'BOX_SCORE_GAME_NOT_FOUND', 404);
    if (!inLeague.has(participantId)) throw new SportEventError(`Player ${participantId} is not one of the event's league's participants.`, 'BOX_SCORE_PLAYER_NOT_IN_LEAGUE', 422);
    return game;
  }

  private async write(game: StatGame, participantId: string, stats: ReadonlyArray<{ stat: SportStat; value: number }>, source: FactSource) {
    const written = await this.deps.writer.writeAdminStats({ sportLeagueId: game.sportLeagueId, game, participantId, stats, source, at: this.deps.now() });
    if (!written.placed) {
      throw new SportEventError(`Player ${participantId} has no stats in Game ${game.sportEventRoundMatchGameId} and is not a side of it: their first stats come from the feed, which names their team.`, 'BOX_SCORE_PLAYER_NOT_IN_GAME', 422);
    }
    return written.rows;
  }
}
