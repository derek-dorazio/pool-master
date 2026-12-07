/**
 * A league's offerings (#2020, plan §7): each active template with the Season slots a contest
 * made from it would cover now. An offering is computed, never stored. Its slots are resolved by
 * `resolveCoveredSeasonSlots`, the one coverage rule contest creation also runs, so the offering
 * and the contest made from it cannot differ; whether it opens now is `eventOpening`, the one
 * event-level rule the event list also reads.
 */
import {
  ContestOpening,
  SeasonSlotStatus,
  SlotKind,
  TemplateCoverageMode,
  formatContestTypeName,
  resolveCoveredSeasonSlots,
  type ContestConfigTemplate,
  type ContestScoring,
  type ContestType,
  type CoverableSeasonSlot,
  type SportLeagueSeasonSlot,
  slotToStartNext,
} from '@poolmaster/shared/domain';
import type { SeasonSlotTeam } from '@poolmaster/shared/db';
import { displayString, slotLabel } from '@poolmaster/shared/display-strings';
import { eventOpening, slotsWindow, type EventContestOpening, type EventOpeningState } from './contest-opening';

/** A Season slot of a league's current Season, as offerings read it. */
export interface OfferableSeasonSlot {
  slot: SportLeagueSeasonSlot;
  sportLeagueId: string;
  sportLeagueSeasonId: string;
  /** The Season competition it is in: FROM_SLOT never leaves it. */
  seasonCompetitionId: string;
  /** The event covering it; null while it is free. */
  sportEventId: string | null;
}

/** An event an offering starts on, as the event-level opening rule reads it. */
export interface OfferableEvent extends EventOpeningState {
  id: string;
}

/** A template plus the Season slots a contest made from it would cover now. */
export interface ContestOffering {
  templateId: string;
  contestType: ContestType;
  sportLeagueId: string;
  sportLeagueSeasonId: string;
  /** The event a contest of the offering is made on: its first covered slot's. */
  sportEventId: string;
  /** The slot it starts at, which Create contest sends as `startingSlotId`. */
  startingSlotId: string;
  /** The Season slots it covers, in play order. */
  seasonSlotIds: string[];
  /** What it covers, from the covered slots' names: "Super Bowl", "Weeks 1–18". */
  label: string;
  /** The contest name Create contest starts from: "Super Bowl Bracket". */
  suggestedName: string;
  /** The covered slots' earliest start and latest end; null until a slot has its games. */
  startsAt: Date | null;
  endsAt: Date | null;
  /** Whether a contest of it can start now (`eventOpening`), and why not. */
  opening: typeof ContestOpening.OPEN | typeof ContestOpening.NOT_YET;
  openingReason: EventContestOpening['reason'];
  /** The template's scoring, which a contest made from it starts with (#2018). */
  defaultScoring: ContestScoring;
  /** The teams seated in its covered slots' games, each once, in play order; empty until one is seated. */
  teams: SeasonSlotTeam[];
}

/** An event an offering is made on, as its card reads it (#2020). */
export interface OfferingEvent {
  sportEventId: string;
  /** The name of its next slot still to start (`slotToStartNext`); null when none is ahead. */
  nextSlotName: string | null;
}

/** The slots an offering can start at: not finished, and for FROM_SLOT not started. */
const START_STATUSES: Readonly<Record<TemplateCoverageMode, readonly SeasonSlotStatus[]>> = {
  [TemplateCoverageMode.ONE_SLOT]: [SeasonSlotStatus.SCHEDULED, SeasonSlotStatus.IN_PROGRESS],
  [TemplateCoverageMode.ALL_LISTED]: [SeasonSlotStatus.SCHEDULED, SeasonSlotStatus.IN_PROGRESS],
  [TemplateCoverageMode.FROM_SLOT]: [SeasonSlotStatus.SCHEDULED],
};

/** A slot's name as an offering reads it; a test slot adds its label, so two test slots differ. */
function slotName(slot: SportLeagueSeasonSlot): string {
  const name = slotLabel(slot);
  return slot.label === null ? name : displayString('word.testSlotLabel', { name, label: slot.label });
}

