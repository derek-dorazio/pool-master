/**
 * #1181 — the public reads CloudFront keeps, against real Postgres and the routes as index.ts
 * registers them: which answers are public, that an admin save that lands clears what it
 * changed at the CDN and in this task's own cache, and that a refused one clears nothing.
 */
import { randomUUID } from 'node:crypto';
import type {
  ContestConfigTemplateListResponse,
  ContestTypesCatalogResponse,
  HowToPlayCatalogResponse,
  SportLeagueListResponse,
} from '@poolmaster/shared/dto';
import type { SettingsGroup } from '@poolmaster/shared/dto/settings.dto';
import {
  PRIVATE_CACHE_CONTROL,
  publicCacheControlOf,
  PublicReadPath,
} from '../../../packages/core-api/src/core/public-cache';
import { TEST_TUNING } from '../../support/system-config';
import { expectDefined } from '../../support/expect-defined';
import {
  cleanupTestData,
  createTestUser,
  getApp,
  getCdnInvalidations,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { deleteTestSportLeagues } from '../../support/test-slots';
import { createSlottedEvent } from '../../support/slotted-events';
import { freshEventEdition } from '../../support/event-edition';
import { BackgroundJobStatus, BackgroundJobType, Sport } from '@poolmaster/shared/domain';

/** The header of a public answer nothing is due to change, at the default lifetimes. */
const PUBLIC_HEADER = publicCacheControlOf(TEST_TUNING.cache.public);

const createdSportLeagueIds: string[] = [];

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  const series = { sportLeagueId: { in: createdSportLeagueIds } };
  // The rename's override holds its event (Restrict), so it goes first.
  await getPrisma().adminOverride.deleteMany({ where: { sportEvent: series } });
  await getPrisma().sportEventSlotTier.deleteMany({ where: { slot: { sportEvent: series } } });
  await getPrisma().sportEventRound.deleteMany({ where: { sportEvent: series } });
  await getPrisma().sportEventSlot.deleteMany({ where: { sportEvent: series } });
  await getPrisma().sportEvent.deleteMany({ where: series });
  await deleteTestSportLeagues(getPrisma(), createdSportLeagueIds);
  await getPrisma().platformRuntimeConfigHistory.deleteMany({ where: { configKey: { in: ['PLAN_CONFIG', 'EMAIL_CONFIG'] } } });
  await getPrisma().platformRuntimeConfig.deleteMany({ where: { configKey: { in: ['PLAN_CONFIG', 'EMAIL_CONFIG'] } } });
  await teardownIntegrationTests();
});
beforeEach(async () => {
  await cleanupTestData();
  getCdnInvalidations().reset();
});

/** A test's own golf sport league, inserted as a migration writes one; removed after the suite. */
async function addSportLeague(): Promise<string> {
  const { id } = await insertTestSportLeague(getPrisma(), { sport: Sport.GOLF, name: `Cache Tour ${randomUUID()}` });
  createdSportLeagueIds.push(id);
  return id;
}

async function listGolfLeagueNames(): Promise<string[]> {
  const response = await getApp().inject({ method: 'GET', url: '/api/v1/sport-leagues?sport=GOLF' });
  return response.json<SportLeagueListResponse>().sportLeagues.map((league) => league.name);
}

describe('public read headers (#1181)', () => {
  it('serves the sport league list to a visitor with no session as public, and to a signed-in member as private', async () => {
    const member = await createTestUser({ displayName: 'Cache Header Member' });

    const anonymous = await getApp().inject({ method: 'GET', url: '/api/v1/sport-leagues' });
    const signedIn = await getApp().inject({ method: 'GET', url: '/api/v1/sport-leagues', headers: member.headers });

    expect(anonymous.statusCode).toBe(200);
    expect(anonymous.headers['cache-control']).toBe(PUBLIC_HEADER);
    expect(signedIn.statusCode).toBe(200);
    expect(signedIn.headers['cache-control']).toBe(PRIVATE_CACHE_CONTROL);
  });

  it('serves the plans and both contest types pages\' answers to a visitor with no session as public', async () => {
    const plans = await getApp().inject({ method: 'GET', url: '/api/v1/plans' });
    const pages = await Promise.all(['how-to-play', 'contest-types'].map((page) => getApp().inject({ method: 'GET', url: `/api/v1/contest-config-templates/${page}` })));

    expect(plans.headers['cache-control']).toBe(PUBLIC_HEADER);
    expect(pages.map((page) => [page.statusCode, page.headers['cache-control']])).toEqual([[200, PUBLIC_HEADER], [200, PUBLIC_HEADER]]);
  });

  it('never makes a member\'s own league list public', async () => {
    const member = await createTestUser({ displayName: 'Cache League Member' });

    const leagues = await getApp().inject({ method: 'GET', url: '/api/v1/leagues', headers: member.headers });

    expect(leagues.statusCode).toBe(200);
    expect(leagues.headers['cache-control']).toBe(PRIVATE_CACHE_CONTROL);
  });
});

