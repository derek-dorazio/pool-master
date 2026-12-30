import { LEAGUE_PLAY_BY_SCORING_FAMILY } from './league-play';
/**
 * Synced-slot fixtures (league model slice 8, #2005): the events sync puts a provider's games on the
 * Season slots its league's slot provider mappings name by place (#2442), and makes an event only where a
 * contest template lists the slot. A migration's league has its definitions, mappings and
 * templates; a league a test made has none, so this adds them. Test code only.
 */
import type { PrismaClient } from '@prisma/client';
import { ContestType, EventGrouping, SlotProviderMatchType, TemplateCoverageMode, type ContestScoring, type PeriodUnit, type ProviderPlace, type ProviderSeasonType } from '@poolmaster/shared/domain';
import { competitionFor, seasonCompetitionFor, type TestCompetition } from './competitions';
import { newTemplateScoringConfigurationId } from './scoring-configuration';
import { newTemplateRulesConfigurationId, testRules } from './rules-configuration';

type Db = Pick<PrismaClient,
  'sportLeague' | 'sportLeaguePhase' | 'sportLeagueCompetition' | 'sportLeagueCompetitionSlot' | 'sportLeagueCompetitionSlotProviderMapping' | 'sportLeagueSeasonPhase'
  | 'sportLeagueSeasonCompetition'
  | 'sportLeagueSeasonCompetitionSlot' | 'contestConfigTemplate' | 'contestConfigTemplateSlot' | 'contestScoringConfiguration' | 'contestRulesConfiguration'>;

let definitionCount = 0;

/**
 * The key of the template a test lists its synced slots on. A league with a template is kept as
 * reference data, so the integration cleanup deletes these first.
 */
export const COVERING_TEMPLATE_KEY = 'sync-slot-cover';

/** A Season slot's date window as a test sets it (#2012). */
export interface TestSlotWindow {
  startsAt: Date;
  endsAt: Date;
  status: 'TENTATIVE' | 'CONFIRMED';
}

/**
 * A slot definition of the league mapped by `place` at its provider mapping (a SEASON_PLACE row for
 * a season type and place, a PROVIDER_CODE row for a vendor id), or by DATE_WINDOW when `place` is null, played by one synced Season slot in each of `seasonIds` (with
 * `window` as each one's date window, when given), and listed by an active contest template unless
 * `covered` is false. Answers the Season slot ids in the order of `seasonIds`.
 */
export async function syncSlotsFor(
  prisma: Db,
  input: {
    sportLeagueId: string; sportLeagueProviderMappingId: string; place: ProviderPlace | null; seasonIds: readonly string[]; covered?: boolean; window?: TestSlotWindow;
    /** Matched REST_OF_PHASE (#2154) rather than DATE_WINDOW; `place` must be null. */
    restOfPhase?: boolean;
    /** The POSTSEASON competition of this code the slot is in; by default the REGULAR phase's one. */
    competitionCode?: string;
    /** The phase of `competitionCode`'s competition: POSTSEASON unless named (a conference tournament's is POSTSEASON_CONFERENCE). */
    competitionPhase?: 'POSTSEASON' | 'POSTSEASON_CONFERENCE';
    /** A WEEK definition of this week number (#2314), whose event-per-slot event stores no name; by default a TOURNAMENT. */
    weekNumber?: number;
  },
): Promise<string[]> {
  const { place } = input;
  if (place === null) return (await slotDefinitionFor(prisma, { ...input, matchType: input.restOfPhase === true ? 'REST_OF_PHASE' : 'DATE_WINDOW', value: null })).seasonSlotIds;
  return (await slotDefinitionFor(prisma, place.matchType === SlotProviderMatchType.SEASON_PLACE
    ? { ...input, matchType: 'SEASON_PLACE', value: null, seasonPlace: { seasonType: place.seasonType, place: place.place } }
    : { ...input, matchType: 'PROVIDER_CODE', value: place.code })).seasonSlotIds;
}

/**
 * A tournament's slot definition matched by the NAME_PATTERN `pattern` at the league's provider
 * mapping (#2011), listed by an active contest template unless `covered` is false, with its
 * competition in each of `seasonIds` but no Season slot: the events sync creates that when a tournament's name
 * first matches. Answers the definition's id.
 */