/** What the covered slots are called together: one slot's name, a run of weeks, or first to last. */
function offeringLabel(slots: readonly SportLeagueSeasonSlot[]): string {
  // poolmaster-allow-position: the covered slots in play order; the first and last name the run
  const first = slots[0];
  // poolmaster-allow-position: the covered slots in play order; the first and last name the run
  const last = slots[slots.length - 1];
  if (slots.length === 1) return slotName(first);
  if (slots.every((slot) => slot.slotKind === SlotKind.WEEK && slot.weekNumber !== null && slot.name === null && slot.label === null)) {
    return displayString('word.weekRange', { first: first.weekNumber ?? 0, last: last.weekNumber ?? 0 });
  }
  return displayString('word.slotRange', { first: slotName(first), last: slotName(last) });
}

/** The contest name an offering suggests: what it covers, then its contest type. */
function offeringSuggestedName(label: string, contestType: ContestType): string {
  return displayString('word.offeringName', { slots: label, contestType: formatContestTypeName(contestType) });
}

function earliest(dates: readonly (Date | null)[]): Date | null {
  return dates.reduce<Date | null>((soonest, date) => (date !== null && (soonest === null || date < soonest) ? date : soonest), null);
}

function latest(dates: readonly (Date | null)[]): Date | null {
  return dates.reduce<Date | null>((last, date) => (date !== null && (last === null || date > last) ? date : last), null);
}

/** The Season slots a template lists, as coverage resolves them, placed by the template's slot. */
function coverableSlots(template: ContestConfigTemplate, seasonSlots: readonly OfferableSeasonSlot[]): CoverableSeasonSlot[] {
  const places = new Map(template.slots.map((slot) => [slot.id, slot]));
  return seasonSlots.flatMap((row) => {
    const place = places.get(row.slot.slotDefinitionId);
    return place === undefined || row.sportLeagueId !== template.sportLeagueId ? [] : [{
      id: row.slot.id,
      slotDefinitionId: row.slot.slotDefinitionId,
      seasonCompetitionId: row.seasonCompetitionId,
      sportEventId: row.sportEventId,
      isTestData: row.slot.isTestData,
      phase: place.phase,
      competitionOrderIndex: place.competitionOrderIndex,
      slotKind: place.slotKind,
      weekNumber: place.weekNumber,
      key: place.key,
    }];
  });
}

/**
 * Every offering of the templates on the slots, leaving out any that can no longer open: under
 * ONE_SLOT one per listed slot not finished, under ALL_LISTED one per event holding a listed slot
 * not finished, under FROM_SLOT one per listed slot not started. Ordered by start, then by the
 * templates' own order (the order they are given in).
 */
