import { calledVia, SYSTEM_START } from '../../support/in-memory-background-jobs';
import { viaJobUnitOfWork, withUnitOfWork } from '../../support/unit-of-work';
import type { Prisma } from '@prisma/client';
import { DomainEventType } from '../../../packages/core-api/src/modules/domain-events';
import { testDomainEvents } from '../../support/domain-events';
import { eventRebuildJob } from '../../support/recording-leaderboard-rebuilds';
import { RecordingDomainEvents } from '../../support/recording-domain-events';
import { expect } from '@jest/globals';
import { BackgroundJobType, ProviderCode, Sport, SportEventParticipantStatus, ProviderEventIdKind, SyncWriteDisposition, SyncWriteSubject, type ProviderRowRef } from '@poolmaster/shared/domain';
import { emptySyncWriteDiagnostics } from '../../../packages/core-api/src/modules/ingestion/core/sync-write-diagnostics';
import { IngestionPersistence } from '../../../packages/core-api/src/modules/ingestion/persistence/ingestion-persistence';
import type {
  ProviderParticipant,
  SportEvent,
  SportEventDetail,
} from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { fakeLogger } from '../../support/fake-logger';
import { asPrismaClient } from '../../support/prisma-double';
import { buildAdapters } from '../../../packages/core-api/src/composition/adapters';
import { LeagueMembershipCache } from '../../../packages/core-api/src/core/league-membership-cache';
import { ReadCache } from '../../../packages/core-api/src/core/read-cache';
import type { SportEventParticipantView } from '@poolmaster/shared/db';
import { PublicReadPath } from '../../../packages/core-api/src/core/public-cache';
import { RecordingCdnInvalidator } from '../../support/recording-cdn-invalidator';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { z } from 'zod';
import { expectDefined } from '../../support/expect-defined';
import { timed } from '../../support/timed-starts';

/** The Provider row (`providers.id`) the sync read, as its findings are raised under it (#3406). */
const PROVIDER_ROW_ID = '0b3c1f9e-6d1a-4c55-9a5e-2f1d8e7c6b40';

/** The ports the persistence writes through, built over a Prisma double as the composition root builds them (#3004). */
const portsOver = (prisma: object) => buildAdapters(asPrismaClient(withUnitOfWork(prisma)), { leagueMembershipCache: new LeagueMembershipCache(0, () => new Date()) });

function buildInProgressEvent(): SportEvent {
  return {
    externalId: 'provider-event-1',
    idKind: ProviderEventIdKind.EVENT,
    providerCode: ProviderCode.BALLDONTLIE,
    sport: Sport.GOLF,
    name: 'Manual Test Golf Tournament',
    startDate: new Date('2026-05-02T20:00:00.000Z'),
    providerSlots: [],
  };
}

/** The sport_events row of an event already linked to the provider event (plans/147: sync only updates these). */
function linkedRow(overrides: Record<string, unknown> & { sport?: Sport } = {}) {
  const { sport = Sport.GOLF, ...rest } = overrides;
  return {
    id: 'sport-event-1',
    externalId: 'provider-event-1',
    name: 'Manual Test Golf Tournament',
    venue: null,
    location: null,
    startDate: new Date('2026-05-02T20:00:00.000Z'),
    endDate: null,
    status: 'SCHEDULED',
    releaseAt: new Date('2026-05-01T20:00:00.000Z'),
    fieldLocksAt: new Date('2026-05-02T19:00:00.000Z'),
    providerSlots: [],
    // The event's sport league, which the sync's new participants belong to (#1853).
    sportLeagueSeason: { sportLeague: { id: 'league-event', participantType: 'INDIVIDUAL', scoringFamily: 'STROKE_PLAY', sport: { sport } } },
    ...rest,
  };
}

/** The provider's mapping of an event row (#2004), as both event reads select it. */
function mappingOf(row: Record<string, unknown>) {
  return { externalId: row['externalId'], provider: { code: ProviderCode.BALLDONTLIE }, sportEvent: row };
}

/** The batch read of a sync's linked events, through the provider's mappings (#2004): `rows`. */
function eventReads(rows: ReadonlyArray<Record<string, unknown>>) {
  return {
    findMany: jest.fn(async (..._args: unknown[]) => rows.map(mappingOf)),
    findFirst: jest.fn(),
  };
}

/**
 * The field sync's read of the event its job is about (#2182): `linked` when the test names it,
 * otherwise the row with the id asked for, playing no slot placed by date window unless the row
 * says so.
 */
function jobEventRead(rows: ReadonlyArray<Record<string, unknown>>, linked?: Record<string, unknown> | null) {
  return jest.fn(async (args: { where: { id: string } }) => {
    const row = linked !== undefined ? linked : rows.find((candidate) => candidate['id'] === args.where.id);
    return row === null || row === undefined ? null : { slots: [], ...row };
  });
}

/** A field sync's job, about the event every double here stores. */
const JOB_SCOPE = { sportEventId: 'sport-event-1', providerRowId: PROVIDER_ROW_ID };

/**
 * A Prisma double for one event's field sync: the event's two reads, one provider participant
 * already mapped to `participant-1`, and that participant's stored field row, or none. Batched
 * writes run as Prisma runs a `$transaction` of them: all, in order; a callback transaction runs
 * on the double itself.
 */
