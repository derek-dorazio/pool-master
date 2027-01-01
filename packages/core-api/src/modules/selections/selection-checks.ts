/**
 * The checks and answer pieces a pick change (`EntryPickChangeService`) and the selection room
 * (`SelectionService`) share (#3973). Pure: each is a function of its arguments, and each takes
 * only the fields it reads, so a pick change can call it with its pick sheet (no names) and the
 * room with its whole field.
 */

import { tierLabel } from '@poolmaster/shared/display-strings';
import {
  type SlotPicksRefusal,
  ContestStatus,
  LineupValue,
  type LineupIssue,
  type RosterContestType,
  currentCoveredSlot,
  eventOfCoveredSlot,
  isPicksByTierRules,
  type Contest,
  type ContestEntry,
} from '@poolmaster/shared/domain';
import type { ContestEntryPickWithParticipant, LockedEntryPick } from '@poolmaster/shared/db';
import type { EntryChangeResult } from '../contest-entry-picks';
import { lineupValueShown } from '../contests/entry-lineup';
import { PickWindow, slotPicksRefusal, type EventTiming, type SlotPicksEntry } from '../contests/entry-window';
import type { SportEventTierGroup } from '../events/sport-event-tier-service';
import { selectionErrors } from './selection-errors';
import { buildSelectionTiers } from './selection-rules';
import type { EngineRules, SelectionEngine } from './selection-engines/selection-engine';
import type { PickHistoryRow, PickSheetParticipant, SelectionTierConfig } from './types';

/**
 * The set's tiers as a contest picking by tier takes them (a tiered contest from its field set, a
 * Clutch Card from its player set, #2030): each tier in play with its picks. Any other rules, and
 * a configuration without typed settings, take no picks per tier: the roster is 0, and the room
 * fails (a 500) rather than guessing a number.
 */
export function selectionTiersOf(configuration: EngineRules, tierGroups: readonly SportEventTierGroup[]): SelectionTierConfig[] {
  const rules = configuration?.rules;
  return rules != null && isPicksByTierRules(rules)
    ? buildSelectionTiers(tierGroups, rules.picksPerTier)
    : buildSelectionTiers(tierGroups, 0);
}

/** The rows a lineup is checked against: a pick change's pick sheet, or the room's whole field. */
export interface FieldRows {
  selectionParticipants: readonly PickSheetParticipant[];
}

/** What is still selectable: every field row that is itself available. */
export function buildAvailableParticipantIds(field: FieldRows): Set<string> {
  return new Set(field.selectionParticipants
    .filter((participant) => participant.isAvailable)
    .map((participant) => participant.sportEventParticipantId));
}

/** The field a lineup could still add: available rows it does not hold, for a budget's cheapest fill. */
export function openFieldOf(
  field: FieldRows,
  available: ReadonlySet<string>,
  held: ReadonlySet<string>,
): PickSheetParticipant[] {
  return field.selectionParticipants.filter((participant) =>
    available.has(participant.sportEventParticipantId) && !held.has(participant.sportEventParticipantId));
}

/** Each field row's price in dollars, by its `sportEventParticipantId`. */
export function buildPriceLookup(field: FieldRows): ReadonlyMap<string, number | undefined> {
  return new Map(
    field.selectionParticipants.map((participant) => [participant.sportEventParticipantId, participant.price]),
  );
}

/** What a lineup is judged by: the contest's rules, cap and tiers, and the rows it was picked from. */
export interface LineupCheck extends FieldRows {
  configuration: EngineRules;
  salaryCap: number | null;
  tiers: readonly SelectionTierConfig[];
}

/** A pick read back with its participant, as `lineupIssues` judges it. */
export function lineupPickOf(pick: ContestEntryPickWithParticipant): Pick<LockedEntryPick, 'participantId' | 'sportEventParticipantId'> {
  return { participantId: pick.participant.participantId, sportEventParticipantId: pick.sportEventParticipantId };
}

/** What stops an entry's lineup, of `picks` (its picks in the event checked), being submitted. */
export function lineupIssues(
  lineup: LineupCheck,
  engine: SelectionEngine,
  picks: readonly Pick<LockedEntryPick, 'participantId' | 'sportEventParticipantId'>[],
  rosterSize: number,
): { issues: LineupIssue[]; pickCount: number } {
  const priceBySportEventParticipantId = buildPriceLookup(lineup);
  return {
    pickCount: picks.length,
    issues: engine.findLineupIssues({
      configuration: lineup.configuration,
      salaryCap: lineup.salaryCap,
      rosterSize,
      tiers: lineup.tiers,
      picks: picks.map((pick) => ({
        participantId: pick.participantId,
        price: priceBySportEventParticipantId.get(pick.sportEventParticipantId),
      })),
    }),
  };
}

/** Whether the contest's status takes picks, so a refusal can only be its event's start (#713). */
export function takesPicks(status: ContestStatus): boolean {
  return status === ContestStatus.OPEN || status === ContestStatus.ACTIVE;
}

/**
 * Why a viewer may not change a roster entry's picks now, or null when they may: `slotPicksRefusal`
 * for a contest whose picks all close at its window's lock and which puts no entry out.
 *
 * Don't use for: a game-picked entry (`PredictionService`), or a room asked of no entry
 * (`areEventPicksOpen`).
 */
