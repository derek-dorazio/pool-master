import { ContestType, EventGrouping, LeaguePhase, SlotKind, TemplateCoverageMode } from '@poolmaster/shared/domain';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

// A soccer tournament's group matchdays as Season slots (#2241), as the migrations seed them: the
// World Cup, Women's World Cup, Euro and Copa America each play their three matchdays as their
// group stage, the league's REGULAR competition, one event a matchday, apart from the knockout
// rounds' POSTSEASON competition (#2971). Every current and later Season holds them, so a matchday
// pick'em can cover them; only the fed World Cup places them, by window, and only its 2026 Season
// has windows yet.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const TOURNAMENTS = ['world-cup', 'womens-world-cup', 'euro', 'copa-america'] as const;

/**
 * Each Season of a tournament league a migration wrote (one holding its real final), with its real
 * group matchday Season slots by key, and whether it is the league's current Season or a later one.
 * A Season a test made for its test slots is left out.
 */
async function matchdaySlotsBySeason(urlSegment: string) {
  const league = await getPrisma().sportLeague.findFirstOrThrow({
    where: { urlSegment },
    select: {
      currentSeason: { select: { championshipYear: true } },
      seasons: {
        where: { slots: { some: { isTestData: false, definition: { slotKind: SlotKind.FINAL } } } },
        orderBy: { championshipYear: 'asc' },
        select: {
          championshipYear: true,
          slots: {
            where: { isTestData: false, definition: { slotKind: SlotKind.WEEK } },
            select: { windowStartsAt: true, windowEndsAt: true, windowStatus: true, definition: { select: { key: true } } },
          },
        },
      },
    },
  });
  const current = league.currentSeason?.championshipYear ?? Number.POSITIVE_INFINITY;
  return league.seasons.map((season) => ({
    year: season.championshipYear,
    currentOrLater: season.championshipYear >= current,
    keys: season.slots.map((slot) => slot.definition.key).sort(),
    windows: season.slots.map((slot) => ({ key: slot.definition.key, startsAt: slot.windowStartsAt, endsAt: slot.windowEndsAt, status: slot.windowStatus })).sort((left, right) => left.key.localeCompare(right.key)),
  }));
}

