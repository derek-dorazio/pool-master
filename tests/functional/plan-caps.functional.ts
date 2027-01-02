import {
  acceptInvitation,
  createContest,
  enterContest,
  generateInviteLink,
  getLeaguePlanUsage,
  getSettingsGroup,
  getContestOfferingAtSlot,
  getCreateContestMenu,
  getCreateContestSetUp,
  updateLeaguePlan,
  updateSettingsGroup,
} from '@poolmaster/contract/sdk';
import { LeaguePlan, ContestType, LeagueOfferRefusal, PlanFeature, RefusalOffer, Sport } from '@poolmaster/shared/domain';
import { refusalOfferOf } from '@poolmaster/contract/error-details';
import { AcceptInvitationResponseSchema, ContestOfferingAtSlotResponseSchema, CreateContestMenuResponseSchema, LeaguePlanUsageResponseSchema } from '@poolmaster/shared/dto';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { buildLeagueWithCommissioner, buildRegisteredUser, contestTemplateFor, promoteToRootAdmin, seedContestFixture } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { setUpStartsOf } from '../support/set-up-starts';
import { unlinkContestsFromSportEvents } from '../support/contest-event-links';
import { deleteTestDataLeagues } from '../support/test-data-league';
import { loadedRaces, releaseRace } from './loaded-race';
import { CLOSED_YEAR_ROW } from '../support/points-profiles';
import { ensureChampionshipYears } from '../support/championship-years';

// A plan's caps end to end (#947). With Free's sports leagues a year saved as one, a league's year's
// contests may be in one sports league: its first men's Majors contest is made, a women's one is
// refused, and a second men's one is made. Once the league's year is closed (#2021), no further contest is
// made in it. The plan settings go back to their defaults after. A Free contest takes 20 entries and refuses the 21st, which goes in once the league moves
// up to Pro.

const RUN = `plan-caps-${Date.now()}`;
const RUNNERS = ['Kiplimo', 'Lemma', 'Kipruto', 'Tola'];
const created = { sportEventIds: new Set<string>() };

