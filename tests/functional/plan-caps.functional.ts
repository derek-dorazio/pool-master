import {
  acceptInvitation,
  addEventParticipants,
  autoAssignEventSlotPrices,
  autoAssignEventSlotTiers,
  createContest,
  createParticipant,
  enterContest,
  generateInviteLink,
  getLeaguePlanUsage,
  getSettingsGroup,
  listContestConfigTemplates,
  listSportLeagues,
  listSportLeaguesUsed,
  getEvent,
  releaseEvent,
  updateLeaguePlan,
  updateSettingsGroup,
} from '@poolmaster/shared/generated/hey-api';
import { LeaguePlan, ContestType, PlanFeature, Sport } from '@poolmaster/shared/domain';
import { LeagueMembershipResponseSchema, LeaguePlanUsageResponseSchema, SportLeaguesUsedResponseSchema } from '@poolmaster/shared/dto';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { buildLeagueWithCommissioner, buildRegisteredUser, promoteToRootAdmin, seedContestFixture, createTestEvent } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { standardPricingFor } from './standard-pricing';
import { setFieldRows } from './field-rows';
import { tierSetSlotPath } from './tier-set-slot';
import { CLOSED_ON_DEFAULTS } from '../support/points-profiles';
import { ensureChampionshipYears } from '../support/championship-years';

// A plan's caps end to end (#947). With Free's sports leagues a year saved as one, a league's 2099
// contests may be in one sports league: its first men's Majors contest is made, a women's one is
// refused, and a second men's one is made. Once the league's year is closed (#2021), no further contest is
// made in it. The plan settings go back to their defaults after. A Free contest takes 20 entries and refuses the 21st, which goes in once the league moves
// up to Pro.

const RUN = `plan-caps-${Date.now()}`;
const SEASON = 2099;
const RUNNERS = ['Kiplimo', 'Lemma', 'Kipruto', 'Tola'];

const created = { sportEventIds: new Set<string>(), participantIds: new Set<string>() };

async function cleanup(): Promise<void> {
  const db = getFunctionalPrisma();
  const eventIds = [...created.sportEventIds];
  if (eventIds.length) {
    await db.sportEventSlotParticipantValuation.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventParticipant.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventRound.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventSlotTier.deleteMany({ where: { slot: { sportEventId: { in: eventIds } } } });
    await db.sportEvent.deleteMany({ where: { id: { in: eventIds } } });
  }
  if (created.participantIds.size) {
    await db.participant.deleteMany({ where: { id: { in: [...created.participantIds] } } });
  }
}

