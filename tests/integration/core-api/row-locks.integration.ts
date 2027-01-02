/**
 * The lock code (#3154): every row lock, the Game advisory lock and the due-row claims, the only
 * raw SQL an adapter reaches. Each lock is taken inside a unit of work and probed from a second
 * connection with NOWAIT, so "another writer waits" is seen as a refusal at once, never by timing.
 */
import { randomUUID } from 'node:crypto';
import { LeaguePlan, ParticipantType } from '@poolmaster/shared/domain';
import {
  cleanupTestData,
  createTestUser,
  getAppPrisma,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import type { RowLocks } from '../../../packages/core-api/src/adapters/row-locks';
import { anySeason } from '../../support/contest-rows';
import { dueRowClaimsOver, rowLocksOver } from '../../support/lock-code';
import { seedEventWithField } from '../list-route-seeds';
import { recordStatements, statementParams, type RecordedStatement } from '../statement-log';
import { mayFailOnConstraint, rememberRowLocks, RowLockStrength, rowLocksNotHeld } from '../../../packages/core-api/src/core/unit-of-work';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const NOW = new Date('2026-06-01T12:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const REFUSED = /could not obtain lock/;

/** A league on `plan` with a member, their team, a contest and an entry; a participant; a config row. */
async function seedRows(plan: LeaguePlan, planRenewsAt: Date) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const member = await createTestUser({ firstName: 'Row', lastName: `Lock${suffix}` });
  const league = await prisma.league.create({
    data: { cupName: 'Test Cup', leagueCode: `RL${suffix.toUpperCase()}`, name: `Row Lock League ${suffix}`, iconKey: 'TROPHY', plan, planRenewsAt },
  });
  const squad = await prisma.squad.create({ data: { leagueId: league.id, name: `Row Lock Team ${suffix}`, createdBy: member.user.id } });
  const season = await anySeason(prisma, 2026);
  const contest = await prisma.contest.create({
    data: { leagueId: league.id, ...season, name: `Row Lock Contest ${suffix}`, status: 'OPEN', contestType: 'RANDOM_DRAW' },
  });
  const entry = await prisma.contestEntry.create({ data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: `Row Lock Entry ${suffix}` } });
  const sportLeague = await prisma.sportLeague.findFirstOrThrow({ select: { id: true } });
  const participant = await prisma.sportLeagueParticipant.create({
    data: { sportLeagueId: sportLeague.id, name: `Row Lock Player ${suffix}`, participantType: ParticipantType.INDIVIDUAL },
    select: { id: true },
  });
  const config = await prisma.platformRuntimeConfig.create({ data: { configKey: `row-lock-${suffix}`, configJson: {} }, select: { configKey: true } });
  return { memberId: member.user.id, leagueId: league.id, contestId: contest.id, squadId: squad.id, entryId: entry.id, sportLeagueId: sportLeague.id, participantId: participant.id, configKey: config.configKey };
}

type Rows = Awaited<ReturnType<typeof seedRows>>;

