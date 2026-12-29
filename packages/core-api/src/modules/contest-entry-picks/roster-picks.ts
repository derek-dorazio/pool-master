/**
 * An entry's roster picks joined with who they are (#2971, #3995). A pick has two homes, one per kind
 * of contest: a field row (`ContestEntryPick`) in a contest picked event by event, a Season team
 * (`ContestEntrySeasonTeamPick`) in a contest covering a whole Season. The picks are the contests
 * owner's; the field rows are the events owner's, the Season teams the sport catalog's and the
 * names the participants'. Every read here answers both kinds as picks of field rows, so scoring,
 * boards, lineups, receipts and reminders read one shape and never the second table.
 */

import {
  RosterPickPool,
  type BracketSeatRepository,
  type ContestEntryPickInEvent,
  type ContestEntryPickRepository,
  type ContestEntryPickWithParticipant,
  type LockedEntryPick,
  type PickedFieldRowFacts,
  type PickedPlayReader,
  type SeasonTeamPick,
  type SportLeagueParticipantRepository,
} from '@poolmaster/shared/db';
import type { ContestEntryPick } from '@poolmaster/shared/domain';

export interface RosterPicksDeps {
  picks: Pick<ContestEntryPickRepository, 'findFieldPicksInEvents' | 'findFieldPicks' | 'findSeasonTeamPicks'>;
  play: Pick<PickedPlayReader, 'findFieldRows' | 'findFieldRowsOf'>;
  seasonTeams: Pick<BracketSeatRepository, 'findParticipantIdsOfTeams'>;
  participants: Pick<SportLeagueParticipantRepository, 'findNamesInOrder'>;
}

/** A pick as the pick of one field row. */
interface FieldRowPick {
  pick: ContestEntryPick;
  row: PickedFieldRowFacts;
}

/** A field row as a room holds it: with the participant's name. */
export interface RoomFieldRow extends PickedFieldRowFacts {
  participantName: string;
}

/** A Season-team pick with its team and the team's rows in the events asked for, by event. */
interface SeasonTeamPickInEvents {
  pick: SeasonTeamPick;
  participantId: string;
  rows: ReadonlyMap<string, PickedFieldRowFacts>;
}

export class RosterPicks {
  constructor(private readonly deps: RosterPicksDeps) {}

  /**
   * The entries' picks in the events asked for alone (#1162), each with its event: a leaderboard
   * reads only the events it scores, not every pick the entries made across the contest. A
   * Season-team pick is answered in each asked event: as its team's field row there, or as the team
   * itself where the event's field holds no row for it. The events are the entries' contests' own,
   * and only the table of those contests' pick pool (`rosterPickPoolOf`) is read.
   * Don't use for: one event's lineup or room (`findByEntriesInEvent`).
   */
  async findByEntriesAndEvents(entryIds: readonly string[], sportEventIds: readonly string[], pool: RosterPickPool): Promise<ContestEntryPickInEvent[]> {
    if (pool === RosterPickPool.EVENT_FIELD) {
      const picks = await this.withRows(await this.deps.picks.findFieldPicksInEvents(entryIds, sportEventIds));
      return picks.sort(comparePicks).map(({ pick, row }) => ({ ...pick, sportEventId: row.sportEventId }));
    }
    const seasonTeamPicks = await this.ofSeasonTeams(entryIds, sportEventIds);
    const outsideField = seasonTeamPicks.flatMap(({ pick, participantId, rows }) => (
      sportEventIds.filter((sportEventId) => !rows.has(sportEventId)).map((sportEventId) => ({ pick, participantId, sportEventId }))));
    const names = await this.namesOf(outsideField.map(({ participantId }) => participantId));
    return [
      ...seasonTeamPicks.flatMap(({ pick, rows }) => [...rows.values()].map((row) => asFieldRowPick(pick, row)))
        .sort(comparePicks)
        .map(({ pick, row }) => ({ ...pick, sportEventId: row.sportEventId })),
      ...outsideField.map(({ pick, participantId, sportEventId }) => ({
        id: pick.id,
        entryId: pick.entryId,
        pickedAt: pick.pickedAt,
        sportEventId,
        sportEventParticipantId: null,
        seasonTeam: { sportLeagueSeasonTeamId: pick.sportLeagueSeasonTeamId, participantId, participantName: nameOf(names, participantId) },
      })),
    ];
  }

