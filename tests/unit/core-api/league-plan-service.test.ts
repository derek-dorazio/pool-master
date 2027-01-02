import { LeagueStatus, LeaguePlan, LeaguePlanChangeReason } from '@poolmaster/shared/domain';
import { LeaguePlanService, type LeaguePlanServiceDeps } from '../../../packages/core-api/src/modules/plans/league-plan-service';
import { PLAN_SETTINGS } from '../../../packages/core-api/src/modules/plans/plan-settings';
import { inMemoryLeagueWorld } from '../../support/in-memory-league-world';
import { createPlanEntitlements } from '../../../packages/core-api/src/modules/plans/wiring';
import { PLAN_DEFINITION_PORTS } from '../../support/plan-entitlements';

// Choosing a plan (#945): any commissioner or root admin moves a league to a plan, at once, logged;
// only a root admin to one not offered yet (#986). Extending a gifted plan (#986): a root admin moves
// renewal dates out, never earlier, logged. Once a league's date passes, it moves to Free, logged.

const NOW = new Date('2026-10-24T15:00:00.000Z');

function planEntitlements() {
  return createPlanEntitlements({ leagues: { findById: async () => null }, ...PLAN_DEFINITION_PORTS }, () => PLAN_SETTINGS.defaults('test'));
}

function setup(leagues?: LeaguePlanServiceDeps['leagues']) {
  const world = inMemoryLeagueWorld();
  const service = new LeaguePlanService({ leagues: leagues ?? world.leagues, planEntitlements: planEntitlements(), now: () => NOW });
  const user = world.addUser();
  const commissioner = { userId: user.id, isRootAdmin: false };
  const rootAdmin = { userId: user.id, isRootAdmin: true };
  return { world, service, commissioner, rootAdmin };
}

describe('LeaguePlanService.saveAsRootAdmin: one Customers › Leagues save (#3132)', () => {
  it('moves the plan and then extends the gifted plan, answering the league as both leave it', async () => {
    const { world, service, rootAdmin } = setup();
    const league = world.addLeague({ plan: LeaguePlan.PRO });

    const saved = await service.saveAsRootAdmin(league.id, { plan: LeaguePlan.PREMIUM, extendRenewalMonths: 6 }, rootAdmin.userId);

    expect(saved.plan).toBe(LeaguePlan.PREMIUM);
    expect(saved.planRenewsAt).toEqual(new Date('2027-04-24T15:00:00.000Z'));
    expect(world.planChanges.map((change) => [change.fromPlan, change.toPlan])).toEqual([[LeaguePlan.PRO, LeaguePlan.PREMIUM]]);
  });

  it.each([
    [LeaguePlan.PRO, LeaguePlan.PLATINUM],
    [LeaguePlan.FREE, LeaguePlan.FREE],
  ])('refuses %s with an extension, which would move the league off it to the gift plan, on the plan field, changing nothing (#4617)', async (chosen, current) => {
    const { world, service, rootAdmin } = setup();
    const league = world.addLeague({ plan: current, planRenewsAt: new Date('2026-11-01T00:00:00.000Z') });

    await expect(service.saveAsRootAdmin(league.id, { plan: chosen, extendRenewalMonths: 3 }, rootAdmin.userId))
      .rejects.toMatchObject({ code: 'LEAGUE_PLAN_BELOW_PREVIEW', details: { field: 'plan' } });

    expect(await world.leagues.findById(league.id)).toMatchObject({ plan: current, planRenewsAt: new Date('2026-11-01T00:00:00.000Z') });
    expect([world.planChanges, world.planRenewalChanges]).toEqual([[], []]);
  });

  it('only extends when no plan is sent, logging no plan change', async () => {
    const { world, service, rootAdmin } = setup();
    const league = world.addLeague({ plan: LeaguePlan.PREMIUM, planRenewsAt: new Date('2026-11-01T00:00:00.000Z') });

    const saved = await service.saveAsRootAdmin(league.id, { extendRenewalMonths: 3 }, rootAdmin.userId);

    expect(saved.planRenewsAt).toEqual(new Date('2027-01-24T15:00:00.000Z'));
    expect(world.planChanges.filter((change) => change.changeReason === LeaguePlanChangeReason.CHOSEN)).toEqual([]);
  });

  it('answers the league unchanged when the save sends nothing, and 404 LEAGUE_NOT_FOUND for a missing league', async () => {
    const { world, service, rootAdmin } = setup();
    const league = world.addLeague({ plan: LeaguePlan.PRO });

    await expect(service.saveAsRootAdmin(league.id, {}, rootAdmin.userId)).resolves.toMatchObject({ id: league.id, plan: LeaguePlan.PRO });
    await expect(service.saveAsRootAdmin('missing', {}, rootAdmin.userId)).rejects.toMatchObject({ code: 'LEAGUE_NOT_FOUND' });
  });

  it('lets a root admin pick a plan commissioners cannot pick yet', async () => {
    const { world, service, rootAdmin } = setup();
    const league = world.addLeague({ plan: LeaguePlan.PRO });

    await expect(service.saveAsRootAdmin(league.id, { plan: LeaguePlan.PLATINUM }, rootAdmin.userId)).resolves.toMatchObject({ plan: LeaguePlan.PLATINUM });
  });
});

