/**
 * Contest template coverage (#2010, plan §7 and §9c): a template lists the slot definitions it
 * covers and a coverage mode, and a contest covers the template's definitions ∩ the chosen
 * event's or Season's slots, as the mode allows (resolved when a contest copies its slots, #2014).
 * Every rule here reads slot facts (competition, phase kind, slot kind, match format), never a name.
 */
import { MatchFormat, ContestType, SlotKind, TemplateCoverageMode } from '@poolmaster/contract';
import type { ContestTemplateSlot } from './contest-management-types';
import type { Contest } from './types';
import { knockoutRoundPoints, type KnockoutRoundPointsSettings } from './contest-scoring';
import { compareSlotDefinitions, compareSlotPlaces } from './sport-league-structure';
import { compareInPlayOrder } from './play-order';

/** Why a template's listed slots are refused (#2010, #2153). */
export const TemplateCoverageProblem = {
  /**
   * No contest crosses competitions (#2153): ALL_LISTED and FROM_SLOT list slots of one competition.
   * ONE_SLOT is exempt, as each of its contests covers a single slot, and SEASON is the one
   * coverage that crosses them (#2971): every listed slot of a Season, in play order.
   */
  SPANS_COMPETITIONS: 'SPANS_COMPETITIONS',
  /** SEASON coverage on a contest type that does not allow it (`allowsSeasonCoverage`, #2971). */
  SEASON_NOT_ALLOWED: 'SEASON_NOT_ALLOWED',
  /** ALL_LISTED covers one event: a TOURNAMENT slot (an event of its own) is listed alone. */
  ALL_LISTED_SPANS_EVENTS: 'ALL_LISTED_SPANS_EVENTS',
  /** A bracket lists a slot where a side need not advance: a field, or a week of a season's games. */
  BRACKET_OUTSIDE_KNOCKOUT: 'BRACKET_OUTSIDE_KNOCKOUT',
} as const;
export type TemplateCoverageProblem = (typeof TemplateCoverageProblem)[keyof typeof TemplateCoverageProblem];

/**
 * Whether a bracket may list this slot: a knockout, played head to head and not a week of a
 * season's games (Derek 2026-11-25). A playoff round and a tennis Slam alike, whatever the phase:
 * one side always advances, so a bracket never meets a tie.
 */
function isBracketSlot(slot: Pick<ContestTemplateSlot, 'slotKind' | 'matchFormat'>): boolean {
  return slot.matchFormat === MatchFormat.HEAD_TO_HEAD && slot.slotKind !== SlotKind.WEEK;
}

/**
 * Whether a slot of this kind plays knockout rounds (#2241): rounds a loss ends a team's run in,
 * which knockout round points score. A WEEK slot is a week of games or a tournament's group
 * matchday, where a team plays on after a loss; the third-place play-off is a match beside the
 * bracket, no round of it. Every other kind is a knockout round, and a TOURNAMENT slot (a tennis
 * Slam) holds an event's whole knockout.
 */
export function playsKnockoutRounds(slotKind: SlotKind): boolean {
  return slotKind !== SlotKind.WEEK && slotKind !== SlotKind.THIRD_PLACE;
}

/**
 * Whether a slot of this kind is played before any knockout round (#2971): a WEEK slot, a week of
 * a season's games or a tournament's group matchday. What a contest's points for a win before the
 * knockout rounds score (`nonKnockoutWinPoints`). The third-place play-off is neither this nor a
 * knockout round, and scores nothing.
 */
export function playsBeforeKnockoutRounds(slotKind: SlotKind): boolean {
  return slotKind === SlotKind.WEEK;
}

/**
 * Whether a contest type may cover a whole Season (`SEASON` coverage, #2971): every listed slot of
 * its Season, across competitions, in play order. A fact about our own contest types, stated once
 * for each, so a new type must say. A random draw deals the Season's teams before the first
 * covered slot, and each scores slot by slot until it is out. Survivor and pick'em take each
 * covered slot as a week, whichever competition holds it: a survivor picks one team a week, each
 * team once, and stays out once out; a pick'em sums every covered slot's games. A tiered or budget
 * roster (#3075) is picked once, from the set of the first covered slot, which must value exactly
 * the Season's teams (`seasonPoolOf`), and its teams score the same way. A bracket, squares and a
 * Clutch Card each need one event's bracket, game or player set.
 */
