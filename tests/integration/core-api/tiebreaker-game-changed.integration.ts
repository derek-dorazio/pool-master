/**
 * A slot's tiebreaker game replaced by another (#2016), against Postgres: the replacement is
 * written with the change email's job for each contest covering the slot, the job tells only the
 * owners of the entries that guessed, and the guess stays on the entry for the new game.
 */
import { calledVia, viaAdmin } from '../../support/in-memory-background-jobs';
import { expect } from '@jest/globals';
import { BackgroundJobType, ContestStatus, ContestType, PickEmMode, SportEventStatus } from '@poolmaster/shared/domain';
import { PrismaContestRepository } from '../../../packages/core-api/src/adapters';
import { DomainEvents } from '../../../packages/core-api/src/modules/domain-events';
import { createEmailOutbox, EMAIL_SETTINGS } from '../../../packages/core-api/src/modules/email';
import { SlotTiebreakerService } from '../../../packages/core-api/src/modules/events/slot-tiebreaker-service';
import { createSlotTiebreakerReader } from '../../../packages/core-api/src/modules/events/wiring';
import { ContestEventChangedEmailsJobPayloadSchema } from '../../../packages/core-api/src/modules/notifications';
import { createContestEmailJobs, createContestNotices } from '../../../packages/core-api/src/modules/notifications/wiring';
import { contestOnEvents, contestTemplateId, entrySlotOfEventInFixture } from '../../support/contest-rows';
import { expectDefined } from '../../support/expect-defined';
import { fakeLogger } from '../../support/fake-logger';
import { integrationOwners, cleanupTestData, getAppPrisma, getPrisma, integrationBackgroundJobs, integrationSyncFindings, setupIntegrationTests, teardownIntegrationTests, integrationAdapters, viaJobUnit, asWriteRoute, integrationEmailOutboxDeps, integrationPredictionService, integrationTiers, integrationEventResults } from '../helpers';
import { seedFootballWeek, seedLeagueWithTeams } from '../list-route-seeds';
import { integrationPlanEntitlements } from '../plan-entitlements';
import { templateScoringConfigurationId } from '../../support/scoring-configuration';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { expectSecondRunWritesNothing } from '../run-twice';
import { rowLocksOver } from '../../support/lock-code';

/** A week far ahead, so no game has started. */
const WEEK = new Date('2099-10-04T17:00:00.000Z');

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** The app's tiebreaker writer, notices and change email jobs over Postgres, as index.ts builds them. */
function app() {
  const prisma = getAppPrisma();
  const logger = fakeLogger();
  const { email, sender } = createEmailOutbox({ ...integrationEmailOutboxDeps(prisma), readConfig: () => EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'prod' }), planEntitlements: integrationPlanEntitlements(prisma), env: process.env, logger });
  const jobs = integrationBackgroundJobs(prisma);
  const notices = createContestNotices(integrationAdapters(prisma), { tiers: integrationTiers(), email, jobs: jobs.queue, appBaseUrl: 'https://app.example.test', logger });
  const domainEvents = new DomainEvents({ queue: jobs.queue, sportEventChanged: notices });
  return {
    tiebreakers: calledVia(new SlotTiebreakerService({ years: integrationAdapters().championshipYears, eventResults: integrationEventResults(), now: () => new Date(), slots: createSlotTiebreakerReader(integrationAdapters(prisma)), games: integrationOwners(prisma).events.slotTiebreakers, eventRows: integrationAdapters(prisma).sportEvents, findings: integrationSyncFindings(prisma), domainEvents, logger }), { refresh: viaJobUnit }),
    emailJobs: createContestEmailJobs(integrationAdapters(prisma), { readEmailConfig: () => ({ rescheduleNoticeGapHours: 24 }), notices, logger }),
    predictions: integrationPredictionService(prisma, { logger: logger, domainEvents }),
    /** Resolves once every email queued has reached the transport. */
    delivered: () => sender.drain(),
  };
}