function fieldSyncPrisma(options: {
  externalId: string;
  eventRow: Record<string, unknown>;
  linkedEvent: Record<string, unknown> | null;
  fieldRow: Record<string, unknown> | null;
  createField?: jest.Mock;
}) {
  const double = {
    // A league of teams with no conferences: the field's teams get Season rows with none (#2336).
    sportLeagueConference: { findMany: jest.fn().mockResolvedValue([]) },
    sportLeagueSeasonTeam: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn(({ data }: { data: unknown[] }) => Promise.resolve({ count: data.length })) },
    // The field write gives the event a new results version (#3113).
    sportEvent: { update: jest.fn().mockResolvedValue({ id: 'sport-event-1' }), updateMany: jest.fn().mockResolvedValue({ count: 1 }), findUnique: jobEventRead([options.eventRow], options.linkedEvent) },
    sportEventProviderMapping: eventReads([options.eventRow]),
    participantProviderMapping: {
      findMany: jest.fn().mockResolvedValue([{
        id: 'mapping-1',
        // Keyed to the Provider row (#2040); the read joins its code.
        providerId: BALLDONTLIE_TEST_PROVIDER_ID,
        provider: { code: ProviderCode.BALLDONTLIE },
        externalId: options.externalId,
        participantId: 'participant-1',
        participant: { id: 'participant-1', name: 'Stored Name' },
      }]),
      // Marks the mappings the field matched as seen in the feed (#1865).
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    participant: {
      // The field's existing participant as it stands under its lock, read again before the write (#3285).
      findMany: jest.fn().mockResolvedValue([{ id: 'participant-1', name: 'Stored Name', firstName: null, lastName: null, nationality: null, status: 'ACTIVE' }]),
      update: jest.fn().mockResolvedValue({ id: 'participant-1' }),
    },
    // No root admin's override stands on the field or its participants (#3286, #3285).
    adminOverride: { findMany: jest.fn().mockResolvedValue([]) },
    sportEventParticipant: {
      // The field's rows by participant.
      findMany: jest.fn(() => Promise.resolve(options.fieldRow ? [{ participantId: 'participant-1', ...options.fieldRow }] : [])),
      update: jest.fn().mockResolvedValue({ id: 'sport-event-participant-1' }),
      createManyAndReturn: options.createField ?? jest.fn().mockResolvedValue([{ id: 'sport-event-participant-1', participantId: 'participant-1' }]),
    },
    // The league offers no Clutch Card, so a draft event's field gets no player rows (#2025).
    contestConfigTemplate: { findMany: jest.fn().mockResolvedValue([]) },
    backgroundJob: { createMany: jest.fn((_args: { data: Array<{ type: string; payload: unknown }> }) => Promise.resolve({ count: 1 })) },
  };
  const $transaction = jest.fn((work: ((tx: typeof double) => Promise<unknown>) | ReadonlyArray<Promise<unknown>>): Promise<unknown> => (typeof work === 'function'
    ? work(double)
    : Promise.all(work)));
  return { ...double, $transaction };
}