const ALLOWS_SEASON_COVERAGE_BY_CONTEST_TYPE = {
  [ContestType.TIERED]: true,
  [ContestType.BUDGET_PICK]: true,
  [ContestType.RANDOM_DRAW]: true,
  [ContestType.PICK_EM]: true,
  [ContestType.BRACKET]: false,
  [ContestType.SURVIVOR]: true,
  [ContestType.SQUARES]: false,
  [ContestType.CLUTCH_CARD]: false,
} as const satisfies Readonly<Record<ContestType, boolean>>;

/** Whether a template of this contest type may take `SEASON` coverage. */
function allowsSeasonCoverage(contestType: ContestType): boolean {
  return ALLOWS_SEASON_COVERAGE_BY_CONTEST_TYPE[contestType];
}

/**
 * The first problem with a template's listed slots, or null when they are fine. SEASON is for the
 * contest types that allow it. ALL_LISTED and
 * FROM_SLOT list slots of one competition (a ONE_SLOT contest covers one slot, so never crosses,
 * and SEASON covers a Season's listed slots across its competitions); ALL_LISTED covers one event's slots, so a TOURNAMENT slot (an event of
 * its own) is listed alone; and a bracket lists only slots where one side always advances.
 * Knockout round points give every covered round its value (#2018), so any slots fit them.
 */
export function templateCoverageProblem(
  template: { coverageMode: TemplateCoverageMode; contestType: ContestType },
  slots: readonly Pick<ContestTemplateSlot, 'sportLeagueCompetitionId' | 'slotKind' | 'matchFormat'>[],
): TemplateCoverageProblem | null {
  if (template.coverageMode === TemplateCoverageMode.SEASON && !allowsSeasonCoverage(template.contestType)) {
    return TemplateCoverageProblem.SEASON_NOT_ALLOWED;
  }
  const oneCompetition = template.coverageMode === TemplateCoverageMode.ALL_LISTED || template.coverageMode === TemplateCoverageMode.FROM_SLOT;
  if (oneCompetition && new Set(slots.map((slot) => slot.sportLeagueCompetitionId)).size > 1) {
    return TemplateCoverageProblem.SPANS_COMPETITIONS;
  }
  if (template.coverageMode === TemplateCoverageMode.ALL_LISTED) {
    const tournaments = slots.filter((slot) => slot.slotKind === SlotKind.TOURNAMENT).length;
    if (tournaments > 0 && slots.length > 1) {
      return TemplateCoverageProblem.ALL_LISTED_SPANS_EVENTS;
    }
  }
  if (template.contestType === ContestType.BRACKET && !slots.every(isBracketSlot)) {
    return TemplateCoverageProblem.BRACKET_OUTSIDE_KNOCKOUT;
  }
  return null;
}

type CoveredSlot = Pick<ContestTemplateSlot, 'phase' | 'competitionOrderIndex' | 'slotKind' | 'weekNumber' | 'key'>;

/**
 * Slot definitions in play order (#2010, #2153): phases as a Season plays them, then each phase's
 * competitions by their order, then within each competition.
 */
export function compareCoveredSlots(left: CoveredSlot, right: CoveredSlot): number {
  return compareSlotPlaces(left, right) || compareSlotDefinitions(left, right);
}

/** What a contest covers (#2014): the definitions of its covered Season slots. */
export interface ContestRoundCoverage {
  slotDefinitionIds: readonly string[];
}

type CoverableMatch = { roundNumber: number; slot: { slotDefinitionId: string; slotKind: SlotKind } };

/** Whether a contest covers a match's round: its slot's definition is one the contest's template lists. */
export function coversMatchRound(coverage: ContestRoundCoverage, match: Pick<CoverableMatch, 'slot'>): boolean {
  return coverage.slotDefinitionIds.includes(match.slot.slotDefinitionId);
}

/**
 * The knockout rounds of an event a contest covers, in play order (lowest first), by number: the
 * rounds knockout round points give a value each. Since #2184 an event's play-in is its first
 * round, and a bracket or knockout template leaves it out, so the NCAA tournament's covered rounds
 * start at round 2, the round of 64. A group matchday or a third-place play-off is no knockout
 * round (`playsKnockoutRounds`, #2241), so a sweepstake covering a soccer tournament's group stage
 * still numbers its knockout rounds from the first knockout round.
 */