export async function nameSlotDefinitionFor(
  prisma: Db,
  input: { sportLeagueId: string; sportLeagueProviderMappingId: string; pattern: string; seasonIds: readonly string[]; covered?: boolean },
): Promise<string> {
  return (await slotDefinitionFor(prisma, { ...input, matchType: 'NAME_PATTERN', value: input.pattern, seasonSlots: false })).definitionId;
}

/**
 * A regular-season week of the league matched by CALENDAR_WEEK at its provider mapping (#2142), in a
 * REGULAR competition of its own that makes an event per week, listed by an active contest template,
 * with one Season slot in `seasonId` whose competition's first game is `firstGameAt`: week
 * `weekNumber` is the Monday-to-Sunday week that many weeks on from that game's. Answers the Season slot id.
 */
export async function calendarWeekSlotFor(
  prisma: Db,
  input: { sportLeagueId: string; sportLeagueProviderMappingId: string; seasonId: string; weekNumber: number; firstGameAt: Date },
): Promise<string> {
  const { sportLeagueId, seasonId } = input;
  const competition = await competitionFor(prisma, { sportLeagueId, phase: 'REGULAR', code: 'WEEKS', orderIndex: 2, eventGrouping: EventGrouping.EVENT_PER_SLOT });
  const { seasonSlotIds: [seasonSlotId] } = await slotDefinitionFor(prisma, {
    sportLeagueId, sportLeagueProviderMappingId: input.sportLeagueProviderMappingId, matchType: 'CALENDAR_WEEK', value: null, seasonIds: [seasonId], weekNumber: input.weekNumber, competition,
  });
  const seasonCompetitionId = await seasonCompetitionFor(prisma, { sportLeagueId, sportLeagueSeasonId: seasonId, competition });
  await prisma.sportLeagueSeasonCompetition.update({ where: { id: seasonCompetitionId }, data: { firstGameAt: input.firstGameAt } });
  return seasonSlotId;
}

/** The next free order index among the league's competitions of `phase`. */
async function nextOrderIndex(prisma: Db, sportLeagueId: string, phase: 'POSTSEASON' | 'POSTSEASON_CONFERENCE'): Promise<number> {
  return await prisma.sportLeagueCompetition.count({ where: { sportLeagueId, leaguePhase: phase } }) + 1;
}

/**
 * A tournament's slot definition with no provider mapping row yet (#3282), played by one Season slot
 * in each of `seasonIds` and listed by an active contest template: what a league has before its
 * definitions are mapped to a provider's values. Answers the definition's id and key.
 */
export async function unmappedSlotFor(
  prisma: Db,
  /**
   * `weekNumber` makes it a WEEK definition of that week, as `syncSlotsFor` does; by default a
   * TOURNAMENT. `canEndTied` makes its games ones that can end level, as a regular season's can.
   * `key` gives it another league's definition's key, for a league that copies that definition.
   * `scoring` is how the template that lists it scores, where a suite's contests need other than the fixture's.
   * `slotKind`, `squaresEligible` and `periods` are as a round's (`TestRoundDefinition`).
   * `coveringTemplateKey` lists it on a covering template of that key instead of the league's own,
   * as a league's playoff slots are listed by a contest type of their own.
   */
  input: { sportLeagueId: string; seasonIds: readonly string[]; weekNumber?: number; canEndTied?: boolean; key?: string; scoring?: ContestScoring; coveringTemplateKey?: string } & Pick<TestRoundDefinition, 'squaresEligible' | 'periods'> & { slotKind?: TestRoundDefinition['slotKind'] },
): Promise<{ definitionId: string; key: string }> {
  const { definitionId } = await slotDefinitionFor(prisma, { ...input, mapping: null });
  const { key } = await prisma.sportLeagueCompetitionSlot.findUniqueOrThrow({ where: { id: definitionId }, select: { key: true } });
  return { definitionId, key };
}

