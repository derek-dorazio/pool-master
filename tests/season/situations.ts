/**
 * The facts a contest's play forks on (test code, #3864): one line per fact, naming what reads it.
 * `coverage.season.ts` sorts every active setup of every switched-on league by these facts, and
 * fails on a situation or a variant no row plays. A situation is where a contest plays: its
 * league's scoring family and participants, its type, what it covers, and each slot's shape. A
 * variant is how it scores: its type's rules and scoring settings. Neither names a league or a
 * provider, so two leagues that play the same way count once. Every value is read through the
 * API as the model states it: a threshold here is the setting's own value (above 1, above 0),
 * never a number of the suite's.
 *
 * A fact the app adds a fork on joins its list in the same PR, which may leave a situation
 * unplayed until a row plays it.
 */
import type { ContestConfigTemplateListResponse, PlatformTierProfileListResponse, SportLeagueListResponse, SportLeagueStructureResponse } from '@poolmaster/contract/sdk';

export type Setup = ContestConfigTemplateListResponse['templates'][number];
export type SportLeague = SportLeagueListResponse['sportLeagues'][number];
type Competition = SportLeagueStructureResponse['phases'][number]['competitions'][number];
type StructureSlot = Competition['slots'][number];
type TierProfile = PlatformTierProfileListResponse['platformTierProfiles'][number];

/** A slot a setup covers, with its competition, as the league's structure states them. */
export interface CoveredSlot {
  phase: SportLeagueStructureResponse['phases'][number]['phase'];
  competition: Competition;
  slot: StructureSlot;
}

/** One fact: its name, what forks on it, and its value. */
interface Fact<Of> {
  fact: string;
  forksIn: string;
  valueOf: (of: Of) => string | number | boolean | null;
}

/**
 * The league's own facts: the only league facts in a key, and in the situation only. The sport is
 * one (#3864): its definition decides the stat catalog, the periods, what a result is and what a
 * roster holds, and a soccer Clutch Card with no soccer roster read once shared a key with a
 * basketball card it did not play like (#3878). It stays out of the variant: rules and scoring
 * settings are the same arithmetic in every sport, and one computed differently by sport would be
 * a fork to remove, not a row to add. On the reference data of 12-25 the situations were 56
 * without the sport and 71 with it (the soccer Clutch Card the one new gap); with the sport in the
 * variant too, its 26 variants would have been 67, 14 of them unplayed with no defect to find.
 */
const LEAGUE_FACTS: readonly Fact<SportLeague>[] = [
  { fact: 'sport', forksIn: 'the sport\'s definition: its stat catalog, periods, results and rosters, and the feed readers built for it', valueOf: (league) => league.sport },
  { fact: 'scoring family', forksIn: 'the scoring family module (scoring-families/): results, standings and settlement', valueOf: (league) => league.scoringFamily },
  { fact: 'participant type', forksIn: 'fields, rosters and seats: teams or individual players', valueOf: (league) => league.participantType },
];

/** The setup's own facts in its situation. */
const SETUP_FACTS: readonly Fact<Setup>[] = [
  { fact: 'contest type', forksIn: 'the selection engine and the contest scorer of each type', valueOf: (setup) => setup.contestType },
  { fact: 'coverage mode', forksIn: 'which slots and events a contest takes, its lock and its settlement (one slot, listed, from a slot, the season)', valueOf: (setup) => setup.coverageMode },
  { fact: 'one or many slots', forksIn: 'per-slot entry rounds, standings across slots and when the contest settles', valueOf: (setup) => (setup.slots.length === 1 ? 'ONE' : 'MANY') },
];

/** The slot kinds that fork on their own; every other knockout round plays alike. */
const SLOT_KIND_CLASS: Readonly<Partial<Record<StructureSlot['slotKind'], string>>> = { WEEK: 'WEEK', TOURNAMENT: 'TOURNAMENT', PLAY_IN: 'PLAY_IN', THIRD_PLACE: 'THIRD_PLACE' };

/**
 * Each covered slot's facts. A slot's periods (unit and count) are left out: the squares scorer
 * loops over however many there are and forks on neither.
 */
const SLOT_FACTS: readonly Fact<CoveredSlot>[] = [
  { fact: 'phase', forksIn: 'release, seeding and the current Season: regular season against postseason play', valueOf: ({ phase }) => phase },
  { fact: 'slot kind', forksIn: 'week placement, tournament fields, play-in seats (BracketSeatService) and third-place rounds; other knockout rounds alike', valueOf: ({ slot }) => SLOT_KIND_CLASS[slot.slotKind] ?? 'KNOCKOUT' },
  { fact: 'event grouping', forksIn: 'the season import: one event for the competition, or one per slot', valueOf: ({ competition }) => competition.eventGrouping },
  { fact: 'field source', forksIn: 'the bracket seat service and the events sync: the field from the feed, or from the seats', valueOf: ({ competition }) => competition.fieldSource },
  { fact: 'series format', forksIn: 'the series standing and the game score writer (one game, best of, aggregate)', valueOf: ({ slot }) => slot.seriesFormat },
  { fact: 'pairing', forksIn: 'reseeded round placement in the provider game slate', valueOf: ({ slot }) => slot.pairing },
  { fact: 'match format', forksIn: 'head-to-head matches against a field of players', valueOf: ({ slot }) => slot.matchFormat },
  { fact: 'can end tied', forksIn: 'the match result service and team scoring: a draw counts', valueOf: ({ slot }) => slot.canEndTied },
  { fact: 'conference-scoped', forksIn: 'conference team lists and conference tournament fields', valueOf: ({ competition }) => competition.conferenceId !== null },
];

