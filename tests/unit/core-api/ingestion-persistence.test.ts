import { testDomainEvents } from '../../support/domain-events';
import { eventRebuildJob } from '../../support/recording-leaderboard-rebuilds';
import { RecordingDomainEvents } from '../../support/recording-domain-events';
import { expect } from '@jest/globals';
import { BackgroundJobType, ProviderCode, Sport, SportEventParticipantStatus } from '@poolmaster/shared/domain';
import { IngestionPersistence } from '../../../packages/core-api/src/modules/ingestion/persistence/ingestion-persistence';
import type {
  ProviderParticipant,
  SportEvent,
  SportEventDetail,
} from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { fakeLogger } from '../../support/fake-logger';
import { asPrismaClient } from '../../support/prisma-double';
import { ReadCache } from '../../../packages/core-api/src/core/read-cache';
import type { SportEventParticipantView } from '@poolmaster/shared/db';
import { PublicReadPath } from '../../../packages/core-api/src/core/public-cache';
import { RecordingCdnInvalidator } from '../../support/recording-cdn-invalidator';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';

function buildInProgressEvent(): SportEvent {
  return {
    externalId: 'provider-event-1',
    providerId: 'balldontlie',
    sport: Sport.GOLF,
    name: 'Manual Test Golf Tournament',
    startDate: new Date('2026-05-02T20:00:00.000Z'),
    status: 'IN_PROGRESS',
    fieldLocked: true,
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
    fieldLocked: false,
    providerSlots: [],
    metadata: {},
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
const JOB_SCOPE = { sportEventId: 'sport-event-1' };

/**
 * A Prisma double for one event's field sync: the event's two reads, one provider participant
 * already mapped to `participant-1`, and that participant's stored field row, or none. Batched
 * writes run as Prisma runs a `$transaction` of them: all, in order.
 */
function fieldSyncPrisma(options: {
  externalId: string;
  eventRow: Record<string, unknown>;
  linkedEvent: Record<string, unknown> | null;
  fieldRow: Record<string, unknown> | null;
  createField?: jest.Mock;
}) {
  return {
    sportEvent: { update: jest.fn().mockResolvedValue({ id: 'sport-event-1' }), findUnique: jobEventRead([options.eventRow], options.linkedEvent) },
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
    participant: { update: jest.fn().mockResolvedValue({ id: 'participant-1' }) },
    sportEventParticipant: {
      // The field's rows by participant.
      findMany: jest.fn(() => Promise.resolve(options.fieldRow ? [{ participantId: 'participant-1', ...options.fieldRow }] : [])),
      update: jest.fn().mockResolvedValue({ id: 'sport-event-participant-1' }),
      createManyAndReturn: options.createField ?? jest.fn().mockResolvedValue([{ id: 'sport-event-participant-1', participantId: 'participant-1' }]),
    },
    // The league offers no Clutch Card, so a draft event's field gets no player rows (#2025).
    contestConfigTemplate: { findFirst: jest.fn().mockResolvedValue(null) },
    backgroundJob: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
    $transaction: jest.fn(async (operations: Array<Promise<unknown>>) => Promise.all(operations)),
  };
}

describe('IngestionPersistence', () => {
  // plans/147 — sync never creates a SportEvent: a provider event names no series or sport
  // league, so a created row would have to guess its tour. A linked event is reported unchanged,
  // since its field size is counted over its field rows (#2047); an unlinked one is skipped and
  // logged, and no row is written for either.
  it('reports a linked event unchanged, writing no event row, and skips a provider event no event is linked to', async () => {
    const existingStartDate = new Date('2026-06-04T12:00:00.000Z');
    const existingReleaseAt = new Date('2026-05-21T12:00:00.000Z');
    const existingFieldLocksAt = new Date('2026-06-03T16:00:00.000Z');
    const prisma = {
      sportEventProviderMapping: eventReads([{
            id: 'sport-event-1',
            externalId: 'golf-weekend-1',
            sport: Sport.GOLF,
            name: 'Old Weekend 1 Name',
            venue: 'Old Links',
            location: null,
            startDate: existingStartDate,
            endDate: new Date('2026-06-07T22:00:00.000Z'),
            status: 'SCHEDULED',
            rounds: 4,
            releaseAt: existingReleaseAt,
            fieldLocksAt: existingFieldLocksAt,
            fieldLocked: false,
            providerSlots: [],
          }]),
      sportEvent: { update: jest.fn() },
      $transaction: jest.fn(),
    };
    const logger = fakeLogger();
    const persistence = new IngestionPersistence(asPrismaClient(prisma), testDomainEvents(), logger);
    const events: SportEvent[] = [
      {
        externalId: 'golf-weekend-1',
        providerId: 'balldontlie',
        sport: Sport.GOLF,
        name: 'Weekend 1 Championship',
        venue: 'PoolMaster QA Links',
        startDate: existingStartDate,
        endDate: new Date('2026-06-07T22:00:00.000Z'),
        status: 'SCHEDULED',
        rounds: 4,
        fieldLocked: false,
        providerSlots: [],
      },
      {
        externalId: 'golf-weekend-2',
        providerId: 'balldontlie',
        sport: Sport.GOLF,
        name: 'Weekend 2 Championship',
        venue: 'PoolMaster QA Links',
        startDate: new Date('2026-06-11T12:00:00.000Z'),
        endDate: new Date('2026-06-14T22:00:00.000Z'),
        status: 'SCHEDULED',
        rounds: 4,
        fieldLocked: false,
        providerSlots: [],
      },
    ];

    const result = await persistence.persistEventsWithDiagnostics(events);

    expect(result).toMatchObject({
      count: 1,
      value: 1,
      writeDiagnostics: {
        summary: {
          total: 1,
          unchanged: 1,
          created: 0,
          updated: 0,
          deleted: 0,
        },
        rows: [
          expect.objectContaining({
            entityType: 'SportEvent',
            disposition: 'UNCHANGED',
            internalId: 'sport-event-1',
            before: expect.objectContaining({ name: 'Old Weekend 1 Name' }),
            after: expect.objectContaining({ name: 'Old Weekend 1 Name' }),
          }),
        ],
      },
    });
    expect(result.writeDiagnostics.rows).toHaveLength(1);
    expect(prisma.sportEvent.update).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ externalId: 'golf-weekend-2' }),
      'Skipped provider event with no linked sport event',
    );
  });

  it('pool-master-rop.68.1.4 reports before and after JSON for updated event participants', async () => {
    const detail: SportEventDetail = {
      ...buildInProgressEvent(),
      externalId: 'golf-open-2026',
      status: 'SCHEDULED',
      participants: [
        {
          externalId: 'golfer-01',
          providerId: 'balldontlie',
          sport: Sport.GOLF,
          name: 'Scottie Scheffler',
          status: SportEventParticipantStatus.ACTIVE,
          ranking: 7,
          seed: 1,
          odds: { toWin: 8.5, eventExternalId: 'golf-open-2026' },
          metadata: {},
        },
      ],
    };
    const prisma = fieldSyncPrisma({
      externalId: 'golfer-01',
      eventRow: {
        id: 'sport-event-1',
        externalId: 'golf-open-2026',
        providerId: 'balldontlie',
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
        fieldLocked: true,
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
    const persistence = new IngestionPersistence(asPrismaClient(prisma), testDomainEvents(), fakeLogger());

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
  // draft still takes the provider's.
  it.each([
    ['keeps the stored seed 3 on a released basketball event', 'SCHEDULED', 3],
    ['takes the provider\'s seed 1 on a draft basketball event', 'DRAFT', 1],
  ])('%s', async (_label, status, expectedSeed) => {
    const detail: SportEventDetail = {
      ...buildInProgressEvent(),
      sport: Sport.BASKETBALL,
      status: 'SCHEDULED',
      participants: [{
        externalId: 'team-01',
        providerId: 'balldontlie',
        sport: Sport.BASKETBALL,
        name: 'Duke',
        status: SportEventParticipantStatus.ACTIVE,
        // A new ranking makes the row change either way, so the seed it is written with shows.
        ranking: 5,
        seed: 1,
        metadata: {},
      }],
    };
    const prisma = fieldSyncPrisma({
      externalId: 'team-01',
      eventRow: linkedRow({ sport: Sport.BASKETBALL, status, rounds: 6 }),
      linkedEvent: {
        id: 'sport-event-1',
        status,
        // A HEAD_TO_HEAD slot, so the event plays matches and a release locks its seeds (#2008).
        slots: [{ seasonSlot: { definition: { matchFormat: 'HEAD_TO_HEAD', providerMappings: [] } } }],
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
    const persistence = new IngestionPersistence(asPrismaClient(prisma), testDomainEvents(), fakeLogger());

    await persistence.persistEventDetailWithDiagnostics(detail, JOB_SCOPE);

    expect(prisma.sportEventParticipant.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ seedNumber: expectedSeed }),
    }));
  });

  // #1163 — a viewer's read of the event's field is shared for 30 seconds; once sync writes the
  // field, this container reads it afresh.
  describe('the event\'s field this container read lately', () => {
    const NOW = new Date('2026-10-28T20:00:00.000Z');
    const detail: SportEventDetail = {
      ...buildInProgressEvent(),
      participants: [{ externalId: 'golfer-01', providerId: 'balldontlie', sport: Sport.GOLF, name: 'Scottie Scheffler', status: SportEventParticipantStatus.ACTIVE, ranking: 1, metadata: {} }],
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

      await new IngestionPersistence(asPrismaClient(prisma), testDomainEvents(), fakeLogger(), fieldCache).persistEventDetailWithDiagnostics(detail, JOB_SCOPE);

      expect(await readsAfresh(fieldCache)).toBe(true);
    });

    it('clears the public event pages at the CDN once sync writes a field, since a loaded field can open an offer (#1181)', async () => {
      const cdn = new RecordingCdnInvalidator();
      const prisma = syncedEvent(jest.fn().mockResolvedValue([{ id: 'sport-event-participant-1', participantId: 'participant-1' }]));

      await new IngestionPersistence(asPrismaClient(prisma), testDomainEvents(), fakeLogger(), undefined, cdn).persistEventDetailWithDiagnostics(detail, JOB_SCOPE);

      expect(cdn.calls).toEqual([[PublicReadPath.EVENT_PAGES]]);
    });

    it('adds no feed team to the field of an event playing a slot placed by date window, whose field is the seeds placed on it (#1715)', async () => {
      const createField = jest.fn().mockResolvedValue([]);
      const prisma = fieldSyncPrisma({
        externalId: 'golfer-01',
        eventRow: linkedRow(),
        linkedEvent: { id: 'sport-event-1', status: 'SCHEDULED', slots: [{ seasonSlot: { definition: { matchFormat: 'FIELD', providerMappings: [{ matchType: 'DATE_WINDOW' }] }, placedGames: [] } }], sportLeagueSeason: { sportLeague: { id: 'league-event', participantType: 'INDIVIDUAL', scoringFamily: 'STROKE_PLAY', sport: { sport: Sport.GOLF } } } },
        fieldRow: null,
        createField,
      });

      const result = await new IngestionPersistence(asPrismaClient(prisma), testDomainEvents(), fakeLogger()).persistEventDetailWithDiagnostics(detail, JOB_SCOPE);

      expect(createField).not.toHaveBeenCalled();
      expect(result.value.sportEventParticipantsPersisted).toBe(0);
    });

    it('forgets it too when writing the field fails partway, since some rows may have been written', async () => {
      const fieldCache = await cacheHoldingTheField();
      const prisma = syncedEvent(jest.fn().mockRejectedValue(new Error('connection reset')));

      await expect(new IngestionPersistence(asPrismaClient(prisma), testDomainEvents(), fakeLogger(), fieldCache).persistEventDetailWithDiagnostics(detail, JOB_SCOPE))
        .rejects.toThrow('connection reset');

      expect(await readsAfresh(fieldCache)).toBe(true);
    });
  });

  it('writes the event\'s leaderboard rebuild job and the sync\'s follow-up job in the one transaction of a field sync that changes a row, and wakes the runner after it (#1435, #1466, #1952)', async () => {
    const detail: SportEventDetail = {
      ...buildInProgressEvent(),
      externalId: 'golf-open-2026',
      status: 'SCHEDULED',
      participants: [
        {
          externalId: 'golfer-01',
          providerId: 'balldontlie',
          sport: Sport.GOLF,
          name: 'Scottie Scheffler',
          status: SportEventParticipantStatus.ACTIVE,
          ranking: 7,
          seed: 1,
          odds: { toWin: 8.5, eventExternalId: 'golf-open-2026' },
          metadata: {},
        },
      ],
    };
    const prisma = fieldSyncPrisma({
      externalId: 'golfer-01',
      eventRow: {
        id: 'sport-event-1',
        externalId: 'golf-open-2026',
        providerId: 'balldontlie',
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
        fieldLocked: true,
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
    const persistence = new IngestionPersistence(asPrismaClient(prisma), domainEvents, fakeLogger());

    await persistence.persistEventDetailWithDiagnostics(detail, JOB_SCOPE);

    expect(prisma.backgroundJob.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: [
        expect.objectContaining({ type: eventRebuildJob('sport-event-1').type, dedupeKey: eventRebuildJob('sport-event-1').dedupeKey }),
        expect.objectContaining({ type: BackgroundJobType.SYNC_EVENT_GAMES_AND_TIERS, dedupeKey: `${BackgroundJobType.SYNC_EVENT_GAMES_AND_TIERS}:sport-event-1` }),
      ],
    }));
    expect(prisma.backgroundJob.createMany).toHaveBeenCalledTimes(1);
    expect(domainEvents.changedSportEventIds).toEqual(['sport-event-1']);
  });

  it('writes no rebuild job for a field sync that changes no row, since no board can have moved, but still writes the sync\'s follow-up job (#1466, #1952)', async () => {
    const detail: SportEventDetail = {
      ...buildInProgressEvent(),
      externalId: 'golf-open-2026',
      status: 'SCHEDULED',
      participants: [{
        externalId: 'golfer-01', providerId: 'balldontlie', sport: Sport.GOLF, name: 'Scottie Scheffler', status: SportEventParticipantStatus.ACTIVE, ranking: 7,
        seed: 1, odds: { toWin: 8.5, eventExternalId: 'golf-open-2026' }, metadata: {},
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
    const persistence = new IngestionPersistence(asPrismaClient(prisma), domainEvents, fakeLogger());

    const result = await persistence.persistEventDetailWithDiagnostics(detail, JOB_SCOPE);

    expect(result.writeDiagnostics.rows.filter((row) => row.entityType === 'SportEventParticipant').map((row) => row.disposition)).toEqual(['UNCHANGED']);
    expect(prisma.backgroundJob.createMany).toHaveBeenCalledTimes(1);
    expect(prisma.backgroundJob.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: [expect.objectContaining({ type: BackgroundJobType.SYNC_EVENT_GAMES_AND_TIERS })],
    }));
    expect(domainEvents.handedOutSportEventIds).toEqual([]);
  });

  it('reads every linked event of a feed in one query and writes no event row, reporting each linked one unchanged (#1247, #2047)', async () => {
    const prisma = {
      sportEventProviderMapping: eventReads([
        linkedRow(),
        { ...linkedRow(), id: 'sport-event-2', externalId: 'golf-second' },
      ]),
      sportEvent: { update: jest.fn() },
      $transaction: jest.fn(),
    };
    const persistence = new IngestionPersistence(asPrismaClient(prisma), testDomainEvents(), fakeLogger());
    const event = buildInProgressEvent();

    const result = await persistence.persistEventsWithDiagnostics([
      event,
      { ...event, externalId: 'golf-second' },
      { ...event, externalId: 'golf-unlinked' },
    ]);

    expect(prisma.sportEventProviderMapping.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.sportEventProviderMapping.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { OR: [{ provider: { code: ProviderCode.BALLDONTLIE }, externalId: { in: ['provider-event-1', 'golf-second', 'golf-unlinked'] } }] },
    }));
    expect(prisma.sportEventProviderMapping.findFirst).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.sportEvent.update).not.toHaveBeenCalled();
    expect(result.writeDiagnostics.rows.map((row) => row.disposition)).toEqual(['UNCHANGED', 'UNCHANGED']);
  });

  it('takes a feed that names the same event twice once, reporting that event once', async () => {
    const prisma = {
      sportEventProviderMapping: eventReads([linkedRow()]),
      sportEvent: { update: jest.fn() },
      $transaction: jest.fn(),
    };
    const persistence = new IngestionPersistence(asPrismaClient(prisma), testDomainEvents(), fakeLogger());
    const event = buildInProgressEvent();

    const result = await persistence.persistEventsWithDiagnostics([event, { ...event, name: 'Renamed' }]);

    expect(result.count).toBe(1);
    expect(prisma.sportEventProviderMapping.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { OR: [{ provider: { code: ProviderCode.BALLDONTLIE }, externalId: { in: [event.externalId] } }] },
    }));
    expect(result.writeDiagnostics.rows).toHaveLength(1);
  });

  it('reads and writes nothing for an empty feed', async () => {
    const prisma = { sportEventProviderMapping: { findMany: jest.fn() }, $transaction: jest.fn() };
    const persistence = new IngestionPersistence(asPrismaClient(prisma), testDomainEvents(), fakeLogger());

    const result = await persistence.persistEventsWithDiagnostics([]);

    expect(result.count).toBe(0);
    expect(prisma.sportEventProviderMapping.findMany).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  // #118, #435 — the stored header and status of a linked event are not the feed's to
  // change here.
  it('reports a linked event\'s stored header and status unchanged whatever the feed sends', async () => {
    const prisma = {
      sportEventProviderMapping: eventReads([linkedRow({ name: 'Admin Open' })]),
      sportEvent: { update: jest.fn() },
      $transaction: jest.fn(),
    };
    const persistence = new IngestionPersistence(asPrismaClient(prisma), testDomainEvents(), fakeLogger());

    const result = await persistence.persistEventsWithDiagnostics([
      { ...buildInProgressEvent(), name: 'Provider Open', rounds: 5, startDate: new Date('2026-07-01T12:00:00.000Z') },
    ]);

    expect(result.writeDiagnostics.rows[0]).toMatchObject({
      disposition: 'UNCHANGED',
      before: expect.objectContaining({ name: 'Admin Open' }),
      after: expect.objectContaining({ name: 'Admin Open' }),
    });
    expect(prisma.sportEvent.update).not.toHaveBeenCalled();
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

  function golfer(externalId: string, name: string, providerId = 'balldontlie'): ProviderParticipant {
    return { externalId, providerId, sport: Sport.GOLF, name, status: SportEventParticipantStatus.ACTIVE, metadata: {} };
  }

  /** A college basketball team as a provider sends it, naming its league by match keyword. */
  function collegeTeam(externalId: string, name: string, tour: string): ProviderParticipant {
    return { externalId, providerId: 'balldontlie', sport: Sport.BASKETBALL, name, status: SportEventParticipantStatus.ACTIVE, metadata: { tour } };
  }

  function unmappedPrisma(siteParticipants: SiteParticipant[] = [], linked = true) {
    const double = {
      sportLeague: { findMany: jest.fn().mockResolvedValue([]) },
      sportEvent: { findUnique: jobEventRead([], linked ? linkedRow() : null) },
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
        createMany: jest.fn(({ data }: { data: unknown[] }) => Promise.resolve({ count: data.length })),
      },
      provider: { findMany: jest.fn().mockResolvedValue([{ id: BALLDONTLIE_TEST_PROVIDER_ID, code: ProviderCode.BALLDONTLIE }]) },
      participantProviderMapping: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn().mockResolvedValue({ count: 0 }), updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      // The field write carries the event's leaderboard rebuild (#1466).
      backgroundJob: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    // A callback transaction runs on the double itself; a batch runs all, in order.
    const $transaction = jest.fn((work: unknown): Promise<unknown> => (typeof work === 'function'
      ? (work as (tx: typeof double) => Promise<unknown>)(double)
      : Promise.all(work as Array<Promise<unknown>>)));
    return { ...double, $transaction };
  }

  async function sync(prisma: ReturnType<typeof unmappedPrisma>, participants: ProviderParticipant[]) {
    const logger = fakeLogger();
    await new IngestionPersistence(asPrismaClient(prisma), testDomainEvents(), logger).persistEventDetailWithDiagnostics({ ...buildInProgressEvent(), participants }, JOB_SCOPE);
    const [[{ data: mappings }]] = prisma.participantProviderMapping.createMany.mock.calls as Array<[{ data: Array<{ participantId: string; externalId: string }> }]>;
    return { mappings, logger };
  }

  const createdRows = (prisma: ReturnType<typeof unmappedPrisma>) =>
    prisma.participant.createMany.mock.calls.flatMap(([{ data }]) => data as unknown as Array<{ id: string; name: string; sportLeagueId: string; participantType: string }>);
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

    const jobs = prisma.backgroundJob.createMany.mock.calls.flatMap(([{ data }]) => data as Array<{ type: string; payload: unknown }>);
    expect(jobs.filter((job) => job.type === 'RESOLVE_MAPPED_PARTICIPANT_FINDINGS')).toEqual([expect.objectContaining({
      payload: { sportLeagueId: EVENT_LEAGUE.id, providerId: BALLDONTLIE_TEST_PROVIDER_ID, externalIds: ['bdl-1', 'bdl-2'] },
    })]);
  });

  it('reads the feed ids\' mappings within the synced event\'s sport league only, and no participant by name', async () => {
    const prisma = unmappedPrisma([{ id: 'site-scheffler', sportLeagueId: EVENT_LEAGUE.id, name: 'Scottie Scheffler' }]);

    await sync(prisma, [golfer('bdl-1', 'Scottie Scheffler'), collegeTeam('ncaab-team-150', 'Duke Blue Devils', 'NCAAM')]);

    expect(prisma.participant.findMany).not.toHaveBeenCalled();
    expect(prisma.participantProviderMapping.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.participantProviderMapping.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ sportLeagueId: EVENT_LEAGUE.id }) }));
  });

  it('creates every participant in the synced event\'s sport league, of its sport\'s kind, whatever tour the feed names, reading no league by keyword', async () => {
    const prisma = unmappedPrisma();

    await sync(prisma, [collegeTeam('ncaab-team-150', 'Duke Blue Devils', 'NCAAM'), collegeTeam('ncaaw-team-150', 'Duke Blue Devils', 'NCAAW')]);

    expect(createdRows(prisma).map((row) => [row.sportLeagueId, row.participantType])).toEqual([[EVENT_LEAGUE.id, 'INDIVIDUAL'], [EVENT_LEAGUE.id, 'INDIVIDUAL']]);
    expect(prisma.sportLeague.findMany).not.toHaveBeenCalled();
  });

  it('creates each of two teams the feed sends under one name, one per feed id, and holds neither aside', async () => {
    const prisma = unmappedPrisma([{ id: 'site-duke', sportLeagueId: EVENT_LEAGUE.id, name: 'Duke Blue Devils' }]);

    const { mappings } = await sync(prisma, [collegeTeam('ncaab-team-150', 'Duke Blue Devils', 'NCAAM'), collegeTeam('ncaab-team-999', 'Duke Blue Devils', 'NCAAM')]);

    expect(createdNames(prisma)).toEqual(['Duke Blue Devils', 'Duke Blue Devils']);
    const [first, second] = createdIds(prisma);
    expect(new Set([first, second]).size).toBe(2);
    expect(mappings.map((mapping) => [mapping.participantId, mapping.externalId])).toEqual([[first, 'ncaab-team-150'], [second, 'ncaab-team-999']]);
  });

  it('creates no participant for a feed event no event is linked to, there being no sport league for them to belong to', async () => {
    const prisma = unmappedPrisma([], false);

    const result = await new IngestionPersistence(asPrismaClient(prisma), testDomainEvents(), fakeLogger())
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

  it('logs a detail from no known provider apart from a job whose event is gone, and writes no field for it', async () => {
    const prisma = unmappedPrisma();
    const logger = fakeLogger();

    const result = await new IngestionPersistence(asPrismaClient(prisma), testDomainEvents(), logger)
      .persistEventDetailWithDiagnostics({ ...buildInProgressEvent(), providerId: 'no-such-feed', participants: [golfer('x-1', 'Tom Kim', 'no-such-feed')] }, JOB_SCOPE);

    expect(result.value.sportEventParticipantsPersisted).toBe(0);
    expect(prisma.sportEvent.findUnique).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith({ providerId: 'no-such-feed', sportEventId: JOB_SCOPE.sportEventId }, 'Event detail is from no known provider, so its field is not written');
  });

  it('creates no participant for a feed whose provider has no Provider row, since its mappings could be keyed to none', async () => {
    const prisma = unmappedPrisma();

    await expect(new IngestionPersistence(asPrismaClient(prisma), testDomainEvents(), fakeLogger())
      .persistEventDetailWithDiagnostics({ ...buildInProgressEvent(), participants: [golfer('mock-1', 'Rory McIlroy', 'mock-contest-feed')] }, JOB_SCOPE))
      .rejects.toThrow('mock-contest-feed has no Provider row');
    expect(prisma.participant.createMany).not.toHaveBeenCalled();
  });
});