afterAll(async () => {
  const db = getFunctionalPrisma();
  await unlinkContestsFromSportEvents(db, [...created.sportEventIds]);
  await cleanupFunctionalData();
  await deleteTestDataLeagues(db);
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: plan caps (#947)', () => {
  it('refuses a cap that falls as the plan rises with 422 SETTINGS_INVALID naming the cell, so the Plans page can show it there', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Caps Checker' });
    await promoteToRootAdmin(admin);
    const plans = expectDefined((await getSettingsGroup({ client: admin.client, path: { key: 'PLAN_CONFIG' } })).data);
    if (plans.key !== 'PLAN_CONFIG') throw new Error('Expected the PLAN_CONFIG settings group');

    const refused = await updateSettingsGroup({
      throwOnError: false,
      client: admin.client,
      path: { key: 'PLAN_CONFIG' },
      body: {
        key: 'PLAN_CONFIG',
        value: { ...plans.value, caps: { ...plans.value.caps, ENTRIES_PER_CONTEST: { FREE: 20, PRO: 10, PREMIUM: 100, PLATINUM: 500 } } },
        expectedUpdatedAt: plans.updatedAt,
      },
    });

    expect(refused.response?.status).toBe(422);
    const error = expectDefined(refused.error).error;
    expect(error.code).toBe('SETTINGS_INVALID');
    expect(error.details).toEqual([expect.objectContaining({ path: ['caps', 'ENTRIES_PER_CONTEST', LeaguePlan.PRO] })]);
  });

  it('lets a league on a plan with one sports league a year make contests in it, refusing a second with 409 and listing the one used, answering which offered sports leagues are over the cap, and refuses any contest once its championship year is closed, which the Plan page then stops counting', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Caps Director' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    // Two marathon series of the test's own, their races loaded as test data documents (#3290), each
    // with the four runners, released one to a tier; each series gets its tiered contest type as a
    // migration gives a new league.
    const field = RUNNERS.map((runner) => ({ externalId: runner, name: `${runner} ${RUN}` }));
    const men = await loadedRaces(a, getFunctionalPrisma(), {
      sport: Sport.RUNNING, leagueName: `Majors (men) ${RUN}`, suffix: RUN, field,
      races: [{ externalId: 'harbour', name: `Harbour Marathon ${RUN}`, day: 0 }, { externalId: 'valley', name: `Valley Marathon ${RUN}`, day: 1 }, { externalId: 'late', name: `Late Marathon ${RUN}`, day: 2 }],
    });
    const women = await loadedRaces(a, getFunctionalPrisma(), { sport: Sport.RUNNING, leagueName: `Majors (women) ${RUN}`, suffix: RUN, field, races: [{ externalId: 'ridge', name: `Ridge Marathon ${RUN}`, day: 1 }] });
    const majorsMen = { id: men.season.league.sportLeagueId };
    // The contests' championship year: the one of the Season the races load into.
    const SEASON = (await getFunctionalPrisma().sportLeagueSeason.findUniqueOrThrow({ where: { id: men.season.league.seasonId }, select: { championshipYear: true } })).championshipYear;
    for (const eventId of [...men.eventIds, ...women.eventIds]) created.sportEventIds.add(eventId);
    const [harbourId, valleyId, lateId] = men.eventIds;
    const [ridgeId] = women.eventIds;
    const released = new Set<string>();
    /** The loaded race, released by the root admin the first time it is asked for. */
    const releasedRace = async (eventId: string) => {
      if (!released.has(eventId)) await releaseRace(a, eventId);
      released.add(eventId);
      return eventId;
    };

    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Cap Keeper', leagueName: `Cap Harriers ${RUN}` });
    expect((await updateLeaguePlan({ throwOnError: false, client: commissioner.client, path: { id: league.id }, body: { plan: LeaguePlan.FREE } })).response?.status).toBe(200);
    // Free allows 5 sports leagues a year; two running leagues show the cap with Free saved at one.
    const plans = expectDefined((await getSettingsGroup({ client: a, path: { key: 'PLAN_CONFIG' } })).data);
    if (plans.key !== 'PLAN_CONFIG') throw new Error('Expected the PLAN_CONFIG settings group');
    const saved = await updateSettingsGroup({
      throwOnError: false,
      client: a,
      path: { key: 'PLAN_CONFIG' },
      body: {
        key: 'PLAN_CONFIG',
        value: { ...plans.value, caps: { ...plans.value.caps, SPORTS_LEAGUES_PER_YEAR: { ...plans.value.caps.SPORTS_LEAGUES_PER_YEAR, FREE: 1 } } },
        expectedUpdatedAt: plans.updatedAt,
      },
    });
    expect(saved.response?.status).toBe(200);
    try {
      // Each series' tiered contest type, listing its races' slots.
      const menTemplate = await contestTemplateFor(men.eventIds, ContestType.TIERED);
      const womenTemplate = await contestTemplateFor(women.eventIds, ContestType.TIERED);
      const create = (name: string, eventId: string, templateId: string) => createContest({
        throwOnError: false,
        client: commissioner.client,
        path: { id: league.id },
        body: { name: `${name} ${RUN}`, sportEventIds: [eventId], contestType: ContestType.TIERED, templateId },
      });
      // Create contest's menu counts the year's sports leagues used, as the Plan page does.
      const usedYears = async () => CreateContestMenuResponseSchema.parse(expectDefined((await getCreateContestMenu({ client: commissioner.client, path: { id: league.id } })).data)).years;
      // Start asks whether one offer would put its year over the cap: the women's majors' tiered on a race.
      const setUpRefusal = async (eventId: string, templateId: string) => {
        const start = expectDefined(setUpStartsOf(expectDefined((await getCreateContestSetUp({ client: commissioner.client, path: { id: league.id }, query: { sportEventId: eventId } })).data)).find((each) => each.templateId === templateId));
        const read = await getContestOfferingAtSlot({ client: commissioner.client, path: { id: league.id }, query: { templateId, seasonSlotId: start.startingSlotId } });
        return expectMatchesSchema(ContestOfferingAtSlotResponseSchema, read.data).setUpRefusal;
      };

      expect(await usedYears()).toEqual([]);
      const harbour = await releasedRace(harbourId);
      expect((await create('Harbour Picks', harbour, menTemplate)).response?.status).toBe(201);
      // The year now uses Free's one.
      expect(await usedYears()).toEqual([{ championshipYear: SEASON, sportLeagueIds: [majorsMen.id] }]);

      const ridge = await releasedRace(ridgeId);
      // Start says the women's majors would go over it, and createContest refuses the same.
      expect(await setUpRefusal(ridge, womenTemplate)).toBe(LeagueOfferRefusal.SPORTS_LEAGUE_LIMIT_REACHED);
      const refused = await create('Ridge Picks', ridge, womenTemplate);
      expect(refused.response?.status).toBe(403);
      expect(refused.error?.error.code).toBe('PLAN_SPORTS_LEAGUE_LIMIT_REACHED');
      // The commissioner is offered the way to a plan with more room (#4312).
      expect(refusalOfferOf(refused.error?.error)).toBe(RefusalOffer.SEE_PLANS);

      const valley = await releasedRace(valleyId);
      // The men's majors never go over: the year already uses them.
      expect(await setUpRefusal(valley, menTemplate)).toBeNull();
      expect((await create('Valley Picks', valley, menTemplate)).response?.status).toBe(201);
      expect(await usedYears()).toEqual([{ championshipYear: SEASON, sportLeagueIds: [majorsMen.id] }]);
      // The Plan page counts each open championship year, read from the contests, never the clock.
      expect(LeaguePlanUsageResponseSchema.parse(expectDefined((await getLeaguePlanUsage({ client: commissioner.client, path: { id: league.id } })).data)).years)
        .toEqual([{ championshipYear: SEASON, sportLeagueIds: [majorsMen.id] }]);

      // A non-member may not read Create contest's menu.
      const member = await buildRegisteredUser({ displayName: 'Cap Bystander' });
      expect((await getCreateContestMenu({ throwOnError: false, client: member.client, path: { id: league.id } })).response?.status).toBe(403);

      // Once the league's 2099 championship year is closed, as the year close job leaves it (#2021),
      // a contest is still made in it: a contest is never refused for its year (#2657).
      await ensureChampionshipYears(getFunctionalPrisma(), [SEASON]);
      await getFunctionalPrisma().leagueChampionshipYear.create({ data: { leagueId: league.id, championshipYear: SEASON, closedAt: new Date(), ...CLOSED_YEAR_ROW } });
      const late = await releasedRace(lateId);
      expect((await create('Late Picks', late, menTemplate)).response?.status).toBe(201);
      // The Plan page counts open years only, so it no longer counts the closed one.
      expect(LeaguePlanUsageResponseSchema.parse(expectDefined((await getLeaguePlanUsage({ client: commissioner.client, path: { id: league.id } })).data)).years).toEqual([]);
    } finally {
      // Back to the defaults, as the run found them.
      const current = expectDefined((await getSettingsGroup({ client: a, path: { key: 'PLAN_CONFIG' } })).data);
      if (current.key === 'PLAN_CONFIG') {
        await updateSettingsGroup({ client: a, path: { key: 'PLAN_CONFIG' }, body: { key: 'PLAN_CONFIG', value: current.defaults, expectedUpdatedAt: current.updatedAt } });
      }
    }
  });

  it('refuses a Free contest\'s 21st entry with 409 CONTEST_FULL and takes it once the league moves up to Pro', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Entry Counter', leagueName: `Full House ${RUN}` });
    await updateLeaguePlan({ client: commissioner.client, path: { id: league.id }, body: { plan: LeaguePlan.FREE } });
    const { contestId } = await seedContestFixture(league.id, {
      name: `Full House Picks ${RUN}`,
      contestType: ContestType.TIERED,
      configuration: { maxEntriesPerSquad: 25 },
    });
    const enter = () => enterContest({ throwOnError: false, client: commissioner.client, path: { contestId } });

    for (let entry = 1; entry <= 20; entry += 1) {
      expect((await enter()).response?.status).toBe(201);
    }
    const full = await enter();
    expect(full.response?.status).toBe(409);
    expect(full.error?.error.code).toBe('CONTEST_FULL');

    await updateLeaguePlan({ client: commissioner.client, path: { id: league.id }, body: { plan: LeaguePlan.PRO } });
    expect((await enter()).response?.status).toBe(201);
  });

  it('shows the commissioner each contest still taking entries with every entry it holds, drafts included, and refuses a league member who is not a commissioner with 403', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Usage Reader', leagueName: `Usage Club ${RUN}` });
    const { contestId } = await seedContestFixture(league.id, {
      name: `Usage Picks ${RUN}`,
      contestType: ContestType.TIERED,
      configuration: { maxEntriesPerSquad: 3 },
    });
    await seedContestFixture(league.id, { name: `Usage Draft ${RUN}`, contestType: ContestType.TIERED, status: 'DRAFT' });
    for (let entry = 1; entry <= 2; entry += 1) {
      expect((await enterContest({ throwOnError: false, client: commissioner.client, path: { contestId } })).response?.status).toBe(201);
    }

    const usage = LeaguePlanUsageResponseSchema.parse(expectDefined((await getLeaguePlanUsage({
      client: commissioner.client,
      path: { id: league.id },
    })).data));
    // Two draft entries, never submitted, count against the cap the same as submitted ones. The
    // contests, on no event yet, sit in a Season (#2014), so its league is used in its year.
    const { championshipYear, sportLeagueSeason } = await getFunctionalPrisma().contest.findUniqueOrThrow({
      where: { id: contestId },
      select: { championshipYear: true, sportLeagueSeason: { select: { sportLeagueId: true } } },
    });
    const usedContest = { contestId, name: `Usage Picks ${RUN}`, entryCount: 2 };
    expect(usage).toMatchObject({
      years: [{ championshipYear, sportLeagueIds: [sportLeagueSeason.sportLeagueId] }],
      openContests: [usedContest],
      fullestOpenContest: usedContest,
      capUsage: { ENTRIES_PER_CONTEST: 2, SPORTS_LEAGUES_PER_YEAR: 1 },
      plansBelowUse: { ENTRIES_PER_CONTEST: [], SPORTS_LEAGUES_PER_YEAR: [] },
    });
    // What each move would do comes with it (#3134): Free is lower and hides the championship,
    // and Platinum, not offered yet, is one a commissioner may not pick.
    expect(usage.planChanges.find((change) => change.plan === LeaguePlan.FREE)).toMatchObject({ isUpgrade: false, selectable: true, contestsOverEntries: [] });
    expect(usage.planChanges.find((change) => change.plan === LeaguePlan.FREE)?.hiddenFeatures).toContain(PlanFeature.CHAMPIONSHIP);
    expect(usage.planChanges.find((change) => change.plan === LeaguePlan.PLATINUM)).toMatchObject({ isUpgrade: true, selectable: false, hiddenFeatures: [] });

    // A member of the league, not a commissioner, never sees the plan or what it uses.
    const member = await buildRegisteredUser({ displayName: 'Usage Member' });
    const invite = expectDefined((await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } })).data);
    const joined = await acceptInvitation({ client: member.client, body: { inviteCode: invite.invitation.inviteCode } });
    expect(expectMatchesSchema(AcceptInvitationResponseSchema, joined.data).membership.userId).toBe(member.userId);
    expect((await getLeaguePlanUsage({ throwOnError: false, client: member.client, path: { id: league.id } })).response?.status).toBe(403);
  });
});
