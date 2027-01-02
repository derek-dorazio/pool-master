import { createContest, getContest, getContestOfferingAtSlot, getCreateContestMenu, getCreateContestSetUp, listContestEvents, listContestOfferingParticipants, listContestStarts } from '@poolmaster/contract/sdk';
import { ContestEventGroup, ContestOpeningReason, ContestType, LeagueOfferRefusal, Sport } from '@poolmaster/shared/domain';
import { ContestEventListResponseSchema, ContestOfferingAtSlotResponseSchema, ContestOfferingParticipantListResponseSchema, ContestStartListResponseSchema, CreateContestMenuResponseSchema, CreateContestSetUpResponseSchema } from '@poolmaster/shared/dto';
import { buildLeagueWithCommissioner, buildRegisteredUser, contestTemplateFor, promoteToRootAdmin } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { setUpStartsOf } from '../support/set-up-starts';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { unlinkContestsFromSportEvents } from '../support/contest-event-links';
import { deleteTestDataLeagues } from '../support/test-data-league';
import { loadedRaces, releaseRace } from './loaded-race';

// A commissioner's offerings (#2020): each of a league's active templates with the Season slots a
// contest made from it would cover now. Create contest sends an offering's template, event and
// starting slot, and the contest it makes covers exactly the offering's slots. The races load as
// test data documents into a series of the test's own (#3290), which gets its contest types as a
// migration gives a new league: copies of a seeded series'.

const RUN = `offerings-${Date.now()}`;

const created = { sportEventIds: new Set<string>() };