/** A postseason round's slot definition a test asks for: its kind and, for a seated round, its bracket seats as `[seed, matchNumber, startingSideNumber]` in one league-wide seed group. */
export interface TestRoundDefinition {
  slotKind: 'PLAY_IN' | 'ROUND_OF_16' | 'QUARTERFINAL' | 'SEMIFINAL' | 'FINAL';
  /** A best-of series of this many games; by default one game. */
  seriesGames?: number;
  /**
   * A seat with no match and side is a bye: its team waits out the reseeded pairing of the round before.
   * A seat with no seed is a play-in game's, which has no seed line and is in no group.
   */
  seats?: readonly (readonly [seed: number | null, matchNumber: number | null, startingSideNumber: number | null])[];
  /** How its winners meet in the next round: by the bracket's fixed links (the default), or reseeded, the best seed left against the worst. */
  pairing?: 'FIXED' | 'RESEEDED';
  /** Whether a squares pool can be played on its games; by default not. */
  squaresEligible?: boolean;
  /** What its games are played in; by default none. */
  periods?: TestSlotPeriods;
  /** Whether its games are played at a neutral site, neither side home; by default not. */
  isNeutralSite?: boolean;
}

/** What a definition's games are played in, as `periodUnit` and `periodCount` state it. */
export type TestSlotPeriods = { unit: PeriodUnit; count: number };

/**
 * A postseason's round slot definitions with no provider mapping row (#3290), in one competition
 * of code `competitionCode`, each played by one Season slot in each of `seasonIds` and listed by an
 * active contest template (scored by `scoring` and covering by `coverageMode`, where given; by
 * default one slot a contest), with the seats a seated round has in one league-wide seed group coded
 * `seedGroupCode` (by default `LEAGUE`) and copied to each Season slot with no team, as a migration and the Season's start give
 * a league with a bracket. Answers each round's definition key, round 1 first.
 */
export async function unmappedRoundSlotsFor(
  prisma: Db & Pick<PrismaClient, 'sportLeagueCompetitionSeedGroup' | 'sportLeagueCompetitionSlotBracketSeat' | 'sportLeagueSeasonCompetitionSlotBracketSeat'>,
  input: { sportLeagueId: string; seasonIds: readonly string[]; competitionCode: string; rounds: readonly TestRoundDefinition[]; scoring?: ContestScoring; coverageMode?: TemplateCoverageMode; seedGroupCode?: string },
): Promise<string[]> {
  const { sportLeagueId } = input;
  const competition = await competitionFor(prisma, { sportLeagueId, phase: 'POSTSEASON', code: input.competitionCode, orderIndex: await nextOrderIndex(prisma, sportLeagueId, 'POSTSEASON') });
  const keys: string[] = [];
  let seedGroupId: string | undefined;
  for (const round of input.rounds) {
    const { definitionId, seasonSlotIds } = await slotDefinitionFor(prisma, { sportLeagueId, seasonIds: input.seasonIds, mapping: null, competition, slotKind: round.slotKind, seriesGames: round.seriesGames, pairing: round.pairing, scoring: input.scoring, coverageMode: input.coverageMode, squaresEligible: round.squaresEligible, periods: round.periods, isNeutralSite: round.isNeutralSite });
    const definition = await prisma.sportLeagueCompetitionSlot.findUniqueOrThrow({ where: { id: definitionId }, select: { key: true, sportLeagueCompetitionId: true } });
    keys.push(definition.key);
    if (round.seats === undefined) continue;
    seedGroupId ??= (await prisma.sportLeagueCompetitionSeedGroup.create({
      data: { sportLeagueId, sportLeagueCompetitionId: definition.sportLeagueCompetitionId, code: input.seedGroupCode ?? 'LEAGUE', name: 'League', description: 'The whole league, seeded as one.', orderIndex: 1, namedPerSeason: false },
      select: { id: true },
    })).id;
    const groupId = seedGroupId;
    await prisma.sportLeagueCompetitionSlotBracketSeat.createMany({
      data: round.seats.map(([seed, matchNumber, startingSideNumber]) => ({ sportLeagueCompetitionId: definition.sportLeagueCompetitionId, sportLeagueCompetitionSlotId: definitionId, seedGroupId: seed === null ? null : groupId, seed, matchNumber, startingSideNumber })),
    });
    const definitionSeats = await prisma.sportLeagueCompetitionSlotBracketSeat.findMany({ where: { sportLeagueCompetitionSlotId: definitionId }, select: { id: true, seedGroupId: true, seed: true, matchNumber: true, startingSideNumber: true } });
    const seasonSlots = await prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { id: { in: seasonSlotIds } }, select: { id: true, sportLeagueSeasonId: true, sportLeagueSeasonCompetitionId: true } });
    await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.createMany({
      data: seasonSlots.flatMap((slot) => definitionSeats.map((seat) => ({
        sportLeagueId,
        sportLeagueCompetitionId: definition.sportLeagueCompetitionId,
        sportLeagueCompetitionSlotId: definitionId,
        sportLeagueSeasonCompetitionSlotId: slot.id,
        sportLeagueSeasonId: slot.sportLeagueSeasonId,
        sportLeagueSeasonCompetitionId: slot.sportLeagueSeasonCompetitionId,
        isTestData: false,
        definitionSeatId: seat.id,
        seedGroupId: seat.seedGroupId,
        seed: seat.seed,
        matchNumber: seat.matchNumber,
        startingSideNumber: seat.startingSideNumber,
      }))),
    });
  }
  return keys;
}