export function rosterPicksRefusal(
  contest: Parameters<typeof slotPicksRefusal>[0],
  pickWindow: EventTiming,
  entry: Pick<SlotPicksEntry, 'own' | 'submitted'>,
  now: Date,
): SlotPicksRefusal | null {
  return slotPicksRefusal(contest, pickWindow, { pickWindow: PickWindow.UNTIL_EVENT_START }, { ...entry, out: false, onlyPickLocked: false }, now);
}

/** The entry with its status on one slot row as a locked change left it. */
export function withSlotStatus<Entry extends ContestEntry>(entry: Entry, contestSeasonSlotId: string, result: EntryChangeResult): Entry {
  const current = entry.slots.find((slot) => slot.contestSeasonSlotId === contestSeasonSlotId);
  const changed = { ...current, contestSeasonSlotId, status: result.status, submittedAt: result.submittedAt ?? undefined };
  return {
    ...entry,
    slots: current
      ? entry.slots.map((slot) => (slot.contestSeasonSlotId === contestSeasonSlotId ? changed : slot))
      : [...entry.slots, changed],
  };
}

/**
 * Which of the contest's events a room read or a pick change is about (#713), by its id: the entry
 * slot's event when `contestSeasonSlotId` is named (a submit, a draw, #2971); else the event asked
 * for; else the event of the slot the contest's pages open on (`currentCoveredSlot`, #2014).
 * Undefined when there is none. An event asked for that the contest does not cover answers 404.
 * Use it for: choosing the one event a selection read loads, before it loads it.
 * Don't use it for: a game-pick contest's week (`prediction-service.ts` reads its own windows).
 */
export function roomEventIdOf(
  contest: Pick<Contest, 'id' | 'sportEventIds' | 'coveredSlots'>,
  choice: { requestedSportEventId?: string; contestSeasonSlotId?: string; now: Date },
): string | undefined {
  if (choice.contestSeasonSlotId !== undefined) {
    const slotEventId = eventOfCoveredSlot(contest, choice.contestSeasonSlotId);
    if (slotEventId != null) return slotEventId;
  }
  if (choice.requestedSportEventId !== undefined) {
    if (!contest.sportEventIds.includes(choice.requestedSportEventId)) {
      throw selectionErrors.eventNotInContest(choice.requestedSportEventId, contest.id);
    }
    return choice.requestedSportEventId;
  }
  return currentCoveredSlot(contest.coveredSlots, choice.now)?.sportEventId ?? undefined;
}

/**
 * The pick history of `picks`, each pick placed in a round: what the room and a pick change's
 * answer show.
 *
 * A pick carries the round it was stored with, and these counters are the fallback for one
 * that does not: the running index within its entry, and within its entry's picks from the
 * same tier. The round it shows in is the engine's: in a tiered room it *is* the tier
 * number, which is why a tiered history is grouped by tier rather than by when the picks
 * were made. The names come from the picks read, never from the field.
 */
export function buildPickHistory(input: {
  picks: readonly ContestEntryPickWithParticipant[];
  contestEntryById: ReadonlyMap<string, Pick<ContestEntry, 'name'>>;
  tierByParticipantId: ReadonlyMap<string, { tierId: string; tierNumber: number }>;
  priceBySportEventParticipantId: ReadonlyMap<string, number | undefined>;
  engine: SelectionEngine;
}): PickHistoryRow[] {
  const pickIndexByEntry = new Map<string, number>();
  const pickIndexByEntryTier = new Map<string, number>();

  return input.picks.map((pick, index) => {
    const entry = input.contestEntryById.get(pick.entryId);
    const tier = input.tierByParticipantId.get(pick.participant.participantId);

    const entryPickIndex = (pickIndexByEntry.get(pick.entryId) ?? 0) + 1;
    pickIndexByEntry.set(pick.entryId, entryPickIndex);

    const tierKey = `${pick.entryId}:${tier?.tierId ?? ''}`;
    const tierPickIndex = tier ? (pickIndexByEntryTier.get(tierKey) ?? 0) + 1 : entryPickIndex;
    if (tier) pickIndexByEntryTier.set(tierKey, tierPickIndex);

    return {
      // A draw's pick carries its place in the deal; a member's has none, and the picks come
      // in the order they were made (#2630).
      pickNumber: pick.pickSequence ?? index + 1,
      round: input.engine.historyRound({ tierNumber: tier?.tierNumber, entryPickIndex }),
      pickInRound: pick.lineupSlot ?? tierPickIndex,
      entryId: pick.entryId,
      // A pick whose entry or participant has gone missing falls back to the id, so the
      // history stays renderable rather than showing a blank row.
      entryName: entry?.name ?? pick.entryId,
      sportEventParticipantId: pick.sportEventParticipantId,
      participantName: pick.participant.participantName,
      price: input.priceBySportEventParticipantId.get(pick.sportEventParticipantId),
      tierId: tier?.tierId,
      tierName: tier === undefined ? undefined : tierLabel(tier.tierNumber),
      isAutoPicked: pick.isAutoPicked,
      pickedAt: pick.pickedAt,
    };
  });
}

/**
 * Whether a lineup shows each golfer's salary (#3450): only where picks are bought, the one owner
 * of what a pick shows (`lineupValueShown`, #3140). The event's slot prices its field for budget
 * contests, so a tiered or drawn room on the same event holds prices it must not pass on; the
 * engine's own budget checks still read them. A pick change reads a budget's cheapest open rows
 * only where this holds.
 */
export function showsPrice(contestType: RosterContestType): boolean {
  return lineupValueShown(contestType) === LineupValue.PRICE;
}
