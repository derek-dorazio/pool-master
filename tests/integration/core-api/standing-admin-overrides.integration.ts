/**
 * Every standing root admin override, in one list (#3283 slice 3e): the repository's one read
 * across leagues, and the root admin route that answers it with each fact's value now.
 */
import { randomUUID } from 'node:crypto';
import {
  AdminOverrideCloseReason,
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideLockScope,
  AdminOverrideStatus,
  AdminOverrideSubject,
  PeriodKind,
  ProviderCode,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  ProviderSyncFindingStatus,
  Sport,
  StartPrecision,
  type AdminOverrideKey,
} from '@poolmaster/shared/domain';
import { zErrorEnvelope, zStandingAdminOverridesResponse } from '@poolmaster/contract/sdk/schemas';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { expectDefined } from '../../support/expect-defined';
import { linkedProviderEvent } from '../../support/event-edition';
import { createMatchRow, rowSideId } from '../../support/match-rows';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { asWriteRoute, cleanupTestData, createTestUser, eachCallAsWriteRoute, getApp, getPrisma, integrationAdapters, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { findUnindexedScans } from '../index-check';
import { expectConstantQueries, expectSameStatementCount } from '../query-scaling';
import { expectAtMostStatements, recordStatements } from '../statement-log';

beforeAll(async () => { await setupIntegrationTests(); });
afterAll(async () => { await teardownIntegrationTests(); });
beforeEach(() => cleanupTestData());

const DAY = 24 * 60 * 60 * 1000;
const KICKOFF = new Date('2027-05-02T19:30:00.000Z');
/** The overrides repository, each write run as the root admin's write route runs it (#3697). */
const overrides = () => eachCallAsWriteRoute(integrationAdapters().adminOverrides, ['open', 'keepEachOverFeed', 'closeByAdmin']);

/** A head-to-head league of its own. */
async function footballLeague() {
  return insertTestSportLeague(getPrisma(), { sport: Sport.FOOTBALL, name: `Standing League ${randomUUID().slice(0, 8)}` });
}

/**
 * An event of a head-to-head league (a new one unless named) with `games` matches, each one Game:
 * match 1 kicking off at `KICKOFF`, the rest with no kickoff, every one with two periods played.
 * `asWeek` makes it a week event, which stores no name and is named from its WEEK slot.
 */
async function eventWithGames(games: number, sportLeagueId?: string, asWeek = false) {
  const prisma = getPrisma();
  const event = await linkedProviderEvent(prisma, { providerCode: ProviderCode.BALLDONTLIE, externalId: `standing-${randomUUID()}`, name: 'Standing Open', startDate: new Date(Date.now() + 10 * DAY), sportLeagueId: sportLeagueId ?? (await footballLeague()).id });
  const round = await prisma.sportEventRound.findFirstOrThrow({ where: { sportEventId: event.id, roundNumber: 1 }, select: { id: true } });
  const slot = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { id: true, seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } } });
  if (asWeek) {
    await prisma.sportLeagueCompetitionSlot.update({ where: { id: slot.seasonSlot.sportLeagueCompetitionSlotId }, data: { slotKind: 'WEEK', weekNumber: 1 } });
    await prisma.sportEvent.update({ where: { id: event.id }, data: { name: null } });
  }
  const rows = [];
  for (let matchNumber = 1; matchNumber <= games; matchNumber += 1) {
    const match = await createMatchRow(prisma, {
      sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId: slot.id, matchNumber, teams: [null, null], isNeutralSite: true,
      scheduledDate: matchNumber === 1 ? KICKOFF : null, periods: [[7, 3], [10, 14]],
    });
    const game = await prisma.sportEventRoundMatchGame.findFirstOrThrow({
      where: { sportEventRoundMatchId: match.id, gameNumber: 1 },
      select: { id: true, sideResults: { select: { id: true, side: { select: { id: true, sideNumber: true } } } } },
    });
    const sideResultOf = (sideNumber: number) => {
      const sideId = rowSideId({ sides: game.sideResults.map(({ side }) => side) }, sideNumber);
      const result = game.sideResults.find(({ side }) => side.id === sideId);
      if (result === undefined) throw new Error(`Game ${game.id} has no side ${String(sideNumber)} result.`);
      return result.id;
    };
    rows.push({ gameId: game.id, sideResultOf });
  }
  return { event, games: rows };
}

/** A field row on the event, ranked 5 by its feed. */
async function fieldRowOf(event: { id: string; sportLeagueId: string }) {
  const prisma = getPrisma();
  const participant = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: event.sportLeagueId, name: `Ranked ${randomUUID().slice(0, 8)}`, participantType: 'TEAM' } });
  return prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id, ranking: 5 }, select: { id: true } });
}

const rankingOf = (sportEventParticipantId: string): AdminOverrideKey => ({ fact: AdminOverrideFact.FIELD_ROW_RANKING, subjectId: sportEventParticipantId });
const kickoffOf = (gameId: string): AdminOverrideKey => ({ fact: AdminOverrideFact.GAME_KICKOFF, subjectId: gameId });
const periodsOf = (sideResultId: string): AdminOverrideKey => ({ fact: AdminOverrideFact.GAME_PERIOD_SCORES, subjectId: sideResultId });
const finalOf = (sideResultId: string): AdminOverrideKey => ({ fact: AdminOverrideFact.GAME_SIDE_SCORE, subjectId: sideResultId });
const open = (userId: string, subject: AdminOverrideKey, kind: AdminOverrideKind, enteredAt: Date) =>
  overrides().open({ subject, kind, enteredByUserId: userId, enteredAt, note: 'From the league\'s own site' });

