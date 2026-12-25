import { ContestType, EventGrouping, LeaguePhase, ProviderSeasonType, SlotKind, SlotProviderMatchType, TemplateCoverageMode } from '@poolmaster/shared/domain';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

// NCAA men's football's regular season (#2165), as the migrations seed it: one WEEK slot a feed
// week on the league's REGULAR competition, each placed by the feed's own week number with no
// season type (the college football feed numbers its weeks across the whole season), a Season slot
// for each in the current and every later Season, and weekly pick'em and survivor templates over
// them. The pick'ems play only the games with a team in that week's poll top 25, which a
// commissioner may change; the NFL's play every game.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** The feed weeks the regular season's WEEK slots take: week 14 is rivalry week, and week 15 on holds title games, Army–Navy and the postseason. */
const REGULAR_WEEKS = Array.from({ length: 14 }, (_, index) => index + 1);
const WEEK_KEYS = REGULAR_WEEKS.map((week) => `WEEK_${String(week)}`);

describe("NCAA men's football regular season weeks (#2165)", () => {
  it('gives the REGULAR competition one WEEK slot a feed week, 1 to 14, one event a week, its phase synced, each a single game that cannot end tied', async () => {
    const regular = await getPrisma().sportLeagueCompetition.findFirstOrThrow({
      where: { sportLeague: { urlSegment: 'ncaamf' }, code: 'REGULAR' },
      select: {
        eventGrouping: true,
        phase: { select: { phase: true, isSynced: true } },
        slots: { orderBy: { weekNumber: 'asc' }, select: { key: true, slotKind: true, weekNumber: true, canEndTied: true, squaresEligible: true } },
      },
    });

    expect([regular.eventGrouping, regular.phase]).toEqual([EventGrouping.EVENT_PER_SLOT, { phase: LeaguePhase.REGULAR, isSynced: true }]);
    expect(regular.slots).toEqual(REGULAR_WEEKS.map((week) => ({ key: `WEEK_${String(week)}`, slotKind: SlotKind.WEEK, weekNumber: week, canEndTied: false, squaresEligible: false })));
  });

  it("places each week by the college football feed's week number, with no season type, so a week-15 title game takes no week", async () => {
    const mappings = await getPrisma().sportLeagueCompetitionSlotProviderMapping.findMany({
      where: { slot: { sportLeague: { urlSegment: 'ncaamf' }, slotKind: SlotKind.WEEK } },
      select: { matchType: true, providerSeasonType: true, providerPlace: true, slot: { select: { key: true } }, sportLeagueProviderMapping: { select: { providerLeague: { select: { code: true, provider: { select: { code: true } } } } } } },
    });

    expect(mappings.map((mapping) => [mapping.slot.key, mapping.matchType, mapping.providerSeasonType, mapping.providerPlace, mapping.sportLeagueProviderMapping.providerLeague.provider.code, mapping.sportLeagueProviderMapping.providerLeague.code])
      .sort((left, right) => Number(left[3]) - Number(right[3])))
      .toEqual(REGULAR_WEEKS.map((week) => [`WEEK_${String(week)}`, SlotProviderMatchType.SEASON_PLACE, ProviderSeasonType.WHOLE_SEASON, week, 'BALLDONTLIE', 'ncaaf']));
  });

  it('gives the current and every later Season a Season slot for each week in its REGULAR competition, and a past Season none', async () => {
    const league = await getPrisma().sportLeague.findFirstOrThrow({
      where: { urlSegment: 'ncaamf' },
      select: {
        currentSeason: { select: { championshipYear: true } },
        seasons: {
          orderBy: { championshipYear: 'asc' },
          select: {
            championshipYear: true,
            startsAt: true,
            slots: { where: { isTestData: false, definition: { slotKind: SlotKind.WEEK } }, select: { definition: { select: { key: true } }, seasonCompetition: { select: { competition: { select: { code: true } } } } } },
          },
        },
      },
    });
    const current = league.currentSeason?.championshipYear ?? Number.POSITIVE_INFINITY;

    expect(league.seasons.some((season) => season.championshipYear >= current)).toBe(true);
    for (const season of league.seasons) {
      const keys = season.slots.map((slot) => slot.definition.key).sort((left, right) => WEEK_KEYS.indexOf(left) - WEEK_KEYS.indexOf(right));
      expect([season.championshipYear, keys]).toEqual([season.championshipYear, season.championshipYear >= current ? WEEK_KEYS : []]);
      expect(season.slots.every((slot) => slot.seasonCompetition.competition.code === 'REGULAR')).toBe(true);
    }
  });

  it("starts each Season with its regular season, on 1 August of its year, so a week's games fall inside the Season", async () => {
    const seasons = await getPrisma().sportLeagueSeason.findMany({ where: { sportLeague: { urlSegment: 'ncaamf' } }, select: { championshipYear: true, startsAt: true } });

    expect(seasons.length).toBeGreaterThan(0);
    expect(seasons.map((season) => [season.championshipYear, season.startsAt]))
      .toEqual(seasons.map((season) => [season.championshipYear, new Date(`${String(season.championshipYear)}-08-01T00:00:00.000Z`)]));
  });

  it("offers the weekly pick'ems on one week each, playing the poll's top 25, and survivor from a week on; against the spread is off until a feed sends spreads", async () => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeague: { urlSegment: 'ncaamf' }, slots: { some: { definition: { slotKind: SlotKind.WEEK } } } },
      orderBy: { sortOrder: 'asc' },
      select: {
        templateKey: true, contestType: true, coverageMode: true, active: true, isDefault: true, countsInCups: true,
        rulesConfiguration: { select: { pickEm: { select: { mode: true, rankedTopN: true } }, survivor: { select: { lives: true } } } },
        scoringConfiguration: { select: { gamePoints: { select: { pickBasis: true } } } },
        slots: { select: { definition: { select: { key: true } } } },
      },
    });

    expect(templates.map((template) => [template.templateKey, template.contestType, template.coverageMode, template.active, template.isDefault, template.countsInCups, template.rulesConfiguration.pickEm, template.scoringConfiguration.gamePoints?.pickBasis ?? null])).toEqual([
      ['ncaamf-pick-em-straight-up', ContestType.PICK_EM, TemplateCoverageMode.ONE_SLOT, true, false, false, { mode: 'STRAIGHT_UP', rankedTopN: 25 }, 'STRAIGHT_UP'],
      ['ncaamf-pick-em-confidence', ContestType.PICK_EM, TemplateCoverageMode.ONE_SLOT, true, false, false, { mode: 'CONFIDENCE', rankedTopN: 25 }, 'STRAIGHT_UP'],
      ['ncaamf-pick-em-against-the-spread', ContestType.PICK_EM, TemplateCoverageMode.ONE_SLOT, false, false, false, { mode: 'STRAIGHT_UP', rankedTopN: 25 }, 'AGAINST_THE_SPREAD'],
      ['ncaamf-survivor', ContestType.SURVIVOR, TemplateCoverageMode.FROM_SLOT, true, false, false, null, null],
    ]);
    for (const template of templates) {
      expect([template.templateKey, template.slots.map((slot) => slot.definition.key).sort()]).toEqual([template.templateKey, [...WEEK_KEYS].sort()]);
    }
  });

  it("leaves the NFL's weekly pick'ems on every game, and gives neither league squares on a regular-season week", async () => {
    const nflPickEms = await getPrisma().contestRulesPickEm.findMany({ where: { configuration: { template: { sportLeague: { urlSegment: 'nfl' } } } }, select: { rankedTopN: true } });
    const weekSquares = await getPrisma().contestConfigTemplate.count({
      where: { sportLeague: { urlSegment: { in: ['nfl', 'ncaamf'] } }, contestType: ContestType.SQUARES, slots: { some: { definition: { slotKind: SlotKind.WEEK } } } },
    });

    expect(nflPickEms.length).toBeGreaterThan(0);
    expect(nflPickEms.every((rules) => rules.rankedTopN === null)).toBe(true);
    expect(weekSquares).toBe(0);
  });
});
