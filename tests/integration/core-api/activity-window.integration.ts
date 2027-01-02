/**
 * The Activity read takes a queue-time window (#4496): it lists the jobs queued inside it, answers
 * which window it read, and refuses one it does not know.
 */
import { BackgroundJobType } from '@poolmaster/shared/domain';
import { ActivityListResponseSchema } from '@poolmaster/shared/dto';
import { createTestUser, getApp, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

const HOUR_MS = 60 * 60_000;

beforeAll(() => setupIntegrationTests());
afterAll(() => teardownIntegrationTests());

describe('Activity read window', () => {
  it('lists the jobs queued inside the window asked for and none older, and names that window', async () => {
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const league = await getPrisma().sportLeague.findFirstOrThrow({ select: { id: true } });
    const queuedHoursAgo = async (hours: number): Promise<string> => {
      const at = new Date(Date.now() - hours * HOUR_MS);
      const { id } = await getPrisma().backgroundJob.create({
        data: { type: BackgroundJobType.REMAP_PROVIDER, status: 'SUCCEEDED', sportLeagueId: league.id, payload: {}, runAt: at, createdAt: at, completedAt: at, trigger: 'ADMIN', startedAs: 'FOLLOW_UP' },
        select: { id: true },
      });
      return id;
    };
    const thisHour = await queuedHoursAgo(1);
    const threeDaysAgo = await queuedHoursAgo(3 * 24);
    const tenDaysAgo = await queuedHoursAgo(10 * 24);
    const read = async (query: string) => {
      const res = await getApp().inject({ method: 'GET', url: `/api/v1/activity/?sportLeagueId=${league.id}${query}`, headers: rootAdmin.headers, remoteAddress: '10.0.1.1' });
      expect(res.statusCode).toBe(200);
      const { window, jobs } = ActivityListResponseSchema.parse(res.json());
      return { window, ids: jobs.map((job) => job.id) };
    };

    await expect(read('&window=PAST_DAY')).resolves.toEqual({ window: 'PAST_DAY', ids: [thisHour] });
    await expect(read('&window=PAST_WEEK')).resolves.toEqual({ window: 'PAST_WEEK', ids: [thisHour, threeDaysAgo] });
    await expect(read('')).resolves.toEqual({ window: 'ALL_KEPT', ids: [thisHour, threeDaysAgo, tenDaysAgo] });
  });

  it('refuses a window it does not know with 400, so a mistyped one is never read as the default', async () => {
    const rootAdmin = await createTestUser({ isRootAdmin: true });

    const res = await getApp().inject({ method: 'GET', url: '/api/v1/activity/?window=PAST_YEAR', headers: rootAdmin.headers, remoteAddress: '10.0.1.2' });

    expect(res.statusCode).toBe(400);
  });
});
