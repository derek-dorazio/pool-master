import { randomUUID } from 'node:crypto';
import { autoAssignEventSlotPrices, autoAssignEventSlotTiers, createContest, deleteContest, getContest, getEventSchedule, listContestConfigTemplates, listEventParticipants, openContest, releaseEvent, removeEventParticipant, updateContestConfigTemplate, updateEvent, type Client, type CreateContestData } from '@poolmaster/contract/sdk';
import { ContestFormat, ContestStatus, ContestType, PeriodUnit, SlotKind, Sport, TemplateCoverageMode } from '@poolmaster/shared/domain';
import type { HeadToHeadEvent } from '@poolmaster/test-data-documents';
import { buildLeagueWithCommissioner, buildRegisteredUser, contestTemplateFor, inCurrentSeason, promoteToRootAdmin } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { loadedRaces, RACE_DRIVERS, raceDrivers, releaseRace } from './loaded-race';
import { squaresGameIdOf } from './squares-games';
import { tierSetSlotPath } from './tier-set-slot';
import { raceSeason } from '../support/test-data-races';
import { AWAY_SIDE, HOME_SIDE } from '../support/match-sides';
import { unmappedRoundSlotsFor, unmappedSlotFor, type TestRoundDefinition } from '../support/sync-slots';
import { deleteTestDataLeagues, headToHeadSeason, loadedEventId, testDataCalendar, testDataLeague, weekGameKey, weekOfGames } from '../support/test-data-league';

// A commissioner's Create contest is refused, each rule with its own code, before anything is
// written (#2684): the events must be released with a field, of one sport league and one Season,
// as many as the contest type covers, holding a slot the contest type lists; the rules must fit
// the event's tiers, prices and field; and only a contest still in Set up can be deleted. A root
// admin's change to a contest type is refused when its slots, rules or scoring do not fit it.
// Every refusal row names the rule it proves.

const RUN = `setup-refusals-${Date.now()}`;

afterAll(async () => {
  await cleanupFunctionalData();
  await deleteTestDataLeagues(getFunctionalPrisma());
  await disconnectFunctionalPrisma();
});

/** Releases a loaded event of games as a root admin sets one up: its automatic lifecycle held, tiered by the league's split, and priced by the Standard profile. */
async function releaseGames(client: Client, eventId: string): Promise<void> {
  expect((await updateEvent({ throwOnError: false, client, path: { eventId }, body: { autoLifecycleEnabled: false } })).response?.status).toBe(200);
  const slotPath = await tierSetSlotPath(client, eventId);
  expect((await autoAssignEventSlotTiers({ throwOnError: false, client, path: slotPath, body: {} })).response?.status).toBe(200);
  expect((await autoAssignEventSlotPrices({ throwOnError: false, client, path: slotPath })).response?.status).toBe(200);
  const released = await releaseEvent({ throwOnError: false, client, path: { eventId } });
  expect([released.error, released.response?.status]).toEqual([undefined, 200]);
}

type CreateBody = CreateContestData['body'];