afterAll(async () => {
  await cleanupFunctionalData();
  await cleanup();
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: plan caps (#947)', () => {
  it('refuses a cap that falls as the plan rises with 400 SETTINGS_INVALID naming the cell, so the Plans page can show it there', async () => {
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

    expect(refused.response?.status).toBe(400);
    const error = expectDefined(refused.error).error;
    expect(error.code).toBe('SETTINGS_INVALID');
    expect(error.details).toEqual([expect.objectContaining({ path: ['caps', 'ENTRIES_PER_CONTEST', LeaguePlan.PRO] })]);
  });

  it('lets a league on a plan with one sports league a year make contests in it, refusing a second with 409 and listing the one used, answering which offered sports leagues are over the cap, and refuses any contest once its championship year is closed, which the Plan page then stops counting', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Caps Director' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    const runningLeagues = expectDefined((await listSportLeagues({ client: a, query: { sport: Sport.RUNNING } })).data).sportLeagues;
    const majorsMen = expectDefined(runningLeagues.find((league) => league.name === 'World Marathon Majors (men)'));
    const majorsWomen = expectDefined(runningLeagues.find((league) => league.name === 'World Marathon Majors (women)'));
    const runnerIds: string[] = [];
    for (const runner of RUNNERS) {
      const id = expectDefined((await createParticipant({ client: a, body: { sportLeagueId: majorsMen.id, participantType: 'INDIVIDUAL', name: `${runner} ${RUN}` } })).data).participant.id;
      created.participantIds.add(id);
      runnerIds.push(id);
    }

    /** A released race in `sportLeagueId` with the four runners, one to a tier. */
    const releaseRace = async (sportLeagueId: string, name: string, startDate: string) => {
      const eventId = expectDefined((await createTestEvent({
        client: a,
        body: { sportLeagueId: sportLeagueId, championshipYear: SEASON, name: `${name} ${RUN}`, startDate, autoLifecycleEnabled: false },
      })).data).event.id;
      created.sportEventIds.add(eventId);
      await addEventParticipants({ client: a, path: { eventId }, body: { participantIds: runnerIds } });
      await setFieldRows({
        client: a,
        path: { eventId },
        body: { rows: RUNNERS.map((runner, index) => ({ playerName: `${runner} ${RUN}`, ranking: index + 1, seedNumber: index + 1 })) },
      });
      await autoAssignEventSlotTiers({ client: a, path: await tierSetSlotPath(a, eventId), body: { tierSize: 1 } });
      await autoAssignEventSlotPrices({ client: a, path: await tierSetSlotPath(a, eventId), body: await standardPricingFor(a) });
      await releaseEvent({ client: a, path: { eventId } });
      expect((await getEvent({ client: a, path: { eventId } })).data.event.status).toBe('SCHEDULED');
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
      const templateFor = async (sportLeagueId: string, templateKey: string) => expectDefined(expectDefined((await listContestConfigTemplates({
        client: commissioner.client,
        query: { sportLeagueId },
      })).data).templates.find((template) => template.templateKey === templateKey)).id;
      const menTemplate = await templateFor(majorsMen.id, 'wmm-men-tiered-top-10');
      const womenTemplate = await templateFor(majorsWomen.id, 'wmm-women-tiered-top-10');
      const create = (name: string, eventId: string, templateId: string) => createContest({
        throwOnError: false,
        client: commissioner.client,
        path: { id: league.id },
        body: { name: `${name} ${RUN}`, sportEventIds: [eventId], contestType: ContestType.TIERED, templateId },
      });
      // Create contest offers both sports leagues; the API says which a new contest would put over the cap.
      const used = async () => SportLeaguesUsedResponseSchema.parse(expectDefined((await listSportLeaguesUsed({
        client: commissioner.client,
        path: { id: league.id },
        query: { championshipYear: SEASON, sportLeagueIds: [majorsMen.id, majorsWomen.id] },
      })).data));

      expect(await used()).toEqual({ championshipYear: SEASON, sportLeagueIds: [], overCapSportLeagueIds: [] });
      const harbour = await releaseRace(majorsMen.id, 'Harbour Marathon', `${SEASON}-04-19T13:30:00.000Z`);
      expect((await create('Harbour Picks', harbour, menTemplate)).response?.status).toBe(201);
      // The year now uses Free's one: the women's majors would go over it, the men's never.
      expect(await used()).toEqual({ championshipYear: SEASON, sportLeagueIds: [majorsMen.id], overCapSportLeagueIds: [majorsWomen.id] });

      const ridge = await releaseRace(majorsWomen.id, 'Ridge Marathon', `${SEASON}-05-03T13:30:00.000Z`);
      const refused = await create('Ridge Picks', ridge, womenTemplate);
      expect(refused.response?.status).toBe(409);
      expect(refused.error?.error.code).toBe('PLAN_SPORTS_LEAGUE_LIMIT_REACHED');

      const valley = await releaseRace(majorsMen.id, 'Valley Marathon', `${SEASON}-10-11T13:30:00.000Z`);
      expect((await create('Valley Picks', valley, menTemplate)).response?.status).toBe(201);
      expect(await used()).toEqual({ championshipYear: SEASON, sportLeagueIds: [majorsMen.id], overCapSportLeagueIds: [majorsWomen.id] });
      // The Plan page counts each open championship year, read from the contests, never the clock.
      expect(LeaguePlanUsageResponseSchema.parse(expectDefined((await getLeaguePlanUsage({ client: commissioner.client, path: { id: league.id } })).data)).years)
        .toEqual([{ championshipYear: SEASON, sportLeagueIds: [majorsMen.id] }]);

      // A member may not read the usage; it is the commissioner's Create contest counter.
      const member = await buildRegisteredUser({ displayName: 'Cap Bystander' });
      expect((await listSportLeaguesUsed({ throwOnError: false, client: member.client, path: { id: league.id }, query: { championshipYear: SEASON } })).response?.status).toBe(403);

      // Once the league's 2099 championship year is closed, as the year close job leaves it (#2021),
      // a contest is still made in it: a contest is never refused for its year (#2657).
      await ensureChampionshipYears(getFunctionalPrisma(), [SEASON]);
      await getFunctionalPrisma().leagueChampionshipYear.create({ data: { leagueId: league.id, championshipYear: SEASON, closedAt: new Date(), ...CLOSED_ON_DEFAULTS } });
      const late = await releaseRace(majorsMen.id, 'Late Marathon', `${SEASON}-11-01T13:30:00.000Z`);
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
    expect(expectMatchesSchema(LeagueMembershipResponseSchema, joined.data).membership.userId).toBe(member.userId);
    expect((await getLeaguePlanUsage({ throwOnError: false, client: member.client, path: { id: league.id } })).response?.status).toBe(403);
  });
});