export function offeringsOf(
  templates: readonly ContestConfigTemplate[],
  seasonSlots: readonly OfferableSeasonSlot[],
  events: ReadonlyMap<string, OfferableEvent>,
  teamsBySlot: ReadonlyMap<string, readonly SeasonSlotTeam[]>,
  now: Date,
): ContestOffering[] {
  const slotsById = new Map(seasonSlots.map((row) => [row.slot.id, row]));
  const offerings = templates.filter((template) => template.active).flatMap((template, templateIndex) => {
    const coverable = coverableSlots(template, seasonSlots);
    const starts = coverable.filter((slot) => {
      const row = slotsById.get(slot.id);
      return slot.sportEventId !== null && row !== undefined && START_STATUSES[template.coverageMode].includes(row.slot.status);
    });
    // ALL_LISTED covers an event's listed slots whichever one it starts from: one offering per event.
    const candidates = template.coverageMode === TemplateCoverageMode.ALL_LISTED
      ? starts.filter((slot, index) => starts.findIndex((other) => other.sportEventId === slot.sportEventId) === index)
      : starts;
    return candidates.flatMap((start) => {
      const sportEventId = start.sportEventId;
      const event = sportEventId === null ? undefined : events.get(sportEventId);
      if (sportEventId === null || event === undefined) return [];
      const resolved = resolveCoveredSeasonSlots(
        { coverageMode: template.coverageMode, slotDefinitionIds: template.slots.map((slot) => slot.id) },
        { sportEventIds: [sportEventId], seasonSlots: coverable, startingSlotId: start.id },
      );
      if ('problem' in resolved) return [];
      const covered = resolved.seasonSlotIds.flatMap((id) => {
        const row = slotsById.get(id);
        return row === undefined ? [] : [row];
      });
      // Judged by the window of the slots it would cover (#2639): a play-in under way leaves the round after it open.
      const opening = eventOpening(event, template.contestType, now, slotsWindow(event, covered.map((row) => row.slot), now));
      if (opening.opening === ContestOpening.CLOSED) return [];
      const startRow = slotsById.get(start.id);
      if (startRow === undefined) return [];
      const label = offeringLabel(covered.map((row) => row.slot));
      const offering: ContestOffering = {
        templateId: template.id,
        contestType: template.contestType,
        sportLeagueId: template.sportLeagueId,
        sportLeagueSeasonId: startRow.sportLeagueSeasonId,
        sportEventId,
        startingSlotId: start.id,
        seasonSlotIds: resolved.seasonSlotIds,
        label,
        suggestedName: offeringSuggestedName(label, template.contestType),
        startsAt: earliest(covered.map((row) => row.slot.startsAt)),
        endsAt: latest(covered.map((row) => row.slot.endsAt)),
        opening: opening.opening,
        openingReason: opening.reason,
        defaultScoring: template.scoring,
        teams: teamsOf(resolved.seasonSlotIds, teamsBySlot),
      };
      return [{ offering, templateIndex }];
    });
  });
  return offerings
    .sort((left, right) => compareStarts(left.offering.startsAt, right.offering.startsAt) || left.templateIndex - right.templateIndex)
    .map(({ offering }) => offering);
}

/**
 * A template's offering on one Season slot (#2693), as an event page's offer names it: the one
 * starting there, else the one covering it (ALL_LISTED makes one per event, from its first slot
 * not finished). Null when the template has none on the slot now.
 */
export function offeringAtSlot(offerings: readonly ContestOffering[], templateId: string, seasonSlotId: string): ContestOffering | null {
  const templates = offerings.filter((offering) => offering.templateId === templateId);
  return templates.find((offering) => offering.startingSlotId === seasonSlotId)
    ?? templates.find((offering) => offering.seasonSlotIds.includes(seasonSlotId))
    ?? null;
}

/** The teams of the slots, each once, in the slots' order. */
function teamsOf(seasonSlotIds: readonly string[], teamsBySlot: ReadonlyMap<string, readonly SeasonSlotTeam[]>): SeasonSlotTeam[] {
  const teams = new Map<string, SeasonSlotTeam>();
  for (const team of seasonSlotIds.flatMap((id) => teamsBySlot.get(id) ?? [])) {
    if (!teams.has(team.participantId)) teams.set(team.participantId, { ...team });
  }
  return [...teams.values()];
}

/**
 * The events the offerings are made on, each once in the offerings' order, with its next slot still
 * to start by the one rule (`slotToStartNext`): what an event card says comes next.
 */
export function offeringEventsOf(
  offerings: readonly ContestOffering[],
  eventSlots: ReadonlyMap<string, readonly SportLeagueSeasonSlot[]>,
  events: ReadonlyMap<string, OfferableEvent>,
  now: Date,
): OfferingEvent[] {
  return [...new Set(offerings.map((offering) => offering.sportEventId))].flatMap((sportEventId) => {
    const event = events.get(sportEventId);
    if (event === undefined) return [];
    const next = slotToStartNext(eventSlots.get(sportEventId) ?? [], event, now);
    return [{ sportEventId, nextSlotName: next === null ? null : slotName(next) }];
  });
}

/** Sooner first; an offering whose slots have no dates yet last. */
function compareStarts(left: Date | null, right: Date | null): number {
  if (left === null || right === null) return (left === null ? 1 : 0) - (right === null ? 1 : 0);
  return left.getTime() - right.getTime();
}
