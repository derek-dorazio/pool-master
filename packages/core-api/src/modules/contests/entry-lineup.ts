import { ContestType, LineupValue, lineupSpent, pricedRosterSizeOf, type Contest } from '@poolmaster/shared/domain';
import type { ContestConfigurationRepository, ContestEntryPickWithParticipant } from '@poolmaster/shared/db';
import type { ContestEntryParticipantRow, ContestEntrySpendRow } from '../../mappers/contests.mapper';
import type { EventPickValues } from '../events/sport-event-tier-service';

/** An entry's shown picks as its lineup shows them (#3140), and a budget entry's spend in each event it has picks in. */
export interface EntryLineup {
  /** The value each pick shows (`lineupValueShown`), so a client heads the column without knowing contest types. */
  lineupValue: LineupValue | null;
  participants: ContestEntryParticipantRow[];
  spends: ContestEntrySpendRow[];
}

/**
 * What a pick shows beside its name, by how the contest is picked (#1740): a tiered pick its tier,
 * a budget pick its price, and any other pick nothing, since a draw dealt it or it is no lineup.
 */
export function lineupValueShown(contestType: ContestType): LineupValue | null {
  switch (contestType) {
    case ContestType.TIERED:
      return LineupValue.TIER;
    case ContestType.BUDGET_PICK:
      return LineupValue.PRICE;
    case ContestType.RANDOM_DRAW:
    case ContestType.CLUTCH_CARD:
    case ContestType.PICK_EM:
    case ContestType.BRACKET:
    case ContestType.SQUARES:
    case ContestType.SURVIVOR:
      return null;
  }
}

/**
 * The number of picks a contest's shown prices are for (#4428), read from its rules; null, and no
 * read, for a contest whose picks show no price.
 */
export async function shownPriceRosterSize(configurations: Pick<ContestConfigurationRepository, 'findRulesByContest'>, contest: Pick<Contest, 'id' | 'contestType'>): Promise<number | null> {
  return lineupValueShown(contest.contestType) === LineupValue.PRICE ? pricedRosterSizeOf(await configurations.findRulesByContest(contest.id)) : null;
}

/** A pick's tier or price as its contest type shows it (`lineupValueShown`), from the event's values: one of the two, or neither. */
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
 * An entry's picks as its lineup shows them (#3140): each with its tier or price in the set its
 * event's picks come from (`values`, by event), in lineup order (`compareLineupPicks`), and for a
 * budget contest its spend in each of the contest's events it has picks in, against that event's
 * cap (`lineupSpent`, the sum the pick room judges it by).
 */
export function entryLineup(
  contest: Pick<Contest, 'contestType' | 'sportEventIds'>,
  picks: readonly ContestEntryPickWithParticipant[],
  values: ReadonlyMap<string, EventPickValues>,
): EntryLineup {
  const shown = lineupValueShown(contest.contestType);
  const participants = picks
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
  const spends = shown !== LineupValue.PRICE ? [] : contest.sportEventIds.flatMap((sportEventId) => {
    const inEvent = participants.filter((pick) => pick.sportEventId === sportEventId);
    return inEvent.length === 0 ? [] : [{
      sportEventId,
      spent: lineupSpent(inEvent.map((pick) => pick.price)),
      salaryCap: values.get(sportEventId)?.salaryCap ?? null,
    }];
  });
  return { lineupValue: shown, participants, spends };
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