/** A finding about the override, raised last by a run of its event's league. */
async function findingOf(overrideId: string, sportLeagueId: string, sportEventId: string, status: ProviderSyncFindingStatus, lastSeenAt: Date, kind: ProviderSyncFindingKind = ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE) {
  const prisma = getPrisma();
  const run = await prisma.providerSyncRun.create({ data: { kind: 'SCORES', trigger: 'SCHEDULE', providerId: BALLDONTLIE_TEST_PROVIDER_ID, sportLeagueId, sportEventId, status: 'COMPLETED' } });
  const finding = await prisma.providerSyncFinding.create({
    data: {
      kind, severity: ProviderSyncFindingSeverity.WARNING, status, sportLeagueId, sportEventId,
      adminOverrideId: overrideId, syncRunId: run.id, firstSeenAt: lastSeenAt, lastSeenAt, statusChangedAt: lastSeenAt,
    },
  });
  return { runId: run.id, findingId: finding.id };
}

describe('PrismaAdminOverrideRepository.standingOverrides (#3283)', () => {
  it('reads every standing override of every fact in every league in one statement, oldest entry first, each with where it stands (a Game, a Game side or an Event Field row) and who entered it, the run that last raised a finding about it and its open finding, leaving out closed ones', async () => {
    const admin = (await createTestUser({ isRootAdmin: true })).user;
    const other = await footballLeague();
    const tour = await eventWithGames(2);
    const elsewhere = await eventWithGames(1, other.id);
    const first = expectDefined(tour.games[0], 'first Game');
    const second = expectDefined(tour.games[1], 'second Game');
    const theirs = expectDefined(elsewhere.games[0], 'the other league\'s Game');
    const correction = await open(admin.id, periodsOf(first.sideResultOf(2)), AdminOverrideKind.CORRECTION, new Date('2027-04-01T12:00:00Z'));
    const fill = await open(admin.id, kickoffOf(theirs.gameId), AdminOverrideKind.FILL, new Date('2027-04-02T12:00:00Z'));
    const kept = await open(admin.id, periodsOf(second.sideResultOf(1)), AdminOverrideKind.CORRECTION, new Date('2027-04-03T12:00:00Z'));
    const fieldRow = await fieldRowOf(tour.event);
    const ranked = await open(admin.id, rankingOf(fieldRow.id), AdminOverrideKind.CORRECTION, new Date('2027-04-03T18:00:00Z'));
    const closed = await open(admin.id, kickoffOf(second.gameId), AdminOverrideKind.FILL, new Date('2027-03-01T12:00:00Z'));
    await overrides().keepEachOverFeed([{ overrideId: kept.id, keptAgainstFeedValue: [] }], { keptByUserId: admin.id, keptAt: new Date('2027-04-04T12:00:00Z'), keptNote: 'The league confirmed it' });
    await overrides().closeByAdmin(closed.id, { reason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedByUserId: admin.id, closedAt: new Date('2027-03-02T12:00:00Z'), closedValue: null });
    const tourLeagueId = tour.event.sportLeagueId;
    const latest = await findingOf(correction.id, tourLeagueId, tour.event.id, ProviderSyncFindingStatus.OPEN, new Date('2027-04-06T12:00:00Z'));
    const resolved = await findingOf(kept.id, tourLeagueId, tour.event.id, ProviderSyncFindingStatus.RESOLVED, new Date('2027-04-05T12:00:00Z'));

    const { result, statements } = await recordStatements(() => overrides().standingOverrides());

    expect(statements).toHaveLength(1);
    expect(result.map((each) => [each.id, each.status, each.where, each.lastSyncRunId, each.openFindingId])).toEqual([
      [correction.id, AdminOverrideStatus.OPEN, { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: tour.event.id, gameId: first.gameId, sideNumber: 2 }, latest.runId, latest.findingId],
      [fill.id, AdminOverrideStatus.OPEN, { subject: AdminOverrideSubject.GAME, sportEventId: elsewhere.event.id, gameId: theirs.gameId }, null, null],
      [kept.id, AdminOverrideStatus.KEPT_OVER_FEED, { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: tour.event.id, gameId: second.gameId, sideNumber: 1 }, resolved.runId, null],
      [ranked.id, AdminOverrideStatus.OPEN, { subject: AdminOverrideSubject.FIELD_ROW, sportEventId: tour.event.id, sportEventParticipantId: fieldRow.id }, null, null],
    ]);
    expect(result[1]).toMatchObject({ enteredBy: { id: admin.id }, note: 'From the league\'s own site', kind: AdminOverrideKind.FILL });
  });

  it('reads none when no override stands', async () => {
    await expect(overrides().standingOverrides()).resolves.toEqual([]);
  });
});

