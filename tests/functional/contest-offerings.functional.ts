import { createContest, getContest, getContestOfferingAtSlot, getLeagueFavoriteSportLeagues, listContestOfferings, listContestStarts } from '@poolmaster/contract/sdk';
import { ContestOpening, ContestType, Sport } from '@poolmaster/shared/domain';
import { ContestOfferingAtSlotResponseSchema, ContestOfferingListResponseSchema, ContestStartListResponseSchema, LeagueFavoriteSportLeaguesResponseSchema } from '@poolmaster/shared/dto';
import { buildLeagueWithCommissioner, buildRegisteredUser, contestTemplateFor, promoteToRootAdmin } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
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
  it('offers each active template on the league\'s races, open on a released race and not yet on a draft, names each race\'s next slot, and makes a contest covering exactly the offering\'s slots', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Offer Steward' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    const { eventIds: [released, draft] } = await loadedRaces(a, getFunctionalPrisma(), {
      leagueName: `Offer Series ${RUN}`, suffix: RUN,
      races: [{ externalId: 'offer-400', name: `Offer 400 ${RUN}`, day: 0 }, { externalId: 'draft-500', name: `Draft 500 ${RUN}`, day: 1 }],
    });
    created.sportEventIds.add(released).add(draft);
    await releaseRace(a, released);
    // The series' formats: its tiered contest type, and a budget and a random draw listing both races.
    for (const contestType of [ContestType.BUDGET_PICK, ContestType.RANDOM_DRAW]) await contestTemplateFor([released, draft], contestType);
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Offer Chief', leagueName: `Offer Row ${RUN}` });
    const c = commissioner.client;
    const listed = await listContestOfferings({ throwOnError: false, client: c, path: { id: league.id }, query: { sport: Sport.AUTO_RACING } });
    expect(listed.response?.status).toBe(200);
    const { offerings, events } = expectMatchesSchema(ContestOfferingListResponseSchema, listed.data);

    // Each of the series' formats is offered on each race: open on the released one, not yet on the draft.
    const onReleased = offerings.filter((offering) => offering.sportEventId === released);
    const onDraft = offerings.filter((offering) => offering.sportEventId === draft);
    expect(new Set(onReleased.map((offering) => offering.contestType))).toEqual(new Set([ContestType.TIERED, ContestType.BUDGET_PICK, ContestType.RANDOM_DRAW]));
    expect(onReleased.every((offering) => offering.opening === ContestOpening.OPEN)).toBe(true);
    expect(onDraft.length).toBe(onReleased.length);
    expect(onDraft.every((offering) => offering.opening === ContestOpening.NOT_YET)).toBe(true);
    // Soonest first: the released race's offerings come before the later draft's.
    expect(offerings.findIndex((offering) => offering.sportEventId === draft)).toBeGreaterThan(offerings.findIndex((offering) => offering.sportEventId === released));

    const tiered = expectDefined(onReleased.find((offering) => offering.contestType === ContestType.TIERED));
    expect(tiered.suggestedName).toBe(`${tiered.label} Tiered`);
    // A race of drivers plays no games, so its offerings list no teams.
    expect([...onReleased, ...onDraft].every((offering) => offering.teams.length === 0)).toBe(true);
    // Each race is named once, in the offerings' order, with its one slot still to start next.
    expect(events.map((event) => event.sportEventId).filter((id) => id === released || id === draft)).toEqual([released, draft]);
    expect(events.find((event) => event.sportEventId === released)?.nextSlotName).toBe(tiered.label);
    // A league with no favorites lists the offered sports in the sports' display order, the series' sport among them, and opens on none (#2722, #3953).
    const displayOrder = (await getFunctionalPrisma().sport.findMany({ orderBy: { displayOrder: 'asc' }, select: { sport: true } })).map((row) => row.sport);
    const picker = expectMatchesSchema(LeagueFavoriteSportLeaguesResponseSchema, (await getLeagueFavoriteSportLeagues({ client: c, path: { id: league.id } })).data);
    expect(picker.sports).toContain(Sport.AUTO_RACING);
    expect(picker.sports).toEqual(displayOrder.filter((sport) => picker.sports.includes(sport)));
    expect(picker.preferredSport).toBeNull();
    // Another sport's offerings leave out the series' races.
    const otherSport = expectDefined(displayOrder.find((sport) => sport !== Sport.AUTO_RACING));
    const other = expectMatchesSchema(ContestOfferingListResponseSchema, (await listContestOfferings({ client: c, path: { id: league.id }, query: { sport: otherSport } })).data);
    expect(other.offerings.filter((offering) => offering.sportEventId === released || offering.sportEventId === draft)).toEqual([]);
    // Start asks for the offering on its slot: none of the league's contests is on it yet.
    const atSlot = (seasonSlotId: string) => getContestOfferingAtSlot({ client: c, path: { id: league.id }, query: { templateId: tiered.templateId, seasonSlotId } });
    const before = await atSlot(tiered.startingSlotId);
    expect(before.response.status).toBe(200);
    const beforeBody = expectMatchesSchema(ContestOfferingAtSlotResponseSchema, before.data);
    expect(beforeBody).toEqual({ existingContestId: null, sameFormatRunning: [] });
    const made = await createContest({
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
    expect(made.response?.status).toBe(201);
    const { contest } = expectDefined((await getContest({ client: c, path: { contestId: expectDefined(made.data).contest.id } })).data);
    expect(contest.coveredSlots.map((slot) => slot.seasonSlotId)).toEqual(tiered.seasonSlotIds);
    // The contest names its test slot as the offering did: the slot's own name with its label, never the label alone.
    expect(contest.coveredSlots.map((slot) => slot.name)).toEqual([tiered.label]);
    // Now the league has a contest on exactly the offering's slots, which Start shows as View.
    expect(expectMatchesSchema(ContestOfferingAtSlotResponseSchema, (await atSlot(tiered.startingSlotId)).data).existingContestId).toBe(contest.id);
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
    const offered = expectMatchesSchema(ContestOfferingListResponseSchema, (await listContestOfferings({ client: c, path: { id: league.id }, query: { sport: Sport.AUTO_RACING } })).data).offerings
      .filter((offering) => offering.templateId === tiered.templateId);
    expect(moved.map((start) => [start.startingSlotId, start.label, start.startsAt]))
      .toEqual(moved.map((start) => {
        const offering = expectDefined(offered.find((each) => each.startingSlotId === start.startingSlotId));
        return [offering.startingSlotId, offering.label, offering.startsAt];
      }));
  });
});
