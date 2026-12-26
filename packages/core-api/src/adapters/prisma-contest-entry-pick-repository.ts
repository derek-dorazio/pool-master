/**
 * Prisma adapter for the read-only ContestEntryPickRepository port. There is no insert here on
 * purpose: `ContestEntryPickService` is the single insert path (plans/117 §7.1).
 */

import { RosterPickPool } from '@poolmaster/shared/db';
import type { Prisma } from '@prisma/client';
import type {
  ContestEntryPickInEvent,
  ContestEntryPickRepository,
  ContestEntryPickWithParticipant,
} from '@poolmaster/shared/db';
import { mapContestEntryPickRowToDomain, type ContestEntryPickRow } from '../mappers/contest-entry-picks.mapper';
import { COVERED_SLOT_ORDER, COVERED_SLOT_PLAY_ORDER_SELECT, inPlayOrder } from './prisma-contest-repository';
import type { RepositoryClient } from '../core/repository-client';

const FIELD_ROW_SELECT = {
  id: true,
  sportEventId: true,
  participantId: true,
  status: true,
  participant: { select: { name: true } },
} as const satisfies Prisma.SportEventParticipantSelect;

/**
 * A Season-team pick (`ContestEntrySeasonTeamPick`, #2971) with its team's field rows in the events
 * `inEvents` names: the pick is of the team for the whole Season, and in each event it is that
 * team's field row there, found by the Season team's participant. A team with no row in an event
 * (it is not in that event's field) has no pick there.
 */
function seasonTeamPickSelect(inEvents: Prisma.SportEventParticipantWhereInput) {
  return {
    id: true,
    entryId: true,
    isAutoPicked: true,
    lineupSlot: true,
    pickSequence: true,
    pickedAt: true,
    createdAt: true,
    updatedAt: true,
    seasonTeam: { select: { team: { select: { sportEventParticipants: { where: inEvents, select: FIELD_ROW_SELECT } } } } },
  } as const satisfies Prisma.ContestEntrySeasonTeamPickSelect;
}

type FieldRow = Prisma.SportEventParticipantGetPayload<{ select: typeof FIELD_ROW_SELECT }>;
type PickRow = ContestEntryPickRow & { sportEventParticipant: FieldRow };
type SeasonTeamPickRow = Omit<ContestEntryPickRow, 'sportEventParticipantId'> & { seasonTeam: { team: { sportEventParticipants: FieldRow[] } } };

/** A Season-team pick as the pick of one of its team's field rows. */
function asFieldPick(pick: SeasonTeamPickRow, row: FieldRow): PickRow {
  return {
    id: pick.id,
    entryId: pick.entryId,
    isAutoPicked: pick.isAutoPicked,
    lineupSlot: pick.lineupSlot,
    pickSequence: pick.pickSequence,
    pickedAt: pick.pickedAt,
    createdAt: pick.createdAt,
    updatedAt: pick.updatedAt,
    sportEventParticipantId: row.id,
    sportEventParticipant: row,
  };
}

/** A draw's picks in deal order; a member's (no sequence, #2630) by when they were made; then id. One order for picks of both kinds. */
function comparePicks(left: PickRow, right: PickRow): number {
  if (left.pickSequence !== right.pickSequence) {
    if (left.pickSequence === null || right.pickSequence === null) return left.pickSequence === null ? 1 : -1;
    return left.pickSequence - right.pickSequence;
  }
  return left.pickedAt.getTime() - right.pickedAt.getTime() || left.id.localeCompare(right.id);
}

function withParticipant(row: PickRow): ContestEntryPickWithParticipant {
  const { sportEventParticipant, ...pick } = row;
  return {
    ...mapContestEntryPickRowToDomain(pick),
    sportEventId: sportEventParticipant.sportEventId,
    participant: {
      participantId: sportEventParticipant.participantId,
      participantName: sportEventParticipant.participant.name,
      status: sportEventParticipant.status,
    },
  };
}

