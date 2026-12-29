/**
 * A league's favorite sports and how its commissioners hear about upcoming events (#851, #2709):
 * which sport leagues it favors, and one email per event or a weekly digest, against the
 * in-memory league world and a stand-in favorites store.
 */
import { LeagueStatus, EventEmailDelivery, LeaguePlan, PlanFeature, Sport } from '@poolmaster/shared/domain';
import type { LeagueFavoriteSportLeagueRepository } from '@poolmaster/shared/db';
import { buildSportLeague } from '../../factories';
import { LeagueEventEmailSettingsService } from '../../../packages/core-api/src/modules/leagues/event-email-settings-service';
import { LeagueNotFoundError } from '../../../packages/core-api/src/modules/leagues/service';
import { PLAN_SETTINGS } from '../../../packages/core-api/src/modules/plans/plan-settings';
import { PlanEntitlementsService } from '../../../packages/core-api/src/modules/plans/plan-entitlements-service';
import { inMemoryLeagueWorld } from '../../support/in-memory-league-world';
import { sportLeagueReadsOf } from '../../support/sport-league-reads';

describe('LeagueEventEmailSettingsService', () => {
  const pgaTour = buildSportLeague({ id: '00000000-0000-4000-8000-000000000001', name: 'PGA Tour' });
  const nascar = buildSportLeague({ id: '00000000-0000-4000-8000-000000000002', name: 'NASCAR Cup Series' });

  function setup() {
    const world = inMemoryLeagueWorld();
    const saved = new Map<string, string[]>();
    const favorites: LeagueFavoriteSportLeagueRepository = {
      findByLeague: async (leagueId) => (saved.get(leagueId) ?? []).map((sportLeagueId) => ({ sportLeagueId, sport: Sport.GOLF })),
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
      planEntitlements: new PlanEntitlementsService({ leagues: world.leagues, readConfig: () => PLAN_SETTINGS.defaults({}) }),
    });
    return { world, saved, settings };
  }

  it('reads the league\'s favorite sport league ids in the order the store keeps them', async () => {
    const { world, saved, settings } = setup();
    const league = world.addLeague();
    saved.set(league.id, [nascar.id, pgaTour.id]);

    await expect(settings.favoritesOf(league.id)).resolves.toEqual([nascar.id, pgaTour.id]);
  });

  it('starts a league with no favorites, one email per event, and replaces its favorites whole, each sport league once, and its delivery', async () => {
    const { world, saved, settings } = setup();
    const league = world.addLeague();
    expect(await settings.favoritesOf(league.id)).toEqual([]);
    expect(league.eventEmailDelivery).toBe(EventEmailDelivery.PER_EVENT);

    const updated = await settings.update(league.id, { favoriteSportLeagueIds: [nascar.id, pgaTour.id, nascar.id], eventEmailDelivery: EventEmailDelivery.WEEKLY_DIGEST });
    expect(saved.get(league.id)).toEqual([nascar.id, pgaTour.id]);
    expect(updated.eventEmailDelivery).toBe(EventEmailDelivery.WEEKLY_DIGEST);

    await settings.update(league.id, { favoriteSportLeagueIds: [], eventEmailDelivery: EventEmailDelivery.PER_EVENT });
    expect(saved.get(league.id)).toEqual([]);
  });

  it('refuses turning the weekly digest on for a plan without "Coming up soon" emails, naming the feature and changing nothing', async () => {
    const { world, saved, settings } = setup();
    const league = world.addLeague({ plan: LeaguePlan.FREE });

    await expect(settings.update(league.id, { favoriteSportLeagueIds: [pgaTour.id], eventEmailDelivery: EventEmailDelivery.WEEKLY_DIGEST }))
      .rejects.toMatchObject({ statusCode: 403, code: 'PLAN_FEATURE_NOT_INCLUDED', details: { feature: PlanFeature.EMAIL_EVENT_COMING_UP } });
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
    expect(kept.eventEmailDelivery).toBe(EventEmailDelivery.WEEKLY_DIGEST);
    expect(back.eventEmailDelivery).toBe(EventEmailDelivery.PER_EVENT);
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
      .rejects.toBeInstanceOf(LeagueNotFoundError);
  });
});