afterAll(async () => {
  const db = getFunctionalPrisma();
  await unlinkContestsFromSportEvents(db, [...created.sportEventIds]);
  await cleanupFunctionalData();
  await deleteTestDataLeagues(db);
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: a commissioner\'s offerings', () => {
  it('lists a released race as ready and a draft starting soon as coming soon, offers each active template on the asked race only, names its next slot, makes a contest covering exactly the offering\'s slots, and marks that format as running', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Offer Steward' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    const { season, eventIds: [released, draft] } = await loadedRaces(a, getFunctionalPrisma(), {
      leagueName: `Offer Series ${RUN}`, suffix: RUN,
      races: [{ externalId: 'offer-400', name: `Offer 400 ${RUN}`, day: 0 }, { externalId: 'draft-500', name: `Draft 500 ${RUN}`, day: 1 }],
    });
    created.sportEventIds.add(released).add(draft);
    await releaseRace(a, released);
    // The series' formats: its tiered contest type, and a budget and a random draw listing both races.
    for (const contestType of [ContestType.BUDGET_PICK, ContestType.RANDOM_DRAW]) await contestTemplateFor([released, draft], contestType);
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Offer Chief', leagueName: `Offer Row ${RUN}` });
    const c = commissioner.client;
    const eventsOf = async () => {
      const answer = await listContestEvents({ throwOnError: false, client: c, path: { id: league.id, sportLeagueId: season.league.sportLeagueId } });
      expect(answer.response?.status).toBe(200);
      expect(answer.response?.headers.get('cache-control')).toBe('private, no-cache');
      return expectMatchesSchema(ContestEventListResponseSchema, answer.data).groups;
    };
    const formats = new Set([ContestType.TIERED, ContestType.BUDGET_PICK, ContestType.RANDOM_DRAW]);
    // The list (#3960): the released race is ready for contests, the draft a day later is coming soon, each with the series' three formats and none running yet.
    const groups = await eventsOf();
    expect(groups.map((group) => [group.group, group.events.map((event) => event.sportEventId)])).toEqual([[ContestEventGroup.READY, [released]], [ContestEventGroup.COMING_SOON, [draft]]]);
    for (const group of groups) {
      const [event] = group.events;
      expect(new Set(expectDefined(event).contestTypes.map((type) => type.contestType))).toEqual(formats);
      expect(expectDefined(event).contestTypes.every((type) => type.runningContestIds.length === 0)).toBe(true);
    }
    expect(groups[0]?.events[0]?.name).toBe(`Offer 400 ${RUN}`);

    const setUpOn = async (sportEventId: string) => {
      const answer = await getCreateContestSetUp({ throwOnError: false, client: c, path: { id: league.id }, query: { sportEventId } });
      expect(answer.response?.status).toBe(200);
      return expectMatchesSchema(CreateContestSetUpResponseSchema, answer.data);
    };
    // Set up reads one race: each of the series' formats, with its starts on the released race, and waiting with its reason and none on the draft.
    const onReleased = await setUpOn(released);
    const onDraft = await setUpOn(draft);
    expect(onReleased.contestTypes.map((type) => type.setUpRefusal)).toEqual([null, null, null]);
    expect(new Set(onReleased.contestTypes.map((type) => type.contestType))).toEqual(formats);
    expect(onDraft.contestTypes.map((type) => type.contestType)).toEqual(onReleased.contestTypes.map((type) => type.contestType));
    expect(onDraft.contestTypes.map((type) => [type.setUpRefusal, type.presets])).toEqual(onDraft.contestTypes.map(() => [ContestOpeningReason.EVENT_NOT_RELEASED, []]));

    const starts = setUpStartsOf(onReleased);
    const tiered = expectDefined(starts.find((start) => start.contestType === ContestType.TIERED));
    expect(tiered.suggestedName).toBe(`${tiered.label} Tiered`);
    // A race covers its field of drivers (#3453): each offering counts them, and the names behind the count are as many, in name order.
    const drivers = expectDefined(tiered.participantCount);
    expect(drivers).toBeGreaterThan(0);
    expect(starts.map((start) => start.participantCount)).toEqual(starts.map(() => drivers));
    const covered = await listContestOfferingParticipants({ client: c, path: { id: league.id }, query: { sportEventId: released, seasonSlotIds: tiered.seasonSlotIds } });
    const names = expectMatchesSchema(ContestOfferingParticipantListResponseSchema, covered.data).participants.map((participant) => participant.name);
    expect(names).toHaveLength(drivers);
    expect(names).toEqual([...names].sort((left, right) => left.localeCompare(right)));
    // The race is named as Set up's header shows it, with its one slot still to start next; the draft is named too, not started.
    expect(onReleased.event).toMatchObject({ sportEventId: released, name: `Offer 400 ${RUN}`, sport: 'AUTO_RACING', hasStarted: false, nextSlotName: tiered.label });
    expect(onDraft.event).toMatchObject({ sportEventId: draft, hasStarted: false });
    // An event the API does not know is refused, not answered empty.
    const unknown = await getCreateContestSetUp({ throwOnError: false, client: c, path: { id: league.id }, query: { sportEventId: '00000000-0000-4000-8000-000000000000' } });
    expect(unknown.response?.status).toBe(404);
    const unknownNames = await listContestOfferingParticipants({ throwOnError: false, client: c, path: { id: league.id }, query: { sportEventId: '00000000-0000-4000-8000-000000000000', seasonSlotIds: tiered.seasonSlotIds } });
    expect(unknownNames.response?.status).toBe(404);
    // Create contest's menu lists every sport with an active league in the sports' display order, the series' sport among them, and with no favorites and no contest opens on the first league listed (#3960).
    const displayOrder = (await getFunctionalPrisma().sport.findMany({ orderBy: { displayOrder: 'asc' }, select: { sport: true } })).map((row) => row.sport);
    const menu = expectMatchesSchema(CreateContestMenuResponseSchema, (await getCreateContestMenu({ client: c, path: { id: league.id } })).data);
    const menuSports = menu.sports.map((each) => each.sport);
    expect(menuSports).toContain(Sport.AUTO_RACING);
    expect(menuSports).toEqual(displayOrder.filter((sport) => menuSports.includes(sport)));
    for (const sport of menu.sports) expect(sport.leagues.map((each) => each.sportLeagueId)).toContain(sport.openingSportLeagueId);
    expect([menu.yourLeagues, menu.openingSportLeagueId]).toEqual([[], menu.sports[0]?.openingSportLeagueId]);
    // Start asks for the offering on its slot: none of the league's contests is on it yet.
    const atSlot = (seasonSlotId: string) => getContestOfferingAtSlot({ client: c, path: { id: league.id }, query: { templateId: tiered.templateId, seasonSlotId } });
    const before = await atSlot(tiered.startingSlotId);
    expect(before.response.status).toBe(200);
    const beforeBody = expectMatchesSchema(ContestOfferingAtSlotResponseSchema, before.data);
    expect(beforeBody).toEqual({ existingContestId: null, sameFormatRunning: [], setUpRefusal: null });
    const create = () => createContest({
      throwOnError: false,
      client: c,
      path: { id: league.id },
      body: {
        name: tiered.suggestedName,
        sportEventIds: [tiered.sportEventId],
        contestType: tiered.contestType,
        templateId: tiered.templateId,
        startingSlotId: tiered.startingSlotId,
      },
    });
    const made = await create();
    expect(made.response?.status).toBe(201);
    const { contest } = expectDefined((await getContest({ client: c, path: { contestId: expectDefined(made.data).contest.id } })).data);
    expect(contest.coveredSlots.map((slot) => slot.seasonSlotId)).toEqual(tiered.seasonSlotIds);
    // The contest names its test slot as the offering did: the slot's own name with its label, never the label alone.
    expect(contest.coveredSlots.map((slot) => slot.name)).toEqual([tiered.label]);
    // Now the league has a contest on exactly the offering's slots, which Start shows as View.
    expect(expectMatchesSchema(ContestOfferingAtSlotResponseSchema, (await atSlot(tiered.startingSlotId)).data))
      .toEqual({ existingContestId: contest.id, sameFormatRunning: [], setUpRefusal: LeagueOfferRefusal.ALREADY_RUNNING });
    // And createContest refuses a second for the same reason.
    const second = await create();
    expect([second.response?.status, second.error?.error.code]).toEqual([409, 'CONTEST_ALREADY_RUNNING']);
    // The list marks the format the league now runs on the released race with that contest, and no other.
    const running = expectDefined((await eventsOf())[0]?.events[0]).contestTypes.map((type) => [type.contestType, type.runningContestIds]);
    expect(running).toEqual(expect.arrayContaining([[ContestType.TIERED, [contest.id]], [ContestType.BUDGET_PICK, []], [ContestType.RANDOM_DRAW, []]]));
    // Change event lists the contest's starts (#3960): its own, marked current, and not the draft race, which cannot open yet.
    const startsOf = async () => {
      const answer = await listContestStarts({ throwOnError: false, client: c, path: { id: league.id, contestId: contest.id } });
      expect(answer.response?.status).toBe(200);
      return expectMatchesSchema(ContestStartListResponseSchema, answer.data).starts;
    };
    expect(await startsOf()).toEqual([{ sportEventId: released, startingSlotId: tiered.startingSlotId, label: tiered.label, startsAt: tiered.startsAt, isCurrent: true }]);
    // Once the draft race is released it is a start the contest can move to, after its own.
    await releaseRace(a, draft);
    const moved = await startsOf();
    expect(moved.map((start) => [start.sportEventId, start.isCurrent])).toEqual([[released, true], [draft, false]]);
    // Each start is labelled and dated as Create contest's offering on the same slot is, though the two read them apart.
    const offered = (await Promise.all([released, draft].map(async (sportEventId) =>
      setUpStartsOf(await setUpOn(sportEventId)))))
      .flat().filter((offering) => offering.templateId === tiered.templateId);
    expect(moved.map((start) => [start.startingSlotId, start.label, start.startsAt]))
      .toEqual(moved.map((start) => {
        const offering = expectDefined(offered.find((each) => each.startingSlotId === start.startingSlotId));
        return [offering.startingSlotId, offering.label, offering.startsAt];
      }));
  });
});
