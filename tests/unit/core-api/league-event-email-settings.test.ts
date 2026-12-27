/**
 * A league's favorite sports and how its commissioners hear about upcoming events (#851, #2709):
 * which sport leagues it favors, and one email per event or a weekly digest, against the
 * in-memory league world and a stand-in favorites store.
 */
import { LeagueStatus, EventEmailDelivery, Sport } from '@poolmaster/shared/domain';
import type { LeagueFavoriteSportLeagueRepository } from '@poolmaster/shared/db';
import { buildSportLeague } from '../../factories';
import type { SportLeagueSummary } from '../../../packages/core-api/src/modules/sport-catalog/sport-league-service';

const summariesOrder: Sport[] = [Sport.FOOTBALL, Sport.HOCKEY, Sport.GOLF];
import { LeagueEventEmailSettingsService } from '../../../packages/core-api/src/modules/leagues/event-email-settings-service';
import { LeagueNotFoundError } from '../../../packages/core-api/src/modules/leagues/service';
import { inMemoryLeagueWorld } from '../../support/in-memory-league-world';

describe('LeagueEventEmailSettingsService', () => {
  const pgaTour = buildSportLeague({ id: '00000000-0000-4000-8000-000000000001', name: 'PGA Tour' });
  const nascar = buildSportLeague({ id: '00000000-0000-4000-8000-000000000002', name: 'NASCAR Cup Series' });

  function setup() {
    const world = inMemoryLeagueWorld();
    const saved = new Map<string, string[]>();
    const favorites: LeagueFavoriteSportLeagueRepository = {
      findByLeague: async (leagueId) => (saved.get(leagueId) ?? []).map((sportLeagueId) => ({ sportLeagueId, sport: summaries.find((each) => each.id === sportLeagueId)?.sport ?? Sport.GOLF })),
      findByLeagues: async () => new Map(),
      saveEventEmailSettings: async (leagueId, settings) => {
        saved.set(leagueId, [...settings.favoriteSportLeagueIds]);
        world.tables.leagues.patch(leagueId, { eventEmailDelivery: settings.eventEmailDelivery });
      },
    };
    const settings = new LeagueEventEmailSettingsService({
      leagues: world.leagues,
      favorites,
      sportLeagues: { findAll: async () => [pgaTour, nascar] },
      sportLeagueSummaries: { listSportLeagues: async () => summaries },
    });
    return { world, saved, settings };
  }

  /** The sport leagues as `listSportLeagues` answers them, in sport display order: football on, hockey off, golf on. */
  const summaries: SportLeagueSummary[] = [
    summary(Sport.FOOTBALL, 'nfl', true),
    summary(Sport.HOCKEY, 'nhl', false),
    summary(Sport.GOLF, pgaTour.id, true),
  ];
  function summary(sport: Sport, id: string, isActive: boolean): SportLeagueSummary {
    return { ...buildSportLeague({ id, isActive }), sport, sportUrlSegment: sport.toLowerCase(), sportDisplayOrder: summariesOrder.indexOf(sport), participantCount: 0, sportEventCount: 0, contestTypes: [] };
  }

  describe('the sports Create contest lists for a league (#3953)', () => {
    it('lists only the offered sports, its favorites\' sports first, and opens on the first favorite whose sport is offered', async () => {
      const { world, saved, settings } = setup();
      const league = world.addLeague();
      saved.set(league.id, [pgaTour.id]);

      await expect(settings.pickerSportsOf(league.id)).resolves.toEqual({
        favorites: [{ sportLeagueId: pgaTour.id, sport: Sport.GOLF }],
        sports: [Sport.GOLF, Sport.FOOTBALL],
        preferredSport: Sport.GOLF,
        preferredSportLeagueId: pgaTour.id,
      });
    });

    it('lists the offered sports in display order and opens on none when the league has no favorites', async () => {
      const { world, settings } = setup();
      const league = world.addLeague();

      await expect(settings.pickerSportsOf(league.id)).resolves.toEqual({ favorites: [], sports: [Sport.FOOTBALL, Sport.GOLF], preferredSport: null, preferredSportLeagueId: null });
    });

    it('never opens on a favorite whose sport has no league switched on, nor lists that sport', async () => {
      const { world, saved, settings } = setup();
      const league = world.addLeague();
      saved.set(league.id, ['nhl']);
      const read = await settings.pickerSportsOf(league.id);

      expect(read.sports).toEqual([Sport.FOOTBALL, Sport.GOLF]);
      expect([read.preferredSport, read.preferredSportLeagueId]).toEqual([null, null]);
    });

    it('opens on the first favorite whose sport is offered, passing over one whose sport has no league switched on', async () => {
      const { world, saved, settings } = setup();
      const league = world.addLeague();
      saved.set(league.id, ['nhl', pgaTour.id]);
      const read = await settings.pickerSportsOf(league.id);

      expect([read.preferredSport, read.preferredSportLeagueId]).toEqual([Sport.GOLF, pgaTour.id]);
    });
  });

  it('starts a league with no favorites, one email per event, and replaces its favorites whole, each sport league once, and its delivery', async () => {
    const { world, saved, settings } = setup();
    const league = world.addLeague();
    expect((await settings.pickerSportsOf(league.id)).favorites).toEqual([]);
    expect(league.eventEmailDelivery).toBe(EventEmailDelivery.PER_EVENT);

    const updated = await settings.update(league.id, { favoriteSportLeagueIds: [nascar.id, pgaTour.id, nascar.id], eventEmailDelivery: EventEmailDelivery.WEEKLY_DIGEST });
    expect(saved.get(league.id)).toEqual([nascar.id, pgaTour.id]);
    expect(updated.eventEmailDelivery).toBe(EventEmailDelivery.WEEKLY_DIGEST);

    await settings.update(league.id, { favoriteSportLeagueIds: [], eventEmailDelivery: EventEmailDelivery.PER_EVENT });
    expect(saved.get(league.id)).toEqual([]);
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