describe('AdminOverridePlaces over the owners\' own reads (#3975)', () => {
  it('names the place of each standing override and its sport league, a week event by its league and week, in the same few statements for 2 events as for 20', async () => {
    const admin = (await createTestUser({ isRootAdmin: true })).user;
    const { adminOverrides, adminOverridePlaces } = integrationAdapters();
    await expectSameStatementCount({
      seed: async (rows) => {
        const league = await footballLeague();
        for (let row = 0; row < rows; row += 1) {
          const { games } = await eventWithGames(1, league.id);
          await open(admin.id, kickoffOf(expectDefined(games[0], 'the Game').gameId), AdminOverrideKind.CORRECTION, new Date('2027-04-01T12:00:00Z'));
        }
        return league;
      },
      call: async (league) => {
        const placed = await adminOverridePlaces.placed(await adminOverrides.standingOverridesOfLeague(league.id, [AdminOverrideFact.GAME_KICKOFF]));
        for (const { named, sportLeague } of placed) expect([named, sportLeague]).toMatchObject([{ sportEventName: { name: 'Standing Open', weekName: null } }, { id: league.id, name: league.name, sport: Sport.FOOTBALL }]);
        return placed;
      },
      rowsShown: (placed) => placed.length,
    });
    const week = await eventWithGames(1, undefined, true);
    await open(admin.id, kickoffOf(expectDefined(week.games[0], 'the Game').gameId), AdminOverrideKind.CORRECTION, new Date('2027-04-01T12:00:00Z'));

    const [placed] = await adminOverridePlaces.placed(await adminOverrides.standingOverridesOfLeague(week.event.sportLeagueId, [AdminOverrideFact.GAME_KICKOFF]));

    expect(placed.named).toMatchObject({ sportEventId: week.event.id, sportEventName: { name: null, weekName: { league: placed.sportLeague.name, weekNumber: 1 } } });
  });
});

/** A fill the feed's value replaced, closed as the feed's write closes one (set-up only). */
const replacedByFeed = (overrideId: string, closedAt: Date) => getPrisma().adminOverride.update({
  where: { id: overrideId }, data: { status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_STATED, closedAt },
});

describe('PrismaAdminOverrideRepository.subjectOverrides (#3284 slices 7+8)', () => {
  it('reads every override a root admin can act on of one row [Cases: a standing correction, a standing fill of another fact, a fill the feed replaced while its finding is open], oldest entry first, each with its open finding, leaving out one removed, a replaced fill whose finding was answered and another row\'s, in a fixed number of indexed statements', async () => {
    const admin = (await createTestUser({ isRootAdmin: true })).user;
    const { event, games } = await eventWithGames(1);
    const game = expectDefined(games[0], 'the Game');
    const [home, away] = [game.sideResultOf(1), game.sideResultOf(2)];
    const replaced = await open(admin.id, periodsOf(home), AdminOverrideKind.FILL, new Date('2027-04-01T12:00:00Z'));
    await replacedByFeed(replaced.id, new Date('2027-04-01T13:00:00Z'));
    const replacedFinding = await findingOf(replaced.id, event.sportLeagueId, event.id, ProviderSyncFindingStatus.OPEN, new Date('2027-04-01T13:00:00Z'), ProviderSyncFindingKind.ADMIN_FILL_REPLACED);
    const answered = await open(admin.id, periodsOf(home), AdminOverrideKind.FILL, new Date('2027-04-01T14:00:00Z'));
    await replacedByFeed(answered.id, new Date('2027-04-01T15:00:00Z'));
    await findingOf(answered.id, event.sportLeagueId, event.id, ProviderSyncFindingStatus.RESOLVED, new Date('2027-04-01T15:00:00Z'), ProviderSyncFindingKind.ADMIN_FILL_REPLACED);
    const removed = await open(admin.id, finalOf(home), AdminOverrideKind.CORRECTION, new Date('2027-04-01T16:00:00Z'));
    await overrides().closeByAdmin(removed.id, { reason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedByUserId: admin.id, closedAt: new Date('2027-04-01T17:00:00Z'), closedValue: null });
    const correction = await open(admin.id, periodsOf(home), AdminOverrideKind.CORRECTION, new Date('2027-04-02T12:00:00Z'));
    const correctionFinding = await findingOf(correction.id, event.sportLeagueId, event.id, ProviderSyncFindingStatus.OPEN, new Date('2027-04-02T13:00:00Z'));
    const fill = await open(admin.id, finalOf(home), AdminOverrideKind.FILL, new Date('2027-04-03T12:00:00Z'));
    await open(admin.id, periodsOf(away), AdminOverrideKind.CORRECTION, new Date('2027-04-03T12:00:00Z'));

    const { result, statements } = await recordStatements(() => overrides().subjectOverrides({ subject: AdminOverrideSubject.GAME_SIDE, subjectId: home }));

    expect(result.map(({ override, openFindingId }) => [override.id, override.fact, override.status, openFindingId])).toEqual([
      [replaced.id, AdminOverrideFact.GAME_PERIOD_SCORES, AdminOverrideStatus.CLOSED, replacedFinding.findingId],
      [correction.id, AdminOverrideFact.GAME_PERIOD_SCORES, AdminOverrideStatus.OPEN, correctionFinding.findingId],
      [fill.id, AdminOverrideFact.GAME_SIDE_SCORE, AdminOverrideStatus.OPEN, null],
    ]);
    // The overrides, then as every record read has them: the side's Game and side (two), who entered them, and their open findings.
    expectAtMostStatements(statements, 6);
    await expect(findUnindexedScans(statements.map(({ sql }) => ({ sql, test: 'PrismaAdminOverrideRepository.subjectOverrides' })))).resolves.toEqual([]);
  });

  it('reads none for a row nothing stands on', async () => {
    await expect(overrides().subjectOverrides({ subject: AdminOverrideSubject.GAME_SIDE, subjectId: randomUUID() })).resolves.toEqual([]);
  });
});