export function coveredRoundNumbers(coverage: ContestRoundCoverage, matches: readonly CoverableMatch[]): number[] {
  return [...new Set(matches
    .filter((match) => playsKnockoutRounds(match.slot.slotKind) && coversMatchRound(coverage, match))
    .map((match) => match.roundNumber))]
    .sort((left, right) => left - right);
}

/**
 * What a win in round `roundNumber` scores under knockout round points (#2014, #2018), before any
 * upset bonus: the round's place among the contest's covered rounds is its round n (1 the first
 * covered round, whatever its number in the event), scored `pointsPerWin × roundMultiplier^(n−1)`.
 * A round the contest does not cover scores nothing.
 */
export function coveredRoundPoints(settings: KnockoutRoundPointsSettings, coveredRounds: readonly number[], roundNumber: number): number {
  const place = coveredRounds.indexOf(roundNumber);
  return place === -1 ? 0 : knockoutRoundPoints(settings, place + 1);
}

/** A contest's coverage (#2014): the definitions of the Season slots it covers. */
export function contestRoundCoverage(contest: Pick<Contest, 'coveredSlotDefinitionIds'>): ContestRoundCoverage {
  return { slotDefinitionIds: contest.coveredSlotDefinitionIds };
}

/** Why a new contest covers none of its event's Season slots (#2014). */
export const ContestCoverageProblem = {
  /** The chosen event holds none of the slots the template lists. */
  NO_LISTED_SLOT: 'NO_LISTED_SLOT',
  /** A ONE_SLOT template lists several of the event's slots and the contest chose none of them. */
  SLOT_NOT_CHOSEN: 'SLOT_NOT_CHOSEN',
  /** The chosen starting slot is not a listed slot of the chosen event. */
  SLOT_NOT_COVERABLE: 'SLOT_NOT_COVERABLE',
} as const;
export type ContestCoverageProblem = (typeof ContestCoverageProblem)[keyof typeof ContestCoverageProblem];

/** A slot of the contest's Season, as coverage reads it: what it plays, where it sits, and its event. */
export interface CoverableSeasonSlot extends CoveredSlot {
  id: string;
  /** The slot definition it plays. */
  slotDefinitionId: string;
  /** The Season competition it is in: FROM_SLOT never leaves it. */
  seasonCompetitionId: string;
  /** The event covering it; null while it is free. */
  sportEventId: string | null;
  /**
   * A test slot (QA only): FROM_SLOT runs on through slots of its own kind only, and from a test
   * slot only through the test slots the contest's chosen events hold (#2855).
   */
  isTestData: boolean;
  /** Its first game's start; null until it is scheduled. Orders slots of one definition (#2855). */
  startsAt: Date | null;
}

/** Two starts in time order, a missing start (a slot not scheduled yet) last. */
export function compareSlotStarts(left: Date | null, right: Date | null): number {
  if (left === null || right === null) return (left === null ? 1 : 0) - (right === null ? 1 : 0);
  return left.getTime() - right.getTime();
}

/**
 * The rounds a contest covering these of the Season's slots covers (#4416): their slot definitions,
 * each once. What its tier set, prices and games are checked by before the contest exists.
 */
export function seasonSlotsRoundCoverage(slots: readonly { id: string; slotDefinitionId: string }[], coveredSeasonSlotIds: readonly string[]): ContestRoundCoverage {
  return { slotDefinitionIds: [...new Set(slots.filter((slot) => coveredSeasonSlotIds.includes(slot.id)).map((slot) => slot.slotDefinitionId))] };
}

/**
 * The slot definitions a contest of the template started at `startSlotDefinitionId` covers (#4416),
 * for a caller holding no Season slots, such as an event page's offer: that one under ONE_SLOT, it
 * and the listed slots after it under FROM_SLOT, every listed one otherwise. A template's slots
 * have no dates, so tournaments, each an event of its own, follow in `compareSlotDefinitions`' order.
 * None when the template does not list the start: no contest of it starts there, which
 * `resolveCoveredSeasonSlots` refuses too.
 * Don't use for: a contest being made, whose Season slots decide it (`resolveCoveredSeasonSlots`).
 */
