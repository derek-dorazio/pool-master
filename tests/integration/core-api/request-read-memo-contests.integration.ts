import { randomUUID } from 'node:crypto';
import {

  ContestStatus,
  LeagueMembershipStatus,
  LeagueRole,
  ContestType,
  LockSource,
  ParticipantType,
  SeasonSlotStatus,
  SportEventStatus,
} from '@poolmaster/shared/domain';
import { PrismaContestConfigurationRepository, PrismaContestRepository } from '../../../packages/core-api/src/adapters';
import { runWithReadMemo } from '../../../packages/core-api/src/core/request-read-memo';
import { asJobUnit, asWriteRoute, cleanupTestData, createTestUser, getAppPrisma, getPrisma, integrationAdapters, setupIntegrationTests, teardownIntegrationTests, integrationOwners } from '../helpers';
import { contestTemplateId, createContestRow, writeFixtureConfiguration } from '../../support/contest-rows';
import { freshEventEdition } from '../../support/event-edition';
import { moveEventStatus } from '../../support/sport-event-status';
import { expectDefined } from '../../support/expect-defined';
import { TEST_SCORING } from '../../support/scoring-fixtures';
import { testRules } from '../../support/rules-configuration';
import { createSlottedEvent } from '../../support/slotted-events';
import { rowLocksOver } from '../../support/lock-code';
import { expectAtMostStatements, recordStatements } from '../statement-log';

// The request read memo over the contest, configuration, team membership, sport event and sport
// league reads against Postgres (#1200): within one request each row is read once and shared, a
// write through the repository is seen by the next read in the same request, and a row created
// after a read that found nothing is found.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(async () => {
  await cleanupTestData();
});

function repos() {
  return {
    contests: new PrismaContestRepository(getAppPrisma(), rowLocksOver(getAppPrisma())),
    configurations: new PrismaContestConfigurationRepository(getAppPrisma()),
    squadMemberships: integrationAdapters().squadMemberships,
    sportEvents: integrationOwners().events.sportEvents,
    sportLeagues: integrationAdapters(getAppPrisma()).sportLeagues,
  };
}

/** A league with its commissioner, one team, one golf event and a draft contest on it. */
async function seed() {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8).toUpperCase();
  const { user } = await createTestUser({ displayName: `Memo ${suffix}` });
  const league = await prisma.league.create({ data: { cupName: 'Memo Cup', leagueCode: `MEMC${suffix}`, name: `Memo ${suffix}` } });
  await prisma.leagueMembership.create({
    data: { leagueId: league.id, userId: user.id, role: LeagueRole.COMMISSIONER, status: LeagueMembershipStatus.ACTIVE },
  });
  const squad = await prisma.squad.create({ data: { leagueId: league.id, createdBy: user.id, name: `Memo Team ${suffix}` } });
  const event = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: `Memo Open ${suffix}`, status: 'SCHEDULED', slots: [{ startsAt: new Date('2026-06-04T12:00:00.000Z') }] });
  const contest = await createContestRow(getPrisma(), repos().contests, {
    leagueId: league.id, sportEventIds: [event.id], name: `Memo Contest ${suffix}`,
    status: ContestStatus.DRAFT, contestType: ContestType.TIERED,
  });
  return { user, league, squad, event, contest };
}

