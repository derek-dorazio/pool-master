/**
 * An entry's game picks joined with what they are of (#3995): the picks are the contests owner's;
 * the event and week a picked match is in, and who a picked field row stands for, are the events
 * owner's. The one join of the two, and the one way a member's game picks change.
 */

import type {
  ContestEntryRoundMatchPredictionRepository,
  ContestEntryRoundMatchPredictionSave,
  ContestEntryRoundMatchPredictionSaveResult,
  ContestEntryRoundMatchPredictionSidedWrite,
  ContestEntrySeasonPrediction,
  LockedPredictionWeek,
  MissedPick,
  PickedMatchSides,
  PickedPlayReader,
} from '@poolmaster/shared/db';
import { compareMatchPlaces, type ContestEntryRoundMatchPrediction } from '@poolmaster/shared/domain';

export interface GamePicksDeps {
  picks: Pick<ContestEntryRoundMatchPredictionRepository, 'findPicksInEvents' | 'findPicksInSeasonSlots' | 'findSettledWrong' | 'lockForChange' | 'writeChange'>;
  play: PickedPlayReader;
}

export class GamePicks {
  constructor(private readonly deps: GamePicksDeps) {}

  /**
   * Several entries' picks on several events' games, by entry, each in game order, with its event,
   * week and team: a survivor season's read (#719).
   * Don't use for: named weeks (`findInSeasonSlots`).
   */
  async findByEntriesAndEvents(contestEntryIds: readonly string[], sportEventIds: readonly string[]): Promise<ContestEntrySeasonPrediction[]> {
    return this.withPlay(await this.deps.picks.findPicksInEvents(contestEntryIds, sportEventIds));
  }

  /**
   * The same for the games of the named Season slots (#4052), with what settlement saved on each: the
   * weeks a pick'em board scores live or lists pick by pick, and the week a settle scores.
   * Don't use for: a whole survivor season (`findByEntriesAndEvents`), a bracket
   * (`ContestEntryRoundMatchPredictionRepository.findByEntriesAndEvent`), or the wrong picks of settled
   * weeks (`findMissedInSettledSlots`).
   */
  async findInSeasonSlots(contestEntryIds: readonly string[], seasonSlotIds: readonly string[]): Promise<ContestEntrySeasonPrediction[]> {
    return this.withPlay(await this.deps.picks.findPicksInSeasonSlots(contestEntryIds, seasonSlotIds));
  }

  /**
   * The contests' picks that settlement saved as wrong (#3969, #4052), by entry, each in game order:
   * the teams a pick'em board says an entry missed in its settled weeks. A pick of a week not
   * settled is none of them. Three reads however many contests.
   * Don't use for: a week under way (scored from its results), or how many picks were right
   * (`correctPickCount` on the standing).
   */
  async findMissedInSettledSlots(contestIds: readonly string[]): Promise<MissedPick[]> {
    const wrong = await this.withPlay(await this.deps.picks.findSettledWrong(contestIds));
    // A pick of a play-in-fed seat names no team; only a bracket holds one, and no weekly board reads it.
    return wrong.flatMap(({ contestId, contestEntryId, seasonSlotId, participantId }) => (participantId === null ? [] : [{ contestId, contestEntryId, seasonSlotId, participantId }]));
  }

  /**
   * The one write of an entry's game picks for one event: takes the entry's lock, reads the week (and
   * for a survivor week the entry's season) under it, hands it to `decide`, and writes what it
   * answers. For the prediction service's pick save and tiebreaker, the week's submit
   * (`submitGamePicks`) and reopening a voided week, each in its request's or job's unit of work.
   *
   * The week is read under the lock, so two changes to one entry's picks run one after the other and
   * each judges the week the other left (#1268). Otherwise both could delete a game's pick before
   * either inserts, hitting the (entry, game) unique index (#1254), or a submit could pass picks a
   * clear was removing.
   */
  async save({ contestEntryId, sportEventId, contestSeasonSlotId, season: seasonRead, at, decide }: ContestEntryRoundMatchPredictionSave): Promise<ContestEntryRoundMatchPredictionSaveResult> {
    const inSeason = seasonRead !== undefined;
    const locked = await this.deps.picks.lockForChange({
      contestEntryId,
      sportEventIds: inSeason ? [sportEventId, ...seasonRead.sportEventIds] : [sportEventId],
      contestSeasonSlotId: inSeason ? null : contestSeasonSlotId,
      at,
    });
    // A survivor week also reads the entry's other weeks under the lock (#1326).
    const season = inSeason ? { slots: locked.slots, predictions: await this.withPlay(locked.predictions, seasonRead.picksRead) } : null;
    const before: LockedPredictionWeek = {
      predictions: season === null ? locked.predictions : picksOfEvent(season.predictions, sportEventId),
      // At most one row for the slot: (entry, slot) is unique.
      slot: locked.slots.find((row) => row.contestSeasonSlotId === contestSeasonSlotId) ?? null,
      season,
    };
    const change = decide(before);
    if (change === null) return { written: null, week: before };

    const { saves, clearedMatchIds, slotStatus, tiebreakerValue, jobs = [] } = change;
    // A saved pick replaces the game's earlier one: both go in one delete, and the saves in one insert (#1254).
    const removed = new Set([...clearedMatchIds, ...saves.map((save) => save.sportEventRoundMatchId)]);
    const kept = before.predictions.filter((pick) => !removed.has(pick.sportEventRoundMatchId));
    const matches = await this.matchesOf(saves.length === 0 ? [] : [...kept, ...saves]);
    const { created, slot } = await this.deps.picks.writeChange({
      contestEntryId,
      contestId: locked.contestId,
      contestSeasonSlotId,
      slot: before.slot,
      removedMatchIds: [...removed],
      picks: saves.map((save) => sidedPickOf(save, matches)),
      slotStatus,
      tiebreakerValue,
      jobs,
      at,
    });
    return {
      written: change,
      // The season is the entry's other weeks, which this change does not write.
      week: { predictions: created.length === 0 ? kept : inGameOrder([...kept, ...created], matches), slot, season },
    };
  }