describe('admin saves clear the public reads they change (#1181)', () => {
  it('a sport league rename clears the sport league list, the event pages and the contest types pages at the CDN, and the next list read shows the new name', async () => {
    const admin = await createTestUser({ displayName: 'Cache Sport League Admin', isRootAdmin: true });
    const sportLeagueId = await addSportLeague();
    const before = await listGolfLeagueNames();
    getCdnInvalidations().reset();
    const renamed = `Renamed Cache Tour ${randomUUID()}`;

    const response = await getApp().inject({
      method: 'PATCH',
      url: `/api/v1/sport-leagues/${sportLeagueId}`,
      headers: admin.headers,
      payload: { name: renamed },
    });

    expect(response.statusCode).toBe(200);
    expect(getCdnInvalidations().paths()).toEqual([PublicReadPath.CONTEST_CONFIG_TEMPLATES, PublicReadPath.EVENT_PAGES, PublicReadPath.SPORT_LEAGUES]);
    expect(before).not.toContain(renamed);
    expect(await listGolfLeagueNames()).toContain(renamed);
  });

  it('a sport league save clears the contest types pages at the CDN and in this task, so the next reads of both show the league as saved', async () => {
    const admin = await createTestUser({ displayName: 'Cache Contest Types Admin', isRootAdmin: true });
    const pga = await getPrisma().sportLeague.findFirstOrThrow({ where: { name: 'PGA TOUR' }, select: { id: true, name: true } });
    const namesShown = async () => {
      const [howToPlay, contestTypes] = await Promise.all([
        getApp().inject({ method: 'GET', url: '/api/v1/contest-config-templates/how-to-play' }).then((read) => read.json<HowToPlayCatalogResponse>()),
        getApp().inject({ method: 'GET', url: '/api/v1/contest-config-templates/contest-types' }).then((read) => read.json<ContestTypesCatalogResponse>()),
      ]);
      return [howToPlay, contestTypes].map((answer) => answer.sports.flatMap((sport) => sport.leagues).find((league) => league.sportLeagueId === pga.id)?.name);
    };
    // Both answers are read once first, so this task holds a copy with the old name.
    expect(await namesShown()).toEqual([pga.name, pga.name]);
    getCdnInvalidations().reset();
    const renamed = `Renamed Tour ${randomUUID()}`;

    try {
      const response = await getApp().inject({ method: 'PATCH', url: `/api/v1/sport-leagues/${pga.id}`, headers: admin.headers, payload: { name: renamed } });

      expect(response.statusCode).toBe(200);
      expect(getCdnInvalidations().paths()).toContain(PublicReadPath.CONTEST_CONFIG_TEMPLATES);
      expect(await namesShown()).toEqual([renamed, renamed]);
    } finally {
      // Back through the same route, which clears the copy this test left.
      await getApp().inject({ method: 'PATCH', url: `/api/v1/sport-leagues/${pga.id}`, headers: admin.headers, payload: { name: pga.name } });
    }
  });

  it('a sport league write a member is refused clears nothing', async () => {
    const member = await createTestUser({ displayName: 'Cache Refused Member' });

    const response = await getApp().inject({
      method: 'PATCH',
      url: `/api/v1/sport-leagues/${randomUUID()}`,
      headers: member.headers,
      payload: { name: `Refused Tour ${randomUUID()}` },
    });

    expect(response.statusCode).toBe(403);
    expect(getCdnInvalidations().calls).toEqual([]);
  });

  it('a contest template update clears the templates and the event pages at the CDN, and the next list and Contest types reads show it', async () => {
    const admin = await createTestUser({ displayName: 'Cache Template Admin', isRootAdmin: true });
    const pga = await getPrisma().sportLeague.findFirstOrThrow({ where: { name: 'PGA TOUR' }, select: { id: true } });
    const listUrl = `/api/v1/contest-config-templates/?sportLeagueId=${pga.id}`;
    const catalogDescription = async (templateId: string) => (await getApp().inject({ method: 'GET', url: '/api/v1/contest-config-templates/contest-types' })).json<ContestTypesCatalogResponse>().sports
      .flatMap((sport) => sport.leagues.flatMap((league) => league.tiles.flatMap((tile) => [tile.featured, ...tile.variations])))
      .find((setup) => setup.id === templateId)?.description;
    const listed = await getApp().inject({ method: 'GET', url: listUrl });
    const template = expectDefined(listed.json<ContestConfigTemplateListResponse>().templates.find((row) => row.active), 'an active golf template');
    expect(await catalogDescription(template.id)).toBe(template.description);
    const description = `Cached description ${randomUUID()}`;

    try {
      const response = await getApp().inject({
        method: 'PUT',
        url: `/api/v1/contest-config-templates/${template.id}`,
        headers: admin.headers,
        payload: { description },
      });

      expect(response.statusCode).toBe(200);
      expect(getCdnInvalidations().paths()).toEqual([PublicReadPath.CONTEST_CONFIG_TEMPLATES, PublicReadPath.EVENT_PAGES]);
      const relisted = await getApp().inject({ method: 'GET', url: listUrl });
      const updated = relisted.json<ContestConfigTemplateListResponse>().templates.find((row) => row.id === template.id);
      expect(updated?.description).toBe(description);
      expect(await catalogDescription(template.id)).toBe(description);
    } finally {
      await getPrisma().contestConfigTemplate.update({ where: { id: template.id }, data: { description: template.description } });
    }
  });

  it('saving the plan settings clears the Plans page at the CDN; saving the email settings clears nothing', async () => {
    const admin = await createTestUser({ displayName: 'Cache Settings Admin', isRootAdmin: true });
    const read = async (key: string) => (await getApp().inject({ method: 'GET', url: `/api/v1/platform/settings/${key}`, headers: admin.headers })).json<SettingsGroup>();
    const save = (group: SettingsGroup) => getApp().inject({
      method: 'PUT',
      url: `/api/v1/platform/settings/${group.key}`,
      headers: admin.headers,
      payload: { key: group.key, value: group.value, expectedUpdatedAt: group.updatedAt },
    });

    expect((await save(await read('EMAIL_CONFIG'))).statusCode).toBe(200);
    expect(getCdnInvalidations().calls).toEqual([[]]);
    getCdnInvalidations().reset();

    expect((await save(await read('PLAN_CONFIG'))).statusCode).toBe(200);
    expect(getCdnInvalidations().paths()).toEqual([PublicReadPath.PLANS]);
  });

  it('a root admin\'s event write the pages show queues their one clear, and one they do not show clears nothing at the CDN (#3895)', async () => {
    const admin = await createTestUser({ displayName: 'Cache Event Admin', isRootAdmin: true });
    const sportLeagueId = await addSportLeague();
    const event = await createSlottedEvent(getPrisma(), { ...(await freshEventEdition(getPrisma(), { sportLeagueId, championshipYear: 2084 })), name: `Cache Open ${randomUUID()}`, slots: [{ startsAt: new Date('2084-06-16T08:00:00.000Z'), endsAt: new Date('2084-06-19T20:00:00.000Z') }] });
    const clears = () => getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.CLEAR_EVENT_PAGES, status: BackgroundJobStatus.QUEUED } });
    await getPrisma().backgroundJob.deleteMany({ where: { type: BackgroundJobType.CLEAR_EVENT_PAGES } });
    getCdnInvalidations().reset();

    // Whether the event follows its own lifecycle is nothing a page shows.
    const unseen = await getApp().inject({ method: 'PATCH', url: `/api/v1/events/${event.id}`, headers: admin.headers, payload: { autoLifecycleEnabled: false } });
    const afterUnseen = await clears();
    // Its name is: the clear rides with the write as a job, never as a send from the route.
    const renamed = await getApp().inject({ method: 'PATCH', url: `/api/v1/events/${event.id}`, headers: admin.headers, payload: { name: `Cache Renamed ${randomUUID()}`, note: 'Renamed to check the event pages clear.' } });

    expect([unseen.statusCode, renamed.statusCode]).toEqual([200, 200]);
    expect([afterUnseen, await clears()]).toEqual([0, 1]);
    expect(getCdnInvalidations().calls).toEqual([]);
  });
});