describe('PrismaAdminOverrideRepository.closeManyByAdmin and keepEachOverFeed (#3284 slices 7+8)', () => {
  /** A field row, the subject with the most facts, holding a correction of each of its four. */
  async function fieldRowWithFourCorrections() {
    const admin = (await createTestUser({ isRootAdmin: true })).user;
    const { event } = await eventWithGames(1);
    const fieldRow = await fieldRowOf(event);
    const facts = [AdminOverrideFact.FIELD_ROW_RANKING, AdminOverrideFact.FIELD_ROW_SEED, AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN, AdminOverrideFact.FIELD_ROW_STATUS] as const;
    const opened = [];
    for (const fact of facts) opened.push(await open(admin.id, { fact, subjectId: fieldRow.id }, AdminOverrideKind.CORRECTION, new Date('2027-04-01T12:00:00Z')));
    return { admin, ids: opened.map(({ id }) => id) };
  }

  it('closes each of a row\'s standing overrides as released with the value it held, one guarded write per value, and leaves out one that no longer stood', async () => {
    const { admin, ids } = await fieldRowWithFourCorrections();
    const [gone, ...standing] = ids;
    await overrides().closeByAdmin(expectDefined(gone, 'the first'), { reason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedByUserId: admin.id, closedAt: new Date(), closedValue: null });
    const closedAt = new Date('2027-04-02T12:00:00Z');

    const { result, statements } = await recordStatements(() => asWriteRoute(() => overrides().closeManyByAdmin(ids.map((overrideId, index) => ({ overrideId, close: { reason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedByUserId: admin.id, closedAt, closedValue: index + 1 } })))));

    expect(result).toEqual(standing);
    // In the route's one unit, no statement for the row and one per value: four for a field row, the subject with the most facts.
    expect(statements.filter(({ sql }) => sql.startsWith('UPDATE'))).toHaveLength(ids.length);
    expect(statements.filter(({ sql }) => sql.startsWith('SELECT') && !sql.includes('set_config'))).toEqual([]);
    const rows = await getPrisma().adminOverride.findMany({ where: { id: { in: standing } }, select: { id: true, status: true, closeReason: true, closedValue: true, closedAt: true } });
    expect(standing.map((id) => rows.find((row) => row.id === id))).toEqual(standing.map((id, index) => ({ id, status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedValue: index + 2, closedAt })));
  });

  it('keeps each of a row\'s open corrections over its own feed value with one note, one guarded write per value, and leaves out one no longer open', async () => {
    const { admin, ids } = await fieldRowWithFourCorrections();
    const [gone, ...open] = ids;
    await overrides().closeByAdmin(expectDefined(gone, 'the first'), { reason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedByUserId: admin.id, closedAt: new Date(), closedValue: null });

    const { result, statements } = await recordStatements(() => asWriteRoute(() => overrides().keepEachOverFeed(ids.map((overrideId, index) => ({ overrideId, keptAgainstFeedValue: index + 10 })), { keptByUserId: admin.id, keptAt: new Date(), keptNote: 'The tour confirmed them.' })));

    expect(result).toEqual(open);
    expect(statements.filter(({ sql }) => sql.startsWith('UPDATE'))).toHaveLength(ids.length);
    expect(statements.filter(({ sql }) => sql.startsWith('SELECT') && !sql.includes('set_config'))).toEqual([]);
    const rows = await getPrisma().adminOverride.findMany({ where: { id: { in: open } }, select: { id: true, status: true, keptNote: true, keptAgainstFeedValue: true } });
    expect(open.map((id) => rows.find((row) => row.id === id))).toEqual(open.map((id, index) => ({ id, status: AdminOverrideStatus.KEPT_OVER_FEED, keptNote: 'The tour confirmed them.', keptAgainstFeedValue: index + 11 })));
  });
});

