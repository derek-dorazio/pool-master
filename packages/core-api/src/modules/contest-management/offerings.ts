/**
 * A league's offerings (#2020, plan §7): each active template with the Season slots a contest
 * made from it would cover now. An offering is computed, never stored. Its slots are resolved by
 * `resolveCoveredSeasonSlots`, the one coverage rule contest creation also runs, so the offering
 * and the contest made from it cannot differ; whether it opens now is `eventOpening`, the one
 * event-level rule the event list also reads, then the event's own checks Create contest makes of
 * the setup (`offeringsCheckedAgainstEvents`, #3836).
 */
import {
  ContestOpening,
  SlotKind,
  TemplateCoverageMode,
  formatContestTypeName,
  compareSlotStarts,
  resolveCoveredSeasonSlots,
  type ContestConfigTemplate,
  type ContestOpeningReason,
  type ContestType,
  type CoverableSeasonSlot,
  type SportLeagueSeasonSlot,
  slotToLockNext,
  NOT_OVER_SEASON_SLOT_STATUSES,
  isLocked,
  firstAndLastBy,
  compareSeasonSlots,
} from '@poolmaster/shared/domain';
import type { SeasonSlotTeam } from '@poolmaster/shared/db';
import { displayString, testSlotName } from '@poolmaster/shared/display-strings';
import { picksWeekByWeek, weeklyGamesWait, type EventGames } from './event-games';
import { eventOpening, picksWholeBracket, scoresKnockoutRounds, slotsWindow, withBracketProblem, type EventOpeningState } from './contest-opening';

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
  /** Whether a contest of it can start now (`eventOpening`, then the checks Create contest makes of its event), and why not. */
  opening: typeof ContestOpening.OPEN | typeof ContestOpening.NOT_YET;
  openingReason: ContestOpeningReason | null;
  /** The teams seated in its covered slots' games, each once, in play order; empty until one is seated. */
  teams: SeasonSlotTeam[];
}

/** An offering by the event-level step alone: everything but the teams, which need the games read. */
export type EventLevelOffering = Omit<ContestOffering, 'teams'>;

/** A league's contest of an offering's format from another preset, on the same slots (#3468). */
export interface SameFormatRunningContest {
  contestId: string;
  templateId: string;
}

/**
 * What a league runs on an offering's slots (`contestsRunningOnSlots`, #3460, #3468): its contest
 * of the same preset, which a second would duplicate (null when none is), and its contests of the
 * same format from other presets, which a second must be confirmed beside.
 */
export interface OfferingRunning {
  existingContestId: string | null;
  sameFormatRunning: SameFormatRunningContest[];
}

/** An offering as one league sees it: with what the league already runs on its slots. */
export interface LeagueContestOffering extends ContestOffering, OfferingRunning {}

/** An event an offering is made on, as its card reads it (#2020). */
export interface OfferingEvent {
  sportEventId: string;
  /** The name of its next slot still to lock (`slotToLockNext`, #3078); null when none is ahead. */
  nextSlotName: string | null;
}

/**
 * Whether an offering can start at the slot: not finished, and for FROM_SLOT and SEASON, whose
 * contests run on from their start, not locked either, by the one rule (`isLocked`, #3078): its
 * lock has not passed, whatever its start says.
 */
function canStartAt(coverageMode: TemplateCoverageMode, slot: Pick<SportLeagueSeasonSlot, 'status' | 'locksAt'>, now: Date): boolean {
  if (!NOT_OVER_SEASON_SLOT_STATUSES.includes(slot.status)) return false;
  const runsOnFromStart = coverageMode === TemplateCoverageMode.FROM_SLOT || coverageMode === TemplateCoverageMode.SEASON;
  return !runsOnFromStart || !isLocked(slot, now);
}

/** What a start's label and date are read from of each slot it covers (`offeringLabel`, `startDateOf`). */
export type StartLabelSlot = Pick<SportLeagueSeasonSlot, 'name' | 'label' | 'slotKind' | 'weekNumber' | 'key' | 'isTestData' | 'startsAt'>;

/**
 * The slots a template's contest can start at, of the slots it lists (#2971, #3960): under
 * ONE_SLOT and ALL_LISTED any not finished, under FROM_SLOT and SEASON any not locked either
 * (`canStartAt`), and under ALL_LISTED only the first of each event's, as it covers the event's
 * listed slots whichever one it starts from. Create contest's offerings and Change event's starts
 * both take their starts from it. Don't use for whether a contest may start there: coverage
 * (`resolveCoveredSeasonSlots`) and the event's checks decide that.
 */
export function startSlotsOf<Slot extends Pick<SportLeagueSeasonSlot, 'status' | 'locksAt'> & { sportEventId: string | null }>(
  coverageMode: TemplateCoverageMode,
  slots: readonly Slot[],
  now: Date,
): Slot[] {
  const starts = slots.filter((slot) => canStartAt(coverageMode, slot, now));
  return coverageMode === TemplateCoverageMode.ALL_LISTED
    ? starts.filter((slot, index) => starts.findIndex((other) => other.sportEventId === slot.sportEventId) === index)
    : starts;
}

