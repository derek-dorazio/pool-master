import { randomUUID } from 'node:crypto';
import { addEventParticipants, createContest, createParticipant, deleteContest, getContest, listContestConfigTemplates, listEventParticipants, openContest, updateContestConfigTemplate, type Client, type CreateContestData } from '@poolmaster/contract/sdk';
import { ContestFormat, ContestStatus, ContestType, PeriodUnit, SlotKind, Sport, SportEventStatus, TemplateCoverageMode } from '@poolmaster/shared/domain';
import { buildLeagueWithCommissioner, buildRegisteredUser, contestTemplateFor, createTestEvent, inCurrentSeason, promoteToRootAdmin } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { unlinkContestsFromSportEvents } from '../support/contest-event-links';
import { createMatchRow } from '../support/match-rows';
import { deleteTestSportLeagues } from '../support/test-slots';
import { insertTestSportLeague } from '../support/test-sport-league';
import { deleteRunParticipants } from './season-seats';
import { loadedRaces, RACE_DRIVERS, raceDrivers, releaseRace } from './loaded-race';
import { raceSeason } from '../support/test-data-races';
import { deleteTestDataLeagues } from '../support/test-data-league';
import type { TestRoundSlot } from '../support/event-edition';

// A commissioner's Create contest is refused, each rule with its own code, before anything is
// written (#2684): the events must be released with a field, of one sport league and one Season,
// as many as the contest type covers, holding a slot the contest type lists; the rules must fit
// the event's tiers, prices and field; and only a contest still in Set up can be deleted. A root
// admin's change to a contest type is refused when its slots, rules or scoring do not fit it.
// Every refusal row names the rule it proves.

const RUN = `setup-refusals-${Date.now()}`;
const YEAR = 2099;

const created = {
  sportEventIds: new Set<string>(),
  participantIds: new Set<string>(),
  sportLeagueIds: new Set<string>(),
};

async function cleanup(): Promise<void> {
  const db = getFunctionalPrisma();
  const eventIds = [...created.sportEventIds];
  if (eventIds.length) {
    await unlinkContestsFromSportEvents(db, eventIds);
    await db.sportEventRoundMatch.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventSlotParticipantValuation.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventParticipant.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventRound.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventSlotTier.deleteMany({ where: { slot: { sportEventId: { in: eventIds } } } });
    await db.sportEvent.deleteMany({ where: { id: { in: eventIds } } });
  }
  if (created.participantIds.size) {
    await deleteRunParticipants(db, [...created.participantIds], { unfieldedOnly: false });
  }
  // The run's own leagues take their contest types (the copies made for them) with them.
  if (created.sportLeagueIds.size) {
    await deleteTestSportLeagues(db, [...created.sportLeagueIds]);
  }
}

afterAll(async () => {
  await cleanupFunctionalData();
  await cleanup();
  await deleteTestDataLeagues(getFunctionalPrisma());
  await disconnectFunctionalPrisma();
});

/**
 * A test event made through the API and then marked released in the database, standing in for an
 * event a root admin released: a refusal decided before its field, tiers or prices are read
 * needs none of them. `driverIds` puts that field on it.
 */
