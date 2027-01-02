import { expectDefined } from '../../support/expect-defined';
import { calledVia } from '../../support/in-memory-background-jobs';
import { ownEventName } from '../../support/provider-own-event';
import { FED_FIELD_FACTS } from '../../support/fed-facts';
import { balldontlieTestProvider } from '../../support/balldontlie-provider-rows';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { testDomainEvents } from '../../support/domain-events';
import {
  getAppPrisma,
  integrationBackgroundJobs,
  setupIntegrationTests,
  teardownIntegrationTests,
  getPrisma,
  integrationSyncFindings,
  withBackgroundJobsFailing, integrationAdapters, asWriteRoute, providerRowIdOf, createTestUser, viaFieldSyncUnit } from '../helpers';
import { IngestionPersistence } from '../../../packages/core-api/src/modules/ingestion/persistence/ingestion-persistence';
import type { SportEventDetail } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { AdminOverrideCloseReason, AdminOverrideFact, AdminOverrideKind, AdminOverrideStatus, SyncWriteDisposition, type StandingAdminOverride, ProviderCode, ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncFindingStatus, SportEventParticipantStatus, Sport, ProviderEventIdKind } from '@poolmaster/shared/domain';
import { feedScopeOf, keyedSlotDefinitionId, linkedProviderEvent, providerEventWhere, putEventInSlot } from '../../support/event-edition';

/** Persists a detail as its feed job does, for the event the test linked it to. */
const persistLinked = async (persistence: Pick<IngestionPersistence, 'persistEventDetailWithDiagnostics'>, detail: SportEventDetail) => persistence.persistEventDetailWithDiagnostics(detail, await feedScopeOf(getPrisma(), detail));
import { recordStatements, statementsOn, StatementVerb } from '../statement-log';
import { holdSportEventLock, holdTransaction, waitUntilBlockedBy, waitsBehind } from '../contest-lock';
import { expectSameStatementCount } from '../query-scaling';
import { timed } from '../../support/timed-starts';
import { eventRows } from '../leaves-others';
import { providerRowsReading } from '../../support/provider-rows-reading';
import { deleteFieldRowsAndOverrides } from '../../support/override-held-deletes';


/** The seeded BALLDONTLIE Provider row the syncs' findings are raised under (#3406), read once the database is set up. */
let PROVIDER_ROW_ID: string;

const rankedEventIds = [
  'integration-ingestion-event',
  'integration-ranked-field',
  'integration-ranked-refresh',
  'integration-ranked-overwrite',
  'integration-linked-sync',
  'integration-unlinked-sync',
  'integration-odds-field',
  'integration-admin-header',
  'integration-batched-sync',
  'integration-rebuild-sync',
  'integration-rebuild-fail',
  'integration-linked-by-name',
  'integration-linked-by-league',
  'integration-play-in-place',
  'integration-follow-up-sync',
  'integration-follow-up-fail',
  'integration-follow-up-finished',
  'integration-window-placed-field',
  'integration-status-kept',
  'integration-status-sent',
  'integration-fill-agrees',
  'integration-fill-differs',
  'integration-fill-scaling-2',
  'integration-fill-scaling-20',
  ...['field', 'players', 'participants'].flatMap((write) => [`integration-leaves-${write}-a`, `integration-leaves-${write}-b`]),
];

/** The feed id a participant is mapped to, as the sync maps one participant to one feed id. */
function feedIdOf(participant: { providerMappings: Array<{ externalId: string }> }): string | undefined {
  return participant.providerMappings[0]?.externalId;
}

import { resultsVersionsSince } from '../results-version';
import { adaptersOver, seedUnit } from '../../support/adapters-over';
import { unreadGameOf, writtenRowsOf } from '../../support/feed-rows';
beforeAll(async () => { await setupIntegrationTests(); PROVIDER_ROW_ID = await providerRowIdOf(ProviderCode.BALLDONTLIE); });
afterAll(async () => {
  const prisma = getPrisma();
  await prisma.sportEventParticipantStanding.deleteMany({
    where: {
      sportEventParticipant: {
        sportEvent: providerEventWhere(ProviderCode.BALLDONTLIE, 'integration-ingestion-event'),
      },
    },
  });
  // Its field rows' overrides restrict their delete (#3499): they go with them.
  await deleteFieldRowsAndOverrides(prisma, { sportEvent: providerEventWhere(ProviderCode.BALLDONTLIE, { in: rankedEventIds }) });
  await prisma.sportEventRound.deleteMany({
    where: { sportEvent: providerEventWhere(ProviderCode.BALLDONTLIE, { in: rankedEventIds }) },
  });
  await prisma.sportEvent.deleteMany({
    where: providerEventWhere(ProviderCode.BALLDONTLIE, { in: rankedEventIds }),
  });
  // The suite's participants are the ones mapped to its feed ids (#2040: a feed id lives only on the mapping).
  const feedMapped = await prisma.sportLeagueParticipantProviderMapping.findMany({ where: { externalId: { startsWith: 'ingestion-' } }, select: { participantId: true } });
  await prisma.sportLeagueParticipantProviderMapping.deleteMany({
    where: { externalId: { startsWith: 'ingestion-' } },
  });
  await prisma.sportLeagueParticipant.deleteMany({ where: { name: { startsWith: 'Linkable ' } } });
  await prisma.sportLeague.deleteMany({ where: { name: { startsWith: 'Linkable ' } } });
  // One still on another suite's field stays: only the ones left on no field go.
  await prisma.sportLeagueParticipant.deleteMany({ where: { id: { in: feedMapped.map((row) => row.participantId) }, sportEventParticipants: { none: {} } } });
  await teardownIntegrationTests();
});