/** Another writer's try at each row, on a second connection, refused at once while the row is locked against it. */
const probes = {
  contest: {
    update: (rows: Rows) => getPrisma().$queryRaw`SELECT id FROM "contests" WHERE id = ${rows.contestId}::uuid FOR UPDATE NOWAIT`,
    keyShare: (rows: Rows) => getPrisma().$queryRaw`SELECT id FROM "contests" WHERE id = ${rows.contestId}::uuid FOR KEY SHARE NOWAIT`,
  },
  entry: {
    update: (rows: Rows) => getPrisma().$queryRaw`SELECT id FROM "contest_entries" WHERE id = ${rows.entryId}::uuid FOR UPDATE NOWAIT`,
    keyShare: (rows: Rows) => getPrisma().$queryRaw`SELECT id FROM "contest_entries" WHERE id = ${rows.entryId}::uuid FOR KEY SHARE NOWAIT`,
  },
  squad: {
    update: (rows: Rows) => getPrisma().$queryRaw`SELECT id FROM "squads" WHERE id = ${rows.squadId}::uuid FOR NO KEY UPDATE NOWAIT`,
    keyShare: (rows: Rows) => getPrisma().$queryRaw`SELECT id FROM "squads" WHERE id = ${rows.squadId}::uuid FOR KEY SHARE NOWAIT`,
  },
  member: {
    update: (rows: Rows) => getPrisma().$queryRaw`SELECT id FROM "users" WHERE id = ${rows.memberId}::uuid FOR NO KEY UPDATE NOWAIT`,
    keyShare: (rows: Rows) => getPrisma().$queryRaw`SELECT id FROM "users" WHERE id = ${rows.memberId}::uuid FOR KEY SHARE NOWAIT`,
  },
  league: {
    update: (rows: Rows) => getPrisma().$queryRaw`SELECT id FROM "leagues" WHERE id = ${rows.leagueId}::uuid FOR NO KEY UPDATE NOWAIT`,
    keyShare: (rows: Rows) => getPrisma().$queryRaw`SELECT id FROM "leagues" WHERE id = ${rows.leagueId}::uuid FOR KEY SHARE NOWAIT`,
  },
  sportLeague: {
    update: (rows: Rows) => getPrisma().$queryRaw`SELECT id FROM "sport_leagues" WHERE id = ${rows.sportLeagueId}::uuid FOR UPDATE NOWAIT`,
    keyShare: (rows: Rows) => getPrisma().$queryRaw`SELECT id FROM "sport_leagues" WHERE id = ${rows.sportLeagueId}::uuid FOR KEY SHARE NOWAIT`,
  },
  participant: {
    update: (rows: Rows) => getPrisma().$queryRaw`SELECT id FROM "sport_league_participants" WHERE id = ${rows.participantId}::uuid FOR UPDATE NOWAIT`,
    keyShare: (rows: Rows) => getPrisma().$queryRaw`SELECT id FROM "sport_league_participants" WHERE id = ${rows.participantId}::uuid FOR KEY SHARE NOWAIT`,
  },
  config: {
    update: (rows: Rows) => getPrisma().$queryRaw`SELECT id FROM "platform_runtime_configs" WHERE "config_key" = ${rows.configKey} FOR UPDATE NOWAIT`,
    keyShare: (rows: Rows) => getPrisma().$queryRaw`SELECT id FROM "platform_runtime_configs" WHERE "config_key" = ${rows.configKey} FOR KEY SHARE NOWAIT`,
  },
};

type Probe = keyof typeof probes;
type Take = (locks: RowLocks, rows: Rows) => Promise<unknown>;

const locks = () => rowLocksOver(getAppPrisma());
const paidLeague = () => seedRows(LeaguePlan.PRO, new Date(NOW.getTime() + 30 * DAY_MS));