describe('PrismaProviderSyncFindingRepository.openAboutOverrides and countOpenNotAboutOverridesByLeague (#3284 slices 7+8)', () => {
  it('reads each open finding about an override of the severities asked with its league and its override\'s fact and row, and counts the league\'s other open findings apart, leaving out a resolved one', async () => {
    const admin = (await createTestUser({ isRootAdmin: true })).user;
    const { event, games } = await eventWithGames(1);
    const game = expectDefined(games[0], 'the Game');
    const home = game.sideResultOf(1);
    const periods = await open(admin.id, periodsOf(home), AdminOverrideKind.CORRECTION, new Date('2027-04-01T12:00:00Z'));
    const final = await open(admin.id, finalOf(home), AdminOverrideKind.CORRECTION, new Date('2027-04-01T12:00:00Z'));
    const kickoff = await open(admin.id, kickoffOf(game.gameId), AdminOverrideKind.CORRECTION, new Date('2027-04-01T12:00:00Z'));
    const first = await findingOf(periods.id, event.sportLeagueId, event.id, ProviderSyncFindingStatus.OPEN, new Date('2027-04-02T12:00:00Z'));
    const second = await findingOf(final.id, event.sportLeagueId, event.id, ProviderSyncFindingStatus.OPEN, new Date('2027-04-03T12:00:00Z'));
    await findingOf(kickoff.id, event.sportLeagueId, event.id, ProviderSyncFindingStatus.RESOLVED, new Date('2027-04-04T12:00:00Z'));
    const run = await getPrisma().providerSyncRun.create({ data: { kind: 'SCORES', trigger: 'SCHEDULE', providerId: BALLDONTLIE_TEST_PROVIDER_ID, sportLeagueId: event.sportLeagueId, status: 'COMPLETED' } });
    await getPrisma().providerSyncFinding.create({ data: { kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT, severity: ProviderSyncFindingSeverity.WARNING, status: ProviderSyncFindingStatus.OPEN, sportLeagueId: event.sportLeagueId, providerId: BALLDONTLIE_TEST_PROVIDER_ID, providerValue: 'team-9', syncRunId: run.id, firstSeenAt: new Date(), lastSeenAt: new Date(), statusChangedAt: new Date() } });
    const findings = integrationAdapters().providerSyncFindings;
    const severities = [ProviderSyncFindingSeverity.ERROR, ProviderSyncFindingSeverity.WARNING];

    const about = (await findings.openAboutOverrides(severities)).filter(({ sportLeagueId }) => sportLeagueId === event.sportLeagueId);
    const others = (await findings.countOpenNotAboutOverridesByLeague(severities)).filter(({ sportLeagueId }) => sportLeagueId === event.sportLeagueId);

    expect(about).toEqual([
      { id: second.findingId, sportLeagueId: event.sportLeagueId, adminOverride: { id: final.id, fact: AdminOverrideFact.GAME_SIDE_SCORE, subjectId: home } },
      { id: first.findingId, sportLeagueId: event.sportLeagueId, adminOverride: { id: periods.id, fact: AdminOverrideFact.GAME_PERIOD_SCORES, subjectId: home } },
    ]);
    expect(others).toEqual([{ sportLeagueId: event.sportLeagueId, count: 1 }]);
    await expect(findings.openAboutOverrides([ProviderSyncFindingSeverity.INFO])).resolves.toEqual([]);
  });
});

// The one read a feed's write step makes, under its event's lock in the unit that writes (#3501).
describe('PrismaAdminOverrideRepository.standingOverridesOfResults (#3284)', () => {
  it('reads the standing overrides on the Games named and on their sides, each with where it stands and who entered it, leaving out another Game\'s and a closed one, in two indexed statements, and none for no Games', async () => {
    const admin = (await createTestUser({ isRootAdmin: true })).user;
    const { event, games } = await eventWithGames(2);
    const [mine, other] = [expectDefined(games[0]), expectDefined(games[1])];
    const at = (day: number) => new Date(Date.UTC(2027, 3, day, 12));
    const periods = await open(admin.id, periodsOf(mine.sideResultOf(2)), AdminOverrideKind.CORRECTION, at(1));
    const kickoff = await open(admin.id, kickoffOf(mine.gameId), AdminOverrideKind.FILL, at(2));
    const closed = await open(admin.id, finalOf(mine.sideResultOf(1)), AdminOverrideKind.CORRECTION, at(3));
    await overrides().closeByAdmin(closed.id, { reason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedByUserId: admin.id, closedAt: at(4), closedValue: null });
    await open(admin.id, kickoffOf(other.gameId), AdminOverrideKind.FILL, at(5));
    await open(admin.id, finalOf(other.sideResultOf(1)), AdminOverrideKind.CORRECTION, at(6));

    const { result, statements } = await recordStatements(() => overrides().standingOverridesOfResults([mine.gameId]));

    expect(result.map((each) => [each.id, each.where, each.enteredBy?.id])).toEqual([
      [kickoff.id, { subject: AdminOverrideSubject.GAME, sportEventId: event.id, gameId: mine.gameId }, admin.id],
      [periods.id, { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: event.id, gameId: mine.gameId, sideNumber: 2 }, admin.id],
    ]);
    expect(statements).toHaveLength(2);
    await expect(findUnindexedScans(statements.map(({ sql }) => ({ sql, test: 'PrismaAdminOverrideRepository.standingOverridesOfResults' })))).resolves.toEqual([]);
    await expect(overrides().standingOverridesOfResults([])).resolves.toEqual([]);
  });
});