describe('LeaguePlanService', () => {
  it('moves the league to the chosen plan at once and logs who changed it from which plan', async () => {
    const { world, service, commissioner } = setup();
    const league = world.addLeague();

    const updated = await service.changePlan(league.id, LeaguePlan.FREE, commissioner);

    expect(updated.plan).toBe(LeaguePlan.FREE);
    expect((await world.leagues.findById(league.id))?.plan).toBe(LeaguePlan.FREE);
    expect(world.planChanges).toEqual([
      { leagueId: league.id, fromPlan: LeaguePlan.PLATINUM, toPlan: LeaguePlan.FREE, changeReason: LeaguePlanChangeReason.CHOSEN, changedById: commissioner.userId },
    ]);
  });

  it('lets a league move back up to a higher plan, logging each change in order', async () => {
    const { world, service, commissioner } = setup();
    const league = world.addLeague();

    await service.changePlan(league.id, LeaguePlan.FREE, commissioner);
    const updated = await service.changePlan(league.id, LeaguePlan.PREMIUM, commissioner);

    expect(updated.plan).toBe(LeaguePlan.PREMIUM);
    expect(world.planChanges.map((change) => [change.fromPlan, change.toPlan])).toEqual([
      [LeaguePlan.PLATINUM, LeaguePlan.FREE],
      [LeaguePlan.FREE, LeaguePlan.PREMIUM],
    ]);
  });

  it('changes and logs nothing when the league is already on the chosen plan', async () => {
    const { world, service, commissioner } = setup();
    const league = world.addLeague({ plan: LeaguePlan.PRO });

    const updated = await service.changePlan(league.id, LeaguePlan.PRO, commissioner);

    expect(updated.plan).toBe(LeaguePlan.PRO);
    expect(world.planChanges).toEqual([]);
  });

  it('refuses with 409 LEAGUE_PLAN_CHANGED, changing and logging nothing, when someone else changed the plan during the change', async () => {
    const world = inMemoryLeagueWorld();
    const commissioner = { userId: world.addUser().id, isRootAdmin: false };
    const league = world.addLeague();
    // Someone else moves the league to Pro between this change's read and its write.
    const service = new LeaguePlanService({ now: () => new Date(),
      leagues: {
        ...world.leagues,
        changePlan: async (leagueId, change) => {
          await world.leagues.changePlan(leagueId, { fromPlan: LeaguePlan.PLATINUM, toPlan: LeaguePlan.PRO, changedById: 'other' });
          return world.leagues.changePlan(leagueId, change);
        },
      },
      planEntitlements: planEntitlements(),
    });

    const attempt = service.changePlan(league.id, LeaguePlan.FREE, commissioner);

    await expect(attempt).rejects.toMatchObject({ code: 'LEAGUE_PLAN_CHANGED' });
    expect((await world.leagues.findById(league.id))?.plan).toBe(LeaguePlan.PRO);
    expect(world.planChanges.map((change) => change.toPlan)).toEqual([LeaguePlan.PRO]);
  });

  it('rejects a plan change for a league that does not exist', async () => {
    const { service, commissioner } = setup();

    await expect(service.changePlan('missing-league', LeaguePlan.FREE, commissioner))
      .rejects.toMatchObject({ code: 'LEAGUE_NOT_FOUND' });
  });

  it('rejects a plan change for an inactive league, which is read-only, and logs nothing', async () => {
    const { world, service, commissioner } = setup();
    const league = world.addLeague({ status: LeagueStatus.INACTIVE });

    const attempt = service.changePlan(league.id, LeaguePlan.FREE, commissioner);

    await expect(attempt).rejects.toMatchObject({ code: 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE' });
    expect(world.planChanges).toEqual([]);
    expect((await world.leagues.findById(league.id))?.plan).toBe(LeaguePlan.PLATINUM);
  });

  it('refuses a commissioner Platinum, which is not offered yet, with 422 LEAGUE_PLAN_NOT_AVAILABLE, changing and logging nothing', async () => {
    const { world, service, commissioner } = setup();
    const league = world.addLeague({ plan: LeaguePlan.PREMIUM });

    const attempt = service.changePlan(league.id, LeaguePlan.PLATINUM, commissioner);

    await expect(attempt).rejects.toMatchObject({ code: 'LEAGUE_PLAN_NOT_AVAILABLE' });
    expect((await world.leagues.findById(league.id))?.plan).toBe(LeaguePlan.PREMIUM);
    expect(world.planChanges).toEqual([]);
  });

  it('lets a root admin move a league to Platinum, logged', async () => {
    const { world, service, rootAdmin } = setup();
    const league = world.addLeague({ plan: LeaguePlan.PREMIUM });

    const updated = await service.changePlan(league.id, LeaguePlan.PLATINUM, rootAdmin);

    expect(updated.plan).toBe(LeaguePlan.PLATINUM);
    expect(world.planChanges.map((change) => change.toPlan)).toEqual([LeaguePlan.PLATINUM]);
  });

  it('extends one league\'s gift to the chosen months from now, logging who moved it from which date to which', async () => {
    const { world, service, rootAdmin } = setup();
    const league = world.addLeague({ planRenewsAt: new Date('2027-01-10T00:00:00.000Z') });

    const updated = await service.saveAsRootAdmin(league.id, { extendRenewalMonths: 6 }, rootAdmin.userId);

    expect(updated.planRenewsAt).toEqual(new Date('2027-04-24T15:00:00.000Z'));
    expect(updated.plan).toBe(LeaguePlan.PLATINUM);
    expect(world.planRenewalChanges).toEqual([{
      leagueId: league.id,
      fromRenewsAt: new Date('2027-01-10T00:00:00.000Z'),
      toRenewsAt: new Date('2027-04-24T15:00:00.000Z'),
      changedById: rootAdmin.userId,
    }]);
  });

  it('never moves a gift earlier: a league renewing after the new date keeps it, and nothing is logged', async () => {
    const { world, service, rootAdmin } = setup();
    const league = world.addLeague({ planRenewsAt: new Date('2028-01-01T00:00:00.000Z') });

    const updated = await service.saveAsRootAdmin(league.id, { extendRenewalMonths: 1 }, rootAdmin.userId);

    expect(updated.planRenewsAt).toEqual(new Date('2028-01-01T00:00:00.000Z'));
    expect(world.planRenewalChanges).toEqual([]);
  });

  it('holds an extension at the month\'s last day as Postgres does: Aug 31 plus 6 months is Feb 28, not Mar 3', async () => {
    const world = inMemoryLeagueWorld();
    const service = new LeaguePlanService({
      leagues: world.leagues, planEntitlements: planEntitlements(), now: () => new Date('2026-08-31T15:00:00.000Z'),
    });
    const league = world.addLeague({ planRenewsAt: new Date('2026-09-01T00:00:00.000Z') });

    const updated = await service.saveAsRootAdmin(league.id, { extendRenewalMonths: 6 }, world.addUser().id);

    expect(updated.planRenewsAt).toEqual(new Date('2027-02-28T15:00:00.000Z'));
  });

  it('refuses to extend the gift of a league that does not exist', async () => {
    const { service, rootAdmin } = setup();

    await expect(service.saveAsRootAdmin('missing-league', { extendRenewalMonths: 3 }, rootAdmin.userId)).rejects.toMatchObject({ code: 'LEAGUE_NOT_FOUND' });
  });

  it('extends every gift that still runs and ends sooner, leaving ended gifts, later ones and leagues moved off the gift plan alone', async () => {
    const { world, service, rootAdmin } = setup();
    const soon = world.addLeague({ plan: LeaguePlan.PREMIUM, planRenewsAt: new Date('2026-11-01T00:00:00.000Z') });
    const leftGift = world.addLeague({ plan: LeaguePlan.PRO, planRenewsAt: new Date('2026-11-01T00:00:00.000Z') });
    const ended = world.addLeague({ planRenewsAt: new Date('2026-10-01T00:00:00.000Z') });
    const later = world.addLeague({ planRenewsAt: new Date('2027-12-01T00:00:00.000Z') });

    const result = await service.extendRunningRenewals(3, rootAdmin.userId);

    expect(result).toEqual({ extendedCount: 1, renewsAt: new Date('2027-01-24T15:00:00.000Z') });
    expect((await world.leagues.findById(soon.id))?.planRenewsAt).toEqual(new Date('2027-01-24T15:00:00.000Z'));
    expect((await world.leagues.findById(ended.id))?.planRenewsAt).toEqual(new Date('2026-10-01T00:00:00.000Z'));
    expect((await world.leagues.findById(later.id))?.planRenewsAt).toEqual(new Date('2027-12-01T00:00:00.000Z'));
    expect((await world.leagues.findById(leftGift.id))?.planRenewsAt).toEqual(new Date('2026-11-01T00:00:00.000Z'));
    expect(world.planRenewalChanges.map((change) => change.leagueId)).toEqual([soon.id]);
  });

  it('moves every league whose renewal date has passed to Free, logged as made by no one, and leaves running gifts and Free leagues alone', async () => {
    const { world, service } = setup();
    const ended = world.addLeague({ plan: LeaguePlan.PREMIUM, planRenewsAt: new Date('2026-10-24T14:59:00.000Z') });
    const endsNow = world.addLeague({ plan: LeaguePlan.PRO, planRenewsAt: NOW });
    const running = world.addLeague({ plan: LeaguePlan.PREMIUM, planRenewsAt: new Date('2026-10-24T15:01:00.000Z') });
    const alreadyFree = world.addLeague({ plan: LeaguePlan.FREE, planRenewsAt: new Date('2026-10-01T00:00:00.000Z') });

    const moved = await service.moveEndedToFree(NOW);

    expect(moved).toBe(2);
    expect((await world.leagues.findById(ended.id))?.plan).toBe(LeaguePlan.FREE);
    expect((await world.leagues.findById(endsNow.id))?.plan).toBe(LeaguePlan.FREE);
    expect((await world.leagues.findById(running.id))?.plan).toBe(LeaguePlan.PREMIUM);
    expect((await world.leagues.findById(alreadyFree.id))?.plan).toBe(LeaguePlan.FREE);
    expect(world.planChanges).toEqual([
      { leagueId: ended.id, fromPlan: LeaguePlan.PREMIUM, toPlan: LeaguePlan.FREE, changeReason: LeaguePlanChangeReason.PREVIEW_ENDED, changedById: null },
      { leagueId: endsNow.id, fromPlan: LeaguePlan.PRO, toPlan: LeaguePlan.FREE, changeReason: LeaguePlanChangeReason.PREVIEW_ENDED, changedById: null },
    ]);
  });

  it('moves an ended league to Free once, however many sweeps run', async () => {
    const { world, service } = setup();
    world.addLeague({ plan: LeaguePlan.PREMIUM, planRenewsAt: new Date('2026-10-24T14:00:00.000Z') });

    await service.moveEndedToFree(NOW);
    const again = await service.moveEndedToFree(new Date(NOW.getTime() + 5 * 60_000));

    expect(again).toBe(0);
    expect(world.planChanges).toHaveLength(1);
  });

  it('puts a league the end of its gift moved to Free back on the gift plan when its gift is extended, logged as the root admin\'s change', async () => {
    const { world, service, rootAdmin } = setup();
    const league = world.addLeague({ plan: LeaguePlan.PREMIUM, planRenewsAt: new Date('2026-10-24T14:00:00.000Z') });
    await service.moveEndedToFree(NOW);

    const updated = await service.saveAsRootAdmin(league.id, { extendRenewalMonths: 3 }, rootAdmin.userId);

    expect(updated.plan).toBe(LeaguePlan.PREMIUM);
    expect(world.planChanges.at(-1)).toEqual({
      leagueId: league.id, fromPlan: LeaguePlan.FREE, toPlan: LeaguePlan.PREMIUM, changeReason: LeaguePlanChangeReason.GIFT_RESTORED, changedById: rootAdmin.userId,
    });
  });

  it('restores the gift plan, not Pro, when a gift is extended after it ended and the commissioner then chose Pro', async () => {
    const { world, service, commissioner, rootAdmin } = setup();
    const league = world.addLeague({ plan: LeaguePlan.PREMIUM, planRenewsAt: new Date('2026-10-24T14:00:00.000Z') });
    await service.moveEndedToFree(NOW);
    await service.changePlan(league.id, LeaguePlan.PRO, commissioner);

    const updated = await service.saveAsRootAdmin(league.id, { extendRenewalMonths: 3 }, rootAdmin.userId);

    expect(updated.plan).toBe(LeaguePlan.PREMIUM);
    expect(world.planChanges.at(-1)).toEqual({
      leagueId: league.id, fromPlan: LeaguePlan.PRO, toPlan: LeaguePlan.PREMIUM, changeReason: LeaguePlanChangeReason.GIFT_RESTORED, changedById: rootAdmin.userId,
    });
  });

  it('moves a league its commissioner moved to Free up to the gift plan when a root admin extends its gift', async () => {
    const { world, service, commissioner, rootAdmin } = setup();
    const league = world.addLeague({ plan: LeaguePlan.PREMIUM });
    await service.changePlan(league.id, LeaguePlan.FREE, commissioner);

    const updated = await service.saveAsRootAdmin(league.id, { extendRenewalMonths: 12 }, rootAdmin.userId);

    expect(updated.plan).toBe(LeaguePlan.PREMIUM);
  });

  it('moves a league its commissioner moved to Free up to the gift plan when its gift is extended to a date sooner than its stored one, keeping the later date and logging no date move', async () => {
    const { world, service, commissioner, rootAdmin } = setup();
    const league = world.addLeague({ plan: LeaguePlan.PREMIUM, planRenewsAt: new Date('2027-06-01T00:00:00.000Z') });
    await service.changePlan(league.id, LeaguePlan.FREE, commissioner);

    const updated = await service.saveAsRootAdmin(league.id, { extendRenewalMonths: 3 }, rootAdmin.userId);

    expect(updated.plan).toBe(LeaguePlan.PREMIUM);
    expect(updated.planRenewsAt).toEqual(new Date('2027-06-01T00:00:00.000Z'));
    expect(world.planRenewalChanges).toEqual([]);
    expect(world.planChanges.at(-1)).toEqual({
      leagueId: league.id, fromPlan: LeaguePlan.FREE, toPlan: LeaguePlan.PREMIUM, changeReason: LeaguePlanChangeReason.GIFT_RESTORED, changedById: rootAdmin.userId,
    });
  });

  it('keeps a league above the gift plan on its own plan when its gift is extended, logging no plan change', async () => {
    const { world, service, rootAdmin } = setup();
    const league = world.addLeague({ plan: LeaguePlan.PLATINUM, planRenewsAt: new Date('2026-10-24T14:00:00.000Z') });

    const updated = await service.saveAsRootAdmin(league.id, { extendRenewalMonths: 3 }, rootAdmin.userId);

    expect(updated.plan).toBe(LeaguePlan.PLATINUM);
    expect(world.planChanges).toHaveLength(0);
  });

  it('answers a gift running only for a league on the gift plan whose renewal date is ahead: a Free league with a later date has none', () => {
    const later = new Date('2027-04-24T00:00:00.000Z');

    expect(planEntitlements().giftEndsAt({ plan: LeaguePlan.PREMIUM, planRenewsAt: later }, NOW)).toEqual(later);
    expect(planEntitlements().giftEndsAt({ plan: LeaguePlan.FREE, planRenewsAt: later }, NOW)).toBeNull();
    expect(planEntitlements().giftEndsAt({ plan: LeaguePlan.PREMIUM, planRenewsAt: NOW }, NOW)).toBeNull();
  });
});
