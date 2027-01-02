/**
 * A league's favorite sports and how its commissioners hear about upcoming events (#851, #2709):
 * which sport leagues it favors, and one email per event or a weekly digest, against the
 * in-memory league world and a stand-in favorites store.
 */
import { LeagueDeleteRefusal, LeagueMembershipStatus, LeagueRole, LeagueStatus, EventEmailDelivery, LeaguePlan, PlanFeature } from '@poolmaster/shared/domain';
import type { LeagueFavoriteSportLeagueRepository } from '@poolmaster/shared/db';
import { buildSportLeague } from '../../factories';
import { LeagueEventEmailSettingsService } from '../../../packages/core-api/src/modules/leagues/event-email-settings-service';
import { LeagueSettingsService } from '../../../packages/core-api/src/modules/leagues/league-settings-service';
import { PLAN_SETTINGS } from '../../../packages/core-api/src/modules/plans/plan-settings';
import { inMemoryLeagueWorld } from '../../support/in-memory-league-world';
import { sportLeagueReadsOf } from '../../support/sport-league-reads';
import { createPlanEntitlements } from '../../../packages/core-api/src/modules/plans/wiring';
import { PLAN_DEFINITION_PORTS } from '../../support/plan-entitlements';
import { emailTemplateDefinitions } from '../../support/email-template-definitions';