describe('IngestionPersistence', () => {
  it('pool-master-rop.68.1.4 reports before and after JSON for updated event participants', async () => {
    const detail: SportEventDetail = {
      ...buildInProgressEvent(),
      externalId: 'golf-open-2026',
      participants: [
        {
          externalId: 'golfer-01',
          providerCode: ProviderCode.BALLDONTLIE,
          sport: Sport.GOLF,
          name: 'Scottie Scheffler',
          status: SportEventParticipantStatus.ACTIVE,
          ranking: 7,
          seed: 1,
          odds: { toWin: 8.5, eventExternalId: 'golf-open-2026' },
        },
      ],
    };
    const prisma = fieldSyncPrisma({
      externalId: 'golfer-01',
      eventRow: {
        id: 'sport-event-1',
        externalId: 'golf-open-2026',
        idKind: ProviderEventIdKind.EVENT,
        providerCode: ProviderCode.BALLDONTLIE,
        sport: Sport.GOLF,
        name: 'Manual Test Golf Tournament',
        venue: null,
        location: null,
        startDate: detail.startDate,
        endDate: null,
        status: 'SCHEDULED',
        rounds: null,
        releaseAt: new Date('2026-05-01T20:00:00.000Z'),
        fieldLocksAt: new Date('2026-05-02T19:00:00.000Z'),
        providerSlots: [],
      },
      linkedEvent: { id: 'sport-event-1', status: 'SCHEDULED', sportLeagueSeason: { sportLeague: { id: 'league-event', participantType: 'INDIVIDUAL', scoringFamily: 'STROKE_PLAY', sport: { sport: Sport.GOLF } } } },
      fieldRow: {
        id: 'sport-event-participant-1',
        status: 'ACTIVE',
        ranking: 12,
        oddsToWin: 11.25,
        seedNumber: 3,
      },
    });
    const persistence = calledVia(new IngestionPersistence(portsOver(prisma), testDomainEvents(), () => new Date(), fakeLogger()), viaJobUnitOfWork);

    const result = await persistence.persistEventDetailWithDiagnostics(detail, JOB_SCOPE);

    expect(result.writeDiagnostics.summary).toEqual({
      total: 1,
      unchanged: 0,
      created: 0,
      updated: 1,
      deleted: 0,
    });
    expect(result.writeDiagnostics.rows).toEqual([
      expect.objectContaining({
        entityType: 'SportEventParticipant',
        disposition: 'UPDATED',
        name: 'Scottie Scheffler',
        before: expect.objectContaining({
          ranking: 12,
          oddsToWin: 11.25,
          seedNumber: 3,
        }),
        after: expect.objectContaining({
          ranking: 7,
          oddsToWin: 8.5,
          seedNumber: 1,
        }),
      }),
    ]);
  });

  // #698 — a released bracket's seeds are fixed: the field sync keeps the stored seed, while a
  // draft still takes the provider's. The sync writes only the values it changes (#3286), so a kept
  // seed is left out of the write.
  it.each([
    ['keeps the stored seed 3 on a released basketball event, writing only the new ranking', 'SCHEDULED', { ranking: 5 }],
    ['takes the provider\'s seed 1 on a draft basketball event', 'DRAFT', { ranking: 5, seedNumber: 1 }],
  ])('%s', async (_label, status, written) => {
    const detail: SportEventDetail = {
      ...buildInProgressEvent(),
      sport: Sport.BASKETBALL,
      participants: [{
        externalId: 'team-01',
        providerCode: ProviderCode.BALLDONTLIE,
        sport: Sport.BASKETBALL,
        name: 'Duke',
        status: SportEventParticipantStatus.ACTIVE,
        // A new ranking makes the row change either way, so whether the seed is written shows.
        ranking: 5,
        seed: 1,
      }],
    };
    const prisma = fieldSyncPrisma({
      externalId: 'team-01',
      eventRow: linkedRow({ sport: Sport.BASKETBALL, status, rounds: 6 }),
      linkedEvent: {
        id: 'sport-event-1',
        status,
        // A HEAD_TO_HEAD slot, so the event plays matches and a release locks its seeds (#2008).
        slots: [{ seasonSlot: { definition: { matchFormat: 'HEAD_TO_HEAD', competition: { fieldSource: 'FEED' }, providerMappings: [] }, placedGames: [] } }],
        sportLeagueSeason: { sportLeague: { id: 'league-event', participantType: 'TEAM', scoringFamily: 'HEAD_TO_HEAD', sport: { sport: Sport.BASKETBALL } } },
      },
      fieldRow: {
        id: 'sport-event-participant-1',
        status: 'ACTIVE',
        ranking: null,
        oddsToWin: null,
        seedNumber: 3,
      },
    });
    const persistence = calledVia(new IngestionPersistence(portsOver(prisma), testDomainEvents(), () => new Date(), fakeLogger()), viaJobUnitOfWork);

    await persistence.persistEventDetailWithDiagnostics(detail, JOB_SCOPE);

    expect(prisma.sportEventParticipant.update).toHaveBeenCalledWith(expect.objectContaining({ data: written }));
  });

  // An unseated bracket's seed is still the field row's until #2350 seats the NCAA tournament: a
  // field sync whose feed sends no seed leaves it as it is, even on a draft.
  it('keeps a draft unseated bracket\'s stored seed 3 when the feed sends no seed, leaving it out of the write', async () => {
    const detail: SportEventDetail = {
      ...buildInProgressEvent(),
      sport: Sport.BASKETBALL,
      participants: [{
        externalId: 'team-01',
        providerCode: ProviderCode.BALLDONTLIE,
        sport: Sport.BASKETBALL,
        name: 'Duke',
        status: SportEventParticipantStatus.ACTIVE,
        // A new ranking makes the row change, so what the write leaves out shows.
        ranking: 5,
      }],
    };
    const prisma = fieldSyncPrisma({
      externalId: 'team-01',
      eventRow: linkedRow({ sport: Sport.BASKETBALL, status: 'DRAFT', rounds: 6 }),
      linkedEvent: {
        id: 'sport-event-1',
        status: 'DRAFT',
        slots: [{ seasonSlot: { definition: { matchFormat: 'HEAD_TO_HEAD', competition: { fieldSource: 'FEED' }, providerMappings: [] }, placedGames: [] } }],
        sportLeagueSeason: { sportLeague: { id: 'league-event', participantType: 'TEAM', scoringFamily: 'HEAD_TO_HEAD', sport: { sport: Sport.BASKETBALL } } },
      },
      fieldRow: {
        id: 'sport-event-participant-1',
        status: 'ACTIVE',
        ranking: null,
        oddsToWin: null,
        seedNumber: 3,
      },
    });
    const persistence = calledVia(new IngestionPersistence(portsOver(prisma), testDomainEvents(), () => new Date(), fakeLogger()), viaJobUnitOfWork);

    await persistence.persistEventDetailWithDiagnostics(detail, JOB_SCOPE);

    expect(prisma.sportEventParticipant.update).toHaveBeenCalledWith(expect.objectContaining({ data: { ranking: 5 } }));
  });

  // #1163 — a viewer's read of the event's field is shared for 30 seconds; once sync writes the
  // field, this container reads it afresh.
  describe('the event\'s field this container read lately', () => {
    const NOW = new Date('2026-10-28T20:00:00.000Z');
    const detail: SportEventDetail = {
      ...buildInProgressEvent(),
      participants: [{ externalId: 'golfer-01', providerCode: ProviderCode.BALLDONTLIE, sport: Sport.GOLF, name: 'Scottie Scheffler', status: SportEventParticipantStatus.ACTIVE, ranking: 1 }],
    };

    function syncedEvent(createField: jest.Mock) {
      return fieldSyncPrisma({
        externalId: 'golfer-01',
        eventRow: linkedRow(),
        linkedEvent: { id: 'sport-event-1', status: 'SCHEDULED', sportLeagueSeason: { sportLeague: { id: 'league-event', participantType: 'INDIVIDUAL', scoringFamily: 'STROKE_PLAY', sport: { sport: Sport.GOLF } } } },
        fieldRow: null,
        createField,
      });
    }

    async function cacheHoldingTheField() {
      const fieldCache = new ReadCache<SportEventParticipantView[]>();
      await fieldCache.get('sport-event-1', NOW, async () => []);
      return fieldCache;
    }

    async function readsAfresh(fieldCache: ReadCache<SportEventParticipantView[]>): Promise<boolean> {
      let read = false;
      await fieldCache.get('sport-event-1', NOW, async () => { read = true; return []; });
      return read;
    }

    it('forgets the event\'s field once sync writes it, so the next read of it is current', async () => {
      const fieldCache = await cacheHoldingTheField();
      const prisma = syncedEvent(jest.fn().mockResolvedValue([{ id: 'sport-event-participant-1', participantId: 'participant-1' }]));

      await calledVia(new IngestionPersistence(portsOver(prisma), testDomainEvents(), () => new Date(), fakeLogger(), fieldCache), viaJobUnitOfWork).persistEventDetailWithDiagnostics(detail, JOB_SCOPE);

      expect(await readsAfresh(fieldCache)).toBe(true);
    });

    it('clears the public event pages at the CDN once sync writes a field, since a loaded field can open an offer (#1181)', async () => {
      const cdn = new RecordingCdnInvalidator();
      const prisma = syncedEvent(jest.fn().mockResolvedValue([{ id: 'sport-event-participant-1', participantId: 'participant-1' }]));

      await calledVia(new IngestionPersistence(portsOver(prisma), testDomainEvents(), () => new Date(), fakeLogger(), undefined, cdn), viaJobUnitOfWork).persistEventDetailWithDiagnostics(detail, JOB_SCOPE);

      expect(cdn.calls).toEqual([[PublicReadPath.EVENT_PAGES]]);
    });

    it('writes the whole feed\'s field and hands its games sync every feed game for an event of a feed-fielded competition, though its matchday slots are placed by date window (#2241)', async () => {
      const createField = jest.fn().mockResolvedValue([{ id: 'sport-event-participant-1', participantId: 'participant-1' }]);
      const domainEvents = new RecordingDomainEvents();
      const games: SportEventDetail['games'] = [{ games: [{ providerGameId: 'match-1', gameNumber: 1 }], teams: { homeExternalId: 'team-a', awayExternalId: 'team-b' }, scheduledAt: timed(new Date('2026-06-12T19:00:00.000Z')) }];
      const prisma = fieldSyncPrisma({
        externalId: 'golfer-01',
        eventRow: linkedRow(),
        linkedEvent: { id: 'sport-event-1', status: 'DRAFT', slots: [
          { seasonSlot: { definition: { matchFormat: 'HEAD_TO_HEAD', competition: { fieldSource: 'FEED' }, providerMappings: [{ matchType: 'DATE_WINDOW' }] }, placedGames: [] } },
          { seasonSlot: { definition: { matchFormat: 'HEAD_TO_HEAD', competition: { fieldSource: 'FEED' }, providerMappings: [] }, placedGames: [] } },
        ], sportLeagueSeason: { sportLeague: { id: 'league-event', participantType: 'INDIVIDUAL', scoringFamily: 'STROKE_PLAY', sport: { sport: Sport.GOLF } } } },
        fieldRow: null,
        createField,
      });

      const written = await calledVia(new IngestionPersistence(portsOver(prisma), domainEvents, () => new Date(), fakeLogger()), viaJobUnitOfWork).persistEventDetailWithDiagnostics({ ...detail, games }, JOB_SCOPE);

      expect(createField).toHaveBeenCalled();
      expect(written.games).toEqual(games);
      expect(domainEvents.collected).toContainEqual({ type: DomainEventType.SPORT_EVENT_FIELD_SYNCED, sportEvent: { id: 'sport-event-1', status: 'DRAFT' }, provider: { id: PROVIDER_ROW_ID, code: ProviderCode.BALLDONTLIE } });
    });

    it('adds no feed team to the field of an event whose competition takes its field from its seats, and hands its games sync the feed\'s games, which date the matches its seated teams play', async () => {
      const createField = jest.fn().mockResolvedValue([]);
      const domainEvents = new RecordingDomainEvents();
      const games: SportEventDetail['games'] = [{ games: [{ providerGameId: 'semifinal-1', gameNumber: 1 }], teams: { homeExternalId: 'team-a', awayExternalId: 'team-b' }, scheduledAt: timed(new Date('2026-12-31T19:00:00.000Z')) }];
      const prisma = fieldSyncPrisma({
        externalId: 'golfer-01',
        eventRow: linkedRow(),
        linkedEvent: { id: 'sport-event-1', status: 'DRAFT', slots: [{ seasonSlot: { definition: { matchFormat: 'HEAD_TO_HEAD', competition: { fieldSource: 'SEATS' }, providerMappings: [{ matchType: 'DATE_WINDOW' }] }, placedGames: [] } }], sportLeagueSeason: { sportLeague: { id: 'league-event', participantType: 'TEAM', scoringFamily: 'HEAD_TO_HEAD', sport: { sport: Sport.FOOTBALL } } } },
        fieldRow: null,
        createField,
      });

      const written = await calledVia(new IngestionPersistence(portsOver(prisma), domainEvents, () => new Date(), fakeLogger()), viaJobUnitOfWork).persistEventDetailWithDiagnostics({ ...detail, games }, JOB_SCOPE);

      expect(createField).not.toHaveBeenCalled();
      expect(written.games).toEqual(games);
    });

    it('forgets it too when writing the field fails partway, since some rows may have been written', async () => {
      const fieldCache = await cacheHoldingTheField();
      const prisma = syncedEvent(jest.fn().mockRejectedValue(new Error('connection reset')));

      await expect(calledVia(new IngestionPersistence(portsOver(prisma), testDomainEvents(), () => new Date(), fakeLogger(), fieldCache), viaJobUnitOfWork).persistEventDetailWithDiagnostics(detail, JOB_SCOPE))
        .rejects.toThrow('connection reset');

      expect(await readsAfresh(fieldCache)).toBe(true);
    });
  });

  it('writes the sync\'s follow-up job with a field sync that changes a row, then the event\'s new results version with its leaderboard rebuild, in the sync\'s unit of work, and wakes the runner after it (#1435, #1466, #1952, #3113)', async () => {
    const detail: SportEventDetail = {
      ...buildInProgressEvent(),
      externalId: 'golf-open-2026',
      participants: [
        {
          externalId: 'golfer-01',
          providerCode: ProviderCode.BALLDONTLIE,
          sport: Sport.GOLF,
          name: 'Scottie Scheffler',
          status: SportEventParticipantStatus.ACTIVE,
          ranking: 7,
          seed: 1,
          odds: { toWin: 8.5, eventExternalId: 'golf-open-2026' },
        },
      ],
    };
    const prisma = fieldSyncPrisma({
      externalId: 'golfer-01',
      eventRow: {
        id: 'sport-event-1',
        externalId: 'golf-open-2026',
        idKind: ProviderEventIdKind.EVENT,
        providerCode: ProviderCode.BALLDONTLIE,
        sport: Sport.GOLF,
        name: 'Manual Test Golf Tournament',
        venue: null,
        location: null,
        startDate: detail.startDate,
        endDate: null,
        status: 'SCHEDULED',
        rounds: null,
        releaseAt: new Date('2026-05-01T20:00:00.000Z'),
        fieldLocksAt: new Date('2026-05-02T19:00:00.000Z'),
        providerSlots: [],
      },
      linkedEvent: { id: 'sport-event-1', status: 'SCHEDULED', sportLeagueSeason: { sportLeague: { id: 'league-event', participantType: 'INDIVIDUAL', scoringFamily: 'STROKE_PLAY', sport: { sport: Sport.GOLF } } } },
      fieldRow: {
        id: 'sport-event-participant-1',
        status: 'ACTIVE',
        ranking: 12,
        oddsToWin: 11.25,
        seedNumber: 3,
      },
    });
    const domainEvents = new RecordingDomainEvents();
    const persistence = calledVia(new IngestionPersistence(portsOver(prisma), domainEvents, () => new Date(), fakeLogger()), viaJobUnitOfWork);

    await persistence.persistEventDetailWithDiagnostics(detail, JOB_SCOPE);

    expect(prisma.backgroundJob.createMany.mock.calls.map(([{ data }]) => data.map((job) => job.type))).toEqual([
      [BackgroundJobType.VALUE_SYNCED_FIELD],
      [eventRebuildJob('sport-event-1', SYSTEM_START).type, BackgroundJobType.SPORT_EVENT_LIVE_STANDINGS],
    ]);
    expect(prisma.sportEvent.updateMany).toHaveBeenCalledWith({ where: { id: { in: ['sport-event-1'] } }, data: { resultsVersion: { increment: 1 } } });
    expect(domainEvents.changedSportEventIds).toEqual(['sport-event-1']);
  });

  it('writes no rebuild job for a field sync that changes no row, since no board can have moved, but still writes the sync\'s follow-up job (#1466, #1952)', async () => {
    const detail: SportEventDetail = {
      ...buildInProgressEvent(),
      externalId: 'golf-open-2026',
      participants: [{
        externalId: 'golfer-01', providerCode: ProviderCode.BALLDONTLIE, sport: Sport.GOLF, name: 'Scottie Scheffler', status: SportEventParticipantStatus.ACTIVE, ranking: 7,
        seed: 1, odds: { toWin: 8.5, eventExternalId: 'golf-open-2026' },
      }],
    };
    const prisma = fieldSyncPrisma({
      externalId: 'golfer-01',
      eventRow: { id: 'sport-event-1', externalId: 'golf-open-2026', sport: Sport.GOLF, name: 'Manual Test Golf Tournament', venue: null, location: null, startDate: detail.startDate, endDate: null, status: 'SCHEDULED', rounds: null },
      linkedEvent: { id: 'sport-event-1', status: 'SCHEDULED', sportLeagueSeason: { sportLeague: { id: 'league-event', participantType: 'INDIVIDUAL', scoringFamily: 'STROKE_PLAY', sport: { sport: Sport.GOLF } } } },
      fieldRow: {
        id: 'sport-event-participant-1', status: 'ACTIVE', ranking: 7, oddsToWin: 8.5, seedNumber: 1,
      },
    });
    const domainEvents = new RecordingDomainEvents();
    const persistence = calledVia(new IngestionPersistence(portsOver(prisma), domainEvents, () => new Date(), fakeLogger()), viaJobUnitOfWork);

    const result = await persistence.persistEventDetailWithDiagnostics(detail, JOB_SCOPE);

    expect(result.writeDiagnostics.rows.filter((row) => row.entityType === 'SportEventParticipant').map((row) => row.disposition)).toEqual(['UNCHANGED']);
    expect(prisma.backgroundJob.createMany).toHaveBeenCalledTimes(1);
    expect(prisma.backgroundJob.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: [expect.objectContaining({ type: BackgroundJobType.VALUE_SYNCED_FIELD })],
    }));
    expect(domainEvents.handedOutSportEventIds).toEqual([]);
  });

  it('keeps the stored odds to win, a root admin\'s included, when the feed states none, so the row is unchanged and no rebuild is written (#2619)', async () => {
    const detail: SportEventDetail = {
      ...buildInProgressEvent(),
      externalId: 'golf-open-2026',
      participants: [{
        externalId: 'golfer-01', providerCode: ProviderCode.BALLDONTLIE, sport: Sport.GOLF, name: 'Scottie Scheffler', status: SportEventParticipantStatus.ACTIVE, ranking: 7,
        seed: 1,
      }],
    };
    const prisma = fieldSyncPrisma({
      externalId: 'golfer-01',
      eventRow: { id: 'sport-event-1', externalId: 'golf-open-2026', sport: Sport.GOLF, name: 'Manual Test Golf Tournament', venue: null, location: null, startDate: detail.startDate, endDate: null, status: 'SCHEDULED', rounds: null },
      linkedEvent: { id: 'sport-event-1', status: 'SCHEDULED', sportLeagueSeason: { sportLeague: { id: 'league-event', participantType: 'INDIVIDUAL', scoringFamily: 'STROKE_PLAY', sport: { sport: Sport.GOLF } } } },
      fieldRow: {
        id: 'sport-event-participant-1', status: 'ACTIVE', ranking: 7, oddsToWin: 8.5, seedNumber: 1,
      },
    });
    const domainEvents = new RecordingDomainEvents();
    const persistence = calledVia(new IngestionPersistence(portsOver(prisma), domainEvents, () => new Date(), fakeLogger()), viaJobUnitOfWork);

    const result = await persistence.persistEventDetailWithDiagnostics(detail, JOB_SCOPE);

    expect(result.writeDiagnostics.rows.filter((row) => row.entityType === 'SportEventParticipant').map((row) => row.disposition)).toEqual(['UNCHANGED']);
    expect(domainEvents.handedOutSportEventIds).toEqual([]);
  });

});