  /**
   * The picks with their games' event and week and their teams' participants: a match or row deleted
   * between the reads took its pick with it. `joined` are picks the caller has read this way
   * already, so only a game or team not among them is asked for. A pick's team is on its game's
   * side unless the side has changed since; only then is its row asked for by itself.
   */
  private async withPlay<Pick extends { sportEventRoundMatchId: string; sportEventParticipantId: string | null }>(picks: readonly Pick[], joined: readonly ContestEntrySeasonPrediction[] = []): Promise<(Pick & { sportEventId: string; seasonSlotId: string; participantId: string | null })[]> {
    const weekOf = new Map<string, { sportEventId: string; seasonSlotId: string }>(joined.map((pick) => [pick.sportEventRoundMatchId, pick]));
    const participantOf = new Map(joined.flatMap((pick) => (pick.sportEventParticipantId === null || pick.participantId === null ? [] : [[pick.sportEventParticipantId, pick.participantId] as const])));
    for (const week of await this.deps.play.findMatchWeeks(picks.map((pick) => pick.sportEventRoundMatchId).filter((id) => !weekOf.has(id)))) {
      weekOf.set(week.sportEventRoundMatchId, week);
      for (const row of week.fieldRows) participantOf.set(row.id, row.participantId);
    }
    for (const row of await this.deps.play.findFieldRows(picks.flatMap((pick) => pick.sportEventParticipantId ?? []).filter((id) => !participantOf.has(id)))) {
      participantOf.set(row.id, row.participantId);
    }
    return picks.flatMap((pick) => {
      const week = weekOf.get(pick.sportEventRoundMatchId);
      const participantId = pick.sportEventParticipantId === null ? null : participantOf.get(pick.sportEventParticipantId);
      return week === undefined || participantId === undefined ? [] : [{ ...pick, sportEventId: week.sportEventId, seasonSlotId: week.seasonSlotId, participantId }];
    });
  }

  private async matchesOf(picks: readonly { sportEventRoundMatchId: string }[]): Promise<ReadonlyMap<string, PickedMatchSides>> {
    const matches = await this.deps.play.findMatchSides(picks.map((pick) => pick.sportEventRoundMatchId));
    return new Map(matches.map((match) => [match.sportEventRoundMatchId, match]));
  }
}

/** What a reader of joined game picks takes. */
export type GamePickReads = Pick<GamePicks, 'findByEntriesAndEvents' | 'findInSeasonSlots' | 'findMissedInSettledSlots'>;

/** The picks on one event's games, of several events' as joined. */
export function picksOfEvent(picks: readonly ContestEntrySeasonPrediction[], sportEventId: string): ContestEntryRoundMatchPrediction[] {
  return picks
    .filter((pick) => pick.sportEventId === sportEventId)
    .map(({ sportEventId: _sportEventId, seasonSlotId: _seasonSlotId, participantId: _participantId, ...pick }) => pick);
}

function matchOf(matches: ReadonlyMap<string, PickedMatchSides>, sportEventRoundMatchId: string): PickedMatchSides {
  const match = matches.get(sportEventRoundMatchId);
  if (match === undefined) throw new Error(`Match ${sportEventRoundMatchId} has a pick and is not stored.`);
  return match;
}

/** A pick names its match side by number (#2046); its row stores the side. */
function sidedPickOf({ sideNumber, ...pick }: ContestEntryRoundMatchPredictionSidedWrite, matches: ReadonlyMap<string, PickedMatchSides>) {
  const side = matchOf(matches, pick.sportEventRoundMatchId).sides.find((each) => each.sideNumber === sideNumber);
  if (side === undefined) throw new Error(`Match ${pick.sportEventRoundMatchId} has no side ${String(sideNumber)}.`);
  return { ...pick, sportEventRoundMatchSideId: side.id };
}

/** Game order: round first, then the match's number within its round (#2161). */
function inGameOrder(picks: readonly ContestEntryRoundMatchPrediction[], matches: ReadonlyMap<string, PickedMatchSides>): ContestEntryRoundMatchPrediction[] {
  return [...picks].sort((left, right) => compareMatchPlaces(matchOf(matches, left.sportEventRoundMatchId), matchOf(matches, right.sportEventRoundMatchId)));
}