describe('LeagueEventEmailSettingsService', () => {
  const pgaTour = buildSportLeague({ id: '00000000-0000-4000-8000-000000000001', name: 'PGA Tour' });
  const nascar = buildSportLeague({ id: '00000000-0000-4000-8000-000000000002', name: 'NASCAR Cup Series' });

  function setup() {
    const world = inMemoryLeagueWorld();
    const saved = new Map<string, string[]>();
    const favorites: LeagueFavoriteSportLeagueRepository = {
      findByLeague: async (leagueId) => saved.get(leagueId) ?? [],
      findByLeagues: async () => new Map(),
      saveEventEmailSettings: async (leagueId, settings) => {
        saved.set(leagueId, [...settings.favoriteSportLeagueIds]);
        world.tables.leagues.patch(leagueId, { eventEmailDelivery: settings.eventEmailDelivery });
      },
    };
    const settings = new LeagueEventEmailSettingsService({
      leagues: world.leagues,
      favorites,
      sportLeagues: sportLeagueReadsOf([pgaTour, nascar]),
      planEntitlements: createPlanEntitlements({ leagues: world.leagues, ...PLAN_DEFINITION_PORTS }, () => PLAN_SETTINGS.defaults('test')),
    });
    const leagueSettings = new LeagueSettingsService({ emailTemplateDefinitions, leagues: world.leagues, memberships: world.memberships, favorites, sportLeagues: { findActiveNames: async () => [{ id: nascar.id, name: nascar.name }, { id: pgaTour.id, name: pgaTour.name }] } });
    return { world, saved, settings, leagueSettings };
  }

  it('answers what the settings pages show: the active commissioners earliest joiner first, neither a member nor one who left, the sport leagues to choose favorites from, and the favorites, both in the order the stores keep them', async () => {
    const { world, saved, leagueSettings } = setup();
    const league = world.addLeague();
    const join = (firstName: string, joinedAt: string, role: LeagueRole = LeagueRole.COMMISSIONER, status: LeagueMembershipStatus = LeagueMembershipStatus.ACTIVE) => {
      const user = world.addUser({ firstName, lastName: 'Person' });
      world.tables.memberships.insert({ leagueId: league.id, userId: user.id, role, status, joinedAt: new Date(joinedAt) });
      return user.id;
    };
    const later = join('Later', '2026-03-02T00:00:00Z');
    const first = join('First', '2026-03-01T00:00:00Z');
    join('Member', '2026-02-01T00:00:00Z', LeagueRole.MEMBER);
    join('Left', '2026-01-01T00:00:00Z', LeagueRole.COMMISSIONER, LeagueMembershipStatus.INACTIVE);
    saved.set(league.id, [nascar.id, pgaTour.id]);

    const settings = await leagueSettings.settingsOf(league.id);

    expect(settings.commissioners.map(({ id, firstName }) => [id, firstName])).toEqual([[first, 'First'], [later, 'Later']]);
    expect(settings.choosableSportLeagues).toEqual([{ id: nascar.id, name: 'NASCAR Cup Series' }, { id: pgaTour.id, name: 'PGA Tour' }]);
    expect(settings.favoriteSportLeagueIds).toEqual([nascar.id, pgaTour.id]);
  });

  it('answers why the league cannot be deleted while it is active, and nothing once it is inactive', async () => {
    const { world, leagueSettings } = setup();
    const league = world.addLeague();

    expect((await leagueSettings.settingsOf(league.id)).deleteRefusal).toBe(LeagueDeleteRefusal.LEAGUE_ACTIVE);
    world.tables.leagues.patch(league.id, { status: LeagueStatus.INACTIVE });
    expect((await leagueSettings.settingsOf(league.id)).deleteRefusal).toBeNull();
  });

  it('refuses with LEAGUE_NOT_FOUND for a league that does not exist', async () => {
    await expect(setup().leagueSettings.settingsOf('no-such-league')).rejects.toMatchObject({ code: 'LEAGUE_NOT_FOUND' });
  });

  it('starts a league with no favorites, one email per event, and replaces its favorites whole, each sport league once, and its delivery', async () => {
    const { world, saved, settings } = setup();
    const league = world.addLeague();
    expect(league.eventEmailDelivery).toBe(EventEmailDelivery.PER_EVENT);

    const updated = await settings.update(league.id, { favoriteSportLeagueIds: [nascar.id, pgaTour.id, nascar.id], eventEmailDelivery: EventEmailDelivery.WEEKLY_DIGEST });
    expect(saved.get(league.id)).toEqual([nascar.id, pgaTour.id]);
    expect(updated.favoriteSportLeagueIds).toEqual([nascar.id, pgaTour.id]);
    expect(updated.league.eventEmailDelivery).toBe(EventEmailDelivery.WEEKLY_DIGEST);

    await settings.update(league.id, { favoriteSportLeagueIds: [], eventEmailDelivery: EventEmailDelivery.PER_EVENT });
    expect(saved.get(league.id)).toEqual([]);
  });

  it('refuses turning the weekly digest on for a plan without "Coming up soon" emails, naming the feature and changing nothing', async () => {
    const { world, saved, settings } = setup();
    const league = world.addLeague({ plan: LeaguePlan.FREE });

    await expect(settings.update(league.id, { favoriteSportLeagueIds: [pgaTour.id], eventEmailDelivery: EventEmailDelivery.WEEKLY_DIGEST }))
      .rejects.toMatchObject({ code: 'PLAN_FEATURE_NOT_INCLUDED', details: { feature: PlanFeature.EMAIL_EVENT_COMING_UP } });
    expect(saved.has(league.id)).toBe(false);
    expect((await world.leagues.findById(league.id))?.eventEmailDelivery).toBe(EventEmailDelivery.PER_EVENT);
  });

  it('saves the favorites on a plan without "Coming up soon" emails when the delivery sent is one email per event, or the digest the league already has', async () => {
    const { world, saved, settings } = setup();
    const perEvent = world.addLeague({ plan: LeaguePlan.FREE });
    const digest = world.addLeague({ plan: LeaguePlan.FREE, eventEmailDelivery: EventEmailDelivery.WEEKLY_DIGEST });

    await settings.update(perEvent.id, { favoriteSportLeagueIds: [pgaTour.id], eventEmailDelivery: EventEmailDelivery.PER_EVENT });
    const kept = await settings.update(digest.id, { favoriteSportLeagueIds: [nascar.id], eventEmailDelivery: EventEmailDelivery.WEEKLY_DIGEST });
    const back = await settings.update(digest.id, { favoriteSportLeagueIds: [nascar.id], eventEmailDelivery: EventEmailDelivery.PER_EVENT });

    expect(saved.get(perEvent.id)).toEqual([pgaTour.id]);
    expect(saved.get(digest.id)).toEqual([nascar.id]);
    expect(kept.league.eventEmailDelivery).toBe(EventEmailDelivery.WEEKLY_DIGEST);
    expect(back.league.eventEmailDelivery).toBe(EventEmailDelivery.PER_EVENT);
  });

  it('refuses an id that is not a sport league with SPORT_LEAGUE_NOT_FOUND, changing nothing', async () => {
    const { world, saved, settings } = setup();
    const league = world.addLeague();

    await expect(settings.update(league.id, { favoriteSportLeagueIds: [pgaTour.id, '00000000-0000-4000-8000-0000000000ff'], eventEmailDelivery: EventEmailDelivery.PER_EVENT }))
      .rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_FOUND' });
    expect(saved.has(league.id)).toBe(false);
  });

  it('refuses an inactive league with LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE, and a missing one as not found', async () => {
    const { world, settings } = setup();
    const closed = world.addLeague({ status: LeagueStatus.INACTIVE });

    await expect(settings.update(closed.id, { favoriteSportLeagueIds: [pgaTour.id], eventEmailDelivery: EventEmailDelivery.PER_EVENT }))
      .rejects.toMatchObject({ code: 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE' });
    await expect(settings.update('no-such-league', { favoriteSportLeagueIds: [], eventEmailDelivery: EventEmailDelivery.PER_EVENT }))
      .rejects.toMatchObject({ code: 'LEAGUE_NOT_FOUND' });
  });
});