describe('PrismaAdminOverrideRepository.standingOverridesToWrite and the scope locks (#3501, #3555)', () => {
  const eventScope = (sportEventId: string) => ({ kind: AdminOverrideLockScope.SPORT_EVENT, sportEventId });
  const sideScoreOf = (sideResultId: string): AdminOverrideKey => ({ fact: AdminOverrideFact.GAME_SIDE_SCORE, subjectId: sideResultId });

  it('reads the event\'s standing overrides of the facts asked [Cases: a kickoff\'s on a Game of the event, a side\'s on a side result of its Game, a field row\'s on its row], oldest first, leaving out closed ones, other facts and other events, one indexed read per subject', async () => {
    const admin = (await createTestUser({ isRootAdmin: true })).user;
    const tour = await eventWithGames(2);
    const elsewhere = await eventWithGames(1);
    const [first, second] = [expectDefined(tour.games[0], 'first Game'), expectDefined(tour.games[1], 'second Game')];
    const fieldRow = await fieldRowOf(tour.event);
    const at = (day: number) => new Date(Date.UTC(2027, 3, day, 12));
    const periods = await open(admin.id, periodsOf(first.sideResultOf(2)), AdminOverrideKind.CORRECTION, at(1));
    const kickoff = await open(admin.id, kickoffOf(first.gameId), AdminOverrideKind.FILL, at(2));
    const ranked = await open(admin.id, rankingOf(fieldRow.id), AdminOverrideKind.CORRECTION, at(3));
    const closed = await open(admin.id, kickoffOf(second.gameId), AdminOverrideKind.FILL, at(4));
    await overrides().closeByAdmin(closed.id, { reason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedByUserId: admin.id, closedAt: at(5), closedValue: null });
    await open(admin.id, sideScoreOf(second.sideResultOf(1)), AdminOverrideKind.CORRECTION, at(6));
    await open(admin.id, kickoffOf(expectDefined(elsewhere.games[0], 'the other event\'s Game').gameId), AdminOverrideKind.FILL, at(7));
    const asked = [AdminOverrideFact.GAME_KICKOFF, AdminOverrideFact.GAME_PERIOD_SCORES, AdminOverrideFact.FIELD_ROW_RANKING];

    const { result, statements } = await recordStatements(() => asWriteRoute(() => overrides().standingOverridesToWrite(eventScope(tour.event.id), asked)));

    expect(result.map((each) => [each.id, each.fact, each.where])).toEqual([
      [periods.id, AdminOverrideFact.GAME_PERIOD_SCORES, { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: tour.event.id, gameId: first.gameId, sideNumber: 2 }],
      [kickoff.id, AdminOverrideFact.GAME_KICKOFF, { subject: AdminOverrideSubject.GAME, sportEventId: tour.event.id, gameId: first.gameId }],
      [ranked.id, AdminOverrideFact.FIELD_ROW_RANKING, { subject: AdminOverrideSubject.FIELD_ROW, sportEventId: tour.event.id, sportEventParticipantId: fieldRow.id }],
    ]);
    // The event's lock, then one read for each of the three subjects asked.
    const reads = statements.filter(({ sql }) => sql.includes('admin_overrides'));
    expect(reads).toHaveLength(3);
    await expect(findUnindexedScans(reads.map(({ sql }) => ({ sql, test: 'PrismaAdminOverrideRepository.standingOverridesToWrite' })))).resolves.toEqual([]);
  });

  it('takes the lock and reads nothing when no fact is asked', async () => {
    const tour = await eventWithGames(1);

    const { result, statements } = await recordStatements(() => asWriteRoute(() => overrides().standingOverridesToWrite(eventScope(tour.event.id), [])));

    expect(result).toEqual([]);
    expect(statements.filter(({ sql }) => sql.includes('admin_overrides'))).toEqual([]);
    expect(statements.filter(({ sql }) => sql.includes('FOR NO KEY UPDATE'))).toHaveLength(1);
  });

  it('locks the event\'s row until the unit of work ends [Cases: an event\'s scope; several events\' scopes at once; an event that is gone, locking nothing and refusing nothing]', async () => {
    const [tour, other] = [await eventWithGames(1), await eventWithGames(1)];
    const { adminOverrides, sportEvents } = integrationAdapters();
    const lockedElsewhere = (sportEventId: string) => getPrisma().$transaction(async (tx) => tx.$queryRaw`SELECT id FROM "sport_events" WHERE id = ${sportEventId}::uuid FOR NO KEY UPDATE NOWAIT`);

    await asWriteRoute(async () => {
      await adminOverrides.lockScope(eventScope(tour.event.id));
      await expect(lockedElsewhere(tour.event.id)).rejects.toThrow();
      await expect(lockedElsewhere(other.event.id)).resolves.toHaveLength(1);
    });
    await asWriteRoute(async () => {
      await sportEvents.lockForWrite([other.event.id, tour.event.id]);
      await expect(lockedElsewhere(tour.event.id)).rejects.toThrow();
      await expect(lockedElsewhere(other.event.id)).rejects.toThrow();
    });
    await expect(lockedElsewhere(tour.event.id)).resolves.toHaveLength(1);
    await expect(asWriteRoute(() => adminOverrides.lockScope(eventScope(randomUUID())))).resolves.toBeUndefined();
  });

  it('locks a Season\'s row, and several participants\' rows, in one statement each until the unit of work ends [Cases: a Season by its own lock; a Season\'s scope; a participants\' scope] (#3285)', async () => {
    const [tour, other] = [await eventWithGames(1), await eventWithGames(1)];
    const { adminOverrides, sportLeagueSeasons } = integrationAdapters();
    const golfers = await Promise.all(['Lock Golfer A', 'Lock Golfer B'].map((name) => getPrisma().sportLeagueParticipant.create({ data: { sportLeagueId: tour.event.sportLeagueId, name, participantType: 'INDIVIDUAL' }, select: { id: true } })));
    const participantIds = golfers.map(({ id }) => id);
    const seasonLockedElsewhere = (id: string) => getPrisma().$transaction(async (tx) => tx.$queryRaw`SELECT id FROM "sport_league_seasons" WHERE id = ${id}::uuid FOR NO KEY UPDATE NOWAIT`);
    const participantLockedElsewhere = (id: string) => getPrisma().$transaction(async (tx) => tx.$queryRaw`SELECT id FROM "sport_league_participants" WHERE id = ${id}::uuid FOR NO KEY UPDATE NOWAIT`);

    const season = await recordStatements(() => asWriteRoute(async () => {
      await sportLeagueSeasons.lockForWrite(tour.event.sportLeagueSeasonId);
      await expect(seasonLockedElsewhere(tour.event.sportLeagueSeasonId)).rejects.toThrow();
      await expect(seasonLockedElsewhere(other.event.sportLeagueSeasonId)).resolves.toHaveLength(1);
    }));
    await asWriteRoute(async () => {
      await adminOverrides.lockScope({ kind: AdminOverrideLockScope.SEASON, sportLeagueSeasonId: tour.event.sportLeagueSeasonId });
      await expect(seasonLockedElsewhere(tour.event.sportLeagueSeasonId)).rejects.toThrow();
    });
    const participants = await recordStatements(() => asWriteRoute(async () => {
      await adminOverrides.lockScope({ kind: AdminOverrideLockScope.PARTICIPANT, participantIds });
      for (const id of participantIds) await expect(participantLockedElsewhere(id)).rejects.toThrow();
    }));

    expect([season, participants].map(({ statements }) => statements.filter(({ sql }) => sql.includes('FOR NO KEY UPDATE') && !sql.includes('NOWAIT')).length)).toEqual([1, 1]);
    for (const id of [tour, other].map(({ event }) => event.sportLeagueSeasonId)) await expect(seasonLockedElsewhere(id)).resolves.toHaveLength(1);
    for (const id of participantIds) await expect(participantLockedElsewhere(id)).resolves.toHaveLength(1);
    await getPrisma().sportLeagueParticipant.deleteMany({ where: { id: { in: participantIds } } });
  });
});