/**
 * A provider participant with no mapping yet (#1496): created in the sport league of the event the
 * sync fields them in (#1853), and never linked to a participant by its name (#1850). The double
 * serves an event linked to the feed's, on that league; the field it writes is tested elsewhere.
 */
describe('IngestionPersistence: provider participants with no mapping yet', () => {
  /** The site's participant of a name, which no feed id maps: a sync never links it by its name (#1850). */
  type SiteParticipant = { id: string; sportLeagueId: string; name: string };

  const EVENT_LEAGUE = { id: 'league-event', participantType: 'INDIVIDUAL', scoringFamily: 'STROKE_PLAY', sport: { sport: Sport.GOLF } };

  function golfer(externalId: string, name: string, providerCode: ProviderCode = ProviderCode.BALLDONTLIE): ProviderParticipant {
    return { externalId, providerCode, sport: Sport.GOLF, name, status: SportEventParticipantStatus.ACTIVE };
  }

  /** A college basketball team as a provider sends it. */
  function collegeTeam(externalId: string, name: string): ProviderParticipant {
    return { externalId, providerCode: ProviderCode.BALLDONTLIE, sport: Sport.BASKETBALL, name, status: SportEventParticipantStatus.ACTIVE };
  }

  function unmappedPrisma(siteParticipants: SiteParticipant[] = [], linked = true) {
    const double = {
      sportLeague: { findMany: jest.fn().mockResolvedValue([]) },
      // The field write gives the event a new results version (#3113).
      sportEvent: { findUnique: jobEventRead([], linked ? linkedRow() : null), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      sportEventProviderMapping: eventReads([]),
      sportEventParticipant: {
        findMany: jest.fn().mockResolvedValue([]),
        createManyAndReturn: jest.fn(({ data }: { data: Array<{ participantId: string }> }) => Promise.resolve(
          data.map((row) => ({ id: `entry-${row.participantId}`, participantId: row.participantId })),
        )),
      },
      participant: {
        // What the site holds; a sync that matched by name would read it.
        findMany: jest.fn().mockResolvedValue(siteParticipants),
        // The sync chooses each new participant's id itself (#2040), so nothing is read back.
        createMany: jest.fn(({ data }: { data: Prisma.ParticipantCreateManyInput[] }) => Promise.resolve({ count: data.length })),
      },
      provider: { findMany: jest.fn().mockResolvedValue([{ id: BALLDONTLIE_TEST_PROVIDER_ID, code: ProviderCode.BALLDONTLIE }]) },
      // The league reads no provider naming our keys, so a new participant gains no row there (#3288).
      sportLeagueSyncProvider: { findMany: jest.fn().mockResolvedValue([]) },
      participantProviderMapping: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn((_args: { data: Prisma.ParticipantProviderMappingCreateManyInput[] }) => Promise.resolve({ count: 0 })), updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      // The field write carries the event's leaderboard rebuild (#1466).
      backgroundJob: { createMany: jest.fn((_args: { data: Array<{ type: string; payload: unknown }> }) => Promise.resolve({ count: 1 })) },
      // No root admin's override stands on the field; the write reads them first, under the event's lock (#3501).
      adminOverride: { findMany: jest.fn().mockResolvedValue([]) },
    };
    // A callback transaction runs on the double itself; a batch runs all, in order.
    const $transaction = jest.fn((work: ((tx: typeof double) => Promise<unknown>) | ReadonlyArray<Promise<unknown>>): Promise<unknown> => (typeof work === 'function'
      ? work(double)
      : Promise.all(work)));
    return { ...double, $transaction };
  }

  async function sync(prisma: ReturnType<typeof unmappedPrisma>, participants: ProviderParticipant[]) {
    const logger = fakeLogger();
    await calledVia(new IngestionPersistence(portsOver(prisma), testDomainEvents(), () => new Date(), logger), viaJobUnitOfWork).persistEventDetailWithDiagnostics({ ...buildInProgressEvent(), participants }, JOB_SCOPE);
    const [{ data: mappings }] = expectDefined(prisma.participantProviderMapping.createMany.mock.calls[0]);
    return { mappings, logger };
  }

  const createdRows = (prisma: ReturnType<typeof unmappedPrisma>) =>
    prisma.participant.createMany.mock.calls.flatMap(([{ data }]) => data);
  const createdIds = (prisma: ReturnType<typeof unmappedPrisma>) => createdRows(prisma).map((row) => row.id);
  const createdNames = (prisma: ReturnType<typeof unmappedPrisma>) => createdRows(prisma).map((row) => row.name);

  it('creates a golfer whose feed id no participant of the league is mapped to, mapped in the league to the BALLDONTLIE Provider row, though the league has an unmapped golfer of the same name', async () => {
    const prisma = unmappedPrisma([{ id: 'site-scheffler', sportLeagueId: EVENT_LEAGUE.id, name: 'Scottie Scheffler' }]);

    const { mappings, logger } = await sync(prisma, [golfer('bdl-1', 'Scottie Scheffler')]);

    expect(createdNames(prisma)).toEqual(['Scottie Scheffler']);
    expect(mappings).toEqual([{ participantId: createdIds(prisma)[0], sportLeagueId: EVENT_LEAGUE.id, participantType: 'INDIVIDUAL', providerId: BALLDONTLIE_TEST_PROVIDER_ID, externalId: 'bdl-1', lastSeenAt: expect.any(Date) }]);
    expect(prisma.provider.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { code: { in: [ProviderCode.BALLDONTLIE] } } }));
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ created: 1 }), 'Persisted participants from ingestion');
  });

  it('writes the job that resolves the new feed ids\' unmapped participant findings with the new participants\' mappings', async () => {
    const prisma = unmappedPrisma();

    await sync(prisma, [golfer('bdl-1', 'Scottie Scheffler'), golfer('bdl-2', 'Rory McIlroy')]);

    const jobs = prisma.backgroundJob.createMany.mock.calls.flatMap(([{ data }]) => data);
    expect(jobs.filter((job) => job.type === 'RESOLVE_MAPPED_PARTICIPANT_FINDINGS')).toEqual([expect.objectContaining({
      payload: { sportLeagueId: EVENT_LEAGUE.id, provider: { id: BALLDONTLIE_TEST_PROVIDER_ID, code: ProviderCode.BALLDONTLIE }, externalIds: ['bdl-1', 'bdl-2'] },
    })]);
  });

  it('reads the feed ids\' mappings within the synced event\'s sport league only, and no participant by name', async () => {
    const prisma = unmappedPrisma([{ id: 'site-scheffler', sportLeagueId: EVENT_LEAGUE.id, name: 'Scottie Scheffler' }]);

    await sync(prisma, [golfer('bdl-1', 'Scottie Scheffler'), collegeTeam('ncaab-team-150', 'Duke Blue Devils')]);

    expect(prisma.participant.findMany).not.toHaveBeenCalled();
    expect(prisma.participantProviderMapping.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.participantProviderMapping.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ sportLeagueId: EVENT_LEAGUE.id }) }));
  });

  it('creates every participant in the synced event\'s sport league, of its sport\'s kind, reading no league by keyword', async () => {
    const prisma = unmappedPrisma();

    await sync(prisma, [collegeTeam('ncaab-team-150', 'Duke Blue Devils'), collegeTeam('ncaaw-team-150', 'Duke Blue Devils')]);

    expect(createdRows(prisma).map((row) => [row.sportLeagueId, row.participantType])).toEqual([[EVENT_LEAGUE.id, 'INDIVIDUAL'], [EVENT_LEAGUE.id, 'INDIVIDUAL']]);
    expect(prisma.sportLeague.findMany).not.toHaveBeenCalled();
  });

  it('creates each of two teams the feed sends under one name, one per feed id, and holds neither aside', async () => {
    const prisma = unmappedPrisma([{ id: 'site-duke', sportLeagueId: EVENT_LEAGUE.id, name: 'Duke Blue Devils' }]);

    const { mappings } = await sync(prisma, [collegeTeam('ncaab-team-150', 'Duke Blue Devils'), collegeTeam('ncaab-team-999', 'Duke Blue Devils')]);

    expect(createdNames(prisma)).toEqual(['Duke Blue Devils', 'Duke Blue Devils']);
    const [first, second] = createdIds(prisma);
    expect(new Set([first, second]).size).toBe(2);
    expect(mappings.map((mapping) => [mapping.participantId, mapping.externalId])).toEqual([[first, 'ncaab-team-150'], [second, 'ncaab-team-999']]);
  });

  it('creates no participant for a feed event no event is linked to, there being no sport league for them to belong to', async () => {
    const prisma = unmappedPrisma([], false);

    const result = await calledVia(new IngestionPersistence(portsOver(prisma), testDomainEvents(), () => new Date(), fakeLogger()), viaJobUnitOfWork)
      .persistEventDetailWithDiagnostics({ ...buildInProgressEvent(), participants: [golfer('bdl-1', 'Scottie Scheffler')] }, JOB_SCOPE);

    expect(result.value.participantsPersisted).toBe(0);
    expect(prisma.participant.createMany).not.toHaveBeenCalled();
    expect(prisma.participantProviderMapping.findMany).not.toHaveBeenCalled();
  });

  it('creates every golfer of a feed whose ids no participant is mapped to, one per feed id, though two share a name', async () => {
    const prisma = unmappedPrisma();
    const participants = [golfer('bdl-1', 'Tom Kim'), golfer('bdl-2', 'Tom Kim')];

    const { mappings } = await sync(prisma, participants);

    expect(createdNames(prisma)).toEqual(['Tom Kim', 'Tom Kim']);
    expect(mappings).toEqual(participants.map((participant, index) => ({
      participantId: createdIds(prisma)[index],
      sportLeagueId: EVENT_LEAGUE.id,
      participantType: 'INDIVIDUAL',
      providerId: BALLDONTLIE_TEST_PROVIDER_ID,
      externalId: participant.externalId,
      lastSeenAt: expect.any(Date),
    })));
  });

  it('creates no participant for a feed whose provider has no Provider row, since its mappings could be keyed to none', async () => {
    const prisma = unmappedPrisma();

    await expect(calledVia(new IngestionPersistence(portsOver(prisma), testDomainEvents(), () => new Date(), fakeLogger()), viaJobUnitOfWork)
      .persistEventDetailWithDiagnostics({ ...buildInProgressEvent(), participants: [golfer('mock-1', 'Rory McIlroy', ProviderCode.TEST_DATA)] }, JOB_SCOPE))
      .rejects.toThrow('TEST_DATA has no Provider row');
    expect(prisma.participant.createMany).not.toHaveBeenCalled();
  });
});