describe('Soccer tournaments\' group matchday Season slots (#2241)', () => {
  it.each(TOURNAMENTS)('gives %s a real Season slot for each group matchday in its current and every later Season, and none in a past one', async (urlSegment) => {
    const seasons = await matchdaySlotsBySeason(urlSegment);

    expect(seasons.some((season) => season.currentOrLater)).toBe(true);
    for (const season of seasons) {
      expect([season.year, season.keys]).toEqual([season.year, season.currentOrLater ? ['WEEK_1', 'WEEK_2', 'WEEK_3'] : []]);
    }
  });

  it.each(TOURNAMENTS)('makes %s\'s matchdays its group stage: the REGULAR competition, named so, one event a matchday, its phase synced, every Season slot of a matchday in its own Season\'s group stage, and no matchday left with the knockout', async (urlSegment) => {
    const competitions = await getPrisma().sportLeagueCompetition.findMany({
      where: { sportLeague: { urlSegment } },
      orderBy: { code: 'asc' },
      select: { code: true, name: true, eventGrouping: true, phase: { select: { phase: true, isSynced: true } }, slots: { select: { slotKind: true } } },
    });
    const groupStage = competitions.find((competition) => competition.code === 'REGULAR');
    const knockout = competitions.find((competition) => competition.code === 'POSTSEASON');

    expect([groupStage?.name, groupStage?.eventGrouping, groupStage?.phase, groupStage?.slots.map((slot) => slot.slotKind)])
      .toEqual(['Group stage', EventGrouping.EVENT_PER_SLOT, { phase: LeaguePhase.REGULAR, isSynced: true }, [SlotKind.WEEK, SlotKind.WEEK, SlotKind.WEEK]]);
    expect([knockout?.eventGrouping, knockout?.slots.some((slot) => slot.slotKind === SlotKind.WEEK)]).toEqual([EventGrouping.ONE_EVENT, false]);
    const misplaced = await getPrisma().sportLeagueSeasonCompetitionSlot.count({
      where: { season: { sportLeague: { urlSegment } }, definition: { slotKind: SlotKind.WEEK }, seasonCompetition: { competition: { code: { not: 'REGULAR' } } } },
    });
    expect(misplaced).toBe(0);
  });

  it('places the World Cup\'s matchdays by date window under its BALLDONTLIE mapping, and places no feedless tournament\'s matchday at all', async () => {
    const mappings = await getPrisma().sportLeagueCompetitionSlotProviderMapping.findMany({
      where: { slot: { slotKind: SlotKind.WEEK, sportLeague: { urlSegment: { in: [...TOURNAMENTS] } } } },
      select: { matchType: true, slot: { select: { key: true, sportLeague: { select: { urlSegment: true } } } }, sportLeagueProviderMapping: { select: { providerLeague: { select: { code: true, provider: { select: { code: true } } } } } } },
    });

    expect(mappings.map((mapping) => [mapping.slot.sportLeague.urlSegment, mapping.slot.key, mapping.matchType, mapping.sportLeagueProviderMapping.providerLeague.provider.code, mapping.sportLeagueProviderMapping.providerLeague.code]).sort((left, right) => left.join().localeCompare(right.join())))
      .toEqual(['WEEK_1', 'WEEK_2', 'WEEK_3'].map((key) => ['world-cup', key, 'DATE_WINDOW', 'BALLDONTLIE', 'worldcup']));
  });

  it('sets the 2026 World Cup\'s three matchday windows, confirmed, back to back with no overlap, together holding every kickoff from 11 to 27 June in any US time zone, and no window on another Season or a feedless tournament', async () => {
    const worldCup = await matchdaySlotsBySeason('world-cup');
    const windows = worldCup.find((season) => season.year === 2026)?.windows ?? [];

    expect(windows.map((window) => window.status)).toEqual(['CONFIRMED', 'CONFIRMED', 'CONFIRMED']);
    for (const [index, window] of windows.entries()) {
      expect(window.startsAt?.getTime()).toBeLessThan(window.endsAt?.getTime() ?? 0);
      // Back to back: each matchday's window opens as the last one closes, so no kickoff falls in two or none.
      if (index > 0) expect(window.startsAt).toEqual(windows[index - 1].endsAt);
    }
    // The first kickoff (11 June, midday in Mexico City) and the last group kickoff (27 June, 9 pm Pacific) both fall inside.
    expect(windows[0].startsAt?.getTime()).toBeLessThanOrEqual(Date.parse('2026-06-11T16:00:00Z'));
    expect(windows[2].endsAt?.getTime()).toBeGreaterThan(Date.parse('2026-06-28T04:00:00Z'));
    // ...and the Round of 32's first kickoff (28 June) falls after them.
    expect(windows[2].endsAt?.getTime()).toBeLessThanOrEqual(Date.parse('2026-06-28T16:00:00Z'));

    const others = (await Promise.all(TOURNAMENTS.map(async (urlSegment) => (await matchdaySlotsBySeason(urlSegment))
      .filter((season) => !(urlSegment === 'world-cup' && season.year === 2026))
      .flatMap((season) => season.windows.filter((window) => window.startsAt !== null))))).flat();
    expect(others).toEqual([]);
  });

  it.each(TOURNAMENTS)('gives %s two random draws over the whole Season, every group matchday and knockout round, Escalating the default, two over every knockout round and no group matchday, each matchday pick\'em one matchday, a whole-Season pick\'em every slot, and a whole-Season survivor every slot but the third-place play-off', async (urlSegment) => {
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeague: { urlSegment }, contestType: { in: [ContestType.RANDOM_DRAW, ContestType.PICK_EM, ContestType.SURVIVOR] } },
      orderBy: { sortOrder: 'asc' },
      select: { templateKey: true, contestType: true, coverageMode: true, isDefault: true, slots: { select: { sportLeagueCompetitionSlotId: true, definition: { select: { slotKind: true } } } } },
    });
    const knockout = await getPrisma().sportLeagueCompetitionSlot.findMany({
      where: { sportLeague: { urlSegment }, competition: { code: 'POSTSEASON' } },
      select: { id: true, slotKind: true },
    });

    const matchdays = await getPrisma().sportLeagueCompetitionSlot.findMany({
      where: { sportLeague: { urlSegment }, competition: { code: 'REGULAR' } },
      select: { id: true },
    });
    const everySlot = [...matchdays, ...knockout].map((slot) => slot.id).sort();

    // The full-tournament sweepstake is dealt from the Season's teams before the first group match
    // and lists every slot of both competitions; the knockout sweepstake is drawn from the teams
    // seated in the knockout, so it lists exactly the POSTSEASON competition's rounds (#2971).
    const draws = templates.filter((template) => template.contestType === ContestType.RANDOM_DRAW);
    expect(draws.map((draw) => [draw.templateKey, draw.coverageMode, draw.isDefault, draw.slots.map((slot) => slot.sportLeagueCompetitionSlotId).sort()])).toEqual([
      [`${urlSegment}-full-tournament-random-draw-straight-up`, TemplateCoverageMode.SEASON, false, everySlot],
      [`${urlSegment}-full-tournament-random-draw-doubling`, TemplateCoverageMode.SEASON, true, everySlot],
      [`${urlSegment}-random-draw-straight-up`, TemplateCoverageMode.ALL_LISTED, false, knockout.map((slot) => slot.id).sort()],
      [`${urlSegment}-random-draw-doubling`, TemplateCoverageMode.ALL_LISTED, false, knockout.map((slot) => slot.id).sort()],
    ]);
    expect(knockout.length).toBeGreaterThan(0);
    expect(matchdays.length).toBeGreaterThan(0);
    const slotsOf = (template: (typeof templates)[number]) => template.slots.map((slot) => slot.sportLeagueCompetitionSlotId).sort();
    const pickEms = templates.filter((template) => template.contestType === ContestType.PICK_EM && template.coverageMode !== TemplateCoverageMode.SEASON);
    expect(pickEms.length).toBeGreaterThan(0);
    expect(pickEms.map((template) => [template.templateKey, template.coverageMode, template.slots.every((slot) => slot.definition.slotKind === SlotKind.WEEK)]))
      .toEqual(pickEms.map((template) => [template.templateKey, TemplateCoverageMode.ONE_SLOT, true]));
    // The whole-Season pick'em picks every match, the third-place play-off's too; the whole-Season
    // survivor leaves that out, as only the two beaten semifinalists play it (#2971 slice E).
    const wholeSeason = templates.filter((template) => template.coverageMode === TemplateCoverageMode.SEASON && template.contestType !== ContestType.RANDOM_DRAW);
    expect(wholeSeason.map((template) => [template.templateKey, template.isDefault, slotsOf(template)])).toEqual([
      [`${urlSegment}-full-tournament-survivor`, false, [...matchdays, ...knockout.filter((slot) => slot.slotKind !== SlotKind.THIRD_PLACE)].map((slot) => slot.id).sort()],
      [`${urlSegment}-full-tournament-pick-em-straight-up`, false, everySlot],
    ]);
  });

  it.each(TOURNAMENTS)('gives %s a full-tournament tiered and budget pair over every group matchday and knockout round, the default ahead of the knockout pair, which stays offered, exactly where its knockout takes a tiered and budget pair (#3075)', async (urlSegment) => {
    const rosters = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeague: { urlSegment }, contestType: { in: [ContestType.TIERED, ContestType.BUDGET_PICK] } },
      orderBy: { sortOrder: 'asc' },
      select: { templateKey: true, name: true, coverageMode: true, isDefault: true, slots: { select: { sportLeagueCompetitionSlotId: true } } },
    });
    const everySlot = (await getPrisma().sportLeagueCompetitionSlot.findMany({
      where: { sportLeague: { urlSegment }, competition: { code: { in: ['REGULAR', 'POSTSEASON'] } } },
      select: { id: true },
    })).map((slot) => slot.id).sort();

    const knockoutPair = rosters.filter((template) => template.coverageMode !== TemplateCoverageMode.SEASON);
    const fullTournament = rosters.filter((template) => template.coverageMode === TemplateCoverageMode.SEASON);
    expect(fullTournament.map((template) => [template.templateKey, template.isDefault, template.slots.map((slot) => slot.sportLeagueCompetitionSlotId).sort()])).toEqual(knockoutPair.length === 0 ? [] : [
      [`${urlSegment}-full-tournament-tiered-pick-4`, true, everySlot],
      [`${urlSegment}-full-tournament-budget-pick-4`, true, everySlot],
    ]);
    // The knockout pair stays offered, after the full-tournament pair, and says its scope in its name.
    expect(knockoutPair.map((template) => [template.templateKey, template.isDefault, template.name])).toEqual(knockoutPair.length === 0 ? [] : [
      [`${urlSegment}-tiered-pick-4`, false, 'Tiered: knockout, 1 team per tier, doubling points'],
      [`${urlSegment}-budget-pick-4`, false, 'Budget: knockout, 4 under the cap, doubling points'],
    ]);
    expect(rosters.map((template) => template.coverageMode)).toEqual(knockoutPair.length === 0 ? rosters.map(() => TemplateCoverageMode.ALL_LISTED) : [
      TemplateCoverageMode.SEASON, TemplateCoverageMode.SEASON, TemplateCoverageMode.ALL_LISTED, TemplateCoverageMode.ALL_LISTED,
    ]);
  });
});