function seriesOf(games: number | undefined): { seriesFormat: 'SINGLE_GAME' | 'BEST_OF'; seriesGames: number } {
  return games === undefined || games === 1 ? { seriesFormat: 'SINGLE_GAME', seriesGames: 1 } : { seriesFormat: 'BEST_OF', seriesGames: games };
}

type SlotMappingInput =
  | { sportLeagueProviderMappingId: string; matchType: 'SEASON_PLACE' | 'PROVIDER_CODE' | 'NAME_PATTERN' | 'DATE_WINDOW' | 'REST_OF_PHASE' | 'CALENDAR_WEEK'; value: string | null; seasonPlace?: { seasonType: ProviderSeasonType; place: number | null } }
  /** No mapping row: the definition is not yet mapped to any provider's value. */
  | { mapping: null };

async function slotDefinitionFor(
  prisma: Db,
  input: SlotMappingInput & {
    sportLeagueId: string;
    seasonIds: readonly string[]; covered?: boolean; seasonSlots?: boolean;
    /** The key of the covering template that lists it; by default the league's one (`COVERING_TEMPLATE_KEY`). */
    coveringTemplateKey?: string; window?: TestSlotWindow; competitionCode?: string;
    /**
     * How the template that lists the slot scores, where a suite's contests need other than the
     * fixture's. It and `coverageMode` apply when the league's covering template is first made: a
     * later call for the same league lists its slot on that template as it stands.
     */
    scoring?: ContestScoring;
    /** What a contest of that template covers: one of its slots (the default), or all of them. */
    coverageMode?: TemplateCoverageMode;
    competitionPhase?: 'POSTSEASON' | 'POSTSEASON_CONFERENCE'; weekNumber?: number;
    /** A postseason round's kind; by default a TOURNAMENT, or a WEEK where `weekNumber` is given. */
    slotKind?: TestRoundDefinition['slotKind'];
    /** A best-of series of this many games; by default one game. */
    seriesGames?: number;
    /** How its winners meet in the next round; by default by the bracket's fixed links. */
    pairing?: TestRoundDefinition['pairing'];
    /** The competition the definition is in, when the caller made it; otherwise found by `competitionCode`. */
    competition?: TestCompetition;
    /** Whether its games can end level (#2046); they cannot unless asked. */
    canEndTied?: boolean;
    /** The definition's key; by default one no other definition has. */
    key?: string;
    squaresEligible?: boolean | undefined;
    periods?: TestSlotPeriods | undefined;
    isNeutralSite?: boolean | undefined;
  },
): Promise<{ definitionId: string; seasonSlotIds: string[] }> {
  const { sportLeagueId } = input;
  const competition = input.competition ?? (input.competitionCode === undefined
    ? await competitionFor(prisma, { sportLeagueId, phase: 'REGULAR' })
    : await competitionFor(prisma, { sportLeagueId, phase: input.competitionPhase ?? 'POSTSEASON', code: input.competitionCode, orderIndex: await nextOrderIndex(prisma, sportLeagueId, input.competitionPhase ?? 'POSTSEASON') }));
  // Its games are played the way the league's scoring family plays them, as the migrations set a
  // league's definitions: a golf league's tournament ranks a field, a football league's slot is a
  // meeting of two sides, one round of its event (#2355).
  const { scoringFamily } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: sportLeagueId }, select: { scoringFamily: true } });
  const [matchFormat] = LEAGUE_PLAY_BY_SCORING_FAMILY[scoringFamily].matchFormats;
  const definition = await prisma.sportLeagueCompetitionSlot.create({
    data: {
      sportLeagueId,
      sportLeagueCompetitionId: competition.competitionId,
      // A definition key is upper-case letters, digits and underscores, never the provider's code.
      key: input.key ?? `SYNC_SLOT_${String(process.pid)}_${String(++definitionCount)}`,
      ...(input.weekNumber === undefined ? { slotKind: input.slotKind ?? 'TOURNAMENT' as const } : { slotKind: 'WEEK' as const, weekNumber: input.weekNumber }),
      awardsTrophy: false,
      squaresEligible: input.squaresEligible ?? false,
      ...(input.periods !== undefined && { periodUnit: input.periods.unit, periodCount: input.periods.count }),
      isNeutralSite: input.isNeutralSite ?? false,
      ...seriesOf(input.seriesGames),
      pairing: input.pairing ?? 'FIXED',
      matchFormat,
      canEndTied: input.canEndTied ?? false,
    },
    select: { id: true },
  });
  if (!('mapping' in input)) {
    await prisma.sportLeagueCompetitionSlotProviderMapping.create({
      data: {
        sportLeagueId,
        sportLeagueCompetitionSlotId: definition.id,
        sportLeagueProviderMappingId: input.sportLeagueProviderMappingId,
        matchType: input.matchType,
        providerValue: input.value,
        providerSeasonType: input.seasonPlace?.seasonType ?? null,
        providerPlace: input.seasonPlace?.place ?? null,
      },
    });
  }
  if (input.covered ?? true) {
    const template = await prisma.contestConfigTemplate.upsert({
      where: { sportLeagueId_contestType_templateKey: { sportLeagueId, contestType: 'TIERED', templateKey: input.coveringTemplateKey ?? COVERING_TEMPLATE_KEY } },
      create: {
        scoringConfigurationId: await newTemplateScoringConfigurationId(prisma, input.scoring),
        sportLeagueId,
        contestType: 'TIERED',
        templateKey: input.coveringTemplateKey ?? COVERING_TEMPLATE_KEY,
        name: 'Synced slot pool',
        description: 'Lists the synced slots a test made.',
        sortOrder: 999,
        coverageMode: input.coverageMode ?? TemplateCoverageMode.ONE_SLOT,
        rulesConfigurationId: await newTemplateRulesConfigurationId(prisma, testRules(ContestType.TIERED)),
      },
      update: {},
      select: { id: true },
    });
    await prisma.contestConfigTemplateSlot.create({ data: { sportLeagueId, templateId: template.id, sportLeagueCompetitionSlotId: definition.id } });
  }
  const ids: string[] = [];
  for (const sportLeagueSeasonId of input.seasonIds) {
    const seasonCompetitionId = await seasonCompetitionFor(prisma, { sportLeagueId, sportLeagueSeasonId, competition });
    if (input.seasonSlots === false) continue;
    ids.push((await prisma.sportLeagueSeasonCompetitionSlot.create({
      data: {
        sportLeagueId, sportLeagueSeasonId, sportLeagueSeasonCompetitionId: seasonCompetitionId, sportLeagueCompetitionSlotId: definition.id,
        ...seriesOf(input.seriesGames), pairing: input.pairing ?? 'FIXED',
        ...(input.window && { windowStartsAt: input.window.startsAt, windowEndsAt: input.window.endsAt, windowStatus: input.window.status }),
      },
      select: { id: true },
    })).id);
  }
  return { definitionId: definition.id, seasonSlotIds: ids };
}