async function markedReleased(client: Client, event: { sportLeagueId: string; name: string; startDate: string; driverIds?: readonly string[]; roundSlots?: TestRoundSlot[]; rounds?: number; year?: number }): Promise<string> {
  const made = await createTestEvent({
    client,
    body: { sportLeagueId: event.sportLeagueId, championshipYear: event.year ?? YEAR, name: `${event.name} ${RUN}`, startDate: event.startDate, autoLifecycleEnabled: false, ...(event.roundSlots && { roundSlots: event.roundSlots }), ...(event.rounds !== undefined && { rounds: event.rounds }) },
  });
  const eventId = expectDefined(made.data, `event ${event.name}`).event.id;
  created.sportEventIds.add(eventId);
  if (event.driverIds) {
    expect((await addEventParticipants({ client, path: { eventId }, body: { participantIds: [...event.driverIds] } })).data.added).toBe(event.driverIds.length);
  }
  await getFunctionalPrisma().sportEvent.update({ where: { id: eventId }, data: { status: SportEventStatus.SCHEDULED } });
  return eventId;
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
    // The run's own series, its races loaded as test data a few days ahead and released by hand.
    const series = await loadedRaces(a, db, { leagueName: `Refusal Cup ${RUN}`, suffix: RUN, races: [{ externalId: 'harbour', name: `Harbour 400 ${RUN}`, day: 0 }, { externalId: 'valley', name: `Valley 500 ${RUN}`, day: 7 }] });
    const seriesId = series.season.league.sportLeagueId;
    const [first, second] = series.eventIds.map((id) => expectDefined(id));
    const { championshipYear } = await db.sportLeagueSeason.findUniqueOrThrow({ where: { id: series.season.league.seasonId }, select: { championshipYear: true } });
    // The same series' race of the Season before, loaded into that Season while it is the current one.
    await inCurrentSeason(seriesId, championshipYear - 1);
    const lastSeasonId = expectDefined((await db.sportLeague.findUniqueOrThrow({ where: { id: seriesId }, select: { currentSeasonId: true } })).currentSeasonId ?? undefined);
    const before = await raceSeason(db, { ...series.season.league, seasonId: lastSeasonId, providerSeasonId: `${series.season.league.providerSeasonId}-before` }, [
      { externalId: 'old-mill', name: `Old Mill 300 ${RUN}`, day: 14, field: raceDrivers(RUN) },
    ]);
    await before.load(a);
    const lastSeason = await before.eventIdOf(a, 'old-mill');
    await inCurrentSeason(seriesId, championshipYear);
    const other = await loadedRaces(a, db, { leagueName: `Refusal Series ${RUN}`, suffix: `other ${RUN}`, races: [{ externalId: 'elsewhere-250', name: `Elsewhere 250 ${RUN}`, day: 0 }, { externalId: 'elsewhere-260', name: `Elsewhere 260 ${RUN}`, day: 7 }] });
    const [otherLeague, otherLeagueCapped] = other.eventIds.map((id) => expectDefined(id));
    for (const eventId of [first, second, lastSeason, otherLeague]) await releaseRace(a, eventId);
    await releaseRace(a, otherLeagueCapped, 60_000);
    const seriesDrivers = expectDefined((await listEventParticipants({ client: a, path: { eventId: first } })).data).participants.map((row) => row.participantId);

    races = {
      first,
      second,
      lastSeason,
      unloaded: await markedReleased(a, { sportLeagueId: seriesId, name: 'Empty Grid 200', startDate: '2099-04-19T19:30:00.000Z', year: championshipYear }),
      // A race on a slot of its own kind, which no contest type of the series lists.
      playoff: await markedReleased(a, {
        sportLeagueId: seriesId, name: 'Playoff 350', startDate: '2099-04-26T19:30:00.000Z', driverIds: seriesDrivers, year: championshipYear,
        roundSlots: [{ slotKind: SlotKind.FINAL }],
      }),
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
    ['an event released with no field yet', () => tiered([races.unloaded]), { status: 422, code: 'SPORT_EVENT_FIELD_NOT_LOADED' }],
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
      configuration: { contestType: ContestType.BUDGET_PICK, rosterSize: 2, countedScores: 3, maxEntriesPerSquad: 1 },
    }), { status: 422, code: 'CONTEST_BUDGET_FIELD_OUT_OF_RANGE' }],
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

    expectFunctionalError(await deleteContest({ throwOnError: false, client: commissioner, path: { contestId } }), { status: 400, code: 'CONTEST_DELETE_STATUS_INVALID' });
    expect(expectDefined((await getContest({ client: commissioner, path: { contestId } })).data).contest.status).toBe(ContestStatus.OPEN);
  });
});