  /**
   * Every pick one contest's entries hold, with who each is: a Season-team pick listed once, as its
   * team's row in the first of `sportEventIds` whose field holds it (the contest's events, in play
   * order). Both pick tables are read, though an entry holds picks in one alone: which one is in the
   * contest's configuration, which no caller holds, and asking for it would cost the call it saves.
   * Don't use for: an entry of a contest with no roster, which holds none; one event's picks,
   * a lineup (#713) or a room's (`findByEntriesInEvent`); or one event's counts (`ContestEntryPickRepository.countByEntriesInEvent`).
   */
  async findByEntriesWithParticipant(entryIds: readonly string[], sportEventIds: readonly string[]): Promise<ContestEntryPickWithParticipant[]> {
    const [fieldPicks, seasonTeamPicks] = await Promise.all([
      this.deps.picks.findFieldPicks(entryIds).then((picks) => this.withRows(picks)),
      this.ofSeasonTeams(entryIds, sportEventIds),
    ]);
    const inFirstEvent = seasonTeamPicks.flatMap(({ pick, rows }) => {
      const row = sportEventIds.flatMap((sportEventId) => rows.get(sportEventId) ?? []).at(0);
      return row === undefined ? [] : [asFieldRowPick(pick, row)];
    });
    return this.withNames([...fieldPicks, ...inFirstEvent].sort(comparePicks));
  }

  /**
   * The entries' picks in one event with who each is (#1196, #3973): a lineup is one event's picks
   * (#713). Only the table of the contest's pick pool (`rosterPickPoolOf`) is read, since an entry
   * holds picks of that kind alone; a Season-team pick is answered as its team's row in the
   * event's field, and left out where the field holds no row for the team.
   * Don't use for: other teams' pick counts in a room whose picks are hidden
   * (`ContestEntryPickRepository.countByEntriesInEvent`), or picks across every event
   * (`findByEntriesWithParticipant`).
   */
  async findByEntriesInEvent(entryIds: readonly string[], sportEventId: string, pool: RosterPickPool): Promise<ContestEntryPickWithParticipant[]> {
    return this.withNames(await this.inEvent(entryIds, sportEventId, pool));
  }

  /**
   * `findByEntriesInEvent` for a room, which has read the event's whole field with its names: the
   * picks are joined with the rows it holds, and only one of a row it does not hold is asked of its owner.
   * Called by: `SelectionService`, for the room it answers.
   * Don't use for: a caller that has not read the field for its own answer (`findByEntriesInEvent`).
   */
  async findInRoom(entryIds: readonly string[], sportEventId: string, pool: RosterPickPool, room: readonly RoomFieldRow[]): Promise<ContestEntryPickWithParticipant[]> {
    return this.withNames(await this.inEvent(entryIds, sportEventId, pool, room), room);
  }

  /**
   * One entry's picks in one event, oldest first, as a pick change or a submit judges them under the
   * entry's lock (#1259, #3075); no names. `held` is rows of the event's field the caller has read:
   * only a row it does not hold is asked of its owner.
   * Called by: `ContestEntryPickService`.
   * Don't use for: showing a lineup (`findByEntriesInEvent`).
   */
  async findOfEntryInEvent(entryId: string, sportEventId: string, pool: RosterPickPool, held: readonly PickedFieldRowFacts[] = []): Promise<LockedEntryPick[]> {
    return (await this.inEvent([entryId], sportEventId, pool, held)).map(({ pick, row }) => ({
      id: pick.id,
      sportEventParticipantId: row.id,
      participantId: row.participantId,
      lineupSlot: pick.lineupSlot ?? null,
    }));
  }

  private async inEvent(entryIds: readonly string[], sportEventId: string, pool: RosterPickPool, held: readonly PickedFieldRowFacts[] = []): Promise<FieldRowPick[]> {
    const picks = pool === RosterPickPool.SEASON_TEAMS
      ? (await this.ofSeasonTeams(entryIds, [sportEventId], held)).flatMap(({ pick, rows }) => [...rows.values()].map((row) => asFieldRowPick(pick, row)))
      : await this.withRows(await this.deps.picks.findFieldPicksInEvents(entryIds, [sportEventId]), held);
    return picks.sort(comparePicks);
  }