/**
 * The one place a roster pick is read (#2971). A pick has two homes, one per kind of contest: a
 * field row (`ContestEntryPick`) in a contest picked event by event, a Season team
 * (`ContestEntrySeasonTeamPick`) in a contest covering a whole Season. Every read here answers both
 * as picks of field rows, so scoring, boards, lineups, receipts and reminders read one shape and
 * never the second table. Each read asks the two pick tables once each, never the entries.
 */
export class PrismaContestEntryPickRepository implements ContestEntryPickRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async findByEntriesAndEvents(entryIds: readonly string[], sportEventIds: readonly string[]): Promise<ContestEntryPickInEvent[]> {
    if (entryIds.length === 0 || sportEventIds.length === 0) return [];
    const inEvents = { sportEventId: { in: [...sportEventIds] } };
    const [picks, seasonTeamPicks] = await Promise.all([
      this.prisma.contestEntryPick.findMany({
        where: { entryId: { in: [...entryIds] }, sportEventParticipant: inEvents },
        include: { sportEventParticipant: { select: FIELD_ROW_SELECT } },
      }),
      this.prisma.contestEntrySeasonTeamPick.findMany({
        where: { entryId: { in: [...entryIds] } },
        select: {
          ...seasonTeamPickSelect(inEvents),
          sportLeagueSeasonTeamId: true,
          seasonTeam: { select: { team: { select: { id: true, name: true, sportEventParticipants: { where: inEvents, select: FIELD_ROW_SELECT } } } } },
          // The asked events the pick's contest covers: only there is the team answered when it has no row.
          entry: { select: { contest: { select: { seasonSlots: { where: { seasonSlot: { eventSlot: inEvents } }, select: { seasonSlot: { select: { eventSlot: { select: { sportEventId: true } } } } } } } } } },
        },
      }),
    ]);
    const inField: PickRow[] = [...picks, ...seasonTeamPicks.flatMap((pick) => pick.seasonTeam.team.sportEventParticipants.map((row) => asFieldPick(pick, row)))];
    const outsideField = seasonTeamPicks.flatMap((pick): ContestEntryPickInEvent[] => {
      const { team } = pick.seasonTeam;
      const held = new Set(team.sportEventParticipants.map((row) => row.sportEventId));
      const covered = new Set(pick.entry.contest.seasonSlots.flatMap((slot) => slot.seasonSlot.eventSlot?.sportEventId ?? []));
      return [...covered].filter((sportEventId) => !held.has(sportEventId)).map((sportEventId) => ({
        id: pick.id,
        entryId: pick.entryId,
        pickedAt: pick.pickedAt,
        sportEventId,
        sportEventParticipantId: null,
        seasonTeam: { sportLeagueSeasonTeamId: pick.sportLeagueSeasonTeamId, participantId: team.id, participantName: team.name },
      }));
    });
    return [
      ...inField.sort(comparePicks).map((row) => {
        const { sportEventParticipant, ...pick } = row;
        return { ...mapContestEntryPickRowToDomain(pick), sportEventId: sportEventParticipant.sportEventId };
      }),
      ...outsideField,
    ];
  }

  async findByEntriesWithParticipant(
    entryIds: readonly string[],
    options?: { sportEventId?: string; pool?: RosterPickPool },
  ): Promise<ContestEntryPickWithParticipant[]> {
    if (entryIds.length === 0) return [];
    if (options?.sportEventId !== undefined) {
      return (await this.picksIn(entryIds, { sportEventId: options.sportEventId }, options.pool)).map(withParticipant);
    }
    // Every event: a Season-team pick is listed once, as its team's row in the first event of its
    // contest, in play order, whose field holds the team.
    const ofTheirContests = { slots: { some: { seasonSlot: { contestSlots: { some: { contest: { entries: { some: { id: { in: [...entryIds] } } } } } } } } } };
    const [picks, seasonTeamPicks] = await Promise.all([
      this.prisma.contestEntryPick.findMany({ where: { entryId: { in: [...entryIds] } }, include: { sportEventParticipant: { select: FIELD_ROW_SELECT } } }),
      this.prisma.contestEntrySeasonTeamPick.findMany({
        where: { entryId: { in: [...entryIds] } },
        select: {
          ...seasonTeamPickSelect({ sportEvent: ofTheirContests }),
          entry: { select: { contest: { select: { seasonSlots: { orderBy: COVERED_SLOT_ORDER, select: { seasonSlot: { select: COVERED_SLOT_PLAY_ORDER_SELECT } } } } } } },
        },
      }),
    ]);
    const inFirstEvent = seasonTeamPicks.flatMap((pick): PickRow[] => {
      const eventsInPlayOrder = inPlayOrder(pick.entry.contest.seasonSlots).flatMap((slot) => (slot.seasonSlot.eventSlot === null ? [] : [slot.seasonSlot.eventSlot.sportEventId]));
      const rows = new Map(pick.seasonTeam.team.sportEventParticipants.map((row) => [row.sportEventId, row]));
      const row = eventsInPlayOrder.flatMap((id) => rows.get(id) ?? []).at(0);
      return row === undefined ? [] : [asFieldPick(pick, row)];
    });
    return [...picks, ...inFirstEvent].sort(comparePicks).map(withParticipant);
  }

  /** Picks per entry, of either kind; an entry with none is absent from the map. */
  async countByEntries(entryIds: readonly string[]): Promise<Map<string, number>> {
    if (entryIds.length === 0) return new Map();
    const where = { entryId: { in: [...entryIds] } };
    const [picks, seasonTeamPicks] = await Promise.all([
      this.prisma.contestEntryPick.groupBy({ by: ['entryId'], where, _count: { id: true } }),
      this.prisma.contestEntrySeasonTeamPick.groupBy({ by: ['entryId'], where, _count: { id: true } }),
    ]);
    const counts = new Map<string, number>();
    for (const row of [...picks, ...seasonTeamPicks]) counts.set(row.entryId, (counts.get(row.entryId) ?? 0) + row._count.id);
    return counts;
  }

  async countByEntriesInEvent(entryIds: readonly string[], sportEventId: string, pool: RosterPickPool): Promise<Map<string, number>> {
    if (entryIds.length === 0) return new Map();
    const ofEntries = { entryId: { in: [...entryIds] } };
    // The pool's one table: an entry holds picks of its contest's pool alone.
    const rows = pool === RosterPickPool.SEASON_TEAMS
      ? await this.prisma.contestEntrySeasonTeamPick.groupBy({ by: ['entryId'], where: { ...ofEntries, seasonTeam: { team: { sportEventParticipants: { some: { sportEventId } } } } }, _count: { id: true } })
      : await this.prisma.contestEntryPick.groupBy({ by: ['entryId'], where: { ...ofEntries, sportEventParticipant: { sportEventId } }, _count: { id: true } });
    return new Map(rows.map((row) => [row.entryId, row._count.id]));
  }

  /**
   * The entries' picks in the events `inEvents` names, in the one pick order (`comparePicks`): of
   * both kinds, or of the one kind `pool` names, whose table alone is then read.
   */
  private async picksIn(entryIds: readonly string[], inEvents: Prisma.SportEventParticipantWhereInput, pool?: RosterPickPool): Promise<PickRow[]> {
    const [picks, seasonTeamPicks] = await Promise.all([
      pool === RosterPickPool.SEASON_TEAMS ? [] : this.prisma.contestEntryPick.findMany({
        where: { entryId: { in: [...entryIds] }, sportEventParticipant: inEvents },
        include: { sportEventParticipant: { select: FIELD_ROW_SELECT } },
      }),
      pool === RosterPickPool.EVENT_FIELD ? [] : this.prisma.contestEntrySeasonTeamPick.findMany({ where: { entryId: { in: [...entryIds] } }, select: seasonTeamPickSelect(inEvents) }),
    ]);
    return [
      ...picks,
      ...seasonTeamPicks.flatMap((pick) => pick.seasonTeam.team.sportEventParticipants.map((row) => asFieldPick(pick, row))),
    ].sort(comparePicks);
  }
}
