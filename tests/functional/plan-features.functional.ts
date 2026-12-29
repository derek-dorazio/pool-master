import {
  getChampionship,
  getCupSquadPoints,
  getHistorySummary,
  getSquadHistory,
  getSquadRecurringContests,
  getSquadYear,
  listCups,
  listLeagueSquads,
  listPerpetualTrophies,
  listRecords,
  listYearContests,
  listYearFinishedContests,
  updateLeagueChampionshipSettings,
  updateLeaguePlan,
} from '@poolmaster/contract/sdk';
import { LeaguePlan, PlanFeature } from '@poolmaster/shared/domain';
import { CUP_CONTESTS_PROFILE } from '../support/points-profiles';
import { SquadYearResponseSchema, type UpdateLeagueChampionshipSettingsRequest } from '@poolmaster/shared/dto';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import { buildLeagueWithCommissioner, buildRegisteredUser, promoteToRootAdmin } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { CLOSED_YEAR_ROW } from '../support/points-profiles';
import { z } from 'zod';

// Hiding features by plan end to end (#948): on Free, every championship, cup and history route
// answers 403 PLAN_FEATURE_NOT_INCLUDED naming the feature it lacks, while contest results stay
// open. Pro opens the championship, cups, trophies and past years but not All years or the
// record book. A root admin is held to the league's plan too. Up on Premium, everything opens
// again: nothing was deleted.

afterAll(async () => {
  await cleanupFunctionalData();
  await disconnectFunctionalPrisma();
});

// Any open championship year: the gates follow the league's closed years (#2021), never the clock.
const YEAR = 2026;
const UNKNOWN_CUP = '00000000-0000-4000-8000-000000000948';

/** The status of a response, and the feature a 403 names. */
function outcome(result: { response?: Response; error: unknown }) {
  if (result.response?.status !== 403) {
    return { status: result.response?.status };
  }
  const envelope = zErrorEnvelope.parse(result.error);
  return { status: 403, code: envelope.error.code, feature: z.object({ feature: z.string() }).partial().safeParse(envelope.error.details).data?.feature };
}

function locked(feature: PlanFeature) {
  return { status: 403, code: 'PLAN_FEATURE_NOT_INCLUDED', feature };
}

