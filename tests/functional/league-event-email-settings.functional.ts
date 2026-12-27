import { randomUUID } from 'node:crypto';
import {
  acceptInvitation,
  generateInviteLink,
  getLeagueFavoriteSportLeagues,
  listSportLeagues,
  updateLeagueEventEmailSettings,
} from '@poolmaster/contract/sdk';
import { EventEmailDelivery } from '@poolmaster/shared/domain';
import { LeagueFavoriteSportLeaguesResponseSchema, LeagueResponseSchema } from '@poolmaster/shared/dto';
import { buildLeagueWithCommissioner, buildRegisteredUser } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';

// A league's favorite sports and how its commissioners hear about upcoming events (#851, #2709):
// the commissioner favors sport leagues and picks the weekly digest through the real route, the
// favorites read answers them in the platform's order with the first one's sport, and an unknown
// id or a plain member is refused.

const RUN = `event-emails-${Date.now()}`;

afterAll(async () => {
  await cleanupFunctionalData();
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: league favorite sports and event email settings (#851, #2709)', () => {
  it('lets the commissioner favor sport leagues and choose the weekly digest, reads the favorites back in the platform\'s order with the offered sports, theirs first, and the first one\'s sport, and refuses an unknown sport league and a plain member', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Favorite Bell', leagueName: `Favorite Leagues ${RUN}` });
    const member = await buildRegisteredUser({ displayName: 'Plain Member' });
    const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
    await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });
    const sportLeagues = expectDefined((await listSportLeagues({ client: commissioner.client })).data).sportLeagues;
    // The platform's order: its sport's place, then name.
    const ordered = [...sportLeagues].sort((left, right) => left.sportDisplayOrder - right.sportDisplayOrder || left.name.localeCompare(right.name));
    const first = expectDefined(ordered.at(0));
    const last = expectDefined(ordered.at(-1));

    const none = LeagueFavoriteSportLeaguesResponseSchema.parse(expectDefined((await getLeagueFavoriteSportLeagues({ client: commissioner.client, path: { id: league.id } })).data));
    // The sports Create contest lists (#3953): each with a sport league on, in the sports' display order while there are no favorites.
    const offered = [...new Set(ordered.filter((sportLeague) => sportLeague.isActive).map((sportLeague) => sportLeague.sport))];
    expect(none).toEqual({ favoriteSportLeagueIds: [], sports: offered, preferredSport: null, preferredSportLeagueId: null });

    const saved = await updateLeagueEventEmailSettings({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: { favoriteSportLeagueIds: [last.id, first.id, last.id], eventEmailDelivery: EventEmailDelivery.WEEKLY_DIGEST },
    });
    expect(saved.response?.status).toBe(200);
    const savedLeague = LeagueResponseSchema.parse(expectDefined(saved.data)).league;
    expect(savedLeague.eventEmailDelivery).toBe(EventEmailDelivery.WEEKLY_DIGEST);
    // The saved league carries its real counts, not zeros the web app would cache.
    expect(savedLeague.memberCount).toBe(2);
    expect(await getFunctionalPrisma().leagueFavoriteSportLeague.count({ where: { leagueId: league.id } })).toBe(2);

    const favorites = LeagueFavoriteSportLeaguesResponseSchema.parse(expectDefined((await getLeagueFavoriteSportLeagues({ client: commissioner.client, path: { id: league.id } })).data));
    // The favorites' offered sports come first, and the form opens on the first of them.
    const favoredSports = [...new Set([first.sport, last.sport])].filter((sport) => offered.includes(sport));
    expect(favorites).toEqual({
      favoriteSportLeagueIds: [first.id, last.id],
      sports: [...favoredSports, ...offered.filter((sport) => !favoredSports.includes(sport))],
      preferredSport: favoredSports.at(0) ?? null,
      preferredSportLeagueId: [first, last].find((favorite) => offered.includes(favorite.sport))?.id ?? null,
    });

    const unknown = await updateLeagueEventEmailSettings({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: { favoriteSportLeagueIds: [randomUUID()], eventEmailDelivery: EventEmailDelivery.PER_EVENT },
    });
    expect(unknown.response?.status).toBe(400);
    expect(unknown.error?.error.code).toBe('SPORT_LEAGUE_NOT_FOUND');

    const byMember = await updateLeagueEventEmailSettings({
      throwOnError: false,
      client: member.client,
      path: { id: league.id },
      body: { favoriteSportLeagueIds: [], eventEmailDelivery: EventEmailDelivery.PER_EVENT },
    });
    expect(byMember.response?.status).toBe(403);
    expect((await getLeagueFavoriteSportLeagues({ throwOnError: false, client: member.client, path: { id: league.id } })).response?.status).toBe(403);
    expect(await getFunctionalPrisma().leagueFavoriteSportLeague.count({ where: { leagueId: league.id } })).toBe(2);
  });
});