/** A tier profile's number of tiers, as the profile states it. */
export function tierCountOf(profile: TierProfile): number {
  return profile.type === 'EQUAL_GROUPS' ? profile.tierCount : profile.ranges.length;
}

/** The setup's rules and scoring facts: its variant. `tiers` is the tier count of the profile its picks are tiered by. */
const VARIANT_FACTS: readonly Fact<{ setup: Setup; tiers: number | null }>[] = [
  { fact: 'contest type', forksIn: 'every fact below is read for its type', valueOf: ({ setup }) => setup.contestType },
  { fact: 'scoring definition', forksIn: 'the scorer the contest runs', valueOf: ({ setup }) => setup.configuration.scoring.scoringDefinition },
  { fact: 'round multiplier above 1', forksIn: 'knockout round points (head-to-head scoring)', valueOf: ({ setup }) => (knockout(setup)?.roundMultiplier ?? 0) > 1 },
  { fact: 'upset bonus above 0', forksIn: 'knockout round points and bracket picks: the seed gap', valueOf: ({ setup }) => (knockout(setup)?.upsetBonusPerSeed ?? 0) > 0 },
  { fact: 'non-knockout points set', forksIn: 'knockout round points for a round no team leaves', valueOf: ({ setup }) => knockout(setup)?.nonKnockoutPointsPerWin != null },
  { fact: 'pick basis', forksIn: 'game picks, survivor and the prediction service: straight up or against the spread', valueOf: ({ setup }) => pickBasisOf(setup) },
  { fact: 'pick\'em mode', forksIn: 'the prediction service: confidence points', valueOf: ({ setup }) => (setup.configuration.contestType === 'PICK_EM' ? setup.configuration.mode : null) },
  { fact: 'ranked', forksIn: 'the prediction service and game picks: only ranked teams\' games', valueOf: ({ setup }) => (setup.configuration.contestType === 'PICK_EM' ? setup.configuration.rankedTopN !== null : null) },
  { fact: 'more than one life', forksIn: 'survivor elimination', valueOf: ({ setup }) => (setup.configuration.contestType === 'SURVIVOR' ? setup.configuration.lives > 1 : null) },
  { fact: 'teams reused once all used', forksIn: 'the prediction service\'s survivor pick rules', valueOf: ({ setup }) => (setup.configuration.contestType === 'SURVIVOR' ? setup.configuration.reuseTeamsOnceAllUsed : null) },
  { fact: 'fewer counted than picked', forksIn: 'roster scoring: dropped scores', valueOf: ({ setup, tiers }) => fewerCounted(setup, tiers) },
  { fact: 'tiebreaker', forksIn: 'the tiebreaker guess and the standings order', valueOf: ({ setup }) => setup.tiebreaker?.kind ?? null },
];

function pickBasisOf(setup: Setup) {
  const { scoring } = setup.configuration;
  return scoring.scoringDefinition === 'CORRECT_PICK' && 'settings' in scoring ? scoring.settings.pickBasis : null;
}

function knockout(setup: Setup) {
  const { scoring } = setup.configuration;
  return scoring.scoringDefinition === 'KNOCKOUT_ROUND_POINTS' ? scoring.settings : undefined;
}

/** Whether a roster counts fewer scores than it picks; null for a type with no roster. */
function fewerCounted(setup: Setup, tiers: number | null): boolean | null {
  const rules = setup.configuration;
  switch (rules.contestType) {
    case 'TIERED':
    case 'CLUTCH_CARD':
      if (tiers === null) throw new Error(`${setup.templateKey} is tiered, but its league names no tier profile`);
      return rules.countedScores < rules.picksPerTier * tiers;
    case 'BUDGET_PICK':
      return rules.countedScores < rules.rosterSize;
    case 'RANDOM_DRAW':
      return rules.countedScores < rules.picksPerEntry;
    case 'BRACKET':
    case 'PICK_EM':
    case 'SQUARES':
    case 'SURVIVOR':
      return null;
  }
}

const valuesOf = <Of>(facts: readonly Fact<Of>[], of: Of) => Object.fromEntries(facts.map((each) => [each.fact, each.valueOf(of)]));

/** A setup's situation, as one comparable value. */
export function situationOf(league: SportLeague, setup: Setup, slots: readonly CoveredSlot[]): string {
  return JSON.stringify({ ...valuesOf(LEAGUE_FACTS, league), ...valuesOf(SETUP_FACTS, setup), slots: [...new Set(slots.map((each) => JSON.stringify(valuesOf(SLOT_FACTS, each))))].sort() });
}

/** A setup's variant, as one comparable value. */
export function variantOf(setup: Setup, tiers: number | null): string {
  return JSON.stringify(valuesOf(VARIANT_FACTS, { setup, tiers }));
}