describe('SDK Functional: features hidden by plan (#948)', () => {
  it('refuses each championship, cup and history view the league\'s plan lacks, keeps contest results open, and opens everything again on Premium', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Plan Gatekeeper', leagueName: 'Plan Gates' });
    const client = commissioner.client;
    const path = { id: league.id };
    const squadId = expectDefined(expectDefined((await listLeagueSquads({ client, path })).data).squads[0]).id;
    // Last year is closed, as the year close job leaves it (#2021): reading it needs PAST_YEARS.
    await getFunctionalPrisma().leagueChampionshipYear.create({ data: { leagueId: league.id, championshipYear: YEAR - 1, closedAt: new Date(), ...CLOSED_YEAR_ROW } });
    const moveTo = async (plan: LeaguePlan) => {
      expect((await updateLeaguePlan({ throwOnError: false, client, path, body: { plan } })).response?.status).toBe(200);
    };
    // Everything the Championship settings page saves, as the league holds it, with what one save changes.
    const saveSettings = async (changes: Partial<UpdateLeagueChampionshipSettingsRequest>) => {
      const held = await getFunctionalPrisma().league.findUniqueOrThrow({
        where: { id: league.id },
        select: { championshipSwitch: true, cupsSwitch: true, cupName: true, platformPointsProfileId: true, platformChampionshipProfileId: true, hallOfLameVisible: true },
      });
      return outcome(await updateLeagueChampionshipSettings({ throwOnError: false, client, path, body: { ...held, customPoints: null, ...changes } }));
    };
    const views = async (as = client) => ({
      championship: outcome(await getChampionship({ throwOnError: false, client: as, path: { id: league.id, year: YEAR } })),
      lastYearsChampionship: outcome(await getChampionship({ throwOnError: false, client: as, path: { id: league.id, year: YEAR - 1 } })),
      cups: outcome(await listCups({ throwOnError: false, client: as, path, query: { championshipYear: YEAR } })),
      lastYearsCups: outcome(await listCups({ throwOnError: false, client: as, path, query: { championshipYear: YEAR - 1 } })),
      // A squad's points in a cup take the cup's gates: CUP_STANDINGS, then PAST_YEARS for a cup of
      // a closed year (#961, read from the cup's own Season). Past the gates, a cup the league does
      // not have answers 404.
      squadPoints: outcome(await getCupSquadPoints({ throwOnError: false, client: as, path: { id: league.id, cupId: UNKNOWN_CUP, squadId } })),
      trophies: outcome(await listPerpetualTrophies({ throwOnError: false, client: as, path })),
      squadHistory: outcome(await getSquadHistory({ throwOnError: false, client: as, path: { id: league.id, squadId } })),
      squadRecurringContests: outcome(await getSquadRecurringContests({ throwOnError: false, client: as, path: { id: league.id, squadId } })),
      summary: outcome(await getHistorySummary({ throwOnError: false, client: as, path })),
      records: outcome(await listRecords({ throwOnError: false, client: as, path })),
      finishedContests: outcome(await listYearFinishedContests({ throwOnError: false, client: as, path, query: { year: YEAR } })),
      contestResults: outcome(await listYearContests({ throwOnError: false, client: as, path, query: { year: YEAR } })),
    });

    // --- Free: only contest results ----------------------------------------------------------
    await moveTo(LeaguePlan.FREE);
    expect(await views()).toEqual({
      championship: locked(PlanFeature.CHAMPIONSHIP),
      lastYearsChampionship: locked(PlanFeature.CHAMPIONSHIP),
      cups: locked(PlanFeature.CUP_STANDINGS),
      lastYearsCups: locked(PlanFeature.CUP_STANDINGS),
      squadPoints: locked(PlanFeature.CUP_STANDINGS),
      trophies: locked(PlanFeature.TROPHY_SHELF),
      squadHistory: locked(PlanFeature.TROPHY_SHELF),
      squadRecurringContests: locked(PlanFeature.TROPHY_SHELF),
      summary: locked(PlanFeature.ALL_TIME_SUMMARY),
      records: locked(PlanFeature.RECORD_BOOK),
      finishedContests: { status: 200 },
      contestResults: { status: 200 },
    });
    // The settings save as they stand, so the page always opens; changing one the plan lacks is refused.
    expect(await saveSettings({})).toEqual({ status: 200 });
    expect(await saveSettings({ championshipSwitch: 'OFF' })).toEqual(locked(PlanFeature.CHAMPIONSHIP));
    expect(await saveSettings({ cupsSwitch: 'OFF' })).toEqual(locked(PlanFeature.CUP_STANDINGS));
    expect(await saveSettings({ cupName: 'Forged Cup' })).toEqual(locked(PlanFeature.CUP_SETTINGS));
    expect(await saveSettings({ platformPointsProfileId: null, customPoints: [{ place: 1, points: 9 }] })).toEqual(locked(PlanFeature.CUP_SETTINGS));
    expect(await saveSettings({ platformChampionshipProfileId: CUP_CONTESTS_PROFILE.id })).toEqual(locked(PlanFeature.CUP_SETTINGS));
    expect(await saveSettings({ hallOfLameVisible: false })).toEqual(locked(PlanFeature.RECORD_BOOK));
    // The squad page keeps its contests; its championship and cup rows are hidden, not refused.
    const freeSquadYear = await getSquadYear({ client, path: { id: league.id, squadId }, query: { year: YEAR } });
    expect(SquadYearResponseSchema.parse(expectDefined(freeSquadYear.data)).squadYear).toMatchObject({ championship: null, cups: [] });
    expect(outcome(await getSquadYear({ throwOnError: false, client, path: { id: league.id, squadId }, query: { year: YEAR - 1 } })))
      .toEqual(locked(PlanFeature.PAST_YEARS));

    // A root admin outside the league sees what its members see.
    const admin = await buildRegisteredUser({ displayName: 'Plan Gate Admin' });
    await promoteToRootAdmin(admin);
    expect((await views(admin.client)).championship).toEqual(locked(PlanFeature.CHAMPIONSHIP));

    // --- Pro: championships, cups, trophies and past years; not All years or the record book --
    await moveTo(LeaguePlan.PRO);
    expect(await views()).toEqual({
      championship: { status: 200 },
      lastYearsChampionship: { status: 200 },
      cups: { status: 200 },
      lastYearsCups: { status: 200 },
      squadPoints: { status: 404 },
      trophies: { status: 200 },
      squadHistory: { status: 200 },
      squadRecurringContests: { status: 200 },
      summary: locked(PlanFeature.ALL_TIME_SUMMARY),
      records: locked(PlanFeature.RECORD_BOOK),
      finishedContests: { status: 200 },
      contestResults: { status: 200 },
    });
    // Championship settings save, but the Hall of Lame switch belongs to the record book.
    expect(await saveSettings({ cupName: 'Gate Cup' })).toEqual({ status: 200 });
    expect(await saveSettings({ hallOfLameVisible: false })).toEqual(locked(PlanFeature.RECORD_BOOK));

    // --- Premium: everything again, the all-years summary and record book included -------------
    await moveTo(LeaguePlan.PREMIUM);
    const premium = await views();
    expect(Object.values(premium).filter((view) => view.status === 403)).toEqual([]);
    expect(await saveSettings({ hallOfLameVisible: false })).toEqual({ status: 200 });
  });
});