export function coveredSlotDefinitionsFrom(
  template: { coverageMode: TemplateCoverageMode; slots: readonly Pick<ContestTemplateSlot, 'id' | 'slotKind' | 'weekNumber' | 'key'>[] },
  startSlotDefinitionId: string,
): string[] {
  if (!template.slots.some((slot) => slot.id === startSlotDefinitionId)) return [];
  switch (template.coverageMode) {
    case TemplateCoverageMode.ONE_SLOT:
      return [startSlotDefinitionId];
    case TemplateCoverageMode.FROM_SLOT: {
      const listed = [...template.slots].sort(compareSlotDefinitions).map((slot) => slot.id);
      return listed.slice(listed.indexOf(startSlotDefinitionId));
    }
    case TemplateCoverageMode.ALL_LISTED:
    case TemplateCoverageMode.SEASON:
      return template.slots.map((slot) => slot.id);
  }
}

/**
 * The Season slots a new contest covers, in play order (#2014, plan §7): the template's listed
 * slots ∩ the chosen events' Season slots under ONE_SLOT (the one chosen) and ALL_LISTED (all of
 * them); under FROM_SLOT the listed Season slots from the starting slot on, ending with the
 * starting slot's competition (a survivor started in the last regular week never runs into the
 * postseason), whether or not an event holds them yet; under SEASON every listed slot of the
 * Season, across its competitions (#2971), whether or not an event holds them yet, so a contest
 * made before a knockout's event exists covers its rounds; it is made on the event holding the
 * Season's first listed slot, and a test slot's Season is the Season's test slots. A FROM_SLOT test starting slot runs on only through
 * the test slots the chosen events hold (#2855): QA holds many test slots of one definition, one
 * per test-data load, and a contest never covers another load's. The starting slot is the one
 * chosen, or the events' first listed slot. Resolved once, at creation: no later slot joins a
 * contest.
 */
export function resolveCoveredSeasonSlots(
  template: { coverageMode: TemplateCoverageMode; slotDefinitionIds: readonly string[] },
  choice: { sportEventIds: readonly string[]; seasonSlots: readonly CoverableSeasonSlot[]; startingSlotId?: string | null },
): { seasonSlotIds: string[] } | { problem: ContestCoverageProblem } {
  const listed = [...choice.seasonSlots]
    .filter((slot) => template.slotDefinitionIds.includes(slot.slotDefinitionId))
    // The one play order (`compareInPlayOrder`): between slots of one definition (a Season's test
    // slots: QA holds one per test-data load, #2855) by start, an unscheduled one last.
    .sort(compareInPlayOrder);
  const ofEvent = listed.filter((slot) => slot.sportEventId !== null && choice.sportEventIds.includes(slot.sportEventId));
  const chosenId = choice.startingSlotId ?? null;
  const chosen = chosenId === null ? undefined : ofEvent.find((slot) => slot.id === chosenId);
  if (chosenId !== null && chosen === undefined) {
    return { problem: ContestCoverageProblem.SLOT_NOT_COVERABLE };
  }
  const [firstOfEvent] = ofEvent;
  if (firstOfEvent === undefined) {
    return { problem: ContestCoverageProblem.NO_LISTED_SLOT };
  }
  switch (template.coverageMode) {
    case TemplateCoverageMode.ALL_LISTED:
      return { seasonSlotIds: ofEvent.map((slot) => slot.id) };
    case TemplateCoverageMode.ONE_SLOT: {
      const only = chosen ?? (ofEvent.length === 1 ? firstOfEvent : undefined);
      return only === undefined ? { problem: ContestCoverageProblem.SLOT_NOT_CHOSEN } : { seasonSlotIds: [only.id] };
    }
    case TemplateCoverageMode.FROM_SLOT: {
      const start = chosen ?? firstOfEvent;
      const runsThrough = start.isTestData ? ofEvent : listed;
      const competition = runsThrough.filter((slot) => slot.seasonCompetitionId === start.seasonCompetitionId && slot.isTestData === start.isTestData);
      return { seasonSlotIds: competition.slice(competition.indexOf(start)).map((slot) => slot.id) };
    }
    case TemplateCoverageMode.SEASON: {
      // The whole Season, so no start is chosen: the contest is made on the event holding the
      // Season's first listed slot, and covers every listed slot of the Season's own kind, real or
      // test. A Season's test slots are its test season, whichever load made them.
      const season = listed.filter((slot) => slot.isTestData === firstOfEvent.isTestData);
      const [firstOfSeason] = season;
      if (firstOfEvent !== firstOfSeason || (chosen !== undefined && chosen !== firstOfSeason)) return { problem: ContestCoverageProblem.SLOT_NOT_COVERABLE };
      return { seasonSlotIds: season.map((slot) => slot.id) };
    }
  }
}
