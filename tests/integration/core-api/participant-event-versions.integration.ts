import { randomUUID } from 'node:crypto';
import { BackgroundJobType, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import { raiseParticipantEventVersionsJobHandler } from '../../../packages/core-api/src/modules/events/participant-event-versions-job';
import { viaJobHandler } from '../../support/in-memory-background-jobs';
import { freshEventEdition } from '../../support/event-edition';
import { createSlottedEvent } from '../../support/slotted-events';
import { participantLeagueId } from '../../support/participant-league';
import { sportRowKeys } from '../../support/sport-rows';
import {
  cleanupTestData, createTestUser, drainBackgroundJobs, getApp, getPrisma, holdingBackgroundJobs, integrationAdapters, integrationJobUnitOfWork,
  setupIntegrationTests, teardownIntegrationTests,
} from '../helpers';

// A participant's new name gives every event whose field holds them a new schedule version, by
// the RAISE_PARTICIPANT_EVENT_VERSIONS job the writer queues (#3910), so the boards showing them
// are computed again. Real Postgres, through the participant edit route and the job's handler.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const DAY = 24 * 60 * 60 * 1000;

/** A golfer in the fields of two events, and a third event they are not in. */
async function golferInTwoFields() {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({ where: { sport: Sport.GOLF }, create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) }, update: {} });
  const sportLeagueId = await participantLeagueId(prisma, sport.id);
  const event = async (daysAhead: number) => createSlottedEvent(prisma, {
    ...(await freshEventEdition(prisma)),
    name: `Open ${randomUUID().slice(0, 6)}`,
    status: SportEventStatus.SCHEDULED,
    slots: [{ startsAt: new Date(Date.now() + daysAhead * DAY), endsAt: new Date(Date.now() + (daysAhead + 3) * DAY) }],
  });
  const [first, second, other] = [await event(5), await event(12), await event(19)];
  const golfer = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId, name: `Golfer ${randomUUID().slice(0, 6)}`, participantType: 'INDIVIDUAL', status: 'ACTIVE' } });
  const someoneElse = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId, name: `Golfer ${randomUUID().slice(0, 6)}`, participantType: 'INDIVIDUAL', status: 'ACTIVE' } });
  await prisma.sportEventParticipant.createMany({ data: [
    { sportEventId: first.id, participantId: golfer.id },
    { sportEventId: second.id, participantId: golfer.id },
    { sportEventId: other.id, participantId: someoneElse.id },
  ] });
  const scheduleVersions = async () => (await Promise.all([first, second, other].map((row) => prisma.sportEvent.findUniqueOrThrow({ where: { id: row.id }, select: { scheduleVersion: true, resultsVersion: true } }))));
  return { golfer, eventIds: [first.id, second.id, other.id], scheduleVersions };
}

const edit = async (participantId: string, payload: Record<string, unknown>) => {
  const admin = await createTestUser({ isRootAdmin: true });
  return getApp().inject({ method: 'PATCH', url: `/api/v1/participants/${participantId}`, headers: admin.headers, payload });
};
const queuedRaises = () => getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.RAISE_PARTICIPANT_EVENT_VERSIONS }, select: { payload: true } });

describe('A participant\'s new name moves the schedule version of every event showing them (#3910)', () => {
  it('queues one job with the rename, which raises the schedule version of each event whose field holds the participant once, leaving their results versions and an event they are not in alone', async () => {
    const { golfer, scheduleVersions } = await golferInTwoFields();
    const before = await scheduleVersions();

    const { renamed, queued } = await holdingBackgroundJobs(async () => {
      const renamed = await edit(golfer.id, { name: 'Golfer Renamed' });
      return { renamed, queued: await queuedRaises() };
    });
    await drainBackgroundJobs();

    expect(renamed.statusCode).toBe(200);
    expect(queued).toEqual([{ payload: { participantIds: [golfer.id] } }]);
    expect(await scheduleVersions()).toEqual([
      { scheduleVersion: before[0].scheduleVersion + 1, resultsVersion: before[0].resultsVersion },
      { scheduleVersion: before[1].scheduleVersion + 1, resultsVersion: before[1].resultsVersion },
      before[2],
    ]);
  });

  describe('RAISE_PARTICIPANT_EVENT_VERSIONS job', () => {
    it('[run-twice] a second run queues no job and writes nothing but one more schedule version of the same events, which only computes their boards once more', async () => {
      const { golfer, scheduleVersions } = await golferInTwoFields();
      const before = await scheduleVersions();
      const jobsBefore = await getPrisma().backgroundJob.count();
      const run = () => integrationJobUnitOfWork().run(() => viaJobHandler(() => raiseParticipantEventVersionsJobHandler({ sportEvents: integrationAdapters().sportEvents, eventRows: integrationAdapters().sportEvents })({ participantIds: [golfer.id] })));

      const outcomes = [await run(), await run()];

      expect(outcomes).toEqual([{ changedCount: 2 }, { changedCount: 2 }]);
      expect(await scheduleVersions()).toEqual([
        { scheduleVersion: before[0].scheduleVersion + 2, resultsVersion: before[0].resultsVersion },
        { scheduleVersion: before[1].scheduleVersion + 2, resultsVersion: before[1].resultsVersion },
        before[2],
      ]);
      expect(await getPrisma().backgroundJob.count()).toBe(jobsBefore);
    });
  });

  it('queues nothing for an edit that moves only the ranking, so a ranking moves no event\'s schedule version', async () => {
    const { golfer, scheduleVersions } = await golferInTwoFields();
    const before = await scheduleVersions();

    const queued = await holdingBackgroundJobs(async () => {
      const ranked = await edit(golfer.id, { ranking: 4 });
      expect(ranked.statusCode).toBe(200);
      return queuedRaises();
    });
    await drainBackgroundJobs();

    expect(queued).toEqual([]);
    expect(await scheduleVersions()).toEqual(before);
  });
});