describe('IngestionPersistence: a Season\'s team list from the league\'s teams', () => {
  function team(externalId: string, conference?: string): ProviderParticipant {
    return {
      externalId,
      providerId: 'balldontlie',
      sport: Sport.FOOTBALL,
      name: `Team ${externalId}`,
      status: SportEventParticipantStatus.ACTIVE,
      ...(conference === undefined ? {} : { conference: { providerCode: conference } }),
      metadata: {},
    };
  }

  function seasonPrisma(participantType: 'TEAM' | 'INDIVIDUAL' | null) {
    const double = {
      sportLeagueSeason: { findUnique: jest.fn().mockResolvedValue(participantType === null ? null : { sportLeague: { id: 'league-1', participantType } }) },
      participant: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn(({ data }: { data: unknown[] }) => Promise.resolve({ count: data.length })) },
      provider: { findMany: jest.fn().mockResolvedValue([{ id: BALLDONTLIE_TEST_PROVIDER_ID, code: ProviderCode.BALLDONTLIE }]) },
      participantProviderMapping: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn().mockResolvedValue({ count: 0 }), updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      backgroundJob: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
      sportLeagueConferenceProviderMapping: { findMany: jest.fn().mockResolvedValue([
        { providerCode: 'AFC', sportLeagueProviderMappingId: 'mapping-1', conference: { id: 'conf-afc', name: 'AFC', divisions: [] } },
      ]) },
      sportLeagueSeasonTeam: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn(({ data }: { data: unknown[] }) => Promise.resolve({ count: data.length })), update: jest.fn() },
    };
    const $transaction = jest.fn((work: unknown): Promise<unknown> => (typeof work === 'function'
      ? (work as (tx: typeof double) => Promise<unknown>)(double)
      : Promise.all(work as Array<Promise<unknown>>)));
    return { ...double, $transaction };
  }

  const persistence = (prisma: ReturnType<typeof seasonPrisma>, findings = { checkEventParticipantsOfSource: jest.fn(), raiseOfSource: jest.fn(async (_source: string, _rows: readonly unknown[]) => undefined) }) =>
    new IngestionPersistence(asPrismaClient(prisma), testDomainEvents(), undefined, undefined, undefined, findings);

  it('writes each team as the league\'s participant and gives it its Season row in its conference, and raises a code the league has no row for', async () => {
    const prisma = seasonPrisma('TEAM');
    const findings = { checkEventParticipantsOfSource: jest.fn(), raiseOfSource: jest.fn(async (_source: string, _rows: readonly unknown[]) => undefined) };

    await expect(persistence(prisma, findings).persistSeasonTeams([team('1', 'AFC'), team('2', 'UFL')], { sportLeagueSeasonId: 'season-1', providerId: 'balldontlie' }))
      .resolves.toEqual({ created: 1, moved: 0 });

    const created = prisma.participant.createMany.mock.calls.flatMap(([{ data }]) => data as Array<{ name: string; sportLeagueId: string; participantType: string }>);
    expect(created.map((row) => [row.name, row.sportLeagueId, row.participantType])).toEqual([['Team 1', 'league-1', 'TEAM'], ['Team 2', 'league-1', 'TEAM']]);
    const rows = prisma.sportLeagueSeasonTeam.createMany.mock.calls.flatMap(([{ data }]) => data as Array<{ sportLeagueSeasonId: string; conferenceId: string }>);
    expect(rows.map((row) => [row.sportLeagueSeasonId, row.conferenceId])).toEqual([['season-1', 'conf-afc']]);
    expect(findings.raiseOfSource).toHaveBeenCalledWith('balldontlie', [expect.objectContaining({ providerValue: 'UFL' })]);
  });

  it('reads and writes nothing for no teams, and writes nothing for a league whose participants are not teams or a Season that is gone', async () => {
    const none = seasonPrisma('TEAM');
    await expect(persistence(none).persistSeasonTeams([], { sportLeagueSeasonId: 'season-1', providerId: 'balldontlie' })).resolves.toEqual({ created: 0, moved: 0 });
    expect(none.sportLeagueSeason.findUnique).not.toHaveBeenCalled();

    for (const prisma of [seasonPrisma('INDIVIDUAL'), seasonPrisma(null)]) {
      await expect(persistence(prisma).persistSeasonTeams([team('1', 'AFC')], { sportLeagueSeasonId: 'season-1', providerId: 'balldontlie' })).resolves.toEqual({ created: 0, moved: 0 });
      expect(prisma.participant.createMany).not.toHaveBeenCalled();
      expect(prisma.sportLeagueSeasonTeam.createMany).not.toHaveBeenCalled();
    }
  });
});
