import {
  acceptInvitation,
  confirmLeagueSetupSettings,
  dismissLeagueSetupGuide,
  generateInviteLink,
  getLeagueSetupGuide,
  listSportLeagues,
  sendLeagueInvitations,
  updateLeagueEventEmailSettings,
  updateLeagueChampionshipSettings,
} from '@poolmaster/contract/sdk';
import { LeagueSetupStep, LeagueSetupStepDoneBy } from '@poolmaster/shared/domain';
import { LeagueResponseSchema, LeagueSetupGuideResponseSchema } from '@poolmaster/shared/dto';
import { buildLeagueWithCommissioner, buildRegisteredUser } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { ALL_CONTESTS_PROFILE, STANDARD_PROFILE } from '../support/points-profiles';

// A new league's setup guide (#2705, #2709, #2667) through the real routes: a commissioner sees
// five steps none done, each step changes as they invite, pick a favorite sport, switch cups off,
// make a join link and confirm settings, a member who joins shows as joined, and dismissing hides
// the guide. A plain member is refused.

const RUN = `setup-guide-${Date.now()}`;

afterAll(async () => {
  await cleanupFunctionalData();
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: league setup guide (#2705)', () => {
  it('shows a new league\'s commissioner five steps, marks invite, favorites, championships and settings done as they happen, counts a joined member, and hides the guide once dismissed, refusing a plain member', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Guide Starter', leagueName: `First Run ${RUN}` });

    const fresh = await getLeagueSetupGuide({ throwOnError: false, client: commissioner.client, path: { id: league.id } });
    expect(fresh.response?.status).toBe(200);
    const freshGuide = LeagueSetupGuideResponseSchema.parse(expectDefined(fresh.data)).guide;
    expect(freshGuide.isShown).toBe(true);
    expect(freshGuide.steps.map((step) => [step.step, step.isDone])).toEqual([
      [LeagueSetupStep.INVITE_MEMBERS, false],
      [LeagueSetupStep.CHOOSE_FAVORITES, false],
      [LeagueSetupStep.CHOOSE_CHAMPIONSHIPS, false],
      [LeagueSetupStep.REVIEW_SETTINGS, false],
      [LeagueSetupStep.CREATE_CONTEST, false],
    ]);

    await sendLeagueInvitations({ client: commissioner.client, path: { id: league.id }, body: { emails: [`a-${RUN}@functional.test`, `b-${RUN}@functional.test`] } });
    const invited = LeagueSetupGuideResponseSchema.parse(expectDefined((await getLeagueSetupGuide({ client: commissioner.client, path: { id: league.id } })).data)).guide;
    expect(invited.steps[0]).toEqual({ step: LeagueSetupStep.INVITE_MEMBERS, isDone: true, doneBy: LeagueSetupStepDoneBy.EMAILS_INVITED });

    const sportLeague = expectDefined(expectDefined((await listSportLeagues({ client: commissioner.client })).data).sportLeagues.find((entry) => entry.isActive));
    await updateLeagueEventEmailSettings({ client: commissioner.client, path: { id: league.id }, body: { favoriteSportLeagueIds: [sportLeague.id], eventEmailDelivery: 'PER_EVENT' } });
    const favored = LeagueSetupGuideResponseSchema.parse(expectDefined((await getLeagueSetupGuide({ client: commissioner.client, path: { id: league.id } })).data)).guide;
    expect(favored.steps[1]).toEqual({ step: LeagueSetupStep.CHOOSE_FAVORITES, isDone: true, doneBy: LeagueSetupStepDoneBy.FAVORITES_CHOSEN });

    const switched = await updateLeagueChampionshipSettings({ throwOnError: false, client: commissioner.client, path: { id: league.id }, body: { championshipSwitch: 'ON', cupsSwitch: 'OFF', cupName: 'First Run Cup', pointsSource: 'PROFILE', platformPointsProfileId: STANDARD_PROFILE.id, platformChampionshipProfileId: ALL_CONTESTS_PROFILE.id, hallOfLameVisible: true } });
    expect(switched.response?.status).toBe(200);
    const switchedLeague = LeagueResponseSchema.parse(expectDefined(switched.data)).league;
    expect(switchedLeague).toMatchObject({ championshipSwitch: 'ON', cupsSwitch: 'OFF' });
    expect(switchedLeague.planEntitlements.switchedOff).toEqual(['CUP_STANDINGS', 'TROPHY_SHELF']);

    const member = await buildRegisteredUser({ displayName: 'Guide Joiner' });
    const link = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
    await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(link.data).invitation.inviteCode } });

    const confirmed = await confirmLeagueSetupSettings({ throwOnError: false, client: commissioner.client, path: { id: league.id } });
    expect(confirmed.response?.status).toBe(200);
    const confirmedGuide = LeagueSetupGuideResponseSchema.parse(expectDefined(confirmed.data)).guide;
    expect(confirmedGuide.steps.slice(0, 4)).toEqual([
      { step: LeagueSetupStep.INVITE_MEMBERS, isDone: true, doneBy: LeagueSetupStepDoneBy.MEMBERS_JOINED },
      { step: LeagueSetupStep.CHOOSE_FAVORITES, isDone: true, doneBy: LeagueSetupStepDoneBy.FAVORITES_CHOSEN },
      { step: LeagueSetupStep.CHOOSE_CHAMPIONSHIPS, isDone: true, doneBy: LeagueSetupStepDoneBy.CHAMPIONSHIPS_CHOSEN },
      { step: LeagueSetupStep.REVIEW_SETTINGS, isDone: true, doneBy: LeagueSetupStepDoneBy.SETTINGS_CONFIRMED },
    ]);
    expect(confirmedGuide.isShown).toBe(true);

    const byMember = await dismissLeagueSetupGuide({ throwOnError: false, client: member.client, path: { id: league.id } });
    expect(byMember.response?.status).toBe(403);
    expect((await getLeagueSetupGuide({ throwOnError: false, client: member.client, path: { id: league.id } })).response?.status).toBe(403);

    const dismissed = await dismissLeagueSetupGuide({ throwOnError: false, client: commissioner.client, path: { id: league.id } });
    expect(dismissed.response?.status).toBe(200);
    expect(LeagueSetupGuideResponseSchema.parse(expectDefined(dismissed.data)).guide.isShown).toBe(false);
  });
});