describe('IngestionPersistence', () => {
  /** A one-golfer field for a linked event, as a provider's sync sends it. */
  async function linkedField(externalId: string, golferId: string): Promise<SportEventDetail> {
    const detail: SportEventDetail = {
      failedRows: [], unreadGames: [],
      externalId,
      idKind: ProviderEventIdKind.EVENT,
      providerCode: ProviderCode.BALLDONTLIE,
      sport: Sport.GOLF,
      name: `Rebuild ${externalId}`,
      startDate: new Date('2026-04-15T12:00:00.000Z'),
      providerSlots: [],
      participants: [{ externalId: golferId, providerCode: ProviderCode.BALLDONTLIE, sport: Sport.GOLF, name: `Golfer ${golferId}`, status: SportEventParticipantStatus.ACTIVE, ranking: 3 }],
    };
    await linkedProviderEvent(getPrisma(), { providerCode: detail.providerCode, externalId, name: ownEventName(detail), startDate: detail.startDate });
    return detail;
  }
  const withRebuilds = () => calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents({ queue: integrationBackgroundJobs().queue }), () => new Date()), viaFieldSyncUnit);
  const eventIdOf = async (externalId: string) => (await getPrisma().sportEvent.findFirstOrThrow({ where: providerEventWhere(ProviderCode.BALLDONTLIE, externalId) })).id;

  it('writes a field job\'s field into the event the job is about and leaves another event sharing the provider\'s id alone (#2154)', async () => {
    const detail = await linkedField('integration-shared-provider-id', 'ingestion-shared-1');
    const other = await getPrisma().sportEvent.findFirstOrThrow({ where: providerEventWhere(ProviderCode.BALLDONTLIE, detail.externalId) });
    const own = await linkedProviderEvent(getPrisma(), { providerCode: detail.providerCode, externalId: detail.externalId, name: 'Shared id, second competition', startDate: detail.startDate });

    await calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date()), viaFieldSyncUnit).persistEventDetailWithDiagnostics(detail, { sportEventId: own.id, providerRowId: PROVIDER_ROW_ID });

    await expect(getPrisma().sportEventParticipant.count({ where: { sportEventId: own.id } })).resolves.toBe(1);
    await expect(getPrisma().sportEventParticipant.count({ where: { sportEventId: other.id } })).resolves.toBe(0);
  });

  it('moves the event\'s results version once with the field a sync changes, and not with a sync that changes nothing (#3113)', async () => {
    const detail = await linkedField('integration-version-sync', 'ingestion-version-1');
    const persistence = withRebuilds();
    const moved = await resultsVersionsSince([await eventIdOf(detail.externalId)]);

    await persistLinked(persistence, detail);
    await expect(moved()).resolves.toEqual([1]);
    await persistLinked(persistence, detail);
    await expect(moved()).resolves.toEqual([1]);
  });

  it('leaves the seed a root admin\'s bracket seat gave a draft\'s team unchanged when a sync\'s feed sends that team none, and moves no results version for it', async () => {
    const detail = await linkedField('integration-admin-seed', 'ingestion-admin-seed-1');
    const persistence = withRebuilds();
    await persistLinked(persistence, detail);
    const sportEventId = await eventIdOf(detail.externalId);
    // The seat write gives the team its seat's seed (#2182); the feed sends it none.
    await getPrisma().sportEventParticipant.updateMany({ where: { sportEventId }, data: { seedNumber: 3 } });
    const moved = await resultsVersionsSince([sportEventId]);

    await persistLinked(persistence, detail);

    await expect(getPrisma().sportEventParticipant.findMany({ where: { sportEventId }, select: { seedNumber: true } })).resolves.toEqual([{ seedNumber: 3 }]);
    await expect(moved()).resolves.toEqual([0]);
  });

  it('writes none of the field when its results step\'s live standings job cannot be written, so the next sync writes it again (#1466, #3113)', async () => {
    const detail = await linkedField('integration-rebuild-fail', 'ingestion-rebuild-2');

    await expect(withBackgroundJobsFailing('SPORT_EVENT_LIVE_STANDINGS', () => asWriteRoute(() => persistLinked(withRebuilds(), detail)))).rejects.toThrow();

    const sportEventId = await eventIdOf(detail.externalId);
    await expect(getPrisma().sportEventParticipant.count({ where: { sportEventId } })).resolves.toBe(0);
  });

  describe('a field sync\'s follow-up, the tiers and prices (#1952, #3061)', () => {
    const withFollowUps = () => calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents({ queue: integrationBackgroundJobs().queue }), () => new Date()), viaFieldSyncUnit);
    const followUpJobs = (sportEventId: string) => getPrisma().backgroundJob.findMany({ where: { type: 'VALUE_SYNCED_FIELD', sportEventId } });
    const KICKOFF = new Date('2026-04-15T17:00:00.000Z');
    const games = [{ games: [{ providerGameId: 'g1', gameNumber: 1 }], teams: { homeExternalId: 'home', awayExternalId: 'away' }, scheduledAt: timed(KICKOFF) }];

    it('writes one job with the field a sync writes, carrying only our ids, hands the caller the games, and writes the job on its own when the field is unchanged', async () => {
      const detail = { ...await linkedField('integration-follow-up-sync', 'ingestion-follow-up-1'), games };
      const persistence = withFollowUps();

      const written = await persistLinked(persistence, detail);
      const sportEventId = await eventIdOf(detail.externalId);
      expect(written.games).toEqual(games);
      const [job, ...more] = await followUpJobs(sportEventId);
      expect(more).toEqual([]);
      expect(job).toMatchObject({
        status: 'QUEUED',
        dedupeKey: `VALUE_SYNCED_FIELD:${sportEventId}`,
        payload: { sportEventId, provider: { id: PROVIDER_ROW_ID, code: ProviderCode.BALLDONTLIE } },
      });

      // The same field again writes no field row, but the games may have changed its order, so its job is written on its own.
      await getPrisma().backgroundJob.deleteMany({ where: { sportEventId } });
      await persistLinked(persistence, detail);
      await expect(followUpJobs(sportEventId)).resolves.toHaveLength(1);
      await getPrisma().backgroundJob.deleteMany({ where: { sportEventId } });
    });

    it('writes none of the field when its follow-up job cannot be written, so the next sync writes both', async () => {
      const detail = await linkedField('integration-follow-up-fail', 'ingestion-follow-up-2');

      await expect(withBackgroundJobsFailing('VALUE_SYNCED_FIELD', () => asWriteRoute(() => persistLinked(withFollowUps(), detail)))).rejects.toThrow();

      const sportEventId = await eventIdOf(detail.externalId);
      await expect(getPrisma().sportEventParticipant.count({ where: { sportEventId } })).resolves.toBe(0);
    });

    it('queues nothing for a finished event, whose tiers and prices are locked', async () => {
      const detail = await linkedField('integration-follow-up-finished', 'ingestion-follow-up-3');
      const sportEventId = await eventIdOf(detail.externalId);
      await getPrisma().sportEvent.update({ where: { id: sportEventId }, data: { status: 'COMPLETED' } });

      await persistLinked(withFollowUps(), detail);

      await expect(followUpJobs(sportEventId)).resolves.toEqual([]);
      await expect(getPrisma().sportEventParticipant.count({ where: { sportEventId } })).resolves.toBe(1);
    });
  });

  it('persists event detail into events, participants, event participants, and source data', async () => {
    const prisma = getPrisma();
    const persistence = calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date()), viaFieldSyncUnit);

    const detail: SportEventDetail = {
      failedRows: [], unreadGames: [],
      externalId: 'integration-ingestion-event',
      idKind: ProviderEventIdKind.EVENT,
      providerCode: ProviderCode.BALLDONTLIE,
      sport: Sport.GOLF,
      name: 'Integration Ingestion Event',
      startDate: new Date('2026-04-15T12:00:00.000Z'),
      providerSlots: [],
      participants: [
        {
          externalId: 'ingestion-player-1',
          providerCode: ProviderCode.BALLDONTLIE,
          sport: Sport.GOLF,
          name: 'Ingestion Player One',
          firstName: 'Ingestion',
          lastName: 'One',
          status: SportEventParticipantStatus.ACTIVE,
        },
      ],
    };

    // plans/147 — sync updates a linked event; it does not create one.
    await linkedProviderEvent(prisma, {
      providerCode: detail.providerCode,
      externalId: detail.externalId,
      name: ownEventName(detail),
      startDate: detail.startDate,
    });

    const result = (await persistLinked(persistence, detail)).value;

    expect(result).toMatchObject({
      eventsPersisted: 1,
      participantsPersisted: 1,
      sportEventParticipantsPersisted: 1,
    });

    const event = await prisma.sportEvent.findFirstOrThrow({
      where: providerEventWhere(ProviderCode.BALLDONTLIE, 'integration-ingestion-event'),
    });
    const participant = await prisma.sportLeagueParticipant.findFirstOrThrow({
      where: { providerMappings: { some: { externalId: 'ingestion-player-1' } } },
    });
    const sportEventParticipant =
      await prisma.sportEventParticipant.findUniqueOrThrow({
        where: {
          sportEventId_participantId: {
            sportEventId: event.id,
            participantId: participant.id,
          },
        },
      });

    expect(sportEventParticipant.status).toBe(SportEventParticipantStatus.ACTIVE);

    // Per-participant source data (sportEventParticipantSourceData) was dropped
    // per plans/117 §13.2. rop.78.7 will rebuild the live-scoring path on
    // SportEventParticipantGolfRound and the per-(category × contestFormat)
    // contribution table.
  });

  it('writes each golfer\'s ranking from the provider\'s field onto the event participant, and leaves it empty when the field gives none', async () => {
    const prisma = getPrisma();
    const persistence = calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date()), viaFieldSyncUnit);
    const golfer = (externalId: string, name: string, ranking?: number) => ({
      externalId,
      idKind: ProviderEventIdKind.EVENT,
      providerCode: ProviderCode.BALLDONTLIE,
      sport: Sport.GOLF,
      name,
      status: SportEventParticipantStatus.ACTIVE,
      ...(ranking === undefined ? {} : { ranking }),
    });
    const detail: SportEventDetail = {
      failedRows: [], unreadGames: [],
      externalId: 'integration-ranked-field',
      idKind: ProviderEventIdKind.EVENT,
      providerCode: ProviderCode.BALLDONTLIE,
      sport: Sport.GOLF,
      name: 'Integration Ranked Field',
      startDate: new Date('2026-04-22T12:00:00.000Z'),
      providerSlots: [],
      participants: [golfer('ingestion-ranked-1', 'Ranked Golfer', 7), golfer('ingestion-ranked-2', 'Unranked Golfer')],
    };
    const event = await linkedProviderEvent(prisma, {
      providerCode: detail.providerCode,
      externalId: detail.externalId,
      name: ownEventName(detail),
      startDate: detail.startDate,
    });

    await persistLinked(persistence, detail);

    const rows = await prisma.sportEventParticipant.findMany({
      where: { sportEventId: event.id },
      include: { participant: { include: { providerMappings: true } } },
    });
    expect(Object.fromEntries(rows.map((row) => [feedIdOf(row.participant), row.ranking]))).toEqual({
      'ingestion-ranked-1': 7,
      'ingestion-ranked-2': null,
    });
  });

  function rankedGolfer(externalId: string, ranking?: number): SportEventDetail['participants'][number] {
    return {
      externalId,
      providerCode: ProviderCode.BALLDONTLIE,
      sport: Sport.GOLF,
      name: `Golfer ${externalId}`,
      status: SportEventParticipantStatus.ACTIVE,
      ...(ranking === undefined ? {} : { ranking }),
    };
  }

  function rankedFieldDetail(externalId: string, participants: SportEventDetail['participants']): SportEventDetail {
    return {
      failedRows: [], unreadGames: [],
      externalId,
      idKind: ProviderEventIdKind.EVENT,
      providerCode: ProviderCode.BALLDONTLIE,
      sport: Sport.GOLF,
      name: `Integration ${externalId}`,
      startDate: new Date('2026-04-29T12:00:00.000Z'),
      providerSlots: [],
      participants,
    };
  }

  // #2241: which feed an event takes is its competition's field source, not how its slots are placed.
  // A feed-fielded competition (a tournament whose group matchdays are placed by window) takes every
  // feed team; a window holding other schools' games too is only ever a seats-fielded one's.
  it('adds every feed team to the field of a feed-fielded event playing a date-window slot, and refreshes the teams already on it', async () => {
    const prisma = getPrisma();
    const persistence = calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date()), viaFieldSyncUnit);
    const externalId = 'integration-window-placed-field';
    const event = await linkedProviderEvent(prisma, { providerCode: ProviderCode.BALLDONTLIE, externalId, name: 'Windowed playoff', startDate: new Date('2026-12-30T12:00:00.000Z'), championshipYear: 2026 });
    await persistLinked(persistence, rankedFieldDetail(externalId, [rankedGolfer('ingestion-window-seed', 4)]));
    const { sportLeagueProviderMappingId } = await prisma.sportEventProviderMapping.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueProviderMappingId: true } });
    const definitionId = await keyedSlotDefinitionId(prisma, event.sportLeagueId, 'WINDOWED_ROUND', { phase: 'POSTSEASON', slotKind: 'SEMIFINAL' });
    await prisma.sportLeagueCompetitionSlotProviderMapping.createMany({
      data: [{ sportLeagueId: event.sportLeagueId, sportLeagueCompetitionSlotId: definitionId, sportLeagueProviderMappingId, matchType: 'DATE_WINDOW', providerValue: null }],
      skipDuplicates: true,
    });
    await putEventInSlot(prisma, event.id, definitionId);

    await persistLinked(persistence, rankedFieldDetail(externalId, [
      rankedGolfer('ingestion-window-seed', 2),
      rankedGolfer('ingestion-window-bowl-team', 9),
    ]));

    const rows = await prisma.sportEventParticipant.findMany({ where: { sportEventId: event.id }, include: { participant: { include: { providerMappings: true } } } });
    expect(rows.map((row) => [feedIdOf(row.participant), row.ranking] as const).sort(([left], [right]) => String(left).localeCompare(String(right)))).toEqual([['ingestion-window-bowl-team', 9], ['ingestion-window-seed', 2]]);
  });

  // #2154: a rest-of-phase slot (a season's bowls) takes the games no other slot places, which the
  // events sync records on it; its event's field is those games' teams, and its Matches those games.
  it('writes the field of an event playing a rest-of-phase slot from the teams of the games placed in it, and hands its slate those games alone', async () => {
    const prisma = getPrisma();
    const persistence = calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents({ queue: integrationBackgroundJobs().queue }), () => new Date()), viaFieldSyncUnit);
    const externalId = 'integration-rest-of-phase-field';
    const event = await linkedProviderEvent(prisma, { providerCode: ProviderCode.BALLDONTLIE, externalId, name: 'Bowl Games', startDate: new Date('2026-12-20T12:00:00.000Z'), championshipYear: 2026 });
    const { sportLeagueProviderMappingId } = await prisma.sportEventProviderMapping.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueProviderMappingId: true } });
    const definitionId = await keyedSlotDefinitionId(prisma, event.sportLeagueId, 'REST_OF_POSTSEASON', { phase: 'POSTSEASON', slotKind: 'TOURNAMENT' });
    await prisma.sportLeagueCompetitionSlotProviderMapping.createMany({
      data: [{ sportLeagueId: event.sportLeagueId, sportLeagueCompetitionSlotId: definitionId, sportLeagueProviderMappingId, matchType: 'REST_OF_PHASE', providerValue: null }],
      skipDuplicates: true,
    });
    const seasonSlotId = await putEventInSlot(prisma, event.id, definitionId);
    await prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.create({
      data: { sportLeagueId: event.sportLeagueId, sportLeagueSeasonCompetitionSlotId: seasonSlotId, sportLeagueProviderMappingId, externalId: 'bowl-game' },
    });
    const game = (id: string, home: string, away: string) => ({ games: [{ providerGameId: id, gameNumber: 1 }], teams: { homeExternalId: home, awayExternalId: away }, scheduledAt: timed(new Date('2026-12-20T17:00:00.000Z')) });

    const { games } = await persistLinked(persistence, {
      ...rankedFieldDetail(externalId, ['ingestion-bowl-home', 'ingestion-bowl-away', 'ingestion-cfp-seed-1', 'ingestion-cfp-seed-4'].map((team) => rankedGolfer(team))),
      games: [game('bowl-game', 'ingestion-bowl-home', 'ingestion-bowl-away'), game('cfp-game', 'ingestion-cfp-seed-1', 'ingestion-cfp-seed-4')],
    });

    const rows = await prisma.sportEventParticipant.findMany({ where: { sportEventId: event.id }, include: { participant: { include: { providerMappings: true } } } });
    expect(rows.map((row) => feedIdOf(row.participant) ?? '').sort((a, b) => a.localeCompare(b))).toEqual(['ingestion-bowl-away', 'ingestion-bowl-home']);
    expect((games ?? []).map((each) => each.games[0].providerGameId)).toEqual(['bowl-game']);
    await prisma.backgroundJob.deleteMany({ where: { sportEventId: event.id } });
  });

  it('keeps a confirmed game the feed lists before its teams are known in the games it hands the slate, for its kickoff, adding no team to the field or the Season, and the sync completes (#3252)', async () => {
    const prisma = getPrisma();
    const persistence = calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents({ queue: integrationBackgroundJobs().queue }), () => new Date()), viaFieldSyncUnit);
    const externalId = 'integration-rest-of-phase-teamless';
    const event = await linkedProviderEvent(prisma, { providerCode: ProviderCode.BALLDONTLIE, externalId, name: 'Title Game', startDate: new Date('2026-12-20T12:00:00.000Z'), championshipYear: 2026 });
    const { sportLeagueProviderMappingId } = await prisma.sportEventProviderMapping.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueProviderMappingId: true } });
    const definitionId = await keyedSlotDefinitionId(prisma, event.sportLeagueId, 'REST_OF_POSTSEASON', { phase: 'POSTSEASON', slotKind: 'TOURNAMENT' });
    await prisma.sportLeagueCompetitionSlotProviderMapping.createMany({
      data: [{ sportLeagueId: event.sportLeagueId, sportLeagueCompetitionSlotId: definitionId, sportLeagueProviderMappingId, matchType: 'REST_OF_PHASE', providerValue: null }],
      skipDuplicates: true,
    });
    const seasonSlotId = await putEventInSlot(prisma, event.id, definitionId);
    await prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.createMany({
      data: ['teamless-bowl', 'teamless-title-game'].map((id) => ({ sportLeagueId: event.sportLeagueId, sportLeagueSeasonCompetitionSlotId: seasonSlotId, sportLeagueProviderMappingId, externalId: id })),
    });
    const at = timed(new Date('2026-12-20T17:00:00.000Z'));

    const { games } = await persistLinked(persistence, {
      ...rankedFieldDetail(externalId, ['ingestion-teamless-bowl-home', 'ingestion-teamless-bowl-away'].map((team) => rankedGolfer(team))),
      games: [
        { games: [{ providerGameId: 'teamless-bowl', gameNumber: 1 }], teams: { homeExternalId: 'ingestion-teamless-bowl-home', awayExternalId: 'ingestion-teamless-bowl-away' }, scheduledAt: at },
        { games: [{ providerGameId: 'teamless-title-game', gameNumber: 1 }], teams: null, scheduledAt: at },
      ],
    });

    const rows = await prisma.sportEventParticipant.findMany({ where: { sportEventId: event.id }, include: { participant: { include: { providerMappings: true } } } });
    expect(rows.map((row) => feedIdOf(row.participant) ?? '').sort((a, b) => a.localeCompare(b))).toEqual(['ingestion-teamless-bowl-away', 'ingestion-teamless-bowl-home']);
    expect((games ?? []).map((each) => [each.games[0].providerGameId, each.teams === null])).toEqual([['teamless-bowl', false], ['teamless-title-game', true]]);
    await prisma.backgroundJob.deleteMany({ where: { sportEventId: event.id } });
  });

  // #3175: a seats-fed competition's field is its seats' (10h.2d), but its matches' kickoffs are the
  // feed's. The field sync hands the slate the feed's games, so it can date the matches its seated
  // teams play; it was handed none, and a seats-fed playoff's Games never had a kickoff.
  it('hands a seats-fed event\'s slate the feed\'s games, so the slate can date the matches its seated teams play', async () => {
    const prisma = getPrisma();
    const persistence = calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents({ queue: integrationBackgroundJobs().queue }), () => new Date()), viaFieldSyncUnit);
    const externalId = 'integration-seats-fed-games';
    const event = await linkedProviderEvent(prisma, { providerCode: ProviderCode.BALLDONTLIE, externalId, name: 'Seated Playoff', startDate: new Date('2026-12-20T12:00:00.000Z'), championshipYear: 2026 });
    const definitionId = await keyedSlotDefinitionId(prisma, event.sportLeagueId, 'SEATED_FIRST_ROUND', { phase: 'POSTSEASON', slotKind: 'QUARTERFINAL' });
    const { sportLeagueCompetitionId } = await prisma.sportLeagueCompetitionSlot.findUniqueOrThrow({ where: { id: definitionId }, select: { sportLeagueCompetitionId: true } });
    // The league's postseason competition is shared with the other tests: it is seats-fed for this one alone.
    await prisma.sportLeagueCompetition.update({ where: { id: sportLeagueCompetitionId }, data: { fieldSource: 'SEATS' } });
    await putEventInSlot(prisma, event.id, definitionId);
    const game = (id: string, home: string, away: string) => ({ games: [{ providerGameId: id, gameNumber: 1 }], teams: { homeExternalId: home, awayExternalId: away }, scheduledAt: timed(new Date('2026-12-20T17:00:00.000Z')) });

    let games: SportEventDetail['games'];
    try {
      ({ games } = await persistLinked(persistence, {
        ...rankedFieldDetail(externalId, ['ingestion-seated-1', 'ingestion-seated-8', 'ingestion-unseated'].map((team) => rankedGolfer(team))),
        games: [game('seated-game', 'ingestion-seated-1', 'ingestion-seated-8'), game('other-game', 'ingestion-seated-1', 'ingestion-unseated')],
      }));
    } finally {
      await prisma.sportLeagueCompetition.update({ where: { id: sportLeagueCompetitionId }, data: { fieldSource: 'FEED' } });
    }

    expect((games ?? []).map((each) => each.games[0].providerGameId)).toEqual(['seated-game', 'other-game']);
    await prisma.backgroundJob.deleteMany({ where: { sportEventId: event.id } });
  });

  describe('a rest-of-phase draft\'s field follows its placed games (#2221)', () => {
    const game = (id: string, home: string, away: string) => ({ games: [{ providerGameId: id, gameNumber: 1 }], teams: { homeExternalId: home, awayExternalId: away }, scheduledAt: timed(new Date('2026-12-20T17:00:00.000Z')) });
    const TEAMS = ['ingestion-stale-bowl-home', 'ingestion-stale-bowl-away', 'ingestion-stale-cfp-1', 'ingestion-stale-cfp-4'];

    /**
     * A bowls event holding a bowl and `leaving` CFP games, synced once so its field has all their
     * teams; then the CFP games are placed in the CFP, so the bowls hold the bowl alone.
     */
    async function bowlsHoldingBoth(externalId: string, leaving = 1) {
      const cfpTeams = leaving === 1 ? [TEAMS[2], TEAMS[3]] : Array.from({ length: 2 * leaving }, (_, index) => `${externalId}-cfp-team-${String(index)}`);
      const cfpGames = Array.from({ length: leaving }, (_, index) => game(`stale-cfp-${String(index)}`, cfpTeams[2 * index], cfpTeams[2 * index + 1]));
      const games = [game('stale-bowl', TEAMS[0], TEAMS[1]), ...cfpGames];
      const prisma = getPrisma();
      const provider = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE } });
      const findings = integrationSyncFindings(getAppPrisma(), providerRowsReading([balldontlieTestProvider({ id: provider.id, leagues: [] })]));
      const persistence = calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date(), undefined, findings), viaFieldSyncUnit);
      const event = await linkedProviderEvent(prisma, { providerCode: ProviderCode.BALLDONTLIE, externalId, name: 'Bowl Games', startDate: new Date('2026-12-20T12:00:00.000Z'), championshipYear: 2026 });
      await prisma.sportEvent.update({ where: { id: event.id }, data: { status: 'DRAFT' } });
      const { sportLeagueProviderMappingId } = await prisma.sportEventProviderMapping.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueProviderMappingId: true } });
      const definitionId = await keyedSlotDefinitionId(prisma, event.sportLeagueId, 'REST_OF_POSTSEASON', { phase: 'POSTSEASON', slotKind: 'TOURNAMENT' });
      await prisma.sportLeagueCompetitionSlotProviderMapping.createMany({
        data: [{ sportLeagueId: event.sportLeagueId, sportLeagueCompetitionSlotId: definitionId, sportLeagueProviderMappingId, matchType: 'REST_OF_PHASE', providerValue: null }],
        skipDuplicates: true,
      });
      const seasonSlotId = await putEventInSlot(prisma, event.id, definitionId);
      await prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.createMany({
        data: games.map((each) => each.games[0].providerGameId).map((gameId) => ({ sportLeagueId: event.sportLeagueId, sportLeagueSeasonCompetitionSlotId: seasonSlotId, sportLeagueProviderMappingId, externalId: `${externalId}-${gameId}` })),
      });
      const detail = {
        ...rankedFieldDetail(externalId, [TEAMS[0], TEAMS[1], ...cfpTeams].map((team) => rankedGolfer(team))),
        games: games.map((each) => ({ ...each, games: [{ providerGameId: `${externalId}-${each.games[0].providerGameId}`, gameNumber: 1 }] })),
      };
      await persistLinked(persistence, detail);
      // The CFP game is placed in the CFP once its seeds are: the bowls hold the bowl alone.
      await prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.deleteMany({ where: { sportLeagueSeasonCompetitionSlotId: seasonSlotId, externalId: { not: `${externalId}-stale-bowl` } } });
      const statuses = async () => Object.fromEntries((await prisma.sportEventParticipant.findMany({ where: { sportEventId: event.id }, include: { participant: { include: { providerMappings: true } } } }))
        .map((row) => [feedIdOf(row.participant) ?? '', row.status]));
      const teamFindings = async () => (await prisma.providerSyncFinding.findMany({ where: { sportEventId: event.id, kind: ProviderSyncFindingKind.FIELD_TEAM_WITHOUT_GAME }, orderBy: { providerValue: 'asc' } }))
        .map((finding) => ({ team: finding.providerValue, name: finding.providerValueName, status: finding.status, severity: finding.severity, providerId: finding.providerId }));
      return { event, detail, persistence, statuses, teamFindings, provider, seasonSlotId };
    }

    it('[leaves-others] IngestionPersistence.persistEventField withdraws from a draft the teams whose game left its slots, and keeps the teams of the games it still holds', async () => {
      const { detail, persistence, statuses } = await bowlsHoldingBoth('integration-stale-draft');

      await persistLinked(persistence, detail);

      expect(await statuses()).toEqual({
        [TEAMS[0]]: 'ACTIVE', [TEAMS[1]]: 'ACTIVE', [TEAMS[2]]: 'WITHDRAWN', [TEAMS[3]]: 'WITHDRAWN',
      });
    });

    it('withdraws no team from a draft, and reports none on a released event, while a listed game could not be read, and withdraws on the next whole list (#4602)', async () => {
      const prisma = getPrisma();
      const { event, detail, persistence, statuses, teamFindings } = await bowlsHoldingBoth('integration-stale-unread');
      const short = { ...detail, unreadGames: [unreadGameOf()] };

      await persistLinked(persistence, short);
      expect(Object.values(await statuses())).toEqual(['ACTIVE', 'ACTIVE', 'ACTIVE', 'ACTIVE']);
      await prisma.sportEvent.update({ where: { id: event.id }, data: { status: 'SCHEDULED' } });
      await persistLinked(persistence, short);
      expect(await teamFindings()).toEqual([]);
      await prisma.sportEvent.update({ where: { id: event.id }, data: { status: 'DRAFT' } });

      await persistLinked(persistence, detail);
      expect(Object.values(await statuses()).sort()).toEqual(['ACTIVE', 'ACTIVE', 'WITHDRAWN', 'WITHDRAWN']);
    });

    it('makes a withdrawn team active again once its game is placed back in the draft\'s slots', async () => {
      const prisma = getPrisma();
      const { event, detail, persistence, statuses } = await bowlsHoldingBoth('integration-stale-returns');
      await persistLinked(persistence, detail);
      const { sportLeagueSeasonCompetitionSlotId, sportLeagueProviderMappingId } = await prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.findFirstOrThrow({
        where: { sportLeagueId: event.sportLeagueId, externalId: 'integration-stale-returns-stale-bowl' },
      });
      await prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.create({
        data: { sportLeagueId: event.sportLeagueId, sportLeagueSeasonCompetitionSlotId, sportLeagueProviderMappingId, externalId: 'integration-stale-returns-stale-cfp-0' },
      });

      await persistLinked(persistence, detail);

      expect(Object.values(await statuses())).toEqual(['ACTIVE', 'ACTIVE', 'ACTIVE', 'ACTIVE']);
    });

    it('makes a withdrawn team active again once its game is placed back in the draft\'s slots when the feed states no status for it', async () => {
      const prisma = getPrisma();
      const { event, detail, persistence, statuses } = await bowlsHoldingBoth('integration-stale-unstated');
      const unstated = { ...detail, participants: detail.participants.map(({ status: _status, ...participant }) => participant) };
      await persistLinked(persistence, unstated);
      expect(Object.values(await statuses()).sort()).toEqual(['ACTIVE', 'ACTIVE', 'WITHDRAWN', 'WITHDRAWN']);
      const { sportLeagueSeasonCompetitionSlotId, sportLeagueProviderMappingId } = await prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.findFirstOrThrow({
        where: { sportLeagueId: event.sportLeagueId, externalId: 'integration-stale-unstated-stale-bowl' },
      });
      await prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.create({
        data: { sportLeagueId: event.sportLeagueId, sportLeagueSeasonCompetitionSlotId, sportLeagueProviderMappingId, externalId: 'integration-stale-unstated-stale-cfp-0' },
      });

      await persistLinked(persistence, unstated);

      expect(Object.values(await statuses())).toEqual(['ACTIVE', 'ACTIVE', 'ACTIVE', 'ACTIVE']);
    });

    it('keeps a team a root admin\'s status correction holds active when its game leaves the draft\'s slots, holding the feed\'s withdrawal on the correction and flagging it (#3286)', async () => {
      const prisma = getPrisma();
      const { event, detail, persistence, statuses } = await bowlsHoldingBoth('integration-stale-corrected');
      const admin = (await createTestUser({ isRootAdmin: true })).user;
      const row = await prisma.sportEventParticipant.findFirstOrThrow({ where: { sportEventId: event.id, participant: { providerMappings: { some: { externalId: TEAMS[2] } } } }, select: { id: true } });
      const correction = await seedUnit(getPrisma(), () => adaptersOver(getPrisma()).adminOverrides.open({
        subject: { fact: AdminOverrideFact.FIELD_ROW_STATUS, subjectId: row.id }, kind: AdminOverrideKind.CORRECTION, enteredByUserId: admin.id, enteredAt: new Date('2026-12-19T12:00:00.000Z'), note: 'The team still plays its bowl.',
      }));

      await persistLinked(persistence, detail);

      expect(await statuses()).toEqual({ [TEAMS[0]]: 'ACTIVE', [TEAMS[1]]: 'ACTIVE', [TEAMS[2]]: 'ACTIVE', [TEAMS[3]]: 'WITHDRAWN' });
      await expect(prisma.adminOverride.findUniqueOrThrow({ where: { id: correction.id }, select: { status: true, heldFeedValue: true } }))
        .resolves.toEqual({ status: AdminOverrideStatus.OPEN, heldFeedValue: SportEventParticipantStatus.WITHDRAWN });
      await expect(prisma.providerSyncFinding.count({ where: { adminOverrideId: correction.id, kind: ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, status: ProviderSyncFindingStatus.OPEN } })).resolves.toBe(1);
    });

    it('withdraws 20 teams in the same statements as 2', async () => {
      await expectSameStatementCount({
        seed: async (teams) => bowlsHoldingBoth(`integration-stale-scaling-${String(teams)}`, teams / 2),
        call: async ({ detail, persistence, statuses }) => {
          await persistLinked(persistence, detail);
          return Object.values(await statuses()).filter((status) => status === 'WITHDRAWN').length;
        },
        rowsShown: (withdrawn) => withdrawn,
      });
    });

    it('keeps every team on a released event, since a contest may already hold them', async () => {
      const { event, detail, persistence, statuses } = await bowlsHoldingBoth('integration-stale-released');
      await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: 'SCHEDULED' } });

      await persistLinked(persistence, detail);

      expect(Object.values(await statuses())).toEqual(['ACTIVE', 'ACTIVE', 'ACTIVE', 'ACTIVE']);
    });

    it('raises a warning naming each team a released event holds with no game left in its slots, and resolves it once the game returns', async () => {
      const prisma = getPrisma();
      const { event, detail, persistence, teamFindings, provider, seasonSlotId } = await bowlsHoldingBoth('integration-stale-finding');
      await prisma.sportEvent.update({ where: { id: event.id }, data: { status: 'SCHEDULED' } });

      await persistLinked(persistence, detail);

      const open = (team: string) => ({ team, name: `Golfer ${team}`, status: ProviderSyncFindingStatus.OPEN, severity: ProviderSyncFindingSeverity.WARNING, providerId: provider.id });
      expect(await teamFindings()).toEqual([open(TEAMS[2]), open(TEAMS[3])]);

      // The CFP game is placed back in the bowls: the teams play a bowl game again.
      const { sportLeagueProviderMappingId } = await prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.findFirstOrThrow({ where: { sportLeagueSeasonCompetitionSlotId: seasonSlotId } });
      await prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.create({
        data: { sportLeagueId: event.sportLeagueId, sportLeagueSeasonCompetitionSlotId: seasonSlotId, sportLeagueProviderMappingId, externalId: 'integration-stale-finding-stale-cfp-0' },
      });
      await persistLinked(persistence, detail);

      expect((await teamFindings()).map((finding) => finding.status)).toEqual([ProviderSyncFindingStatus.RESOLVED, ProviderSyncFindingStatus.RESOLVED]);
    });

    it('reports 20 teams of a released event in the same statements as 2', async () => {
      await expectSameStatementCount({
        seed: async (teams) => {
          const seeded = await bowlsHoldingBoth(`integration-stale-report-scaling-${String(teams)}`, teams / 2);
          await getPrisma().sportEvent.update({ where: { id: seeded.event.id }, data: { status: 'SCHEDULED' } });
          return seeded;
        },
        call: async ({ detail, persistence, teamFindings }) => {
          await persistLinked(persistence, detail);
          return (await teamFindings()).filter((finding) => finding.status === ProviderSyncFindingStatus.OPEN).length;
        },
        rowsShown: (reported) => reported,
      });
    });

    it('raises no team finding on a draft, which withdraws the teams instead', async () => {
      const { detail, persistence, teamFindings } = await bowlsHoldingBoth('integration-stale-draft-no-finding');

      await persistLinked(persistence, detail);

      expect(await teamFindings()).toEqual([]);
    });
  });

  it('hands every provider game to the slate of a feed-fielded event playing only a date-window slot, for its slate to place by window (#2241)', async () => {
    const prisma = getPrisma();
    const persistence = calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents({ queue: integrationBackgroundJobs().queue }), () => new Date()), viaFieldSyncUnit);
    const externalId = 'integration-window-no-games';
    const event = await linkedProviderEvent(prisma, { providerCode: ProviderCode.BALLDONTLIE, externalId, name: 'Windowed playoff', startDate: new Date('2026-12-30T12:00:00.000Z'), championshipYear: 2026 });
    const { sportLeagueProviderMappingId } = await prisma.sportEventProviderMapping.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueProviderMappingId: true } });
    const definitionId = await keyedSlotDefinitionId(prisma, event.sportLeagueId, 'WINDOWED_ROUND', { phase: 'POSTSEASON', slotKind: 'SEMIFINAL' });
    await prisma.sportLeagueCompetitionSlotProviderMapping.createMany({
      data: [{ sportLeagueId: event.sportLeagueId, sportLeagueCompetitionSlotId: definitionId, sportLeagueProviderMappingId, matchType: 'DATE_WINDOW', providerValue: null }],
      skipDuplicates: true,
    });
    await putEventInSlot(prisma, event.id, definitionId);

    const { games } = await persistLinked(persistence, {
      ...rankedFieldDetail(externalId, [rankedGolfer('ingestion-window-only-team')]),
      games: [{ games: [{ providerGameId: 'some-game', gameNumber: 1 }], teams: { homeExternalId: 'a', awayExternalId: 'b' }, scheduledAt: timed(new Date('2026-12-30T17:00:00.000Z')) }],
    });

    expect(games).toEqual([expect.objectContaining({ games: [{ providerGameId: 'some-game', gameNumber: 1 }] })]);
    await prisma.backgroundJob.deleteMany({ where: { sportEventId: event.id } });
  });

  it('keeps a golfer\'s existing ranking when a later field refresh gives no ranking', async () => {
    const prisma = getPrisma();
    const persistence = calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date()), viaFieldSyncUnit);
    const first = rankedFieldDetail('integration-ranked-refresh', [rankedGolfer('ingestion-ranked-3', 12)]);
    const event = await linkedProviderEvent(prisma, {
      providerCode: first.providerCode,
      externalId: first.externalId,
      name: ownEventName(first),
      startDate: first.startDate,
    });
    await persistLinked(persistence, first);

    await persistLinked(persistence, 
      rankedFieldDetail('integration-ranked-refresh', [rankedGolfer('ingestion-ranked-3')]),
    );

    const row = await prisma.sportEventParticipant.findFirstOrThrow({
      where: { sportEventId: event.id, participant: { providerMappings: { some: { externalId: 'ingestion-ranked-3' } } } },
    });
    expect(row.ranking).toBe(12);
  });

  it('keeps a released event\'s row a root admin set Withdrawn when a field sync\'s participant states no status, and starts a new row Active', async () => {
    const prisma = getPrisma();
    const persistence = calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date()), viaFieldSyncUnit);
    // The feed states no status for this golfer.
    const withdrawn = { ...rankedGolfer('ingestion-status-kept-1', 7), status: undefined };
    const first = rankedFieldDetail('integration-status-kept', [withdrawn]);
    const event = await linkedProviderEvent(prisma, { providerCode: first.providerCode, externalId: first.externalId, name: ownEventName(first), startDate: first.startDate });
    await persistLinked(persistence, first);
    const row = await prisma.sportEventParticipant.findFirstOrThrow({ where: { sportEventId: event.id } });
    expect(row.status).toBe(SportEventParticipantStatus.ACTIVE);
    await prisma.sportEventParticipant.update({ where: { id: row.id }, data: { status: SportEventParticipantStatus.WITHDRAWN } });

    await persistLinked(persistence, rankedFieldDetail('integration-status-kept', [withdrawn]));

    await expect(prisma.sportEventParticipant.findUniqueOrThrow({ where: { id: row.id } })).resolves.toMatchObject({ status: SportEventParticipantStatus.WITHDRAWN, ranking: 7 });
  });

  it('writes the status a field sync\'s participant states over the stored one', async () => {
    const prisma = getPrisma();
    const persistence = calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date()), viaFieldSyncUnit);
    const first = rankedFieldDetail('integration-status-sent', [rankedGolfer('ingestion-status-sent-1', 9)]);
    const event = await linkedProviderEvent(prisma, { providerCode: first.providerCode, externalId: first.externalId, name: ownEventName(first), startDate: first.startDate });
    await persistLinked(persistence, first);

    await persistLinked(persistence, rankedFieldDetail('integration-status-sent', [{ ...rankedGolfer('ingestion-status-sent-1', 9), status: SportEventParticipantStatus.WITHDRAWN }]));

    await expect(prisma.sportEventParticipant.findFirstOrThrow({ where: { sportEventId: event.id } })).resolves.toMatchObject({ status: SportEventParticipantStatus.WITHDRAWN });
  });

  it('writes the field\'s ranking over the ranking a golfer already has on the event when a refresh carries a new one', async () => {
    const prisma = getPrisma();
    const persistence = calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date()), viaFieldSyncUnit);
    const first = rankedFieldDetail('integration-ranked-overwrite', [rankedGolfer('ingestion-ranked-4', 40)]);
    const event = await linkedProviderEvent(prisma, {
      providerCode: first.providerCode,
      externalId: first.externalId,
      name: ownEventName(first),
      startDate: first.startDate,
    });
    await persistLinked(persistence, first);

    await persistLinked(persistence, 
      rankedFieldDetail('integration-ranked-overwrite', [rankedGolfer('ingestion-ranked-4', 5)]),
    );

    const row = await prisma.sportEventParticipant.findFirstOrThrow({
      where: { sportEventId: event.id, participant: { providerMappings: { some: { externalId: 'ingestion-ranked-4' } } } },
    });
    expect(row.ranking).toBe(5);
  });
  it('writes each golfer\'s seed, and the odds only when they were quoted for this event, onto the event participant', async () => {
    const prisma = getPrisma();
    const persistence = calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date()), viaFieldSyncUnit);
    const golfer = (externalId: string, oddsSourceEventId: string) => ({
      externalId,
      idKind: ProviderEventIdKind.EVENT,
      providerCode: ProviderCode.BALLDONTLIE,
      sport: Sport.GOLF,
      name: `Golfer ${externalId}`,
      status: SportEventParticipantStatus.ACTIVE,
      seed: 3,
      odds: { toWin: 8.5, eventExternalId: oddsSourceEventId },
    });
    const detail = rankedFieldDetail('integration-odds-field', [
      golfer('ingestion-odds-1', 'integration-odds-field'),
      golfer('ingestion-odds-2', 'some-other-event'),
    ]);
    const event = await linkedProviderEvent(prisma, {
      providerCode: detail.providerCode,
      externalId: detail.externalId,
      name: ownEventName(detail),
      startDate: detail.startDate,
    });

    await persistLinked(persistence, detail);

    const rows = await prisma.sportEventParticipant.findMany({
      where: { sportEventId: event.id },
      include: { participant: { include: { providerMappings: true } } },
    });
    const byGolfer: Record<string, { seedNumber: number | null; oddsToWin: number | null }> = {};
    for (const row of rows) {
      byGolfer[feedIdOf(row.participant) ?? row.participantId] = {
        seedNumber: row.seedNumber,
        oddsToWin: row.oddsToWin === null ? null : Number(row.oddsToWin),
      };
    }
    // Odds quoted for a different event must not bleed onto this one.
    expect(byGolfer).toEqual({
      'ingestion-odds-1': { seedNumber: 3, oddsToWin: 8.5 },
      'ingestion-odds-2': { seedNumber: 3, oddsToWin: null },
    });
  });
  it('#125: the participant_ranking_snapshots table no longer exists — the global ranking snapshot is retired, not demoted', async () => {
    const prisma = getPrisma();

    const [{ table }] = await prisma.$queryRaw<Array<{ table: string | null }>>`
      SELECT to_regclass('public.participant_ranking_snapshots')::text AS "table"
    `;

    expect(table).toBeNull();
    // The model is gone, so the client type has no such key; ask the object itself.
    expect(Reflect.get(prisma, 'participantRankingSnapshot')).toBeUndefined();
  });

  // #1183 — a field sync reads its mappings and field rows at once and writes only what moved.
  it('creates a new field with its participants and mappings, then on a repeat sync writes nothing, and on a change writes only the changed golfer', async () => {
    const prisma = getPrisma();
    const persistence = calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date()), viaFieldSyncUnit);
    type Golfer = ReturnType<typeof rankedGolfer> & Partial<SportEventDetail['participants'][number]>;
    const field = (secondRanking: number, changes: Record<string, Partial<Golfer>> = {}) => rankedFieldDetail('integration-batched-sync', [
      { ...rankedGolfer('ingestion-batch-1', 1), ...changes['ingestion-batch-1'] },
      { ...rankedGolfer('ingestion-batch-2', secondRanking), ...changes['ingestion-batch-2'] },
      { ...rankedGolfer('ingestion-batch-3', 3), ...changes['ingestion-batch-3'] },
    ]);
    const event = await linkedProviderEvent(prisma, {
      providerCode: ProviderCode.BALLDONTLIE,
      externalId: 'integration-batched-sync',
      name: ownEventName(field(2)),
      startDate: field(2).startDate,
    });
    const stamps = async () => {
      const rows = await prisma.sportEventParticipant.findMany({ where: { sportEventId: event.id }, include: { participant: { include: { providerMappings: true } } } });
      return new Map(rows.map((row) => [feedIdOf(row.participant), [row.updatedAt.toISOString(), row.participant.updatedAt.toISOString()]]));
    };

    const created = await persistLinked(persistence, field(2));

    expect(created.value).toEqual({ eventsPersisted: 1, participantsPersisted: 3, sportEventParticipantsPersisted: 3 });
    expect(writtenRowsOf(created.writeDiagnostics).filter((row) => row.entityType === 'SportEventParticipant').map((row) => [row.disposition, Boolean(row.internalId)]))
      .toEqual([['CREATED', true], ['CREATED', true], ['CREATED', true]]);
    await expect(prisma.sportLeagueParticipantProviderMapping.count({ where: { providerId: BALLDONTLIE_TEST_PROVIDER_ID, externalId: { startsWith: 'ingestion-batch-' } } })).resolves.toBe(3);
    const afterCreate = await stamps();

    const repeated = await persistLinked(persistence, field(2));

    expect(repeated.writeDiagnostics.summary).toMatchObject({ unchanged: 3, created: 0, updated: 0 });
    expect(await stamps()).toEqual(afterCreate);

    const changed = await persistLinked(persistence, field(9));

    expect(writtenRowsOf(changed.writeDiagnostics).filter((row) => row.disposition === 'UPDATED').map((row) => row.participantExternalId)).toEqual(['ingestion-batch-2']);
    const afterChange = await stamps();
    expect(afterChange.get('ingestion-batch-1')).toEqual(afterCreate.get('ingestion-batch-1'));
    expect(afterChange.get('ingestion-batch-3')).toEqual(afterCreate.get('ingestion-batch-3'));
    expect(afterChange.get('ingestion-batch-2')?.[0]).not.toBe(afterCreate.get('ingestion-batch-2')?.[0]);
    const row = await prisma.sportEventParticipant.findFirstOrThrow({ where: { sportEventId: event.id, participant: { providerMappings: { some: { externalId: 'ingestion-batch-2' } } } } });
    expect(row.ranking).toBe(9);

    // A withdrawal: the field row records it, and the rest of the field is not touched.
    const withdrawn = await persistLinked(persistence, field(9, {
      'ingestion-batch-3': { status: SportEventParticipantStatus.WITHDRAWN },
    }));

    expect(writtenRowsOf(withdrawn.writeDiagnostics).filter((diagnostic) => diagnostic.disposition === 'UPDATED').map((diagnostic) => diagnostic.participantExternalId)).toEqual(['ingestion-batch-3']);
    const afterWithdrawal = await stamps();
    expect(afterWithdrawal.get('ingestion-batch-1')).toEqual(afterChange.get('ingestion-batch-1'));
    expect(afterWithdrawal.get('ingestion-batch-2')).toEqual(afterChange.get('ingestion-batch-2'));
    await expect(prisma.sportEventParticipant.findFirstOrThrow({ where: { sportEventId: event.id, participant: { providerMappings: { some: { externalId: 'ingestion-batch-3' } } } } }))
      .resolves.toMatchObject({ status: SportEventParticipantStatus.WITHDRAWN });

    // A participant-only change: the participant row is rewritten, the field row is not.
    const reaffiliated = await persistLinked(persistence, field(9, {
      'ingestion-batch-1': { abbreviation: 'EUR' },
      'ingestion-batch-3': { status: SportEventParticipantStatus.WITHDRAWN },
    }));

    expect(reaffiliated.writeDiagnostics.summary).toMatchObject({ unchanged: 3, updated: 0, created: 0 });
    const afterReaffiliation = await stamps();
    const [fieldRowAt, participantAt] = afterReaffiliation.get('ingestion-batch-1') ?? [];
    expect(fieldRowAt).toBe(afterWithdrawal.get('ingestion-batch-1')?.[0]);
    expect(participantAt).not.toBe(afterWithdrawal.get('ingestion-batch-1')?.[1]);
    expect(afterReaffiliation.get('ingestion-batch-2')).toEqual(afterWithdrawal.get('ingestion-batch-2'));
    await expect(prisma.sportLeagueParticipant.findFirstOrThrow({ where: { providerMappings: { some: { externalId: 'ingestion-batch-1' } } } })).resolves.toMatchObject({ abbreviation: 'EUR' });
  });

  // #1853 — a participant belongs to one sport league: the one of the event the sync fields them
  // in, so the league's roster holds every player its events field.
  it('creates every participant the feed brings in the synced event\'s sport league, in one insert', async () => {
    const prisma = getPrisma();
    const golfer = (externalId: string) => ({ ...rankedGolfer(externalId), name: `League ${externalId}` });
    const detail = rankedFieldDetail('integration-event-league', [golfer('ingestion-league-a'), golfer('ingestion-league-b')]);
    const event = await linkedProviderEvent(prisma, { providerCode: ProviderCode.BALLDONTLIE, externalId: detail.externalId, name: ownEventName(detail), startDate: detail.startDate });
    const { sportLeagueId } = event;

    const { statements } = await recordStatements(() => persistLinked(calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date()), viaFieldSyncUnit), detail));

    const created = await prisma.sportLeagueParticipant.findMany({ where: { providerMappings: { some: { externalId: { in: ['ingestion-league-a', 'ingestion-league-b'] } } } }, select: { sportLeagueId: true } });
    expect(created).toEqual([{ sportLeagueId }, { sportLeagueId }]);
    await expect(prisma.sportLeagueParticipantProviderMapping.count({ where: { externalId: { in: ['ingestion-league-a', 'ingestion-league-b'] }, sportLeagueId } })).resolves.toBe(2);
    expect(statementsOn(statements, StatementVerb.INSERT, 'sport_league_participants')).toHaveLength(1);
  });

  describe('a root admin\'s fill of a field row\'s ranking meets the feed (#3286)', () => {
    /** A golf event synced once with `count` golfers the feed ranks none of, each ranked 7 by a root admin's fill. */
    async function filledField(externalId: string, count = 1) {
      const prisma = getPrisma();
      const provider = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE } });
      const findings = integrationSyncFindings(getAppPrisma(), providerRowsReading([balldontlieTestProvider({ id: provider.id, leagues: [] })]));
      const persistence = calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date(), undefined, findings), viaFieldSyncUnit);
      const golfers = Array.from({ length: count }, (_, index) => `ingestion-${externalId}-${String(index)}`);
      const unranked = rankedFieldDetail(externalId, golfers.map((golfer) => rankedGolfer(golfer)));
      await linkedProviderEvent(prisma, { providerCode: unranked.providerCode, externalId, name: ownEventName(unranked), startDate: unranked.startDate });
      await persistLinked(persistence, unranked);
      const sportEventId = await eventIdOf(externalId);
      const admin = (await createTestUser({ isRootAdmin: true })).user;
      const rows = await prisma.sportEventParticipant.findMany({ where: { sportEventId }, select: { id: true } });
      const fills: StandingAdminOverride[] = [];
      for (const row of rows) {
        await prisma.sportEventParticipant.update({ where: { id: row.id }, data: { ranking: 7 } });
        fills.push(await seedUnit(getPrisma(), () => adaptersOver(getPrisma()).adminOverrides.open({
          subject: { fact: AdminOverrideFact.FIELD_ROW_RANKING, subjectId: row.id }, kind: AdminOverrideKind.FILL, enteredByUserId: admin.id, enteredAt: new Date('2026-04-20T12:00:00.000Z'), note: 'From the tour\'s own list.',
        })));
      }
      const ranked = (ranking: number) => rankedFieldDetail(externalId, golfers.map((golfer) => rankedGolfer(golfer, ranking)));
      const replacedFindings = () => prisma.providerSyncFinding.count({ where: { adminOverrideId: { in: fills.map((fill) => fill.id) }, kind: ProviderSyncFindingKind.ADMIN_FILL_REPLACED } });
      return { persistence, sportEventId, fills, unranked, ranked, replacedFindings };
    }
    const overrideOf = (id: string) => getPrisma().adminOverride.findUniqueOrThrow({ where: { id }, select: { status: true, closeReason: true, closedValue: true } });

    it('closes the fill once the feed states the same ranking, writing nothing new and flagging nothing', async () => {
      const { persistence, sportEventId, fills, ranked, replacedFindings } = await filledField('integration-fill-agrees');

      await persistLinked(persistence, ranked(7));

      await expect(getPrisma().sportEventParticipant.findMany({ where: { sportEventId }, select: { ranking: true } })).resolves.toEqual([{ ranking: 7 }]);
      await expect(overrideOf(fills[0].id)).resolves.toMatchObject({ status: AdminOverrideStatus.CLOSED });
      await expect(replacedFindings()).resolves.toBe(0);
    });

    it('gives the fill way to a different ranking the feed states, closing it with the admin\'s value and raising ADMIN_FILL_REPLACED', async () => {
      const { persistence, sportEventId, fills, ranked, replacedFindings } = await filledField('integration-fill-differs');

      await persistLinked(persistence, ranked(3));

      await expect(getPrisma().sportEventParticipant.findMany({ where: { sportEventId }, select: { ranking: true } })).resolves.toEqual([{ ranking: 3 }]);
      await expect(overrideOf(fills[0].id)).resolves.toEqual({ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_STATED, closedValue: 7 });
      await expect(replacedFindings()).resolves.toBe(1);
    });

    // The standing overrides are read once for the whole field. Closing a fill the feed reached is one
    // statement per override, like each changed row's value (waits on #2834, #2835), so the pin is a
    // refresh that reaches no fill.
    it('reads the standing overrides of 20 filled rows in the same statements as 2 when the feed still ranks none, keeping every fill', async () => {
      await expectSameStatementCount({
        seed: async (golfers) => filledField(`integration-fill-scaling-${String(golfers)}`, golfers),
        call: async ({ persistence, unranked, fills }) => {
          await persistLinked(persistence, unranked);
          return getPrisma().adminOverride.count({ where: { id: { in: fills.map((fill) => fill.id) }, status: AdminOverrideStatus.OPEN } });
        },
        rowsShown: (open) => open,
      });
    });
  });

  describe('a root admin\'s override of a field row\'s odds or status meets the feed (#3286)', () => {
    /** A golf event synced once with one golfer the feed states no odds for, then the row written and overridden by a root admin. */
    async function overriddenGolfer(externalId: string, write: { oddsToWin: number } | { status: SportEventParticipantStatus }, fact: AdminOverrideFact, kind: AdminOverrideKind) {
      const prisma = getPrisma();
      const provider = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE } });
      const findings = integrationSyncFindings(getAppPrisma(), providerRowsReading([balldontlieTestProvider({ id: provider.id, leagues: [] })]));
      const persistence = calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date(), undefined, findings), viaFieldSyncUnit);
      const golfer = `ingestion-${externalId}-0`;
      const detail = rankedFieldDetail(externalId, [rankedGolfer(golfer)]);
      await linkedProviderEvent(prisma, { providerCode: detail.providerCode, externalId, name: ownEventName(detail), startDate: detail.startDate });
      await persistLinked(persistence, detail);
      const row = await prisma.sportEventParticipant.findFirstOrThrow({ where: { sportEventId: await eventIdOf(externalId) }, select: { id: true } });
      const admin = (await createTestUser({ isRootAdmin: true })).user;
      await prisma.sportEventParticipant.update({ where: { id: row.id }, data: write });
      const override = await seedUnit(getPrisma(), () => adaptersOver(getPrisma()).adminOverrides.open({
        subject: { fact, subjectId: row.id }, kind, enteredByUserId: admin.id, enteredAt: new Date('2026-04-20T12:00:00.000Z'), note: 'From the tour\'s own notice.',
      }));
      const flagged = () => prisma.providerSyncFinding.count({ where: { adminOverrideId: override.id } });
      return { persistence, detail, golfer, override, flagged };
    }
    const overrideOf = (id: string) => getPrisma().adminOverride.findUniqueOrThrow({ where: { id }, select: { status: true, closeReason: true } });

    it('closes an odds fill once the feed states the same odds, stored and read back as a two-place decimal, flagging nothing', async () => {
      const { persistence, detail, golfer, override, flagged } = await overriddenGolfer('integration-odds-agrees', { oddsToWin: 12.5 }, AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN, AdminOverrideKind.FILL);

      await persistLinked(persistence, { ...detail, participants: [{ ...rankedGolfer(golfer), odds: { eventExternalId: detail.externalId, toWin: 12.5 } }] });

      await expect(overrideOf(override.id)).resolves.toEqual({ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_STATED });
      await expect(flagged()).resolves.toBe(0);
    });

    it('closes a status correction once the feed states the same status, flagging nothing', async () => {
      const { persistence, detail, golfer, override, flagged } = await overriddenGolfer('integration-status-agrees', { status: SportEventParticipantStatus.WITHDRAWN }, AdminOverrideFact.FIELD_ROW_STATUS, AdminOverrideKind.CORRECTION);

      await persistLinked(persistence, { ...detail, participants: [{ ...rankedGolfer(golfer), status: SportEventParticipantStatus.WITHDRAWN }] });

      await expect(overrideOf(override.id)).resolves.toEqual({ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_AGREED });
      await expect(flagged()).resolves.toBe(0);
    });

    it('holds a status correction across a field sync whose participant states no status: the row keeps the admin\'s status, the correction stays open holding nothing, flagging nothing', async () => {
      const { persistence, detail, golfer, override, flagged } = await overriddenGolfer('integration-status-unstated', { status: SportEventParticipantStatus.WITHDRAWN }, AdminOverrideFact.FIELD_ROW_STATUS, AdminOverrideKind.CORRECTION);
      const { externalId, providerCode, sport, name } = rankedGolfer(golfer);

      // The feed lists the golfer and states no status, as BALLDONTLIE's PGA field does.
      await persistLinked(persistence, { ...detail, participants: [{ externalId, providerCode, sport, name }] });

      await expect(getPrisma().sportEventParticipant.findFirstOrThrow({ where: { sportEventId: await eventIdOf(detail.externalId) }, select: { status: true } })).resolves.toEqual({ status: SportEventParticipantStatus.WITHDRAWN });
      await expect(getPrisma().adminOverride.findUniqueOrThrow({ where: { id: override.id }, select: { status: true, heldFeedValue: true } })).resolves.toEqual({ status: AdminOverrideStatus.OPEN, heldFeedValue: null });
      await expect(flagged()).resolves.toBe(0);
    });

    it('writes a status the feed states after a status correction was removed, holding nothing, as no override stands any more', async () => {
      const { persistence, detail, golfer, override } = await overriddenGolfer('integration-status-after-removal', { status: SportEventParticipantStatus.WITHDRAWN }, AdminOverrideFact.FIELD_ROW_STATUS, AdminOverrideKind.CORRECTION);
      // Set-up: the root admin removed the correction, which wrote the unstated status back (field-row-admin-entries covers the route).
      const sportEventId = await eventIdOf(detail.externalId);
      expect(await asWriteRoute(() => integrationAdapters().adminOverrides.closeByAdmin(override.id, { reason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedByUserId: expectDefined(override.enteredByUserId, 'who entered it'), closedAt: new Date(), closedValue: SportEventParticipantStatus.WITHDRAWN }))).toBe(true);
      await getPrisma().sportEventParticipant.updateMany({ where: { sportEventId }, data: { status: SportEventParticipantStatus.ACTIVE } });

      await persistLinked(persistence, { ...detail, participants: [{ ...rankedGolfer(golfer), status: SportEventParticipantStatus.WITHDRAWN }] });

      await expect(getPrisma().sportEventParticipant.findFirstOrThrow({ where: { sportEventId }, select: { status: true } })).resolves.toEqual({ status: SportEventParticipantStatus.WITHDRAWN });
      await expect(getPrisma().adminOverride.count({ where: { status: { not: AdminOverrideStatus.CLOSED }, sportEventParticipantId: override.subjectId } })).resolves.toBe(0);
    });

    // An admin's entry and the feed's write of the same event never interleave (#3501): the field
    // sync's write step takes the event's lock before it reads the standing overrides, so an entry
    // committed after the fetch and before the write is read and obeyed, never written over.
    it('waits while another connection holds the event\'s lock, then holds a status correction entered after the fetch: the row keeps the admin\'s status, the feed\'s is held on the open correction and flagged, nothing closed as agreed', async () => {
      const { persistence, detail, golfer, override, flagged } = await overriddenGolfer('integration-status-locked', { status: SportEventParticipantStatus.WITHDRAWN }, AdminOverrideFact.FIELD_ROW_STATUS, AdminOverrideKind.CORRECTION);
      const fetched: SportEventDetail = { ...detail, participants: [{ ...rankedGolfer(golfer), status: SportEventParticipantStatus.ACTIVE }] };
      const sportEventId = await eventIdOf(detail.externalId);

      await waitsBehind(getPrisma(), holdSportEventLock(getPrisma(), sportEventId), () => persistLinked(persistence, fetched));

      await expect(getPrisma().adminOverride.findUniqueOrThrow({ where: { id: override.id }, select: { status: true, closeReason: true, heldFeedValue: true } }))
        .resolves.toEqual({ status: AdminOverrideStatus.OPEN, closeReason: null, heldFeedValue: SportEventParticipantStatus.ACTIVE });
      await expect(getPrisma().sportEventParticipant.findFirstOrThrow({ where: { sportEventId }, select: { status: true } })).resolves.toEqual({ status: SportEventParticipantStatus.WITHDRAWN });
      await expect(flagged()).resolves.toBe(1);
    });
  });

  describe('a root admin\'s correction of a participant\'s own facts meets the field sync (#3285)', () => {
    /** A golf event synced once with `golfers`, then the first golfer's name corrected by a root admin. */
    async function correctedGolfer(externalId: string, golfers = 1) {
      const prisma = getPrisma();
      const provider = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE } });
      const findings = integrationSyncFindings(getAppPrisma(), providerRowsReading([balldontlieTestProvider({ id: provider.id, leagues: [] })]));
      const persistence = calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date(), undefined, findings), viaFieldSyncUnit);
      const names = Array.from({ length: golfers }, (_, index) => `ingestion-${externalId}-${String(index)}`);
      const detail = rankedFieldDetail(externalId, names.map((golfer) => rankedGolfer(golfer)));
      await linkedProviderEvent(prisma, { providerCode: detail.providerCode, externalId, name: ownEventName(detail), startDate: detail.startDate });
      await persistLinked(persistence, detail);
      const sportEventId = await eventIdOf(externalId);
      const participantIds = (await prisma.sportEventParticipant.findMany({ where: { sportEventId }, select: { participantId: true }, orderBy: { participantId: 'asc' } })).map((row) => row.participantId);
      const participantId = (await prisma.sportLeagueParticipantProviderMapping.findFirstOrThrow({ where: { externalId: names[0] }, select: { participantId: true } })).participantId;
      const admin = (await createTestUser({ isRootAdmin: true })).user;
      const correct = async (tx: Pick<typeof prisma, 'sportLeagueParticipant' | 'adminOverride'> = prisma) => {
        await tx.sportLeagueParticipant.update({ where: { id: participantId }, data: { name: 'Corrected Golfer', firstName: 'Corrected', lastName: 'Golfer' } });
        return tx.adminOverride.create({ data: { fact: AdminOverrideFact.PARTICIPANT_NAME, participantId, kind: AdminOverrideKind.CORRECTION, enteredByUserId: admin.id, enteredAt: new Date('2026-04-20T12:00:00.000Z'), note: 'The tour spells it so.' }, select: { id: true } });
      };
      const nameOf = () => prisma.sportLeagueParticipant.findUniqueOrThrow({ where: { id: participantId }, select: { name: true, firstName: true, lastName: true } });
      const overrideOf = (id: string) => prisma.adminOverride.findUniqueOrThrow({ where: { id }, select: { status: true, closeReason: true, heldFeedValue: true } });
      const flagged = (id: string) => prisma.providerSyncFinding.count({ where: { adminOverrideId: id, kind: ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, status: ProviderSyncFindingStatus.OPEN } });
      return { persistence, detail, names, participantId, participantIds, correct, nameOf, overrideOf, flagged, admin };
    }

    // A removal that holds no feed name leaves the admin's name for the feed's next write (#3285):
    // the correction closed as released, the field sync's next run meets no override and writes.
    it('[by-sync] writes the feed\'s name over the admin\'s once the correction is removed holding no feed name, holding nothing', async () => {
      const { persistence, detail, correct, nameOf, admin } = await correctedGolfer('integration-name-remove-next');
      const override = await correct();
      await getPrisma().adminOverride.update({ where: { id: override.id }, data: { status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.RELEASED_BY_ADMIN, closedByUserId: admin.id, closedAt: new Date(), closedValue: { name: 'Corrected Golfer', firstName: 'Corrected', lastName: 'Golfer' } } });

      const run = await persistLinked(persistence, detail);

      await expect(nameOf()).resolves.toEqual({ name: 'Golfer ingestion-integration-name-remove-next-0', firstName: null, lastName: null });
      expect(run.writeDiagnostics.rows.filter((row) => row.disposition === SyncWriteDisposition.HELD)).toEqual([]);
    });

    it('[by-sync] holds a name correction against the feed\'s name: the participant keeps the admin\'s name, the feed\'s is held on the open correction and flagged once', async () => {
      const { persistence, detail, correct, nameOf, overrideOf, flagged } = await correctedGolfer('integration-name-held');
      const override = await correct();

      await persistLinked(persistence, detail);
      await persistLinked(persistence, detail);

      await expect(nameOf()).resolves.toEqual({ name: 'Corrected Golfer', firstName: 'Corrected', lastName: 'Golfer' });
      await expect(overrideOf(override.id)).resolves.toEqual({ status: AdminOverrideStatus.OPEN, closeReason: null, heldFeedValue: { name: 'Golfer ingestion-integration-name-held-0', firstName: null, lastName: null } });
      await expect(flagged(override.id)).resolves.toBe(1);
    });

    it('moves the event\'s results version when the feed adds a row to its field, so a leaderboard kept at the old one is worked out again (#3688)', async () => {
      const { persistence, detail, names } = await correctedGolfer('integration-version-joins');
      const sportEventId = await eventIdOf('integration-version-joins');
      const resultsVersion = async () => (await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { resultsVersion: true } })).resultsVersion;
      const before = await resultsVersion();

      await persistLinked(persistence, { ...detail, participants: [...detail.participants, rankedGolfer(`${names[0]}-joins`)] });
      const after = await resultsVersion();

      expect(after).toBeGreaterThan(before);
    });

    it('[by-sync] closes a name correction as agreed once the feed states the same name, first and last names included, flagging nothing', async () => {
      const { persistence, detail, names, correct, nameOf, overrideOf, flagged } = await correctedGolfer('integration-name-agrees');
      const override = await correct();

      await persistLinked(persistence, { ...detail, participants: [{ ...rankedGolfer(names[0]), name: 'Corrected Golfer', firstName: 'Corrected', lastName: 'Golfer' }] });

      await expect(nameOf()).resolves.toEqual({ name: 'Corrected Golfer', firstName: 'Corrected', lastName: 'Golfer' });
      await expect(overrideOf(override.id)).resolves.toMatchObject({ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_AGREED });
      await expect(flagged(override.id)).resolves.toBe(0);
    });

    it('[by-sync] keeps holding a name correction whose first name alone the feed states differently', async () => {
      const { persistence, detail, names, correct, nameOf, overrideOf } = await correctedGolfer('integration-name-part');
      const override = await correct();

      await persistLinked(persistence, { ...detail, participants: [{ ...rankedGolfer(names[0]), name: 'Corrected Golfer', firstName: 'Other', lastName: 'Golfer' }] });

      await expect(nameOf()).resolves.toEqual({ name: 'Corrected Golfer', firstName: 'Corrected', lastName: 'Golfer' });
      await expect(overrideOf(override.id)).resolves.toMatchObject({ status: AdminOverrideStatus.OPEN, heldFeedValue: { name: 'Corrected Golfer', firstName: 'Other', lastName: 'Golfer' } });
    });

    // An admin's entry and the feed's write of the same participant never interleave (#3285): the
    // field sync locks the participants it writes before it reads their overrides and values, so an
    // entry committed after the fetch and before the write is read and obeyed, never written over.
    it('[by-sync] waits while a root admin\'s entry holds the participant\'s row, then holds the correction that entry committed: the admin\'s name stays, the feed\'s is held and flagged', async () => {
      const { persistence, detail, participantId, correct, nameOf, overrideOf, flagged } = await correctedGolfer('integration-name-locked');
      const entry = holdTransaction<{ id: string }>(getPrisma(), async (tx) => {
        await tx.$queryRaw`SELECT id FROM "sport_league_participants" WHERE id = ${participantId}::uuid FOR NO KEY UPDATE`;
      });
      const holderPid = await entry.ready;

      const written = persistLinked(persistence, detail);
      await waitUntilBlockedBy(getPrisma(), holderPid);
      const override = await entry.release((tx) => correct(tx));
      await written;

      await expect(nameOf()).resolves.toEqual({ name: 'Corrected Golfer', firstName: 'Corrected', lastName: 'Golfer' });
      await expect(overrideOf(expectDefined(override, 'the entry\'s override').id)).resolves.toMatchObject({ status: AdminOverrideStatus.OPEN, closeReason: null });
      await expect(flagged(expectDefined(override, 'the entry\'s override').id)).resolves.toBe(1);
    });

    it('[by-sync] lets two field syncs that write the same participants in opposite orders both finish, each locking them in id order', async () => {
      const first = await correctedGolfer('integration-name-order-a', 3);
      const prisma = getPrisma();
      // A second event with the same golfers, listed the other way round.
      const reversed = rankedFieldDetail('integration-name-order-b', [...first.names].reverse().map((golfer) => rankedGolfer(golfer)));
      await linkedProviderEvent(prisma, { providerCode: reversed.providerCode, externalId: reversed.externalId, name: ownEventName(reversed), startDate: reversed.startDate });
      await persistLinked(first.persistence, reversed);
      const renamed = (detail: SportEventDetail, name: string) => ({ ...detail, participants: detail.participants.map((golfer) => ({ ...golfer, name: `${name} ${golfer.externalId}` })) });

      await expect(Promise.all([persistLinked(first.persistence, renamed(first.detail, 'A')), persistLinked(first.persistence, renamed(reversed, 'B'))])).resolves.toHaveLength(2);
      const names = await prisma.sportLeagueParticipant.findMany({ where: { id: { in: first.participantIds } }, select: { name: true } });
      expect(names.every(({ name }) => name.startsWith('A ') || name.startsWith('B '))).toBe(true);
    });
  });

  describe('the field sync\'s writes leave another event\'s rows alone', () => {
    /** Two synced one-golfer fields: the write runs on A's, B's is the neighbour. */
    async function twoFields(write: string) {
      const persistence = calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents(), () => new Date()), viaFieldSyncUnit);
      const a = await linkedField(`integration-leaves-${write}-a`, `ingestion-leaves-${write}-a`);
      const b = await linkedField(`integration-leaves-${write}-b`, `ingestion-leaves-${write}-b`);
      await persistLinked(persistence, a);
      await persistLinked(persistence, b);
      const rowOf = async (externalId: string) => getPrisma().sportEventParticipant.findFirstOrThrow({ where: { sportEvent: providerEventWhere(ProviderCode.BALLDONTLIE, externalId) } });
      return { rowA: await rowOf(a.externalId), rowB: await rowOf(b.externalId) };
    }

    describe('SportEventParticipantRepository', () => {
      it('writeFedField [leaves-others] withdraws and reprices only the rows it names, leaving another event\'s field unchanged', async () => {
        const { rowA, rowB } = await twoFields('field');
        const before = await eventRows(rowB.sportEventId);

        await asWriteRoute(() => integrationAdapters().sportEventParticipants.writeFedField({
          sportEventId: rowA.sportEventId,
          enterableFacts: FED_FIELD_FACTS,
          created: [],
          updated: [{ id: rowA.id, values: { ranking: 1, oddsToWin: 5 } }],
          withdrawn: [rowA.id],
        }, []));

        await expect(getPrisma().sportEventParticipant.findUniqueOrThrow({ where: { id: rowA.id } })).resolves.toMatchObject({ status: SportEventParticipantStatus.WITHDRAWN, ranking: 1 });
        await expect(eventRows(rowB.sportEventId)).resolves.toEqual(before);
      });

      it('writePlayerRows [leaves-others] creates, moves and withdraws only the rows it names, leaving another event\'s field unchanged', async () => {
        const { rowA, rowB } = await twoFields('players');
        const before = await eventRows(rowB.sportEventId);
        const sportEventParticipants = () => integrationAdapters().sportEventParticipants;

        await asWriteRoute(() => sportEventParticipants().writePlayerRows({
          sportEventId: rowA.sportEventId,
          created: [{ participantId: rowB.participantId, teamSportEventParticipantId: rowA.id }],
          moved: [],
          withdrawn: [rowA.id],
        }, []));
        const player = await getPrisma().sportEventParticipant.findFirstOrThrow({ where: { sportEventId: rowA.sportEventId, participantId: rowB.participantId } });
        await asWriteRoute(() => sportEventParticipants().writePlayerRows({
          sportEventId: rowA.sportEventId,
          created: [],
          moved: [{ teamSportEventParticipantId: rowA.id, ids: [player.id] }],
          withdrawn: [],
        }, []));

        await expect(getPrisma().sportEventParticipant.findUniqueOrThrow({ where: { id: player.id } })).resolves.toMatchObject({ teamSportEventParticipantId: rowA.id, status: SportEventParticipantStatus.ACTIVE });
        await expect(getPrisma().sportEventParticipant.findUniqueOrThrow({ where: { id: rowA.id } })).resolves.toMatchObject({ status: SportEventParticipantStatus.WITHDRAWN });
        await expect(eventRows(rowB.sportEventId)).resolves.toEqual(before);
      });
    });

    describe('SportLeagueParticipantRepository', () => {
      it('refreshFedParticipants [leaves-others] renames and marks seen only the participants and mappings it names, leaving another participant and its mapping unchanged', async () => {
        const { rowA, rowB } = await twoFields('participants');
        const prisma = getPrisma();
        const stored = (participantId: string) => Promise.all([
          prisma.sportLeagueParticipant.findUniqueOrThrow({ where: { id: participantId } }),
          prisma.sportLeagueParticipantProviderMapping.findMany({ where: { participantId }, orderBy: { id: 'asc' } }),
        ]);
        const before = await stored(rowB.participantId);
        const [, mappingsOfA] = await stored(rowA.participantId);
        const seenAt = new Date('2026-04-16T00:00:00.000Z');

        await asWriteRoute(() => integrationAdapters().participants.refreshFedParticipants({
          changed: [{ participantId: rowA.participantId, values: { name: 'Golfer renamed', firstName: null, lastName: null, nationality: null, abbreviation: null } }],
          seenMappingIds: mappingsOfA.map((mapping) => mapping.id),
          seenAt,
          enterableFacts: { source: { kind: 'FEED', providerCode: ProviderCode.BALLDONTLIE }, at: seenAt, overrideEffects: [] },
          jobs: [],
        }));

        const [participantA, seenMappings] = await stored(rowA.participantId);
        expect(participantA.name).toBe('Golfer renamed');
        expect(seenMappings.map((mapping) => mapping.lastSeenAt)).toEqual(mappingsOfA.map(() => seenAt));
        await expect(stored(rowB.participantId)).resolves.toEqual(before);
      });
    });
  });

  // #205 — the `pool-master-8yh` job-completion case went with `persistIngestionJob` and the
  // `ingestion_jobs` table: the sync-run ledger records the same job on the run (`jobPayload`).
});
