/**
 * A new league's setup guide (#2705): each step is worked out from the league's own rows, the
 * settings step and the guide's dismissal are written once, and the guide shows until every step
 * is done or a commissioner dismisses it.
 */
import type { LeagueSetupFacts, LeagueSetupGuideRepository } from '@poolmaster/shared/db';
import { LeagueStatus, LeagueSetupStep, LeagueSetupStepDoneBy } from '@poolmaster/shared/domain';
import { LeagueSetupGuideService } from '../../../packages/core-api/src/modules/leagues/setup-guide-service';
import { LeagueNotFoundError } from '../../../packages/core-api/src/modules/leagues/service';

const NEW_LEAGUE: LeagueSetupFacts = {
  status: LeagueStatus.ACTIVE,
  activeMemberCount: 1,
  emailInvitationCount: 0,
  hasJoinLink: false,
  hasContest: false,
  favoriteCount: 0,
  championshipsChosenAt: null,
  settingsReviewedAt: null,
  dismissedAt: null,
};

function setup(initial: Partial<LeagueSetupFacts> | null = {}) {
  const rows = new Map<string, LeagueSetupFacts>();
  if (initial) rows.set('league-1', { ...NEW_LEAGUE, ...initial });
  const guides: LeagueSetupGuideRepository = {
    readFacts: async (leagueId) => rows.get(leagueId) ?? null,
    markSettingsReviewed: async (leagueId, at) => {
      const row = rows.get(leagueId);
      if (row && !row.settingsReviewedAt) rows.set(leagueId, { ...row, settingsReviewedAt: at });
    },
    markDismissed: async (leagueId, at) => {
      const row = rows.get(leagueId);
      if (row && !row.dismissedAt) rows.set(leagueId, { ...row, dismissedAt: at });
    },
  };
  let clock = new Date('2026-12-07T03:00:00Z');
  const service = new LeagueSetupGuideService({ guides, now: () => clock });
  return { rows, service, tick: (at: string) => { clock = new Date(at); } };
}

describe('LeagueSetupGuideService', () => {
  it('shows a brand-new league its five steps in order, none done', async () => {
    const { service } = setup();
    const guide = await service.read('league-1');
    expect(guide).toEqual({
      isShown: true,
      steps: [
        { step: LeagueSetupStep.INVITE_MEMBERS, isDone: false, doneBy: null, count: null },
        { step: LeagueSetupStep.CHOOSE_FAVORITES, isDone: false, doneBy: null, count: null },
        { step: LeagueSetupStep.CHOOSE_CHAMPIONSHIPS, isDone: false, doneBy: null, count: null },
        { step: LeagueSetupStep.REVIEW_SETTINGS, isDone: false, doneBy: null, count: null },
        { step: LeagueSetupStep.CREATE_CONTEST, isDone: false, doneBy: null, count: null },
      ],
    });
  });

  it('marks the invite step done by members who joined first, then by email invitations sent, then by a join link made, with a count for the first two', async () => {
    const joined = await setup({ activeMemberCount: 4, emailInvitationCount: 2, hasJoinLink: true }).service.read('league-1');
    expect(joined.steps[0]).toEqual({ step: LeagueSetupStep.INVITE_MEMBERS, isDone: true, doneBy: LeagueSetupStepDoneBy.MEMBERS_JOINED, count: 3 });
    const invited = await setup({ emailInvitationCount: 2, hasJoinLink: true }).service.read('league-1');
    expect(invited.steps[0]).toEqual({ step: LeagueSetupStep.INVITE_MEMBERS, isDone: true, doneBy: LeagueSetupStepDoneBy.EMAILS_INVITED, count: 2 });
    const linked = await setup({ hasJoinLink: true }).service.read('league-1');
    expect(linked.steps[0]).toEqual({ step: LeagueSetupStep.INVITE_MEMBERS, isDone: true, doneBy: LeagueSetupStepDoneBy.JOIN_LINK_READY, count: null });
  });

  it('marks the favorites step done once the league has a favorite sport league, with how many', async () => {
    const guide = await setup({ favoriteCount: 2 }).service.read('league-1');
    expect(guide.steps[1]).toEqual({ step: LeagueSetupStep.CHOOSE_FAVORITES, isDone: true, doneBy: LeagueSetupStepDoneBy.FAVORITES_CHOSEN, count: 2 });
  });

  it('marks the championships step done once a commissioner saved the championship and cups switches', async () => {
    const guide = await setup({ championshipsChosenAt: new Date() }).service.read('league-1');
    expect(guide.steps[2]).toEqual({ step: LeagueSetupStep.CHOOSE_CHAMPIONSHIPS, isDone: true, doneBy: LeagueSetupStepDoneBy.CHAMPIONSHIPS_CHOSEN, count: null });
  });

  it('marks the contest step done by any contest in the league, a Set up draft included', async () => {
    const guide = await setup({ hasContest: true }).service.read('league-1');
    expect(guide.steps[4]).toEqual({ step: LeagueSetupStep.CREATE_CONTEST, isDone: true, doneBy: LeagueSetupStepDoneBy.CONTEST_SET_UP, count: null });
  });

  it('records the settings confirmation once, keeping the first time when a second commissioner confirms again', async () => {
    const { rows, service, tick } = setup();
    const guide = await service.confirmSettings('league-1');
    expect(guide.steps[3]).toEqual({ step: LeagueSetupStep.REVIEW_SETTINGS, isDone: true, doneBy: LeagueSetupStepDoneBy.SETTINGS_CONFIRMED, count: null });
    tick('2026-12-08T03:00:00Z');
    await service.confirmSettings('league-1');
    expect(rows.get('league-1')?.settingsReviewedAt).toEqual(new Date('2026-12-07T03:00:00Z'));
  });

  it('stops showing the guide once every step is done', async () => {
    const guide = await setup({ hasJoinLink: true, hasContest: true, favoriteCount: 1, championshipsChosenAt: new Date(), settingsReviewedAt: new Date() }).service.read('league-1');
    expect(guide.isShown).toBe(false);
    expect(guide.steps.every((step) => step.isDone)).toBe(true);
  });

  it('stops showing the guide for good once a commissioner dismisses it, with steps still to do', async () => {
    const { rows, service, tick } = setup();
    const guide = await service.dismiss('league-1');
    expect(guide.isShown).toBe(false);
    expect(guide.steps.some((step) => step.isDone)).toBe(false);
    tick('2026-12-08T03:00:00Z');
    await service.dismiss('league-1');
    expect(rows.get('league-1')?.dismissedAt).toEqual(new Date('2026-12-07T03:00:00Z'));
  });

  it('never shows the guide for an inactive league, and refuses to change it there with LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE', async () => {
    const { rows, service } = setup({ status: LeagueStatus.INACTIVE });
    expect((await service.read('league-1')).isShown).toBe(false);
    await expect(service.confirmSettings('league-1')).rejects.toMatchObject({ code: 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE' });
    await expect(service.dismiss('league-1')).rejects.toMatchObject({ code: 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE' });
    expect(rows.get('league-1')).toMatchObject({ settingsReviewedAt: null, dismissedAt: null });
  });

  it('answers a missing league as not found', async () => {
    const { service } = setup(null);
    await expect(service.read('league-1')).rejects.toBeInstanceOf(LeagueNotFoundError);
    await expect(service.dismiss('league-1')).rejects.toBeInstanceOf(LeagueNotFoundError);
  });
});
