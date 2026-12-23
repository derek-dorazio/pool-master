import { createContest, getContest, openContest, setContestCoverage } from '@poolmaster/contract/sdk';
import { ContestStatus, ContestType } from '@poolmaster/shared/domain';
import { CONTEST_EVENTS_LOCKED } from '@poolmaster/shared/dto';
import { buildLeagueWithCommissioner, buildRegisteredUser, contestTemplateFor, promoteToRootAdmin } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { unlinkContestsFromSportEvents } from '../support/contest-event-links';
import { deleteTestDataLeagues } from '../support/test-data-league';
import { loadedRaces, releaseRace } from './released-race';

// A contest's event and starting slot change only while it is in Set up (#2014): a commissioner
// who built a draft on the wrong race moves it to the right one, and the contest then covers that
// race's slot; once the contest is open its coverage is fixed, and a change is refused with
// CONTEST_EVENTS_LOCKED, leaving it as it was. The races load as test data documents into a
// series of the test's own (#3290).

const RUN = `coverage-${Date.now()}`;
const MINUTE_MS = 60 * 1000;

const created = { sportEventIds: new Set<string>() };

afterAll(async () => {
  const db = getFunctionalPrisma();
  await unlinkContestsFromSportEvents(db, [...created.sportEventIds]);
  await cleanupFunctionalData();
  await deleteTestDataLeagues(db);
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: a contest\'s event changes only in Set up', () => {
  it('moves a draft to another race of its Season, covering that race\'s slot, and refuses a change once the contest is open, leaving it as it was', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Race Control' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    const { eventIds: [wrongRace, rightRace] } = await loadedRaces(a, getFunctionalPrisma(), {
      leagueName: `Coverage Series ${RUN}`, suffix: RUN,
      races: [{ externalId: 'harbour-400', name: `Harbour 400 ${RUN}`, day: 0 }, { externalId: 'valley-500', name: `Valley 500 ${RUN}`, day: 1 }],
    });
    created.sportEventIds.add(wrongRace).add(rightRace);
    await releaseRace(a, wrongRace);
    await releaseRace(a, rightRace);

    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Crew Chief', leagueName: `Pit Row ${RUN}` });
    const c = commissioner.client;
    // The series' tiered contest type, listing both races' slots.
    const template = { id: await contestTemplateFor([wrongRace, rightRace], ContestType.TIERED) };
    const draft = await createContest({
      throwOnError: false,
      client: c,
      path: { id: league.id },
      body: {
        name: `Wrong race ${RUN}`,
        sportEventIds: [wrongRace],
        contestType: ContestType.TIERED,
        templateId: template.id,
      },
    });
    expect(draft.response?.status).toBe(201);
    const contestId = expectDefined(draft.data).contest.id;
    const coverageOf = async () => expectDefined((await getContest({ client: c, path: { contestId } })).data).contest.coveredSlots
      .map((slot) => slot.sportEventId);
    expect(await coverageOf()).toEqual([wrongRace]);

    // In Set up, the commissioner moves the draft to the right race: it now covers that race's slot.
    const moved = await setContestCoverage({ throwOnError: false, client: c, path: { id: league.id, contestId }, body: { sportEventIds: [rightRace] } });
    expect(moved.response?.status).toBe(200);
    expect(expectDefined(moved.data).contest.sportEvents.map((sportEvent) => sportEvent.sportEventId)).toEqual([rightRace]);
    expect(await coverageOf()).toEqual([rightRace]);

    // Once open, its coverage is fixed: a change is refused and the contest still covers the right race.
    expect((await openContest({ client: c, path: { id: league.id, contestId } })).data.contest.status).toBe(ContestStatus.OPEN);
    const refused = await setContestCoverage({ throwOnError: false, client: c, path: { id: league.id, contestId }, body: { sportEventIds: [wrongRace] } });
    expect(refused.response?.status).toBe(409);
    expect(refused.error).toMatchObject({ error: { code: CONTEST_EVENTS_LOCKED } });
    expect(await coverageOf()).toEqual([rightRace]);
  });

  it('shows each covered slot\'s pick window on the contest read: closed in Set up, open once the contest opens, closing at the race\'s lock and hidden until then (#2016, #3078)', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Race Steward' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    const { season, eventIds: [race] } = await loadedRaces(a, getFunctionalPrisma(), {
      leagueName: `Window Series ${RUN}`, suffix: `window ${RUN}`, races: [{ externalId: 'window-300', name: `Window 300 ${RUN}`, day: 0 }],
    });
    created.sportEventIds.add(race);
    await releaseRace(a, race);
    // Picks close at the race's lock: its league's lock profile locks five minutes before the start (#3078).
    const raceLock = new Date(season.startsAt('window-300').getTime() - 5 * MINUTE_MS).toISOString();
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Window Chief', leagueName: `Window Row ${RUN}` });
    const c = commissioner.client;
    const template = { id: await contestTemplateFor([race], ContestType.TIERED) };
    const draft = await createContest({
      client: c,
      path: { id: league.id },
      body: { name: `Window ${RUN}`, sportEventIds: [race], contestType: ContestType.TIERED, templateId: template.id },
    });
    const contestId = expectDefined(draft.data).contest.id;
    const windowOf = async () => {
      const { contest } = expectDefined((await getContest({ client: c, path: { contestId } })).data);
      return { isPickingOver: contest.isPickingOver, slots: contest.coveredSlots.map(({ closesAt, isOpen, isRevealed }) => ({ closesAt, isOpen, isRevealed })) };
    };

    expect(await windowOf()).toEqual({ isPickingOver: false, slots: [{ closesAt: raceLock, isOpen: false, isRevealed: false }] });

    expect((await openContest({ client: c, path: { id: league.id, contestId } })).data.contest.status).toBe(ContestStatus.OPEN);
    expect(await windowOf()).toEqual({ isPickingOver: false, slots: [{ closesAt: raceLock, isOpen: true, isRevealed: false }] });
  });
});