describe('the overrides that go with the rows they are on (#3499)', () => {
  /** An event with a Game, a side and a field row, each holding an override; and what is left of them. */
  async function overriddenEvent(adminId: string) {
    const { event, games } = await eventWithGames(1);
    const game = expectDefined(games[0], 'its Game');
    const fieldRow = await fieldRowOf(event);
    const at = new Date('2027-04-01T12:00:00Z');
    const kickoff = await open(adminId, kickoffOf(game.gameId), AdminOverrideKind.FILL, at);
    const periods = await open(adminId, periodsOf(game.sideResultOf(1)), AdminOverrideKind.CORRECTION, at);
    const ranked = await open(adminId, rankingOf(fieldRow.id), AdminOverrideKind.CORRECTION, at);
    return { event, fieldRow, ids: [kickoff.id, periods.id, ranked.id], rankedId: ranked.id };
  }
  const leftOf = async (ids: readonly string[]) => (await getPrisma().adminOverride.findMany({ where: { id: { in: [...ids] } }, select: { id: true } })).map(({ id }) => id).sort();

  it('[leaves-others] PrismaAdminOverrideRepository.deleteOfSportEvent removes every override of the event, its Games\', sides\' and field rows\', and leaves another event\'s', async () => {
    const admin = (await createTestUser({ isRootAdmin: true })).user;
    const [mine, other] = [await overriddenEvent(admin.id), await overriddenEvent(admin.id)];

    await asWriteRoute(() => integrationAdapters().adminOverrides.deleteOfSportEvent(mine.event.id));

    expect(await leftOf(mine.ids)).toEqual([]);
    expect(await leftOf(other.ids)).toEqual([...other.ids].sort());
  });

  it('[leaves-others] PrismaAdminOverrideRepository.deleteOfFieldRows removes the overrides of the field rows named, and leaves the event\'s other overrides and another row\'s', async () => {
    const admin = (await createTestUser({ isRootAdmin: true })).user;
    const [mine, other] = [await overriddenEvent(admin.id), await overriddenEvent(admin.id)];

    await asWriteRoute(() => integrationAdapters().adminOverrides.deleteOfFieldRows({ sportEventIds: [mine.event.id], sportEventParticipantIds: [mine.fieldRow.id], sportEventRoundMatchIds: [] }));

    expect(await leftOf(mine.ids)).toEqual(mine.ids.filter((id) => id !== mine.rankedId).sort());
    expect(await leftOf(other.ids)).toEqual([...other.ids].sort());
  });
});

describe('PrismaAdminOverrideRepository.standingOverridesOfLeague of a participant (#3285)', () => {
  it('reads the league\'s standing correction of a participant\'s name, which its places name by the participant, leaving out another league\'s', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const [mine, other] = [await footballLeague(), await footballLeague()];
    const golfer = await getPrisma().sportLeagueParticipant.create({ data: { sportLeagueId: mine.id, name: 'Standing Golfer', participantType: 'INDIVIDUAL' }, select: { id: true } });
    const elsewhere = await getPrisma().sportLeagueParticipant.create({ data: { sportLeagueId: other.id, name: 'Elsewhere Golfer', participantType: 'INDIVIDUAL' }, select: { id: true } });
    const row = (participantId: string) => ({ fact: AdminOverrideFact.PARTICIPANT_NAME, kind: AdminOverrideKind.CORRECTION, participantId, enteredByUserId: admin.user.id, enteredAt: new Date(), note: 'The tour spells it so.' });
    const correction = await getPrisma().adminOverride.create({ data: row(golfer.id), select: { id: true } });
    await getPrisma().adminOverride.create({ data: row(elsewhere.id) });

    const { adminOverrides, adminOverridePlaces } = integrationAdapters();
    const standing = await adminOverridePlaces.named(await adminOverrides.standingOverridesOfLeague(mine.id, [AdminOverrideFact.PARTICIPANT_NAME]));

    expect(standing.map(({ id, named }) => ({ id, named }))).toEqual([{
      id: correction.id,
      named: { subject: AdminOverrideSubject.PARTICIPANT, sportLeagueId: mine.id, participantId: golfer.id, participantName: 'Standing Golfer' },
    }]);
    await getPrisma().adminOverride.deleteMany({ where: { participantId: { in: [golfer.id, elsewhere.id] } } });
    await getPrisma().sportLeagueParticipant.deleteMany({ where: { id: { in: [golfer.id, elsewhere.id] } } });
  });
});