/**
 * What the covered slots are called together: one slot's name, a run of weeks, or first to last.
 * The one label of a start, on an offering and on Change event's list (#3960).
 */
export function offeringLabel(slots: readonly StartLabelSlot[]): string {
  // The run's ends by the slots' own play order.
  const ends = firstAndLastBy(slots, compareSeasonSlots);
  if (ends === undefined) throw new Error('An offering covers at least one slot.');
  const { first, last } = ends;
  if (slots.length === 1) return testSlotName(first);
  if (slots.every((slot) => slot.slotKind === SlotKind.WEEK && slot.weekNumber !== null && slot.name === null && slot.label === null)) {
    return displayString('word.weekRange', { first: first.weekNumber ?? 0, last: last.weekNumber ?? 0 });
  }
  return displayString('word.slotRange', { first: testSlotName(first), last: testSlotName(last) });
}

/** The contest name an offering suggests: what it covers, then its contest type. */
function offeringSuggestedName(label: string, contestType: ContestType): string {
  return displayString('word.offeringName', { slots: label, contestType: formatContestTypeName(contestType) });
}

/** When a start's covered slots begin: the earliest of their starts, on an offering and on Change event's list. */
export function startDateOf(slots: readonly Pick<StartLabelSlot, 'startsAt'>[]): Date | null {
  return earliest(slots.map((slot) => slot.startsAt));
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
      startsAt: row.slot.startsAt,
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
 * not finished, under FROM_SLOT one per listed slot not locked, under SEASON one per Season while
 * its first listed slot has not locked (#2971; coverage refuses any other start). Ordered by start, then by the
 * templates' own order (the order they are given in), then by the starting slots' play order.
 */
export function offeringsOf(
  templates: readonly ContestConfigTemplate[],
  seasonSlots: readonly OfferableSeasonSlot[],
  events: ReadonlyMap<string, OfferableEvent>,
  teamsBySlot: ReadonlyMap<string, readonly SeasonSlotTeam[]>,
  now: Date,
): ContestOffering[] {
  return withTeams(eventLevelOfferingsOf(templates, seasonSlots, events, now), teamsBySlot);
}

/** The offerings with the teams seated in their covered slots' games. */
export function withTeams(offerings: readonly EventLevelOffering[], teamsBySlot: ReadonlyMap<string, readonly SeasonSlotTeam[]>): ContestOffering[] {
  return offerings.map((offering) => ({ ...offering, teams: teamsOf(offering.seasonSlotIds, teamsBySlot) }));
}

/**
 * The offerings by the event-level step alone (#3960): `offeringsOf` without the teams, from the
 * templates, the Season slots and the events' rows, reading no game. Create contest's event list
 * lists each event's contest types from it; the detail adds the teams and the event checks.
 */
export function eventLevelOfferingsOf(
  templates: readonly ContestConfigTemplate[],
  seasonSlots: readonly OfferableSeasonSlot[],
  events: ReadonlyMap<string, OfferableEvent>,
  now: Date,
): EventLevelOffering[] {
  const slotsById = new Map(seasonSlots.map((row) => [row.slot.id, row]));
  const offerings = templates.filter((template) => template.active).flatMap((template, templateIndex) => {
    const coverable = coverableSlots(template, seasonSlots);
    const timed = coverable.flatMap((slot) => {
      const row = slotsById.get(slot.id);
      const event = slot.sportEventId === null ? undefined : events.get(slot.sportEventId);
      return row === undefined || event === undefined ? [] : [{ ...slot, status: row.slot.status, locksAt: row.slot.locksAt }];
    });
    return startSlotsOf(template.coverageMode, timed, now).flatMap((start) => {
      const sportEventId = start.sportEventId;
      const event = sportEventId === null ? undefined : events.get(sportEventId);
      if (sportEventId === null || event === undefined) return [];
      // Coverage is resolved within the start's own Season, as contest creation reads it.
      const sportLeagueSeasonId = slotsById.get(start.id)?.sportLeagueSeasonId;
      const resolved = resolveCoveredSeasonSlots(
        { coverageMode: template.coverageMode, slotDefinitionIds: template.slots.map((slot) => slot.id) },
        { sportEventIds: [sportEventId], seasonSlots: coverable.filter((slot) => slotsById.get(slot.id)?.sportLeagueSeasonId === sportLeagueSeasonId), startingSlotId: start.id },
      );
      if ('problem' in resolved) return [];
      const covered = resolved.seasonSlotIds.flatMap((id) => {
        const row = slotsById.get(id);
        return row === undefined ? [] : [row];
      });
      // Judged by the window of the slots it would cover (#2639): a play-in under way leaves the round after it open.
      const opening = eventOpening(event, template.contestType, now, slotsWindow(event, covered.map((row) => row.slot)));
      if (opening.opening === ContestOpening.CLOSED) return [];
      const startRow = slotsById.get(start.id);
      if (startRow === undefined) return [];
      const label = offeringLabel(covered.map((row) => row.slot));
      const offering: EventLevelOffering = {
        templateId: template.id,
        contestType: template.contestType,
        sportLeagueId: template.sportLeagueId,
        sportLeagueSeasonId: startRow.sportLeagueSeasonId,
        sportEventId,
        startingSlotId: start.id,
        seasonSlotIds: resolved.seasonSlotIds,
        label,
        suggestedName: offeringSuggestedName(label, template.contestType),
        startsAt: startDateOf(covered.map((row) => row.slot)),
        endsAt: latest(covered.map((row) => row.slot.endsAt)),
        opening: opening.opening,
        openingReason: opening.reason,
      };
      return [{ offering, templateIndex, startSlot: startRow.slot }];
    });
  });
  return offerings
    // Offerings that start together go in their starting slots' play order (#3600): the slots'
    // read order is no order, and a playoff's test slots all start at the event's start.
    .sort((left, right) => compareSlotStarts(left.offering.startsAt, right.offering.startsAt)
      || left.templateIndex - right.templateIndex
      || compareSeasonSlots(left.startSlot, right.startSlot))
    .map(({ offering }) => offering);
}

/** The events whose checks Create contest would make of the offerings (#3836), each once. */
export interface OfferingEventChecks {
  /** Events of open offerings that pick a whole bracket (`picksWholeBracket`). */
  bracketEventIds: string[];
  /** Events of offerings scored by knockout rounds (`scoresKnockoutRounds`). */
  knockoutEventIds: string[];
  /** Events of open offerings picked week by week (`picksWeekByWeek`), whose games `weeklyGamesWait` asks about (#3851). */
  gamesEventIds: string[];
}

/** The events to ask the bracket, knockout and week-by-week games checks of, for the offerings of the templates. */
export function offeringEventChecks(offerings: readonly ContestOffering[], templates: readonly ContestConfigTemplate[]): OfferingEventChecks {
  const scoringOf = new Map(templates.map((template) => [template.id, template.scoring]));
  const eventsWhere = (asks: (offering: ContestOffering) => boolean) => [...new Set(offerings.filter(asks).map((offering) => offering.sportEventId))];
  return {
    bracketEventIds: eventsWhere((offering) => offering.opening === ContestOpening.OPEN && picksWholeBracket(offering.contestType)),
    knockoutEventIds: eventsWhere((offering) => {
      const scoring = scoringOf.get(offering.templateId);
      return scoring !== undefined && scoresKnockoutRounds(offering.contestType, scoring);
    }),
    gamesEventIds: eventsWhere((offering) => offering.opening === ContestOpening.OPEN && picksWeekByWeek(offering.contestType)),
  };
}

/**
 * The offerings as Create contest would take them on their events (#3836), so an offering never
 * names a setup its create refuses: one scored by knockout rounds on an event that plays none is
 * left out, since it can never open there, and an open bracket whose event's games do not fill in
 * as one waits as NOT_YET (`withBracketProblem`, the event pages' answer too), and so does an open
 * survivor or pick'em whose event's games Create contest refuses it on (`weeklyGamesWait`, #3851).
 * `bracketProblems`, `knockoutProblems` and `eventGames` are the reader's answers for
 * `offeringEventChecks`' events.
 */
export function offeringsCheckedAgainstEvents(
  offerings: readonly ContestOffering[],
  templates: readonly ContestConfigTemplate[],
  bracketProblems: ReadonlyMap<string, string | null>,
  knockoutProblems: ReadonlyMap<string, string | null>,
  eventGames: ReadonlyMap<string, EventGames>,
): ContestOffering[] {
  const templateOf = new Map(templates.map((template) => [template.id, template]));
  return offerings.flatMap((offering) => {
    const template = templateOf.get(offering.templateId);
    if (template !== undefined && scoresKnockoutRounds(offering.contestType, template.scoring) && (knockoutProblems.get(offering.sportEventId) ?? null) !== null) return [];
    const { opening, reason } = withBracketProblem(
      { opening: offering.opening, reason: offering.openingReason },
      offering.contestType,
      bracketProblems.get(offering.sportEventId) ?? null,
    );
    const games = eventGames.get(offering.sportEventId);
    // The coverage Create contest counts a new contest's games by: its template's listed slots
    // (#2014), whichever slot it starts at, so a ONE_SLOT offering is asked what its create is.
    const wait = opening !== ContestOpening.OPEN || template === undefined || games === undefined
      ? null
      : weeklyGamesWait({ contestType: offering.contestType, scoring: template.scoring, coverage: { slotDefinitionIds: template.slots.map((slot) => slot.id) } }, games);
    return [wait === null ? { ...offering, opening, openingReason: reason } : { ...offering, opening: ContestOpening.NOT_YET, openingReason: wait }];
  });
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
 * to lock (`slotToLockNext`, #3078): what an event card says comes next.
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
    const next = slotToLockNext(eventSlots.get(sportEventId) ?? [], now);
    return [{ sportEventId, nextSlotName: next === null ? null : testSlotName(next) }];
  });
}