describe('RowLocks', () => {
  const forUpdate: Array<[string, Probe, Take]> = [
    ['contest', 'contest', (taken, rows) => taken.contest(rows.contestId)],
    ['contests', 'contest', (taken, rows) => taken.contests([rows.contestId, rows.contestId])],
    ['contestsAtOnce', 'contest', (taken, rows) => taken.contestsAtOnce([rows.contestId])],
    ['contestEntry', 'entry', (taken, rows) => taken.contestEntry(rows.entryId)],
    ['league', 'league', (taken, rows) => taken.league(rows.leagueId)],
    ['squadForDelete', 'squad', (taken, rows) => taken.squadForDelete(rows.squadId)],
    ['leaguesRenewingBetween', 'league', (taken) => taken.leaguesRenewingBetween(LeaguePlan.PRO, NOW, new Date(NOW.getTime() + 60 * DAY_MS))],
    ['sportLeague', 'sportLeague', (taken, rows) => taken.sportLeague(rows.sportLeagueId)],
    ['participant', 'participant', (taken, rows) => taken.participant(rows.participantId)],
    ['platformRuntimeConfig', 'config', (taken, rows) => taken.platformRuntimeConfig(rows.configKey)],
    ['memberForDelete', 'member', (taken, rows) => taken.memberForDelete(rows.memberId)],
  ];

  it.each(forUpdate)('%s holds its row against another writer and against a new row that references it, until its unit of work ends', async (_name, probe, take) => {
    const rows = await paidLeague();

    await getAppPrisma().$transaction(async () => {
      await take(locks(), rows);
      await expect(probes[probe].update(rows)).rejects.toThrow(REFUSED);
      await expect(probes[probe].keyShare(rows)).rejects.toThrow(REFUSED);
    });

    await expect(probes[probe].update(rows)).resolves.toHaveLength(1);
  });

  const forNoKeyUpdate: Array<[string, Probe, Take]> = [
    ['member', 'member', (taken, rows) => taken.member(rows.memberId)],
    ['leagueForMembership', 'league', (taken, rows) => taken.leagueForMembership(rows.leagueId)],
    ['squadForSeats', 'squad', (taken, rows) => taken.squadForSeats(rows.squadId)],
  ];

  it.each(forNoKeyUpdate)('%s holds its row against another writer, and leaves a new row that references it free to be written', async (_name, probe, take) => {
    const rows = await paidLeague();

    await getAppPrisma().$transaction(async () => {
      await take(locks(), rows);
      await expect(probes[probe].update(rows)).rejects.toThrow(REFUSED);
      await expect(probes[probe].keyShare(rows)).resolves.toHaveLength(1);
    });

    await expect(probes[probe].update(rows)).resolves.toHaveLength(1);
  });

  it('activeRootAdmins holds each active root admin\'s row against another writer, answers their ids in id order, and leaves a member\'s row alone', async () => {
    const rows = await paidLeague();
    const admins = [await createTestUser({ isRootAdmin: true }), await createTestUser({ isRootAdmin: true })].map((admin) => admin.user.id);
    const adminProbe = (id: string) => getPrisma().$queryRaw`SELECT id FROM "users" WHERE id = ${id}::uuid FOR NO KEY UPDATE NOWAIT`;

    await getAppPrisma().$transaction(async () => {
      const locked = await locks().activeRootAdmins();
      expect(locked).toEqual([...locked].sort());
      expect(locked).toEqual(expect.arrayContaining(admins));
      expect(locked).not.toContain(rows.memberId);
      for (const id of admins) await expect(adminProbe(id)).rejects.toThrow(REFUSED);
      await expect(probes.member.update(rows)).resolves.toHaveLength(1);
    });

    await expect(adminProbe(admins[0])).resolves.toHaveLength(1);
  });

  it('leaguesRenewingBetween answers and locks only leagues on the plan named whose renewal falls strictly inside the window', async () => {
    const inside = await seedRows(LeaguePlan.PRO, new Date(NOW.getTime() + 30 * DAY_MS));
    const otherPlan = await seedRows(LeaguePlan.PREMIUM, new Date(NOW.getTime() + 30 * DAY_MS));
    const atTheEnd = await seedRows(LeaguePlan.PRO, new Date(NOW.getTime() + 60 * DAY_MS));
    const ended = await seedRows(LeaguePlan.PRO, new Date(NOW.getTime() - DAY_MS));

    await getAppPrisma().$transaction(async () => {
      const locked = await locks().leaguesRenewingBetween(LeaguePlan.PRO, NOW, new Date(NOW.getTime() + 60 * DAY_MS));
      expect(locked).toContain(inside.leagueId);
      for (const left of [otherPlan, atTheEnd, ended]) {
        expect(locked).not.toContain(left.leagueId);
        await expect(probes.league.update(left)).resolves.toHaveLength(1);
      }
    });
  });

  it('leaguesWithEndedPlans answers and locks each paid league whose renewal has passed, with its plan, and leaves a running one and a free one alone', async () => {
    const ended = await seedRows(LeaguePlan.PREMIUM, new Date(NOW.getTime() - DAY_MS));
    const running = await seedRows(LeaguePlan.PREMIUM, new Date(NOW.getTime() + DAY_MS));
    const free = await seedRows(LeaguePlan.FREE, new Date(NOW.getTime() - DAY_MS));

    await getAppPrisma().$transaction(async () => {
      const locked = await locks().leaguesWithEndedPlans(NOW);
      expect(locked).toContainEqual({ id: ended.leagueId, plan: LeaguePlan.PREMIUM });
      expect(locked.map((league) => league.id)).not.toEqual(expect.arrayContaining([running.leagueId]));
      expect(locked.map((league) => league.id)).not.toEqual(expect.arrayContaining([free.leagueId]));
      await expect(probes.league.update(ended)).rejects.toThrow(REFUSED);
      await expect(probes.league.update(running)).resolves.toHaveLength(1);
    });
    // Other suites' leagues may have ended plans too; this test moved none of them.
    await expect(probes.league.update(ended)).resolves.toHaveLength(1);
  });

  it('squadForSeats and squadForDelete answer the team\'s status their lock read, and null for an id no team has', async () => {
    const rows = await paidLeague();

    await getAppPrisma().$transaction(async () => {
      await expect(locks().squadForSeats(rows.squadId)).resolves.toBe('ACTIVE');
      await expect(locks().squadForDelete(rows.squadId)).resolves.toBe('ACTIVE');
      await expect(locks().squadForSeats(randomUUID())).resolves.toBeNull();
      await expect(locks().squadForDelete(randomUUID())).resolves.toBeNull();
    });
  });

  it('actor holds the account\'s row against its delete until its unit of work ends, and leaves another writer and a new row that references it free', async () => {
    const rows = await paidLeague();
    const forDelete = () => getPrisma().$queryRaw`SELECT id FROM "users" WHERE id = ${rows.memberId}::uuid FOR UPDATE NOWAIT`;

    await getAppPrisma().$transaction(async () => {
      await expect(locks().actor(rows.memberId)).resolves.toBe(true);
      await expect(forDelete()).rejects.toThrow(REFUSED);
      await expect(probes.member.update(rows)).resolves.toHaveLength(1);
      await expect(probes.member.keyShare(rows)).resolves.toHaveLength(1);
    });

    await expect(forDelete()).resolves.toHaveLength(1);
  });

  it('actor and memberForDelete answer false, locking nothing, for an account that is gone', async () => {
    await getAppPrisma().$transaction(async () => {
      await expect(locks().actor(randomUUID())).resolves.toBe(false);
      await expect(locks().memberForDelete(randomUUID())).resolves.toBe(false);
    });
  });

  it('sportLeague and participant answer false, locking nothing, for an id no row has', async () => {
    await getAppPrisma().$transaction(async () => {
      await expect(locks().sportLeague(randomUUID())).resolves.toBe(false);
      await expect(locks().participant(randomUUID())).resolves.toBe(false);
    });
  });

  it('sportLeague and participant answer true for a row they locked', async () => {
    const rows = await paidLeague();
    await getAppPrisma().$transaction(async () => {
      await expect(locks().sportLeague(rows.sportLeagueId)).resolves.toBe(true);
      await expect(locks().participant(rows.participantId)).resolves.toBe(true);
    });
  });

  it('participantsForOverrides holds each participant named against another writer, answers the ids it locked in id order, leaves another participant of the league alone, and takes nothing for no ids (#3285)', async () => {
    const rows = await paidLeague();
    const prisma = getPrisma();
    const [second, other] = await Promise.all(['Second', 'Other'].map((name) => prisma.sportLeagueParticipant.create({ data: { sportLeagueId: rows.sportLeagueId, name: `${name} ${randomUUID()}`, participantType: ParticipantType.INDIVIDUAL }, select: { id: true } })));
    const probe = (id: string) => prisma.$queryRaw`SELECT id FROM "sport_league_participants" WHERE id = ${id}::uuid FOR NO KEY UPDATE NOWAIT`;

    await getAppPrisma().$transaction(async () => {
      await expect(locks().participantsForOverrides([])).resolves.toEqual([]);
      await expect(probe(rows.participantId)).resolves.toHaveLength(1);
      const locked = await locks().participantsForOverrides([second.id, rows.participantId, randomUUID()]);
      expect(locked).toEqual([second.id, rows.participantId].sort());
      for (const id of locked) await expect(probe(id)).rejects.toThrow(REFUSED);
      await expect(probe(other.id)).resolves.toHaveLength(1);
    });
  });

  it('contestsAtOnce and contests take nothing for no ids, leaving every contest free to write', async () => {
    const rows = await paidLeague();
    await getAppPrisma().$transaction(async () => {
      await locks().contestsAtOnce([]);
      await locks().contests([]);
      await expect(probes.contest.update(rows)).resolves.toHaveLength(1);
    });
  });

  it('sportEventsAtOnce holds every event named FOR NO KEY UPDATE until its unit of work ends, leaving new rows under them free, and takes nothing for no ids', async () => {
    const events = [(await seedEventWithField(1)).event, (await seedEventWithField(1)).event];
    const update = (sportEventId: string) => getPrisma().$queryRaw`SELECT id FROM "sport_events" WHERE id = ${sportEventId}::uuid FOR UPDATE NOWAIT`;
    const keyShare = (sportEventId: string) => getPrisma().$queryRaw`SELECT id FROM "sport_events" WHERE id = ${sportEventId}::uuid FOR KEY SHARE NOWAIT`;

    await getAppPrisma().$transaction(async () => {
      await locks().sportEventsAtOnce([]);
      for (const event of events) await expect(update(event.id)).resolves.toHaveLength(1);
    });
    await getAppPrisma().$transaction(async () => {
      await locks().sportEventsAtOnce(events.map((event) => event.id).reverse());
      for (const event of events) {
        await expect(update(event.id)).rejects.toThrow(REFUSED);
        await expect(keyShare(event.id)).resolves.toHaveLength(1);
      }
    });

    for (const event of events) await expect(update(event.id)).resolves.toHaveLength(1);
  });

  it('gamePlayerStatsOf holds each Game\'s advisory lock until its unit of work ends, and no other Game\'s', async () => {
    const [held, other] = [randomUUID(), randomUUID()];
    const free = async (gameId: string): Promise<boolean> => {
      // A transaction of its own: the try's lock, when it gets one, is released as that ends.
      const [{ free: got }] = await getPrisma().$transaction((tx) => tx.$queryRaw<[{ free: boolean }]>`SELECT pg_try_advisory_xact_lock(hashtextextended(${gameId}::uuid::text, 0)) AS free`);
      return got;
    };

    await getAppPrisma().$transaction(async () => {
      await locks().gamePlayerStatsOf([held]);
      await expect(free(held)).resolves.toBe(false);
      await expect(free(other)).resolves.toBe(true);
    });

    await expect(free(held)).resolves.toBe(true);
  });

  it('refuses to take a lock with no unit of work open, where it would be released at once', async () => {
    const rows = await paidLeague();

    await expect(locks().contest(rows.contestId)).rejects.toThrow(/outside a unit of work/);
    await expect(locks().member(rows.memberId)).rejects.toThrow(/outside a unit of work/);
    await expect(locks().gamePlayerStatsOf([randomUUID()])).rejects.toThrow(/outside a unit of work/);
  });
});

