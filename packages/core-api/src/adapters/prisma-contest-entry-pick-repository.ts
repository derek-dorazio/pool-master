/**
 * Prisma adapter for the read-only ContestEntryPickRepository port. There is no insert here on
 * purpose: `ContestEntryPickService` is the single insert path (plans/117 §7.1).
 */

import type { Prisma } from '@prisma/client';
import type {
  ContestEntryEventPick,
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
 * never the second table. Each read is one statement, the entries with both kinds joined.
 */
export class PrismaContestEntryPickRepository implements ContestEntryPickRepository {
  constructor(private readonly prisma: RepositoryClient) {}

  async findByEntriesAndEvents(entryIds: readonly string[], sportEventIds: readonly string[]): Promise<ContestEntryEventPick[]> {
    if (entryIds.length === 0 || sportEventIds.length === 0) return [];
    const picks = await this.picksIn(entryIds, { sportEventId: { in: [...sportEventIds] } });
    return picks.map((row) => {
      const { sportEventParticipant, ...pick } = row;
      return { ...mapContestEntryPickRowToDomain(pick), sportEventId: sportEventParticipant.sportEventId };
    });
  }

  async findByEntriesWithParticipant(
    entryIds: readonly string[],
    options?: { sportEventId?: string },
  ): Promise<ContestEntryPickWithParticipant[]> {
    if (entryIds.length === 0) return [];
    if (options?.sportEventId !== undefined) {
      return (await this.picksIn(entryIds, { sportEventId: options.sportEventId })).map(withParticipant);
    }
    // Every event: a Season-team pick is listed once, as its team's row in the first event of its
    // contest, in play order, whose field holds the team.
    const ofTheirContests = { slots: { some: { seasonSlot: { contestSlots: { some: { contest: { entries: { some: { id: { in: [...entryIds] } } } } } } } } } };
    const entries = await this.prisma.contestEntry.findMany({
      where: { id: { in: [...entryIds] } },
      select: {
        picks: { include: { sportEventParticipant: { select: FIELD_ROW_SELECT } } },
        seasonTeamPicks: { select: seasonTeamPickSelect({ sportEvent: ofTheirContests }) },
        contest: { select: { seasonSlots: { orderBy: COVERED_SLOT_ORDER, select: { seasonSlot: { select: COVERED_SLOT_PLAY_ORDER_SELECT } } } } },
      },
    });
    return entries.flatMap((entry): PickRow[] => {
      const eventsInPlayOrder = inPlayOrder(entry.contest.seasonSlots).flatMap((slot) => (slot.seasonSlot.eventSlot === null ? [] : [slot.seasonSlot.eventSlot.sportEventId]));
      const firstRowOf = (pick: SeasonTeamPickRow): FieldRow | undefined => {
        const rows = new Map(pick.seasonTeam.team.sportEventParticipants.map((row) => [row.sportEventId, row]));
        const sportEventId = eventsInPlayOrder.find((id) => rows.has(id));
        return sportEventId === undefined ? undefined : rows.get(sportEventId);
      };
      return [...entry.picks, ...entry.seasonTeamPicks.flatMap((pick) => {
        const row = firstRowOf(pick);
        return row === undefined ? [] : [asFieldPick(pick, row)];
      })];
    }).sort(comparePicks).map(withParticipant);
  }

  /** Picks per entry, of either kind; an entry with none is absent from the map. */
  async countByEntries(entryIds: readonly string[]): Promise<Map<string, number>> {
    if (entryIds.length === 0) return new Map();
    const entries = await this.prisma.contestEntry.findMany({
      where: { id: { in: [...entryIds] }, OR: [{ picks: { some: {} } }, { seasonTeamPicks: { some: {} } }] },
      select: { id: true, picks: { select: { id: true } }, seasonTeamPicks: { select: { id: true } } },
    });
    return new Map(entries.map((entry) => [entry.id, entry.picks.length + entry.seasonTeamPicks.length]));
  }

  /** The entries' picks in the events `inEvents` names, of both kinds, in the one pick order (`comparePicks`). */
  private async picksIn(entryIds: readonly string[], inEvents: Prisma.SportEventParticipantWhereInput): Promise<PickRow[]> {
    const entries = await this.prisma.contestEntry.findMany({
      where: { id: { in: [...entryIds] } },
      select: {
        picks: { where: { sportEventParticipant: inEvents }, include: { sportEventParticipant: { select: FIELD_ROW_SELECT } } },
        seasonTeamPicks: { select: seasonTeamPickSelect(inEvents) },
      },
    });
    return entries.flatMap((entry): PickRow[] => [
      ...entry.picks,
      ...entry.seasonTeamPicks.flatMap((pick) => pick.seasonTeam.team.sportEventParticipants.map((row) => asFieldPick(pick, row))),
    ]).sort(comparePicks);
  }
}
