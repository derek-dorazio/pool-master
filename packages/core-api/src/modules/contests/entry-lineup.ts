import { LineupValue, lineupSpent, pricedRosterSizeOf, type Contest } from '@poolmaster/shared/domain';
import type { ContestConfigurationRepository, ContestEntryPickWithParticipant } from '@poolmaster/shared/db';
import type { ContestEntryLineupRow, ContestEntryParticipantRow } from '../../mappers/contests.mapper';
import type { EventPickValues } from '../events/sport-event-tier-service';

/** An entry's shown picks (#3140), a lineup for each event it has picks in. */
export interface EntryLineups {
  /** The value each pick shows (`ContestTypeDefinition.lineupValueShown`), so a client heads the column without knowing contest types. */
  lineupValue: LineupValue | null;
  lineups: ContestEntryLineupRow[];
}

/**
 * The number of picks a contest's shown prices are for (#4428), read from its rules; null, and no
 * read, for a contest whose picks show no price.
 */
export async function shownPriceRosterSize(configurations: Pick<ContestConfigurationRepository, 'findRulesByContest'>, contest: Pick<Contest, 'id' | 'typeDefinition'>): Promise<number | null> {
  return contest.typeDefinition.lineupValueShown === LineupValue.PRICE ? pricedRosterSizeOf(await configurations.findRulesByContest(contest.id)) : null;
}

/** A pick's tier or price as its contest type shows it (`ContestTypeDefinition.lineupValueShown`), from the event's values: one of the two, or neither. */
export function shownPickValue(
  shown: LineupValue | null,
  values: EventPickValues | undefined,
  sportEventParticipantId: string,
): Pick<ContestEntryParticipantRow, 'tierNumber' | 'price'> {
  const value = values?.byRowId.get(sportEventParticipantId);
  return {
    tierNumber: shown === LineupValue.TIER ? value?.tierNumber ?? null : null,
    price: shown === LineupValue.PRICE ? value?.price ?? null : null,
  };
}

/**
 * An entry's picks as its lineups show them (#3140): one lineup for each event it has picks in, in
 * the contest's event order, its picks in lineup order (`compareLineupPicks`), each with its tier or
 * price in the set its event's picks come from (`values`, by event), and for a budget contest what
 * they cost against that event's cap (`lineupSpent`, the sum the pick room judges it by).
 */
export function entryLineups(
  contest: Pick<Contest, 'typeDefinition' | 'sportEventIds'>,
  picks: readonly ContestEntryPickWithParticipant[],
  values: ReadonlyMap<string, EventPickValues>,
): EntryLineups {
  const shown = contest.typeDefinition.lineupValueShown;
  const sorted = picks
    .map((pick): ContestEntryParticipantRow => ({
      pickId: pick.id,
      sportEventParticipantId: pick.sportEventParticipantId,
      sportEventId: pick.sportEventId,
      participantId: pick.participant.participantId,
      participantName: pick.participant.participantName,
      pickedAt: pick.pickedAt,
      ...shownPickValue(shown, values.get(pick.sportEventId), pick.sportEventParticipantId),
    }))
    .sort(compareLineupPicks(contest.sportEventIds));
  // Sorted by event first, so the events come out in the contest's order.
  const picksByEvent = new Map<string, ContestEntryParticipantRow[]>();
  for (const pick of sorted) picksByEvent.set(pick.sportEventId, [...picksByEvent.get(pick.sportEventId) ?? [], pick]);
  const lineups = [...picksByEvent].map(([sportEventId, inEvent]) => ({
    sportEventId,
    picks: inEvent,
    spend: shown !== LineupValue.PRICE ? null : {
      spent: lineupSpent(inEvent.map((pick) => pick.price)),
      salaryCap: values.get(sportEventId)?.salaryCap ?? null,
    },
  }));
  return { lineupValue: shown, lineups };
}

/**
 * Lineup order (#1740, #3140): by the contest's event order, then tier 1 first, then the dearest
 * first, a pick with no tier or price after those with one, then by name: the order the pick
 * screen lays a lineup out in.
 */
function compareLineupPicks(sportEventIds: readonly string[]) {
  const eventOrder = new Map(sportEventIds.map((sportEventId, index) => [sportEventId, index]));
  const missingLast = (left: number | null, right: number | null, compare: (l: number, r: number) => number) => {
    if (left === right) return 0;
    if (left === null) return 1;
    if (right === null) return -1;
    return compare(left, right);
  };
  return (left: ContestEntryParticipantRow, right: ContestEntryParticipantRow): number => (
    (eventOrder.get(left.sportEventId) ?? sportEventIds.length) - (eventOrder.get(right.sportEventId) ?? sportEventIds.length)
    || missingLast(left.tierNumber, right.tierNumber, (l, r) => l - r)
    || missingLast(left.price, right.price, (l, r) => r - l)
    || left.participantName.localeCompare(right.participantName)
    || left.pickId.localeCompare(right.pickId)
  );
}