describe('RowLocks remembered by the unit of work (#3731)', () => {
  const eventLocks = (statements: readonly RecordedStatement[]) => statements.filter(({ sql }) => sql.includes('FROM "sport_events"') && sql.includes('FOR NO KEY UPDATE'));
  const update = (sportEventId: string) => getPrisma().$queryRaw`SELECT id FROM "sport_events" WHERE id = ${sportEventId}::uuid FOR UPDATE NOWAIT`;

  it('sends no statement for a sport event lock the unit already holds, and a new unit locks the event again', async () => {
    const { event } = await seedEventWithField(1);

    const { result: held, statements } = await recordStatements(() => getAppPrisma().$transaction(async () => {
      const first = await locks().sportEvent(event.id);
      const again = await locks().sportEvent(event.id);
      await locks().sportEventsAtOnce([event.id]);
      await expect(update(event.id)).rejects.toThrow(REFUSED);
      return [first, again];
    }));
    expect(held).toEqual([true, true]);
    expect(eventLocks(statements)).toHaveLength(1);

    const next = await recordStatements(() => getAppPrisma().$transaction(() => locks().sportEvent(event.id)));
    expect(eventLocks(next.statements)).toHaveLength(1);
  });

  it('locks only the events of many the unit does not hold yet, in one statement in id order, and holds them all', async () => {
    const events = [(await seedEventWithField(1)).event, (await seedEventWithField(1)).event, (await seedEventWithField(1)).event];
    const [first, ...rest] = events.map((event) => event.id);

    const { statements } = await recordStatements(() => getAppPrisma().$transaction(async () => {
      await locks().sportEvent(first);
      await locks().sportEventsAtOnce([...rest].reverse().concat(first));
      for (const id of [first, ...rest]) await expect(update(id)).rejects.toThrow(REFUSED);
    }));

    const [single, many, ...more] = eventLocks(statements);
    expect(more).toEqual([]);
    expect(statementParams(single)).toEqual([first]);
    expect(statementParams(many)).toEqual([[...rest].reverse()]);
    expect(many.sql).toContain('ORDER BY id');
  });

  it('counts a lock held at a strength as held at every weaker one, and not at a stronger one', async () => {
    await getAppPrisma().$transaction(async () => {
      rememberRowLocks('rows', ['a'], RowLockStrength.KEY_SHARE);
      rememberRowLocks('rows', ['b'], RowLockStrength.UPDATE);
      rememberRowLocks('rows', ['b'], RowLockStrength.KEY_SHARE);

      expect(rowLocksNotHeld('rows', ['a', 'b', 'c'], RowLockStrength.KEY_SHARE)).toEqual(['c']);
      expect(rowLocksNotHeld('rows', ['a', 'b', 'c'], RowLockStrength.NO_KEY_UPDATE)).toEqual(['a', 'c']);
      expect(rowLocksNotHeld('rows', ['a', 'b'], RowLockStrength.UPDATE)).toEqual(['a']);
      expect(rowLocksNotHeld('other', ['a'], RowLockStrength.KEY_SHARE)).toEqual(['a']);
    });
  });

  it('forgets a lock taken inside a savepoint that is rolled back, which Postgres released, and takes it again', async () => {
    const { event } = await seedEventWithField(1);

    const { statements } = await recordStatements(() => getAppPrisma().$transaction(async () => {
      await expect(mayFailOnConstraint(async () => {
        await locks().sportEvent(event.id);
        throw new Error('the step is undone');
      })).rejects.toThrow('the step is undone');
      await expect(update(event.id)).resolves.toHaveLength(1);
      await locks().sportEvent(event.id);
      await expect(update(event.id)).rejects.toThrow(REFUSED);
    }));

    expect(eventLocks(statements)).toHaveLength(2);
  });
});

describe('DueRowClaims', () => {
  it('refuses to claim with no unit of work open, where the rows would be unlocked before they were marked', async () => {
    const claims = dueRowClaimsOver(getAppPrisma());

    await expect(claims.dueBackgroundJobs(NOW, 1)).rejects.toThrow(/outside a unit of work/);
    await expect(claims.dueJobItemIds(NOW, 1)).rejects.toThrow(/outside a unit of work/);
    await expect(claims.dueEmailMessageIds(NOW, 1, [])).rejects.toThrow(/outside a unit of work/);
  });
});