describe('GET /api/v1/admin-overrides/standing (#3283)', () => {
  const get = (headers: Record<string, string>) => getApp().inject({ method: 'GET', url: '/api/v1/admin-overrides/standing', headers });

  it('answers a root admin every row with a standing override, a side\'s two values in one row placed by its oldest entry, each override with what its fact holds now, read through each fact\'s codec (#3284 slices 7+8)', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const { event, games } = await eventWithGames(1);
    const game = expectDefined(games[0], 'the Game');
    const kickoff = await open(admin.user.id, kickoffOf(game.gameId), AdminOverrideKind.FILL, new Date('2027-04-01T12:00:00Z'));
    const periods = await open(admin.user.id, periodsOf(game.sideResultOf(1)), AdminOverrideKind.CORRECTION, new Date('2027-04-02T12:00:00Z'));
    const fieldRow = await fieldRowOf(event);
    const ranking = await open(admin.user.id, rankingOf(fieldRow.id), AdminOverrideKind.CORRECTION, new Date('2027-04-03T12:00:00Z'));
    // A second value of the same side, entered after the field row's: listed in the side's row, which its first entry places.
    const final = await open(admin.user.id, finalOf(game.sideResultOf(1)), AdminOverrideKind.CORRECTION, new Date('2027-04-04T12:00:00Z'));

    const res = await get(admin.headers);

    expect(res.statusCode).toBe(200);
    const { rows } = zStandingAdminOverridesResponse.parse(res.json());
    const standingOverrides = rows.flatMap((row) => row.standingOverrides);
    expect(rows.map((row) => [row.subject, row.subjectId, row.standingOverrides.map(({ id }) => id)])).toEqual([
      [AdminOverrideSubject.GAME, game.gameId, [kickoff.id]],
      [AdminOverrideSubject.GAME_SIDE, game.sideResultOf(1), [periods.id, final.id]],
      [AdminOverrideSubject.FIELD_ROW, fieldRow.id, [ranking.id]],
    ]);
    expect(standingOverrides.map(({ id, where, value }) => [id, 'sportEvent' in where ? where.sportEvent.id : null, value])).toEqual([
      [kickoff.id, event.id, { fact: AdminOverrideFact.GAME_KICKOFF, kickoff: KICKOFF.toISOString(), precision: StartPrecision.DATE_TIME }],
      [periods.id, event.id, { fact: AdminOverrideFact.GAME_PERIOD_SCORES, periods: [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 7 }, { kind: PeriodKind.REGULAR, periodNumber: 2, score: 10 }] }],
      [final.id, event.id, expect.objectContaining({ fact: AdminOverrideFact.GAME_SIDE_SCORE })],
      [ranking.id, event.id, { fact: AdminOverrideFact.FIELD_ROW_RANKING, ranking: 5 }],
    ]);
    expect(standingOverrides.map(({ where }) => where.subject)).toEqual([AdminOverrideSubject.GAME, AdminOverrideSubject.GAME_SIDE, AdminOverrideSubject.GAME_SIDE, AdminOverrideSubject.FIELD_ROW]);
    expect(standingOverrides[0]).toMatchObject({ status: AdminOverrideStatus.OPEN, kind: AdminOverrideKind.FILL, enteredBy: { id: admin.user.id }, heldFeedValue: null, lastSyncRunId: null, openFindingId: null });
  });

  it('refuses anyone but a root admin with 403', async () => {
    const member = await createTestUser();

    const res = await get(member.headers);

    expect(res.statusCode).toBe(403);
    zErrorEnvelope.parse(res.json());
  });

  it('costs the same statements for 2 standing overrides as for 20, of Games, Game sides and Event Field rows, on a named event and a week event', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    await expectConstantQueries({
      route: 'GET /api/v1/admin-overrides/standing',
      seed: async (rows) => {
        // Half on a week event, whose name is read from its WEEK slot: the one extra read, pinned here.
        const named = await eventWithGames(rows / 2);
        const week = await eventWithGames(rows / 2, undefined, true);
        const games = [...named.games, ...week.games];
        for (const [index, game] of games.entries()) {
          const subject = index % 2 === 0 ? kickoffOf(game.gameId) : periodsOf(game.sideResultOf(1));
          await open(admin.user.id, subject, index % 2 === 0 ? AdminOverrideKind.FILL : AdminOverrideKind.CORRECTION, new Date());
          const fieldRow = await fieldRowOf(index < named.games.length ? named.event : week.event);
          await open(admin.user.id, rankingOf(fieldRow.id), AdminOverrideKind.CORRECTION, new Date());
        }
        return { sportEventIds: [named.event.id, week.event.id] };
      },
      call: () => get(admin.headers),
      rowsShown: (res) => {
        expect(res.statusCode).toBe(200);
        const rows = zStandingAdminOverridesResponse.parse(res.json()).rows.flatMap((row) => row.standingOverrides);
        expect(rows.some((row) => 'sportEvent' in row.where && row.where.sportEvent.weekName?.weekNumber === 1)).toBe(true);
        return rows.length;
      },
    });
  });
});