describe('IngestionPersistence: a Season\'s team list from the league\'s teams', () => {
  function team(externalId: string, conference?: string): ProviderParticipant {
    return {
      externalId,
      providerCode: ProviderCode.BALLDONTLIE,
      sport: Sport.FOOTBALL,
      name: `Team ${externalId}`,
      status: SportEventParticipantStatus.ACTIVE,
      ...(conference === undefined ? {} : { conference: { providerCode: conference } }),
    };
  }

  function seasonPrisma(participantType: 'TEAM' | 'INDIVIDUAL' | null) {
    const double = {
      sportLeagueSeason: { findUnique: jest.fn().mockResolvedValue(participantType === null ? null : { sportLeague: { id: 'league-1', participantType } }) },
      participant: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn(({ data }: { data: unknown[] }) => Promise.resolve({ count: data.length })) },
      provider: { findMany: jest.fn().mockResolvedValue([{ id: BALLDONTLIE_TEST_PROVIDER_ID, code: ProviderCode.BALLDONTLIE }]) },
      sportLeagueSyncProvider: { findMany: jest.fn().mockResolvedValue([]) },
      participantProviderMapping: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn().mockResolvedValue({ count: 0 }), updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      backgroundJob: { createMany: jest.fn((_args: { data: Array<{ type: string; payload: unknown }> }) => Promise.resolve({ count: 1 })) },
      sportLeagueConference: { findMany: jest.fn().mockResolvedValue([
        { id: 'conf-afc', name: 'AFC', providerCodes: [{ providerCode: 'AFC', sportLeagueProviderMappingId: 'mapping-1' }], divisions: [] },
      ]) },
      sportLeagueSeasonTeam: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn(({ data }: { data: unknown[] }) => Promise.resolve({ count: data.length })) },
    };
    const $transaction = jest.fn((work: ((tx: typeof double) => Promise<unknown>) | ReadonlyArray<Promise<unknown>>): Promise<unknown> => (typeof work === 'function'
      ? work(double)
      : Promise.all(work)));
    return { ...double, $transaction };
  }

  const persistence = (prisma: ReturnType<typeof seasonPrisma>, findings = { checkEventParticipantsOfProvider: jest.fn(), raiseOfProvider: jest.fn(async (_provider: ProviderRowRef, _rows: readonly unknown[]) => undefined), resolveValuesWithoutEventOfProvider: jest.fn(async (_provider: ProviderRowRef, _input: unknown) => 0), raiseOverrideFlags: jest.fn(async (..._input: unknown[]) => undefined), resolveOfClosedOverrides: jest.fn(async (..._input: unknown[]) => 0) }) =>
    calledVia(new IngestionPersistence(portsOver(prisma), testDomainEvents(), () => new Date(), undefined, undefined, undefined, findings), viaJobUnitOfWork);

  it('writes each team as the league\'s participant and gives it its Season row in its conference, with a CREATED change row for that row, raises a code the league has no row for, and settles the unmapped finding of a code it placed', async () => {
    const prisma = seasonPrisma('TEAM');
    const findings = { checkEventParticipantsOfProvider: jest.fn(), raiseOfProvider: jest.fn(async (_provider: ProviderRowRef, _rows: readonly unknown[]) => undefined), resolveValuesWithoutEventOfProvider: jest.fn(async (_provider: ProviderRowRef, _input: unknown) => 0), raiseOverrideFlags: jest.fn(async (..._input: unknown[]) => undefined), resolveOfClosedOverrides: jest.fn(async (..._input: unknown[]) => 0) };

    await expect(persistence(prisma, findings).persistSeasonTeams([team('1', 'AFC'), team('2', 'UFL')], { sportLeagueSeasonId: 'season-1', providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, playing: new Set(['1', '2']) }))
      .resolves.toMatchObject({
        summary: { total: 1, unchanged: 0, created: 1, updated: 0, deleted: 0 },
        rows: [{ entityType: SyncWriteSubject.SPORT_LEAGUE_SEASON_TEAM, disposition: SyncWriteDisposition.CREATED, participantExternalId: '1', name: 'Team 1', after: { conferenceId: 'conf-afc', divisionId: null } }],
      });

    const created = prisma.participant.createMany.mock.calls.flatMap(([{ data }]) => z.array(z.object({ name: z.string(), sportLeagueId: z.string(), participantType: z.string() })).parse(data));
    expect(created.map((row) => [row.name, row.sportLeagueId, row.participantType])).toEqual([['Team 1', 'league-1', 'TEAM'], ['Team 2', 'league-1', 'TEAM']]);
    const rows = prisma.sportLeagueSeasonTeam.createMany.mock.calls.flatMap(([{ data }]) => z.array(z.object({ sportLeagueSeasonId: z.string(), conferenceId: z.string() })).parse(data));
    expect(rows.map((row) => [row.sportLeagueSeasonId, row.conferenceId])).toEqual([['season-1', 'conf-afc']]);
    expect(findings.raiseOfProvider).toHaveBeenCalledWith({ id: PROVIDER_ROW_ID, code: ProviderCode.BALLDONTLIE }, [expect.objectContaining({ providerValue: 'UFL' })]);
    expect(findings.resolveValuesWithoutEventOfProvider).toHaveBeenCalledWith({ id: PROVIDER_ROW_ID, code: ProviderCode.BALLDONTLIE }, { kind: 'CONFERENCE_UNMAPPED', sportLeagueId: 'league-1', providerValues: ['AFC'] });
    expect(findings.resolveValuesWithoutEventOfProvider).toHaveBeenCalledTimes(1);
  });

  it('reads and writes nothing for no teams, and writes nothing for a league whose participants are not teams or a Season that is gone', async () => {
    const none = seasonPrisma('TEAM');
    await expect(persistence(none).persistSeasonTeams([], { sportLeagueSeasonId: 'season-1', providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, playing: new Set(['1', '2']) })).resolves.toEqual(emptySyncWriteDiagnostics());
    expect(none.sportLeagueSeason.findUnique).not.toHaveBeenCalled();

    for (const prisma of [seasonPrisma('INDIVIDUAL'), seasonPrisma(null)]) {
      await expect(persistence(prisma).persistSeasonTeams([team('1', 'AFC')], { sportLeagueSeasonId: 'season-1', providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, playing: new Set(['1', '2']) })).resolves.toEqual(emptySyncWriteDiagnostics());
      expect(prisma.participant.createMany).not.toHaveBeenCalled();
      expect(prisma.sportLeagueSeasonTeam.createMany).not.toHaveBeenCalled();
    }
  });
});