describe('request read memo over contests, teams and events (#1200)', () => {
  it('reads each row once per request and shares it, and reads afresh in the next request', async () => {
    const { user, league, event, contest } = await seed();
    const { contests, squadMemberships, sportEvents, sportLeagues } = repos();

    const read = () => runWithReadMemo(async () => {
      const firstEvent = expectDefined((await sportEvents.findContestEvents([event.id])).at(0));
      const first = {
        contest: await contests.findWithDrawById(contest.id),
        team: await squadMemberships.findByLeagueAndUser(league.id, user.id),
        event: firstEvent,
        sportLeague: await sportLeagues.findSettings(firstEvent.sportLeagueId),
      };
      const again = {
        contest: await contests.findWithDrawById(contest.id),
        team: await squadMemberships.findByLeagueAndUser(league.id, user.id),
        event: (await sportEvents.findContestEvents([event.id])).at(0),
        sportLeague: await sportLeagues.findSettings(firstEvent.sportLeagueId),
      };
      return { first, again };
    });
    const one = await read();
    const next = await read();

    expect(one.again.contest).toBe(one.first.contest);
    expect(one.again.event).toBe(one.first.event);
    expect(one.again.sportLeague).toBe(one.first.sportLeague);
    expect(one.first.sportLeague).not.toBeNull();
    expect(one.first.team).toBeNull();
    expect(next.first.contest).not.toBe(one.first.contest);
    expect(next.first.contest).toEqual(one.first.contest);
  });

  it('answers a point read from a batch read of the same events, and loads only the events not read yet', async () => {
    const { event } = await seed();
    const { sportEvents } = repos();

    const { batch, point } = await runWithReadMemo(async () => {
      const batch = await sportEvents.findContestEvents([event.id, randomUUID()]);
      return { batch, point: (await sportEvents.findContestEvents([event.id])).at(0) };
    });

    expect(batch.map((row) => row.id)).toEqual([event.id]);
    expect(point).toBe(batch[0]);
  });

  it('asks nothing for the match formats of an event the request has read for a contest, one read for one it has not, and reads them again after a write to the event', async () => {
    const [read, unread] = [await seed(), await seed()];
    const { sportEvents } = repos();
    const formatsOf = async (ids: string[]) => new Map((await sportEvents.findAllWithMatchFormats(ids)).map((event) => [event.id, event.slotDefinitions.map(({ matchFormat }) => matchFormat)]));
    const expected = await formatsOf([read.event.id, unread.event.id]);

    await runWithReadMemo(async () => {
      await sportEvents.findContestEvents([read.event.id]);
      const held = await recordStatements(() => formatsOf([read.event.id]));
      const both = await recordStatements(() => formatsOf([read.event.id, unread.event.id, randomUUID()]));
      await asWriteRoute(() => moveEventStatus(sportEvents, read.event.id, SportEventStatus.IN_PROGRESS));
      const afterWrite = await recordStatements(() => formatsOf([read.event.id]));

      expect([held.statements.length, both.statements.length, afterWrite.statements.length]).toEqual([0, 1, 1]);
      expect(held.result.get(read.event.id)).toEqual(expected.get(read.event.id));
      expect(both.result).toEqual(expected);
    });
  });

  it('answers a narrower question of an event from a wider read the request holds: its row, its family and its match formats after its play, and its row and family after its hand-entry state (#3981)', async () => {
    const { event } = await seed();
    const { sportEvents } = repos();

    const { statements: afterPlay, result } = await recordStatements(() => runWithReadMemo(async () => {
      const play = expectDefined(await sportEvents.findPlay(event.id));
      return { play, row: await sportEvents.findRowById(event.id), family: await sportEvents.findScoringFamily(event.id), formats: await sportEvents.findWithMatchFormats(event.id) };
    }));
    const { statements: afterHandEntry } = await recordStatements(() => runWithReadMemo(async () => {
      await sportEvents.findHandEntryState(event.id);
      expect(result.play).toMatchObject(expectDefined(await sportEvents.findRowById(event.id)));
      expect(await sportEvents.findScoringFamily(event.id)).toEqual({ id: event.id, scoringFamily: result.play.scoringFamily });
    }));
    // The wider question is still asked after a narrower one: a row does not hold the slots.
    const { statements: rowFirst } = await recordStatements(() => runWithReadMemo(async () => {
      await sportEvents.findRowById(event.id);
      expect(await sportEvents.findPlay(event.id)).toEqual(result.play);
    }));

    expect([result.row?.status, result.family?.scoringFamily, result.formats?.slotDefinitions.length]).toEqual([result.play.status, result.play.scoringFamily, result.play.slotDefinitions.length]);
    expect([afterPlay.length, afterHandEntry.length, rowFirst.length]).toEqual([1, 2, 2]);
  });

  it('counts an event\'s field once per request, and counts it again after the request adds to or removes from the field', async () => {
    const { event } = await seed();
    const { sportEvents } = repos();
    const field = integrationOwners().events.sportEventParticipants;
    const golfer = await getPrisma().sportLeagueParticipant.create({
      data: { sportLeagueId: event.sportLeagueId, name: `Memo Golfer ${randomUUID().slice(0, 6)}`, participantType: ParticipantType.INDIVIDUAL },
    });
    const count = async () => (await sportEvents.countParticipants([event.id])).get(event.id);

    const { statements } = await recordStatements(() => runWithReadMemo(async () => {
      expect(await count()).toBe(0);
      expect(await count()).toBe(0);
    }));
    const counts = await runWithReadMemo(async () => {
      const before = await count();
      await asWriteRoute(() => field.createMany(event.id, [{ participantId: golfer.id }]));
      const added = await count();
      const row = await getPrisma().sportEventParticipant.findFirstOrThrow({ where: { sportEventId: event.id } });
      await asWriteRoute(() => field.delete(row.id));
      return { before, added, removed: await count() };
    });

    expectAtMostStatements(statements, 1);
    expect(counts).toEqual({ before: 0, added: 1, removed: 0 });
  });

  it('sees writes made earlier in the same request through the repositories', async () => {
    const { contest, event } = await seed();
    const { contests, sportEvents, sportLeagues } = repos();
    const renamed = `Renamed Open ${randomUUID().slice(0, 4)}`;

    const after = await runWithReadMemo(async () => {
      const before = expectDefined((await sportEvents.findContestEvents([event.id])).at(0));
      await contests.findWithDrawById(contest.id);
      await sportLeagues.findSettings(before.sportLeagueId);
      await asWriteRoute(() => contests.moveStatus([contest.id], { from: [ContestStatus.DRAFT], to: ContestStatus.OPEN, openedAt: new Date() }));
      await asWriteRoute(() => sportEvents.edit(event.id, { name: renamed }));
      await asWriteRoute(() => sportLeagues.setActive(before.sportLeagueId, false));
      return {
        contest: await contests.findWithDrawById(contest.id),
        event: (await sportEvents.findContestEvents([event.id])).at(0),
        sportLeague: await sportLeagues.findSettings(before.sportLeagueId),
      };
    });

    expect(after.contest?.status).toBe(ContestStatus.OPEN);
    expect(after.event?.name).toBe(renamed);
    expect(after.sportLeague?.isActive).toBe(false);
  });

  it('finds a team membership created after a read in the same request found none', async () => {
    const { user, league, squad } = await seed();
    const { squadMemberships } = repos();

    const after = await runWithReadMemo(async () => {
      const before = await squadMemberships.findByLeagueAndUser(league.id, user.id);
      await asWriteRoute(() => squadMemberships.create({
        squadId: squad.id, leagueId: league.id, userId: user.id, joinedAt: new Date(),
      }));
      return { before, team: await squadMemberships.findByLeagueAndUser(league.id, user.id) };
    });

    expect(after.before).toBeNull();
    expect(after.team?.squadId).toBe(squad.id);
  });

  it('reads no contest and no part of its configuration after the request deletes the contest', async () => {
    const { contest } = await seed();
    const { contests, configurations } = repos();
    await asWriteRoute(async () => writeFixtureConfiguration(getAppPrisma(), { contestId: contest.id, templateId: await contestTemplateId(getPrisma(), contest.id), rules: testRules('TIERED'), scoring: TEST_SCORING }, null));

    const after = await runWithReadMemo(async () => {
      await contests.findWithDrawById(contest.id);
      const parts = () => Promise.all([
        configurations.findRulesByContest(contest.id), configurations.findPickSetupByContest(contest.id),
        configurations.findRosterRulesByContest(contest.id), configurations.findScoringSetupByContest(contest.id), configurations.findRosterScoringByContest(contest.id),
        configurations.findBracketScoringByContest(contest.id), configurations.findGamePickRulesByContest(contest.id), configurations.findForEditByContest(contest.id),
      ]);
      const before = await parts();
      await contests.delete(contest.id);
      return { before, contest: await contests.findWithDrawById(contest.id), parts: await parts() };
    });

    expect(after.before).not.toContain(null);
    expect(after).toMatchObject({ contest: null, parts: Array(8).fill(null) });
  });

  it('sees the new rules, scoring and tiebreaker setup after the request edits the contest\'s settings, whichever part it had read (#3987)', async () => {
    const { contest } = await seed();
    const { configurations } = repos();
    const written = await asWriteRoute(async () => writeFixtureConfiguration(getAppPrisma(), { contestId: contest.id, templateId: await contestTemplateId(getPrisma(), contest.id), rules: testRules('TIERED'), scoring: TEST_SCORING }, null));
    const rules = { ...testRules('TIERED'), picksPerTier: 3, countedScores: 2 };

    const after = await runWithReadMemo(async () => {
      const read = async () => [
        await configurations.findRulesByContest(contest.id), (await configurations.findPickSetupByContest(contest.id))?.rules,
        (await configurations.findRosterRulesByContest(contest.id))?.rules, (await configurations.findRosterScoringByContest(contest.id))?.rules,
        (await configurations.findGamePickRulesByContest(contest.id))?.rules, (await configurations.findScoringSetupByContest(contest.id))?.rules, (await configurations.findForEditByContest(contest.id))?.rules,
      ];
      const before = await read();
      await asWriteRoute(() => configurations.editSettings(written.id, { rules, maxEntriesPerSquad: null }));
      return { before, now: await read() };
    });

    expect(after.before).toEqual(Array(7).fill(testRules('TIERED')));
    expect(after.now).toEqual(Array(7).fill(rules));
  });

  it("sees a covered slot's new status after the request moves it (#3834)", async () => {
    const { contest } = await seed();
    const { contests } = repos();

    const after = await runWithReadMemo(async () => {
      const before = expectDefined(await contests.findWithDrawById(contest.id));
      const slot = expectDefined(before.coveredSlots[0]);
      expect(slot.status).toBe(SeasonSlotStatus.SCHEDULED);
      await asWriteRoute(() => integrationAdapters().slotStatuses.moveStatus(
        slot.seasonSlotId, { from: [SeasonSlotStatus.SCHEDULED], to: SeasonSlotStatus.IN_PROGRESS, movedAt: new Date() }, [],
      ));
      return expectDefined(await contests.findWithDrawById(contest.id));
    });

    expect(after.coveredSlots.map((slot) => slot.status)).toEqual([SeasonSlotStatus.IN_PROGRESS]);
  });

  it("sees a covered slot's new lock after the request writes it, in a batch read (#3834)", async () => {
    const { contest } = await seed();
    const { contests } = repos();
    const locksAt = new Date('2026-06-04T11:30:00.000Z');

    const after = await runWithReadMemo(async () => {
      const [before] = await contests.findWithDrawByIds([contest.id]);
      const slot = expectDefined(expectDefined(before).coveredSlots[0]);
      expect(slot.locksAt).not.toEqual(locksAt);
      await asJobUnit(() => integrationAdapters(getAppPrisma()).sportLeagueSeasons.writeSlotLocks({
        slots: [{ seasonSlotId: slot.seasonSlotId, locksAt, lockSource: LockSource.START_TIME }],
        now: new Date('2026-06-01T00:00:00.000Z'),
        jobs: [],
      }));
      return contests.findWithDrawByIds([contest.id]);
    });

    expect(after.flatMap((read) => read.coveredSlots.map((slot) => slot.locksAt))).toEqual([locksAt]);
  });
});