describe('CONTEST_EVENT_CHANGED_EMAILS job: a slot\'s tiebreaker game replaced by another (#2016)', () => {
  it('[run-twice] writes the change email\'s job with the replacement, tells only the owner of the entry that guessed, sends nothing more run again, and keeps the guess on the new game', async () => {
    const prisma = getPrisma();
    const week = await seedFootballWeek({ games: 2, startDate: WEEK, status: SportEventStatus.SCHEDULED });
    const seeded = await seedLeagueWithTeams(2);
    const contest = await prisma.contest.create({
      data: { leagueId: seeded.league.id, ...(await contestOnEvents(prisma, [week.event.id])), name: `Tiebreaker ${seeded.suffix}`, status: ContestStatus.OPEN, contestType: ContestType.PICK_EM },
    });
    await prisma.contestConfiguration.create({
      data: { scoringConfigurationId: await templateScoringConfigurationId(prisma, await contestTemplateId(prisma, contest.id)), contestId: contest.id, templateId: await contestTemplateId(prisma, contest.id), rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null })},
    });
    const contestSeasonSlotId = expectDefined(entrySlotOfEventInFixture(expectDefined(await new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma())).findWithDrawById(contest.id)), week.event.id));
    const [guessing, silent] = seeded.squads;
    const guesserEntry = await prisma.contestEntry.create({
      data: { contestId: contest.id, squadId: expectDefined(guessing).id, entryNumber: 1, name: 'Guesser', slots: { create: [{ contestSeasonSlotId, tiebreakerValue: 41 }] } },
    });
    await prisma.contestEntry.create({
      data: { contestId: contest.id, squadId: expectDefined(silent).id, entryNumber: 1, name: 'Silent', slots: { create: [{ contestSeasonSlotId }] } },
    });
    const guesser = await prisma.squadMembership.findFirstOrThrow({ where: { squadId: expectDefined(guessing).id } });
    const seasonSlotId = (await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: week.event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } })).sportLeagueSeasonCompetitionSlotId;
    const { tiebreakers, emailJobs, predictions, delivered } = app();

    // The rule's first choice was no guess's game: nobody is told.
    await tiebreakers.refresh([week.event.id]);
    const first = expectDefined((await tiebreakers.listSlotTiebreakers(week.event.id))[0]);
    const changeJobs = () => prisma.backgroundJob.findMany({ where: { type: BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS }, select: { id: true, payload: true } });
    expect(await changeJobs()).toEqual([]);

    const other = expectDefined(first.games.find((game) => game.id !== first.tiebreakerGameId));
    await viaAdmin(seeded.commissioner.user.id)(() => asWriteRoute(() => tiebreakers.chooseTiebreakerGame(week.event.id, seasonSlotId, other.id, seeded.commissioner.user.id)));

    const queued = await changeJobs();
    expect(queued.map(({ payload }) => payload)).toEqual([{
      contestId: contest.id,
      sportEventId: week.event.id,
      change: { kind: 'TIEBREAKER_GAME_CHANGED', seasonSlotId, tiebreakerGameId: other.id },
    }]);

    expect(await emailJobs.contestEventChanged(ContestEventChangedEmailsJobPayloadSchema.parse(expectDefined(queued[0]).payload), { jobId: expectDefined(queued[0]).id })).toEqual({ changedCount: 1 });
    const sent = await prisma.emailMessage.findMany({ where: { templateKey: 'CONTEST_EVENT_CHANGED' }, select: { recipientUserId: true, subject: true } });
    expect(sent).toEqual([{ recipientUserId: guesser.userId, subject: expect.stringMatching(/^New tiebreaker game: /) }]);
    await delivered();
    await expect(expectSecondRunWritesNothing(async () => {
      const second = await emailJobs.contestEventChanged(ContestEventChangedEmailsJobPayloadSchema.parse(expectDefined(queued[0]).payload), { jobId: expectDefined(queued[0]).id });
      await delivered();
      return second;
    })).resolves.toEqual({ changedCount: 0 });

    const view = await predictions.getGamePicks({ contestId: contest.id, entryId: guesserEntry.id, contestSeasonSlotId, actorUserId: guesser.userId });
    expect(view).toMatchObject({ tiebreakerMatchId: other.sportEventRoundMatchId, tiebreakerValue: 41 });
  });
});