describe('SDK Functional: Create contest refuses a game contest its event or game cannot make', () => {
  let commissioner: Client;
  let leagueId: string;
  let events: { title: string; emptyWeek: string; undecidedWeek: string };
  let titleGameId: string;
  let templates: { squares: string; bracket: string; pickEm: string; tiered: string };

  beforeAll(async () => {
    const admin = await buildRegisteredUser({ displayName: 'Game Steward' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    const db = getFunctionalPrisma();
    const { id: sportLeagueId } = await insertTestSportLeague(db, { sport: Sport.FOOTBALL, name: `Refusal Football ${RUN}` });
    created.sportLeagueIds.add(sportLeagueId);
    const teamIds: string[] = [];
    for (const team of ['Owls', 'Hawks', 'Wolves', 'Bears']) {
      const participant = await createParticipant({ client: a, body: { sportLeagueId, participantType: 'TEAM', name: `${team} ${RUN}` } });
      const id = expectDefined(participant.data, team).participant.id;
      created.participantIds.add(id);
      teamIds.push(id);
    }
    const teams = { driverIds: teamIds };
    events = {
      // A title game in four quarters on a slot that takes squares, not yet kicked off.
      title: await markedReleased(a, {
        sportLeagueId, name: 'Title Game', startDate: '2099-02-07T23:30:00.000Z', ...teams,
        roundSlots: [{ slotKind: SlotKind.FINAL, squaresEligible: true, periods: { unit: PeriodUnit.QUARTER, count: 4 } }],
      }),
      emptyWeek: await markedReleased(a, { sportLeagueId, name: 'Week With No Games', startDate: '2099-09-10T17:00:00.000Z', rounds: 1, ...teams }),
      undecidedWeek: await markedReleased(a, { sportLeagueId, name: 'Week Still Waiting', startDate: '2099-09-17T17:00:00.000Z', rounds: 1, ...teams }),
    };
    // The games, as the events sync writes them: the title game's two teams, and a week game one
    // of whose teams is still to be decided.
    const fieldOf = async (sportEventId: string) => db.sportEventParticipant.findMany({ where: { sportEventId }, orderBy: { id: 'asc' }, select: { id: true } });
    const placeOf = async (sportEventId: string) => db.sportEventRound.findFirstOrThrow({ where: { sportEventId }, select: { id: true, sportEventSlotId: true } });
    const [titleField, titleRound, weekField, weekRound] = await Promise.all([fieldOf(events.title), placeOf(events.title), fieldOf(events.undecidedWeek), placeOf(events.undecidedWeek)]);
    await createMatchRow(db, {
      sportEventId: events.title, sportEventRoundId: titleRound.id, sportEventSlotId: expectDefined(titleRound.sportEventSlotId), matchNumber: 1,
      teams: [expectDefined(titleField[0]).id, expectDefined(titleField[1]).id], isNeutralSite: true, scheduledDate: new Date('2099-02-07T23:30:00.000Z'),
    });
    await createMatchRow(db, {
      sportEventId: events.undecidedWeek, sportEventRoundId: weekRound.id, sportEventSlotId: expectDefined(weekRound.sportEventSlotId), matchNumber: 1,
      teams: [expectDefined(weekField[0]).id, null], isNeutralSite: false, scheduledDate: new Date('2099-09-17T17:00:00.000Z'),
    });
    titleGameId = (await db.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId: events.title }, select: { id: true } })).id;
    // The league's contest types, as a migration gives a new league (copies of a seeded league's).
    templates = {
      squares: await contestTemplateFor([events.title], ContestType.SQUARES),
      bracket: await contestTemplateFor([events.title], ContestType.BRACKET),
      tiered: await contestTemplateFor([events.title], ContestType.TIERED),
      pickEm: await contestTemplateFor([events.emptyWeek, events.undecidedWeek], ContestType.PICK_EM),
    };

    const built = await buildLeagueWithCommissioner({ displayName: 'Game Chief', leagueName: `Game Row ${RUN}` });
    commissioner = built.commissioner.client;
    leagueId = built.league.id;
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
    ['a pick\'em on a week with no games to pick', () => pickEm(events.emptyWeek), { status: 422, code: 'CONTEST_EVENT_HAS_NO_GAMES' }],
    ['a pick\'em on a week with a game whose team is still to be decided', () => pickEm(events.undecidedWeek), { status: 422, code: 'CONTEST_EVENT_GAME_UNDECIDED' }],
  ];

  it.each(rows)('refuses %s, and writes no contest', async (_rule, body, refusal) => {
    expectFunctionalError(await createContest({ throwOnError: false, client: commissioner, path: { id: leagueId }, body: body() }), refusal);
    expect(await getFunctionalPrisma().contest.count({ where: { leagueId } })).toBe(0);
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
