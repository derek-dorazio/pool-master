import { randomUUID } from 'node:crypto';
import {
  acceptInvitation,
  generateInviteLink,
  getLeagueSettings,
  listSportLeagues,
  updateLeagueEventEmailSettings,
  updateLeaguePlan,
} from '@poolmaster/contract/sdk';
import { EventEmailDelivery, LeagueDeleteRefusal, LeaguePlan, PlanFeature } from '@poolmaster/shared/domain';
import { LeagueEventEmailSettingsResponseSchema, LeagueSettingsResponseSchema } from '@poolmaster/shared/dto';
import { buildLeagueWithCommissioner, buildRegisteredUser } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { emailTemplateOf } from '../support/email-template-definitions';

// A league's favorite sports and how its commissioners hear about upcoming events (#851, #2709):
// the commissioner favors sport leagues and picks the weekly digest through the real route, the
// League settings read answers them in the platform's order beside the commissioners, and an unknown
// id or a plain member is refused.

const RUN = `event-emails-${Date.now()}`;

afterAll(async () => {
  await cleanupFunctionalData();
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: league favorite sports and event email settings (#851, #2709)', () => {
  it('lets the commissioner favor sport leagues and choose the weekly digest, answers the save and the League settings read with them in the platform\'s order beside the commissioner\'s name, and refuses an unknown sport league and a plain member', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Favorite Bell', leagueName: `Favorite Leagues ${RUN}` });
    const member = await buildRegisteredUser({ displayName: 'Plain Member' });
    const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
    await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });
    const sportLeagues = expectDefined((await listSportLeagues({ client: commissioner.client })).data).sportLeagues;
    // The sport league list is the platform's order; the favorites are chosen from its active ones.
    const choosable = sportLeagues.filter((sportLeague) => sportLeague.isActive);
    const first = expectDefined(choosable.at(0));
    const last = expectDefined(choosable.at(-1));

    const none = LeagueSettingsResponseSchema.parse(expectDefined((await getLeagueSettings({ client: commissioner.client, path: { id: league.id } })).data));
    expect(none).toEqual({ commissioners: [{ id: commissioner.userId, name: 'Favorite Bell' }], choosableSportLeagues: choosable.map(({ id, name }) => ({ id, name })), favoriteSportLeagueIds: [], comingUpEmailLeadDays: emailTemplateOf('EVENT_COMING_UP').comingUpDays, deleteRefusal: LeagueDeleteRefusal.LEAGUE_ACTIVE });

    const saved = await updateLeagueEventEmailSettings({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: { favoriteSportLeagueIds: [last.id, first.id, last.id], eventEmailDelivery: EventEmailDelivery.WEEKLY_DIGEST },
    });
    expect(saved.response?.status).toBe(200);
    const { league: savedLeague, favoriteSportLeagueIds: savedFavorites } = LeagueEventEmailSettingsResponseSchema.parse(expectDefined(saved.data));
    expect(savedLeague.eventEmailDelivery).toBe(EventEmailDelivery.WEEKLY_DIGEST);
    expect(await getFunctionalPrisma().leagueFavoriteSportLeague.count({ where: { leagueId: league.id } })).toBe(2);

    const favorites = LeagueSettingsResponseSchema.parse(expectDefined((await getLeagueSettings({ client: commissioner.client, path: { id: league.id } })).data));
    // Each once, in the platform's order, whatever order they were sent in.
    expect(favorites.favoriteSportLeagueIds).toEqual([first.id, last.id]);
    expect(savedFavorites).toEqual(favorites.favoriteSportLeagueIds);

    const unknown = await updateLeagueEventEmailSettings({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: { favoriteSportLeagueIds: [randomUUID()], eventEmailDelivery: EventEmailDelivery.PER_EVENT },
    });
    expect(unknown.response?.status).toBe(404);
    expect(unknown.error?.error.code).toBe('SPORT_LEAGUE_NOT_FOUND');

    const byMember = await updateLeagueEventEmailSettings({
      throwOnError: false,
      client: member.client,
      path: { id: league.id },
      body: { favoriteSportLeagueIds: [], eventEmailDelivery: EventEmailDelivery.PER_EVENT },
    });
    expect(byMember.response?.status).toBe(403);
    expect((await getLeagueSettings({ throwOnError: false, client: member.client, path: { id: league.id } })).response?.status).toBe(403);
    expect(await getFunctionalPrisma().leagueFavoriteSportLeague.count({ where: { leagueId: league.id } })).toBe(2);
  });

  it('refuses a request turning the weekly digest on for a league whose plan has no "Coming up soon" emails, keeps its settings, and still saves its favorites', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Free Bell', leagueName: `Free Digest ${RUN}` });
    const sportLeague = expectDefined(expectDefined((await listSportLeagues({ client: commissioner.client })).data).sportLeagues[0]);
    const save = (eventEmailDelivery: EventEmailDelivery) => updateLeagueEventEmailSettings({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: { favoriteSportLeagueIds: [sportLeague.id], eventEmailDelivery },
    });
    expect((await updateLeaguePlan({ throwOnError: false, client: commissioner.client, path: { id: league.id }, body: { plan: LeaguePlan.FREE } })).response?.status).toBe(200);

    const refused = await save(EventEmailDelivery.WEEKLY_DIGEST);
    expect(refused.response?.status).toBe(403);
    expect(refused.error?.error).toMatchObject({ code: 'PLAN_FEATURE_NOT_INCLUDED', details: { feature: PlanFeature.EMAIL_EVENT_COMING_UP } });
    expect(await getFunctionalPrisma().leagueFavoriteSportLeague.count({ where: { leagueId: league.id } })).toBe(0);
    expect((await getFunctionalPrisma().league.findUniqueOrThrow({ where: { id: league.id }, select: { eventEmailDelivery: true } })).eventEmailDelivery).toBe(EventEmailDelivery.PER_EVENT);

    expect((await save(EventEmailDelivery.PER_EVENT)).response?.status).toBe(200);
    expect(await getFunctionalPrisma().leagueFavoriteSportLeague.count({ where: { leagueId: league.id } })).toBe(1);
  });
});