  /** The picks with the rows they name: a row deleted between the reads took its picks with it. */
  private async withRows(picks: readonly ContestEntryPick[], held: readonly PickedFieldRowFacts[] = []): Promise<FieldRowPick[]> {
    const rowOf = new Map(held.map((row) => [row.id, row]));
    const rows = await this.deps.play.findFieldRows(picks.map((pick) => pick.sportEventParticipantId).filter((id) => !rowOf.has(id)));
    for (const row of rows) rowOf.set(row.id, row);
    return picks.flatMap((pick) => {
      const row = rowOf.get(pick.sportEventParticipantId);
      return row === undefined ? [] : [{ pick, row }];
    });
  }

  /** `held`: rows of these events' fields the caller has read, asked of no owner. */
  private async ofSeasonTeams(entryIds: readonly string[], sportEventIds: readonly string[], held: readonly PickedFieldRowFacts[] = []): Promise<SeasonTeamPickInEvents[]> {
    const picks = await this.deps.picks.findSeasonTeamPicks(entryIds);
    if (picks.length === 0) return [];
    const participantIds = await this.deps.seasonTeams.findParticipantIdsOfTeams([...new Set(picks.map((pick) => pick.sportLeagueSeasonTeamId))]);
    const rowsOf = new Map<string, Map<string, PickedFieldRowFacts>>();
    const heldOf = new Set(held.map((row) => row.participantId));
    const asked = await this.deps.play.findFieldRowsOf([...participantIds.values()].filter((id) => !heldOf.has(id)), sportEventIds);
    for (const row of [...held, ...asked]) {
      const rows = rowsOf.get(row.participantId) ?? new Map<string, PickedFieldRowFacts>();
      rowsOf.set(row.participantId, rows.set(row.sportEventId, row));
    }
    return picks.flatMap((pick) => {
      const participantId = participantIds.get(pick.sportLeagueSeasonTeamId);
      return participantId === undefined ? [] : [{ pick, participantId, rows: rowsOf.get(participantId) ?? new Map<string, PickedFieldRowFacts>() }];
    });
  }

  private async withNames(picks: readonly FieldRowPick[], held: readonly RoomFieldRow[] = []): Promise<ContestEntryPickWithParticipant[]> {
    const heldNames = new Map(held.map((row) => [row.participantId, row.participantName]));
    const names = new Map([...heldNames, ...await this.namesOf(picks.map(({ row }) => row.participantId).filter((id) => !heldNames.has(id)))]);
    return picks.map(({ pick, row: { sportEventId, participantId } }) => ({
      ...pick,
      sportEventId,
      participant: { participantId, participantName: nameOf(names, participantId) },
    }));
  }

  private async namesOf(participantIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const ids = [...new Set(participantIds)];
    return new Map((await this.deps.participants.findNamesInOrder(ids)).map(({ id, name }) => [id, name]));
  }
}

/** What a reader of rooms, boards and entries takes. */
export type RosterPickReads = Pick<RosterPicks, 'findByEntriesAndEvents' | 'findByEntriesWithParticipant' | 'findByEntriesInEvent' | 'findInRoom'>;

function asFieldRowPick({ sportLeagueSeasonTeamId: _sportLeagueSeasonTeamId, ...pick }: SeasonTeamPick, row: PickedFieldRowFacts): FieldRowPick {
  return { pick: { ...pick, sportEventParticipantId: row.id }, row };
}

/** A pick holds its participant's row, which cannot be deleted while it does. */
function nameOf(names: ReadonlyMap<string, string>, participantId: string): string {
  const name = names.get(participantId);
  if (name === undefined) throw new Error(`Participant ${participantId} is picked and is not stored.`);
  return name;
}

/** A draw's picks in deal order; a member's (no sequence, #2630) by when they were made; then id. One order for picks of both kinds. */
function comparePicks({ pick: left }: FieldRowPick, { pick: right }: FieldRowPick): number {
  if (left.pickSequence !== right.pickSequence) {
    if (left.pickSequence === undefined || right.pickSequence === undefined) return left.pickSequence === undefined ? 1 : -1;
    return left.pickSequence - right.pickSequence;
  }
  return left.pickedAt.getTime() - right.pickedAt.getTime() || left.id.localeCompare(right.id);
}