describe('SDK Functional: Create contest refuses a contest its events or rules cannot make', () => {
  let commissioner: Client;
  let leagueId: string;
  let seriesTemplates: { tiered: string; budget: string; draw: string };
  let races: {
    first: string; second: string; lastSeason: string; unloaded: string; playoff: string;
    otherLeague: string; otherLeagueCapped: string;
  };
  let runTemplates: { pickEm: string; budgetAcrossRaces: string };

  beforeAll(async () => {
    const admin = await buildRegisteredUser({ displayName: 'Setup Steward' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    const db = getFunctionalPrisma();
    // The run's own series, its races loaded as test data a few days ahead and released by hand:
    // two run in slots of their own, one whose drivers the root admin then takes off its field, and
    // one on a final, a slot of its own kind listed by a contest type of its own.
    const league = await testDataLeague(db, { sport: Sport.AUTO_RACING, name: `Refusal Cup ${RUN}` });
    const seriesId = league.sportLeagueId;
    const { key: finalKey } = await unmappedSlotFor(db, { sportLeagueId: seriesId, seasonIds: [league.seasonId], slotKind: 'FINAL', coveringTemplateKey: 'refusal-playoff-cover' });
    const field = raceDrivers(RUN);
    const series = await raceSeason(db, league, [
      { externalId: 'harbour', name: `Harbour 400 ${RUN}`, day: 0, field },
      { externalId: 'valley', name: `Valley 500 ${RUN}`, day: 7, field },
      { externalId: 'empty-grid', name: `Empty Grid 200 ${RUN}`, day: 14, field },
      { externalId: 'playoff', name: `Playoff 350 ${RUN}`, day: 21, field, slotKey: finalKey },
    ]);
    await series.load(a);
    const [first, second, unloaded, playoff] = await Promise.all(['harbour', 'valley', 'empty-grid', 'playoff'].map((externalId) => series.eventIdOf(a, externalId)));
    const { championshipYear } = await db.sportLeagueSeason.findUniqueOrThrow({ where: { id: league.seasonId }, select: { championshipYear: true } });
    // The same series' race of the Season before, loaded into that Season while it is the current one.
    await inCurrentSeason(seriesId, championshipYear - 1);
    const lastSeasonId = expectDefined((await db.sportLeague.findUniqueOrThrow({ where: { id: seriesId }, select: { currentSeasonId: true } })).currentSeasonId ?? undefined);
    const before = await raceSeason(db, { ...league, seasonId: lastSeasonId, providerSeasonId: `${league.providerSeasonId}-before` }, [
      { externalId: 'old-mill', name: `Old Mill 300 ${RUN}`, day: 14, field },
    ]);
    await before.load(a);
    const lastSeason = await before.eventIdOf(a, 'old-mill');
    await inCurrentSeason(seriesId, championshipYear);
    const other = await loadedRaces(a, db, { leagueName: `Refusal Series ${RUN}`, suffix: `other ${RUN}`, races: [{ externalId: 'elsewhere-250', name: `Elsewhere 250 ${RUN}`, day: 0 }, { externalId: 'elsewhere-260', name: `Elsewhere 260 ${RUN}`, day: 7 }] });
    const [otherLeague, otherLeagueCapped] = other.eventIds.map((id) => expectDefined(id));
    for (const eventId of [first, second, unloaded, playoff, lastSeason, otherLeague]) await releaseRace(a, eventId);
    await releaseRace(a, otherLeagueCapped, 60_000);
    // A released race whose every driver the root admin has taken off its field.
    for (const row of expectDefined((await listEventParticipants({ client: a, path: { eventId: unloaded } })).data).participants) {
      const removed = await removeEventParticipant({ throwOnError: false, client: a, path: { eventId: unloaded, sportEventParticipantId: row.id } });
      expect([removed.error, removed.response?.status]).toEqual([undefined, 204]);
    }

    races = {
      first,
      second,
      lastSeason,
      unloaded,
      playoff,
      otherLeague,
      otherLeagueCapped,
    };
    // The run's series gets its contest types as a migration would give a new league (copies of a
    // seeded league's): a pick'em, which a race cannot play, and a budget covering both its races.
    runTemplates = {
      pickEm: await contestTemplateFor([races.otherLeague], ContestType.PICK_EM),
      budgetAcrossRaces: await contestTemplateFor([races.otherLeague, races.otherLeagueCapped], ContestType.BUDGET_PICK),
    };

    const built = await buildLeagueWithCommissioner({ displayName: 'Setup Chief', leagueName: `Setup Row ${RUN}` });
    commissioner = built.commissioner.client;
    leagueId = built.league.id;
    // The run's own series' contest types, as a migration gives a new league (copies of a seeded league's).
    seriesTemplates = {
      tiered: await contestTemplateFor([races.first], ContestType.TIERED),
      budget: await contestTemplateFor([races.first], ContestType.BUDGET_PICK),
      draw: await contestTemplateFor([races.first], ContestType.RANDOM_DRAW),
    };
  });

  const tiered = (sportEventIds: string[], extra: Partial<CreateBody> = {}): CreateBody => ({
    name: `Tiered ${RUN}`, sportEventIds, contestType: ContestType.TIERED, templateId: seriesTemplates.tiered, ...extra,
  });

  // Each row: the rule, the request, and the refusal it answers.
  const rows: [string, () => CreateBody, { status: number; code: string }][] = [
    ['an event released whose field is now empty', () => tiered([races.unloaded]), { status: 409, code: 'SPORT_EVENT_FIELD_NOT_LOADED' }],
    ['a template that does not exist', () => tiered([races.first], { templateId: randomUUID() }), { status: 422, code: 'CONTEST_CONFIGURATION_INVALID' }],
    ['an event that does not exist', () => tiered([randomUUID()]), { status: 404, code: 'SPORT_EVENT_NOT_FOUND' }],
    ['events of two sport leagues', () => tiered([races.first, races.otherLeague]), { status: 422, code: 'CONTEST_EVENTS_LEAGUE_MISMATCH' }],
    ['events of two Seasons of one league', () => tiered([races.first, races.lastSeason]), { status: 422, code: 'CONTEST_EVENTS_SEASON_MISMATCH' }],
    ['a random draw over two races, though it deals one race\'s field', () => ({
      name: `Draw ${RUN}`, sportEventIds: [races.first, races.second], contestType: ContestType.RANDOM_DRAW, templateId: seriesTemplates.draw,
    }), { status: 422, code: 'CONTEST_DRAW_SINGLE_EVENT' }],
    ['an event on none of the slots the contest type lists', () => tiered([races.playoff]), { status: 422, code: 'CONTEST_COVERAGE_NO_LISTED_SLOT' }],
    ['a one-slot contest type over two races with no starting slot chosen', () => tiered([races.first, races.second]), { status: 422, code: 'CONTEST_COVERAGE_SLOT_NOT_CHOSEN' }],
    ['a starting slot that is not one of the events\' listed slots', () => tiered([races.first, races.second], { startingSlotId: randomUUID() }), { status: 422, code: 'CONTEST_COVERAGE_SLOT_NOT_COVERABLE' }],
    ['a pick\'em on a race, which plays no games', () => ({
      name: `Pick'em ${RUN}`, sportEventIds: [races.otherLeague], contestType: ContestType.PICK_EM, templateId: runTemplates.pickEm,
    }), { status: 422, code: 'CONTEST_FORMAT_NOT_ALLOWED' }],
    ['tiered picks per tier above the smallest tier\'s size', () => tiered([races.first], {
      configuration: { contestType: ContestType.TIERED, picksPerTier: 2, countedScores: 1, maxEntriesPerSquad: 1 },
    }), { status: 422, code: 'CONTEST_TIER_FIELD_OUT_OF_RANGE' }],
    ['budget counted scores above its roster', () => ({
      name: `Budget ${RUN}`, sportEventIds: [races.first], contestType: ContestType.BUDGET_PICK, templateId: seriesTemplates.budget,
      configuration: { contestType: ContestType.BUDGET_PICK, rosterSize: 3, countedScores: 4, maxEntriesPerSquad: 1 },
    }), { status: 422, code: 'CONTEST_BUDGET_FIELD_OUT_OF_RANGE' }],
    ['a budget roster of two, below the three picks the prices need', () => ({
      name: `Budget ${RUN}`, sportEventIds: [races.first], contestType: ContestType.BUDGET_PICK, templateId: seriesTemplates.budget,
      configuration: { contestType: ContestType.BUDGET_PICK, rosterSize: 2, countedScores: 1, maxEntriesPerSquad: 1 },
    }), { status: 400, code: 'FST_ERR_VALIDATION' }],
    ['a budget roster larger than the race\'s field, which no entry could fill', () => ({
      name: `Budget ${RUN}`, sportEventIds: [races.first], contestType: ContestType.BUDGET_PICK, templateId: seriesTemplates.budget,
      configuration: { contestType: ContestType.BUDGET_PICK, rosterSize: RACE_DRIVERS.length + 1, countedScores: 1, maxEntriesPerSquad: 1 },
    }), { status: 409, code: 'CONTEST_BUDGET_UNFILLABLE' }],
    ['a budget over two races priced against different caps', () => ({
      name: `Budget ${RUN}`, sportEventIds: [races.otherLeague, races.otherLeagueCapped], contestType: ContestType.BUDGET_PICK, templateId: runTemplates.budgetAcrossRaces,
    }), { status: 409, code: 'CONTEST_BUDGET_SALARY_CAP_MISMATCH' }],
    ['a random draw counting more scores than it deals', () => ({
      name: `Draw ${RUN}`, sportEventIds: [races.first], contestType: ContestType.RANDOM_DRAW, templateId: seriesTemplates.draw,
      configuration: { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 2, countedScores: 3, maxEntriesPerSquad: 1 },
    }), { status: 422, code: 'CONTEST_DRAW_FIELD_OUT_OF_RANGE' }],
  ];

  it.each(rows)('refuses %s, and writes no contest', async (_rule, body, refusal) => {
    const before = await getFunctionalPrisma().contest.count({ where: { leagueId } });
    expectFunctionalError(await createContest({ throwOnError: false, client: commissioner, path: { id: leagueId }, body: body() }), refusal);
    expect(await getFunctionalPrisma().contest.count({ where: { leagueId } })).toBe(before);
  });

  it('refuses to delete a contest once it is open, which keeps it open', async () => {
    const made = await createContest({ client: commissioner, path: { id: leagueId }, body: tiered([races.first], { name: `Open ${RUN}` }) });
    const contestId = expectDefined(made.data, 'the tiered contest').contest.id;
    expect((await openContest({ client: commissioner, path: { id: leagueId, contestId } })).data.contest.status).toBe(ContestStatus.OPEN);

    expectFunctionalError(await deleteContest({ throwOnError: false, client: commissioner, path: { contestId } }), { status: 409, code: 'CONTEST_DELETE_STATUS_INVALID' });
    expect(expectDefined((await getContest({ client: commissioner, path: { contestId } })).data).contest.status).toBe(ContestStatus.OPEN);
  });
});

describe('SDK Functional: Create contest refuses a game contest its event or game cannot make', () => {
  let commissioner: Client;
  let leagueId: string;
  let events: { title: string; emptyWeek: string; knockout: string };
  let titleGameId: string;
  let templates: { squares: string; bracket: string; pickEm: string; tiered: string };

  beforeAll(async () => {
    const admin = await buildRegisteredUser({ displayName: 'Game Steward' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    const db = getFunctionalPrisma();
    // The run's own football league, its games loaded as test data documents a few days ahead: a
    // title slot of games in four quarters that takes squares, none kicked off; a week whose every
    // game is called off; and a knockout whose later rounds' teams are still to be decided.
    const league = await testDataLeague(db, { sport: Sport.FOOTBALL, name: `Refusal Football ${RUN}` });
    const slotOf = async (round: Partial<Pick<TestRoundDefinition, 'squaresEligible' | 'periods'>> = {}) =>
      (await unmappedSlotFor(db, { sportLeagueId: league.sportLeagueId, seasonIds: [league.seasonId], ...round })).key;
    const titleSlot = await slotOf({ squaresEligible: true, periods: { unit: PeriodUnit.QUARTER, count: 4 } });
    const emptySlot = await slotOf();
    const calendar = testDataCalendar();
    // Eight teams to each event's field, so that it fills the league's tiers.
    const teams = ['owls', 'hawks', 'wolves', 'bears', 'foxes', 'stags', 'otters', 'herons'];
    const field = teams.map((team, index) => ({ externalId: team, ranking: index + 1 }));
    const title = weekOfGames({ externalId: 'title', name: `Title Game ${RUN}`, slotKey: titleSlot, teams, kickoffs: [20, 21, 22, 23].map((hour) => calendar.at(0, hour)) });
    const emptyWeek = weekOfGames({ externalId: 'empty-week', name: `Week With No Games ${RUN}`, slotKey: emptySlot, teams, kickoffs: [17, 18, 19, 20].map((hour) => calendar.at(1, hour)) });
    // A seated knockout whose quarter-finals are stated: its semi-finals and final wait on their results.
    const knockoutKeys = await unmappedRoundSlotsFor(db, {
      sportLeagueId: league.sportLeagueId, seasonIds: [league.seasonId], competitionCode: 'KNOCKOUT',
      rounds: [{ slotKind: 'QUARTERFINAL', seats: [1, 8, 4, 5, 2, 7, 3, 6].map((seed, index) => [seed, Math.floor(index / 2) + 1, index % 2 === 0 ? HOME_SIDE : AWAY_SIDE] as const) }, { slotKind: 'SEMIFINAL' }, { slotKind: 'FINAL' }],
    });
    const seedOf = (team: string) => teams.indexOf(team) + 1;
    const knockout: HeadToHeadEvent = {
      externalId: 'knockout', name: `Knockout Still Waiting ${RUN}`, slotKeys: knockoutKeys, startDay: calendar.day(1), endDay: calendar.day(3), field,
      matches: [['owls', 'herons'], ['bears', 'foxes'], ['hawks', 'otters'], ['wolves', 'stags']].map(([home, away], index) => ({
        slotKey: expectDefined(knockoutKeys[0]),
        games: [{ externalId: `quarter-final ${String(index + 1)}`, gameNumber: 1, start: { at: calendar.at(1, 21) }, homeTeam: expectDefined(home), awayTeam: expectDefined(away) }],
      })),
    };
    const season = headToHeadSeason(league, calendar, { teams: teams.map((team) => ({ externalId: team, name: `${team} ${RUN}` })), events: [title, emptyWeek, knockout],
      seats: [{
        eventExternalId: knockout.externalId,
        seats: teams.map((team) => ({ teamExternalId: team, seedGroupCode: 'LEAGUE', conferenceCode: null, seed: seedOf(team), playIn: null, unseeded: null, groupSetSeat: null })),
        seedGroupNames: [],
        playInLinks: [],
      }],
    });
    await season.load(a);
    const [titleId, emptyWeekId, knockoutId] = await Promise.all([title, emptyWeek, knockout].map((event) => loadedEventId(a, league, event.externalId)));
    for (const eventId of [titleId, emptyWeekId, knockoutId]) await releaseGames(a, eventId);
    // Every game of the empty week is called off once it is released, as the feed states a postponement.
    await season.play(a, [1, 2, 3, 4].map((matchNumber) => ({ eventExternalId: emptyWeek.externalId, gameExternalId: weekGameKey(emptyWeek.externalId, matchNumber), cancelled: true as const })));
    expect(expectDefined((await getEventSchedule({ client: a, path: { eventId: emptyWeekId } })).data).matches.map((game) => game.status)).toEqual(['CANCELLED', 'CANCELLED', 'CANCELLED', 'CANCELLED']);
    events = { title: titleId, emptyWeek: emptyWeekId, knockout: knockoutId };
    const [titleGame] = expectDefined((await getEventSchedule({ client: a, path: { eventId: titleId } })).data).matches;
    // The league's contest types, as a migration gives a new league (copies of a seeded league's).
    templates = {
      squares: await contestTemplateFor([events.title], ContestType.SQUARES),
      bracket: await contestTemplateFor([events.title], ContestType.BRACKET),
      tiered: await contestTemplateFor([events.title], ContestType.TIERED),
      pickEm: await contestTemplateFor([events.emptyWeek, events.knockout], ContestType.PICK_EM),
    };

    const built = await buildLeagueWithCommissioner({ displayName: 'Game Chief', leagueName: `Game Row ${RUN}` });
    commissioner = built.commissioner.client;
    leagueId = built.league.id;
    titleGameId = await squaresGameIdOf(commissioner, { leagueId, sportEventId: titleId, templateId: templates.squares }, expectDefined(titleGame));
  });

  const squares = (extra: Partial<CreateBody> = {}): CreateBody => ({
    name: `Squares ${RUN}`, sportEventIds: [events.title], contestType: ContestType.SQUARES, templateId: templates.squares, sportEventRoundMatchGameId: titleGameId, ...extra,
  });
  const pickEm = (sportEventId: string): CreateBody => ({ name: `Pick'em ${RUN}`, sportEventIds: [sportEventId], contestType: ContestType.PICK_EM, templateId: templates.pickEm });

  const rows: [string, () => CreateBody, { status: number; code: string }][] = [
    ['a squares contest naming no game', () => squares({ sportEventRoundMatchGameId: undefined }), { status: 422, code: 'CONTEST_SQUARES_GAME_REQUIRED' }],
    ['a squares contest on a game that is not one of the event\'s', () => squares({ sportEventRoundMatchGameId: randomUUID() }), { status: 422, code: 'CONTEST_SQUARES_GAME_INVALID' }],
    ['a game named for a contest that is not squares', () => ({
      name: `Tiered ${RUN}`, sportEventIds: [events.title], contestType: ContestType.TIERED, templateId: templates.tiered, sportEventRoundMatchGameId: titleGameId,
    }), { status: 422, code: 'CONTEST_SQUARES_GAME_INVALID' }],
    ['a squares contest taking more than one entry per team', () => squares({
      configuration: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 5, maxEntriesPerSquad: 2 },
    }), { status: 422, code: 'CONTEST_ENTRY_LIMIT_FIXED' }],
    ['a squares contest over two events, though it is played on one game', () => squares({ sportEventIds: [events.title, events.emptyWeek] }), { status: 422, code: 'CONTEST_SQUARES_SINGLE_EVENT' }],
    ['a bracket over two events, though it picks one knockout', () => ({
      name: `Bracket ${RUN}`, sportEventIds: [events.title, events.emptyWeek], contestType: ContestType.BRACKET, templateId: templates.bracket,
    }), { status: 422, code: 'CONTEST_BRACKET_SINGLE_EVENT' }],
    ['a pick\'em on a week with no games to pick', () => pickEm(events.emptyWeek), { status: 409, code: 'CONTEST_EVENT_HAS_NO_GAMES' }],
  ];

  it.each(rows)('refuses %s, and writes no contest', async (_rule, body, refusal) => {
    expectFunctionalError(await createContest({ throwOnError: false, client: commissioner, path: { id: leagueId }, body: body() }), refusal);
    expect(await getFunctionalPrisma().contest.count({ where: { leagueId } })).toBe(0);
  });

  it('takes a pick\'em on a knockout whose quarter-finals are stated while its semi-finals and final wait on their results, as their teams come from the results (#2971)', async () => {
    const created = await createContest({ throwOnError: false, client: commissioner, path: { id: leagueId }, body: pickEm(events.knockout) });

    expect(created.response?.status).toBe(201);
    expect(await getFunctionalPrisma().contest.count({ where: { leagueId } })).toBe(1);
  });
});

describe('SDK Functional: a root admin\'s change to a contest type is refused when it does not fit', () => {
  it('refuses another league\'s slot, two tournaments on one all-listed contest type, rules of another contest type and another scoring definition, answers 404 for a contest type that does not exist, and leaves the contest type as it was', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Template Steward' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    const db = getFunctionalPrisma();
    const [nascar, pga] = await Promise.all(['NASCAR Cup Series', 'PGA TOUR'].map((name) => db.sportLeague.findFirstOrThrow({ where: { name, displayOrder: { not: null } }, select: { id: true } })));
    const templatesOf = async (sportLeagueId: string) => expectDefined((await listContestConfigTemplates({ client: a, query: { sportLeagueId } })).data).templates;
    const nascarTiered = expectDefined((await templatesOf(nascar.id)).find((template) => template.isDefault && template.contestFormat === ContestFormat.ROSTER && template.contestType === ContestType.TIERED));
    const pgaTiered = expectDefined((await templatesOf(pga.id)).find((template) => template.isDefault && template.contestType === ContestType.TIERED));
    // Two of the PGA TOUR's tournaments, each an event of its own, in one competition.
    const [firstTournament, secondTournament] = await db.sportLeagueCompetitionSlot.findMany({
      where: { sportLeagueId: pga.id, slotKind: SlotKind.TOURNAMENT, sportLeagueCompetitionId: (await db.sportLeagueCompetitionSlot.findFirstOrThrow({ where: { sportLeagueId: pga.id, slotKind: SlotKind.TOURNAMENT }, select: { sportLeagueCompetitionId: true } })).sportLeagueCompetitionId },
      orderBy: { key: 'asc' },
      take: 2,
      select: { id: true },
    });
    const unchanged = { nascar: await db.contestConfigTemplate.findUniqueOrThrow({ where: { id: nascarTiered.id }, include: { slots: true } }), pga: await db.contestConfigTemplate.findUniqueOrThrow({ where: { id: pgaTiered.id }, include: { slots: true } }) };

    expectFunctionalError(
      await updateContestConfigTemplate({ throwOnError: false, client: a, path: { templateId: nascarTiered.id }, body: { slotDefinitionIds: [expectDefined(firstTournament).id] } }),
      { status: 422, code: 'CONTEST_CONFIG_TEMPLATE_UNKNOWN_SLOT' },
    );
    expectFunctionalError(
      await updateContestConfigTemplate({ throwOnError: false, client: a, path: { templateId: pgaTiered.id }, body: { coverageMode: TemplateCoverageMode.ALL_LISTED, slotDefinitionIds: [expectDefined(firstTournament).id, expectDefined(secondTournament).id] } }),
      { status: 422, code: 'CONTEST_CONFIG_TEMPLATE_ALL_LISTED_SPANS_EVENTS' },
    );
    expectFunctionalError(
      await updateContestConfigTemplate({ throwOnError: false, client: a, path: { templateId: nascarTiered.id }, body: { configuration: { contestType: ContestType.BUDGET_PICK, rosterSize: 3, countedScores: 2, maxEntriesPerSquad: 1 } } }),
      { status: 422, code: 'CONTEST_CONFIG_TEMPLATE_RULES_MISMATCH' },
    );
    expectFunctionalError(
      // The SDK's types refuse a scoring the template's sport has no use for, so the request goes through the client it wraps.
      await a.put({
        throwOnError: false,
        security: [{ scheme: 'bearer', type: 'http' }],
        url: '/api/v1/contest-config-templates/{templateId}',
        path: { templateId: nascarTiered.id },
        headers: { 'Content-Type': 'application/json' },
        body: { configuration: { ...nascarTiered.configuration, scoring: pgaTiered.configuration.scoring } },
      }),
      { status: 422, code: 'CONTEST_CONFIG_TEMPLATE_SCORING_MISMATCH' },
    );
    expectFunctionalError(
      await updateContestConfigTemplate({ throwOnError: false, client: a, path: { templateId: randomUUID() }, body: { name: 'No such contest type' } }),
      { status: 404, code: 'CONTEST_CONFIG_TEMPLATE_NOT_FOUND' },
    );

    expect(await db.contestConfigTemplate.findUniqueOrThrow({ where: { id: nascarTiered.id }, include: { slots: true } })).toEqual(unchanged.nascar);
    expect(await db.contestConfigTemplate.findUniqueOrThrow({ where: { id: pgaTiered.id }, include: { slots: true } })).toEqual(unchanged.pga);
  });
});
