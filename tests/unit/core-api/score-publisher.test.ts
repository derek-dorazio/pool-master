import { EventWrite, type EventChange } from '../../../packages/core-api/src/modules/events/event-derivations';
import { type LiveScoreWriter } from '../../../packages/core-api/src/modules/scoring-families/scoring-family-module';

/** The writer a game family hands live scores to. */
type GamePersist = Extract<LiveScoreWriter, { category: 'GAME' }>['persist'];
/**
 * Unit tests for the typed live-score entry point
 * (`publishLiveScoreUpdate`) per pool-master-rop.78.3 / plans/117 §10.3.
 *
 * Coverage:
 *   - Zod validation rejects malformed `LiveScoreResult` payloads before any
 *     DB write.
 *   - Rounds with null strokes are skipped before any write.
 *   - What GOLF persistence writes — rounds and standings scoped to the named
 *     event, non-finisher statuses, idempotent-poll diagnostics, skipped
 *     unmapped ids — is asserted against
 *     Postgres in tests/integration/core-api/golf-participant-standing.integration.ts.
 *   - A job about an event no longer stored logs a warn and writes nothing.
 */

import { testDomainEvents } from '../../support/domain-events';
import { RecordingDomainEvents } from '../../support/recording-domain-events';
import { mockFn } from '../../support/mock-fn';
import {
  publishLiveScoreUpdate,
  LiveScoreValidationError,
  type LiveScorePublisherDeps,
} from '../../../packages/core-api/src/modules/ingestion/core/score-publisher';
import { expect } from '@jest/globals';
import type { LiveScoreResult } from '@poolmaster/shared/dto';
import { CompetitionFieldSource, ProviderCode, ProviderSyncFindingKind, ProviderSyncFindingReason, ProviderSyncFindingSeverity, SyncWriteDisposition, SyncWriteSubject } from '@poolmaster/shared/domain';
import { scoringFamilyForEvent, type ScoringFamilyModule } from '../../../packages/core-api/src/modules/scoring-families';
import { strokePlayScoringFamily } from '../../../packages/core-api/src/modules/scoring-families/stroke-play';
import { fakeLogger } from '../../support/fake-logger';
import { asAppClient, asPrismaClient } from '../../support/prisma-double';
import { withUnitOfWork } from '../../support/unit-of-work';
import { JOB_UNIT_OF_WORK, unitOfWork, type AppDatabase } from '../../../packages/core-api/src/core/unit-of-work';
import { ReadCache } from '../../../packages/core-api/src/core/read-cache';
import type { SportEventParticipantView } from '@poolmaster/shared/db';
import { eventSlotRowStub } from '../../support/round-slots';
import { selectedMappingRow, syncProviderRowsOf } from '../../support/selected-mapping';
import { emptySyncWriteDiagnostics } from '../../../packages/core-api/src/modules/ingestion/core/sync-write-diagnostics';
import { buildAdapters } from '../../../packages/core-api/src/composition/adapters';
import { buildOwners } from '../../../packages/core-api/src/composition/owners';
import { modulePorts } from '../../../packages/core-api/src/composition/services';
import { LeagueMembershipCache } from '../../../packages/core-api/src/core/league-membership-cache';
import { recordingDerivations } from '../../support/event-derivations';
import { FROZEN_CHAMPIONSHIP_YEARS, OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';

/** The Provider row (`providers.id`) the sync read, as its findings are raised under it (#3406). */
const PROVIDER_ROW_ID = '0b3c1f9e-6d1a-4c55-9a5e-2f1d8e7c6b40';

type UnmappedRaise = Parameters<LiveScorePublisherDeps['findings']['raiseUnmappedParticipants']>[0];

/** The findings the publisher raises, recorded; it raises nothing elsewhere. */
function recordingFindings() {
  const raised: UnmappedRaise[] = [];
  const raisedOfProvider: Parameters<LiveScorePublisherDeps['findings']['raiseOfProvider']>[] = [];
  const resolvedOfProvider: Parameters<LiveScorePublisherDeps['findings']['resolveOfEventValuesOfProvider']>[] = [];
  const resolvedMatchesOfProvider: Parameters<LiveScorePublisherDeps['findings']['resolveOfEventMatchesOfProvider']>[] = [];
  const resolvedOfEvent: Parameters<LiveScorePublisherDeps['findings']['resolveOfEvent']>[] = [];
  return {
    resolvedOfEvent,
    resolveOfEvent: async (...args: Parameters<LiveScorePublisherDeps['findings']['resolveOfEvent']>) => { resolvedOfEvent.push(args); return 0; },
    raised,
    raisedOfProvider,
    raiseUnmappedParticipants: async (input: UnmappedRaise) => { raised.push(input); },
    // A live score write raises a corrected result through the Match result writer, tested beside it.
    raise: async () => undefined,
    raiseOfProvider: async (...args: Parameters<LiveScorePublisherDeps['findings']['raiseOfProvider']>) => { raisedOfProvider.push(args); },
    raiseOverrideFlags: async () => undefined,
    resolveOfClosedOverrides: async () => 0,
    resolvedOfProvider,
    resolveOfEventValuesOfProvider: async (...args: Parameters<LiveScorePublisherDeps['findings']['resolveOfEventValuesOfProvider']>) => { resolvedOfProvider.push(args); return 0; },
    resolvedMatchesOfProvider,
    resolveOfEventMatchesOfProvider: async (...args: Parameters<LiveScorePublisherDeps['findings']['resolveOfEventMatchesOfProvider']>) => { resolvedMatchesOfProvider.push(args); return 0; },
  };
}

const NO_FINDINGS = recordingFindings();

/** A writer's count of a refused batch's results that differ from the stored ones (#3798): none. */
const noneDiffer = async () => 0;

/** The app's scoring families, each counting no result of a refused batch that differs (#3798): a refused batch here asks no read of its family. */
const familiesAgreeing: typeof scoringFamilyForEvent = (event) => {
  const family = scoringFamilyForEvent(event);
  return family.liveScores === null ? family : { ...family, liveScores: { ...family.liveScores, differsFromStored: noneDiffer } };
};

/** The event the scores job is about, as the publisher reads it, or none once it is gone. */
function storedEvent<T extends object>(row: T | null) {
  // A fed competition's event: no slot of a seats-fed one (10h.2d), and no slot holding a Game not decided (#3786).
  return row === null ? null : { slots: [], endDate: null, _count: { slots: 0 }, ...row };
}

/** The scores job's scope: the event it is about. */
const SCOPE = { sportEventId: 'evt-1' };

function buildSportEventStub(internalId = 'evt-1') {
  return {
    findUnique: jest.fn().mockResolvedValue(storedEvent({ id: internalId, status: 'IN_PROGRESS', sportLeagueSeason: { sportLeague: { id: 'league-1', scoringFamily: 'STROKE_PLAY', sport: { sport: 'GOLF' }, syncProviders: syncProviderRowsOf(null)} } })),
  };
}

/**
 * The ports the publisher reads its event through and its writers write through, built over the
 * client as the composition root builds them (#3004), and derivations that record the events a
 * batch derives (#3111).
 */
/** The publisher as the scores job's write runs it: in the job's unit of work, where it takes the event's lock (#3005). */
const clientOfPorts = new WeakMap<object, AppDatabase>();
const publish = (...args: Parameters<typeof publishLiveScoreUpdate>) => {
  const client = clientOfPorts.get(args[2].ports);
  if (!client) throw new Error('publish needs the ports clientDeps built');
  return unitOfWork(client, () => publishLiveScoreUpdate(...args), JOB_UNIT_OF_WORK);
};
const clientDeps = (prisma: ReturnType<typeof asPrismaClient>) => {
  const client = asAppClient(withUnitOfWork(prisma));
  const ports = modulePorts(buildAdapters(client, { leagueMembershipCache: new LeagueMembershipCache(0, () => new Date()) }), buildOwners(client));
  clientOfPorts.set(ports, client);
  return { ports, derivations: recordingDerivations() };
};

describe('pool-master-rop.78.3 / plans/117 §10.3 — publishLiveScoreUpdate', () => {
  describe('Zod validation', () => {
    it('rejects a malformed LiveScoreResult before any persistence', async () => {
      const prisma = {
        sportEvent: buildSportEventStub(),
        sportLeagueParticipantProviderMapping: { findMany: jest.fn() },
        sportEventParticipant: { findMany: jest.fn() },
        sportEventParticipantRound: { upsert: jest.fn(), findMany: jest.fn() },
        sportEventParticipantStanding: { upsert: jest.fn(), findMany: jest.fn() },
      };

      // Type-correct, schema-invalid: an empty id, round 0 and negative strokes are what the
      // type cannot express and the runtime schema exists to reject.
      const malformed: LiveScoreResult = {
        category: 'GOLF',
        externalEventId: 'evt-ext-1',
        rounds: [{ participantExternalId: '', round: 0, strokes: -1, scoreToPar: 0, status: 'FINISHED' }],
      };

      await expect(
        publish(malformed, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), findings: NO_FINDINGS, ...clientDeps(asPrismaClient(prisma)), domainEvents: testDomainEvents(), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, scoringFamilyForEvent }),
      ).rejects.toBeInstanceOf(LiveScoreValidationError);
    });
  });

  describe('GOLF category', () => {
    it('skips rounds with null strokes (mock + ESPN providers) so synthetic data is never persisted', async () => {
      const prisma = {
        sportEvent: buildSportEventStub(),
        sportEventRound: {
          findMany: jest.fn().mockResolvedValue([{ id: 'ser-1', roundNumber: 1, eventSlot: eventSlotRowStub() }]),
        },
        sportLeagueParticipantProviderMapping: {
          findMany: jest.fn().mockResolvedValue([
            { externalId: 'rory', participantId: 'pp-rory', participantType: 'INDIVIDUAL', sportLeague: { participantType: 'INDIVIDUAL' }, provider: { name: 'BALLDONTLIE' } },
          ]),
        },
        sportEventParticipant: {
          findMany: jest.fn().mockResolvedValue([
            { id: 'sep-rory', participantId: 'pp-rory' },
          ]),
        },
        // A golf event has no Season seats, so its field rows keep their own seeds.
        sportLeagueSeasonCompetitionSlotBracketSeat: { findMany: jest.fn().mockResolvedValue([]) },
        sportEventParticipantRound: {
          upsert: jest.fn().mockResolvedValue({}),
          findMany: jest.fn(),
        },
        sportEventParticipantStanding: { upsert: jest.fn(), findMany: jest.fn() },
      };

      const result: LiveScoreResult = {
        category: 'GOLF',
        externalEventId: 'evt-ext-1',
        rounds: [
          { participantExternalId: 'rory', round: 1, strokes: null, scoreToPar: -2, status: null },
        ],
      };

      const persisted = await publish(result, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), findings: NO_FINDINGS,
        ...clientDeps(asPrismaClient(prisma)),
        domainEvents: testDomainEvents(), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID,
        scoringFamilyForEvent,
      });

      expect(persisted).toMatchObject({
        updatesReturned: 1,
        updatesPersisted: 0,
        updatesSkipped: 1,
        writeDiagnostics: {
          summary: {
            total: 0,
            unchanged: 0,
            created: 0,
            updated: 0,
            deleted: 0,
          },
        },
      });
    });

    it('takes the event\'s lock before it reads the event\'s status, so whether the event takes scores is decided on a status no other writer is changing', async () => {
      const order: string[] = [];
      const prisma = {
        // The unit sets its lock limit with a raw statement of its own first; the row lock is the one that names the table.
        $queryRaw: jest.fn(async (strings: TemplateStringsArray) => { if (strings.join('').includes('sport_events')) order.push('lock'); return [{ id: SCOPE.sportEventId }]; }),
        sportEvent: { findUnique: jest.fn(async () => { order.push('status'); return storedEvent(null); }) },
      };
      const result: LiveScoreResult = { category: 'GOLF', externalEventId: 'evt-ext', rounds: [{ participantExternalId: 'rory', round: 1, strokes: 70, scoreToPar: -2, status: 'FINISHED' }] };

      await publish(result, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), findings: NO_FINDINGS, ...clientDeps(asPrismaClient(prisma)), domainEvents: testDomainEvents(), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, logger: fakeLogger(), scoringFamilyForEvent });

      expect(order).toEqual(['lock', 'status']);
    });

    it('warns and writes nothing when the event the scores job is about is no longer stored', async () => {
      const prisma = {
        sportEvent: { findUnique: jest.fn().mockResolvedValue(storedEvent(null)) },
        sportLeagueParticipantProviderMapping: { findMany: jest.fn() },
        sportEventParticipant: { findMany: jest.fn() },
        sportEventParticipantRound: { upsert: jest.fn(), findMany: jest.fn() },
        sportEventParticipantStanding: { upsert: jest.fn(), findMany: jest.fn() },
      };
      const logger = fakeLogger();

      const result: LiveScoreResult = {
        category: 'GOLF',
        externalEventId: 'evt-ext-unknown',
        rounds: [
          { participantExternalId: 'rory', round: 1, strokes: 70, scoreToPar: -2, status: 'FINISHED' },
        ],
      };

      const persisted = await publish(result, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), findings: NO_FINDINGS,
        ...clientDeps(asPrismaClient(prisma)),
        domainEvents: testDomainEvents(), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID,
        logger,
        scoringFamilyForEvent,
      });

      expect(persisted).toMatchObject({
        updatesReturned: 1,
        updatesPersisted: 0,
        updatesSkipped: 1,
      });
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'liveScore.publish.unknownSportEvent' }),
        expect.any(String),
      );
    });
  });

  describe('event status', () => {
    it.each(['DRAFT', 'COMPLETED', 'CANCELLED'])(
      'writes no score to a %s golf event: a draft that plays a field or a knockout round is not released, a cancelled one takes none, and a completed one with no stored end has no correction window',
      async (status) => {
        const prisma = {
          sportEvent: { findUnique: jest.fn().mockResolvedValue(storedEvent({ id: 'evt-1', status, sportLeagueSeason: { sportLeague: { id: 'league-1', scoringFamily: 'STROKE_PLAY', sport: { sport: 'GOLF' }, syncProviders: syncProviderRowsOf(null)} } })) },
          sportEventRound: { findMany: jest.fn().mockResolvedValue([{ id: 'ser-1', roundNumber: 1 }]) },
          sportLeagueParticipantProviderMapping: { findMany: jest.fn().mockResolvedValue([{ externalId: 'rory', participantId: 'pp-rory', participantType: 'INDIVIDUAL', sportLeague: { participantType: 'INDIVIDUAL' }, provider: { name: 'BALLDONTLIE' } }]) },
          sportEventParticipant: { findMany: jest.fn().mockResolvedValue([{ id: 'sep-rory', participantId: 'pp-rory' }]) },
          sportEventParticipantRound: { upsert: jest.fn(), findMany: jest.fn() },
          sportEventParticipantStanding: { upsert: jest.fn(), findMany: jest.fn() },
        };
        const logger = fakeLogger();
        const result: LiveScoreResult = {
          category: 'GOLF',
          externalEventId: 'evt-ext-1',
          rounds: [{ participantExternalId: 'rory', round: 1, strokes: 70, scoreToPar: -2, status: 'FINISHED' }],
        };

        const persisted = await publish(result, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), findings: NO_FINDINGS, ...clientDeps(asPrismaClient(prisma)), domainEvents: testDomainEvents(), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, logger, scoringFamilyForEvent: familiesAgreeing });

        expect(persisted).toMatchObject({ updatesReturned: 1, updatesPersisted: 0, updatesSkipped: 1 });
        expect(logger.warn).toHaveBeenCalledWith(
          expect.objectContaining({ action: 'liveScore.publish.eventNotInProgress' }),
          expect.any(String),
        );
      },
    );
  });

  describe('a completed event within its correction window (#2640)', () => {
    const PROVIDER_LEAGUE = { provider: { id: 'provider-bdl', code: 'BALLDONTLIE', name: 'BALLDONTLIE', isEnabled: true, syncStart: 'SCHEDULED' }, league: { id: 'pl-pga', code: 'PGA', name: 'PGA TOUR', statCorrectionHours: 72 } } as const;
    const NOW = new Date('2026-12-07T09:00:00.000Z');
    const completedEnded = (hoursAgo: number, undecidedGameSlots = 0, status = 'COMPLETED') => storedEvent({
      _count: { slots: undecidedGameSlots },
      id: 'evt-1', status, endDate: new Date(NOW.getTime() - hoursAgo * 3_600_000),
      sportLeagueSeason: { sportLeague: { id: 'league-1', scoringFamily: 'STROKE_PLAY', sport: { sport: 'GOLF' }, syncProviders: syncProviderRowsOf(selectedMappingRow(PROVIDER_LEAGUE))} },
    });
    const correction: LiveScoreResult = {
      category: 'GOLF',
      externalEventId: 'evt-ext-1',
      rounds: [{ participantExternalId: 'rory', round: 4, strokes: 71, scoreToPar: -1, status: 'FINISHED' }],
    };

    it('hands a correction the morning after the event completed to its scoring family, so a settled slot\'s change is stored and raised', async () => {
      const persist = jest.fn().mockResolvedValue({ updatesPersisted: 1, updatesSkipped: 0, writeDiagnostics: emptySyncWriteDiagnostics(), changed: [] });
      const prisma = { sportEvent: { findUnique: jest.fn().mockResolvedValue(completedEnded(14)) } };

      await publish(correction, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, findings: NO_FINDINGS, ...clientDeps(asPrismaClient(prisma)), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, logger: fakeLogger(),
        scoringFamilyForEvent: () => ({ ...strokePlayScoringFamily, liveScores: { category: 'GOLF', persist, differsFromStored: noneDiffer } }),
        domainEvents: testDomainEvents(), now: () => NOW,
      });

      expect(persist).toHaveBeenCalledTimes(1);
    });

    it('writes nothing once the correction window has closed', async () => {
      const persist = jest.fn();
      const logger = fakeLogger();
      const prisma = { sportEvent: { findUnique: jest.fn().mockResolvedValue(completedEnded(73)) } };

      const persisted = await publish(correction, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, findings: NO_FINDINGS, ...clientDeps(asPrismaClient(prisma)), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, logger,
        scoringFamilyForEvent: () => ({ ...strokePlayScoringFamily, liveScores: { category: 'GOLF', persist, differsFromStored: noneDiffer } }),
        domainEvents: testDomainEvents(), now: () => NOW,
      });

      expect(persist).not.toHaveBeenCalled();
      expect(persisted).toMatchObject({ updatesPersisted: 0, updatesSkipped: 1 });
    });

    describe('a late correction: a batch refused past the window (#3798)', () => {
      const publishPastWindow = async (differing: number, event = completedEnded(73)) => {
        const findings = recordingFindings();
        const persist = jest.fn();
        const differsFromStored = jest.fn().mockResolvedValue(differing);
        const prisma = { sportEvent: { findUnique: jest.fn().mockResolvedValue(event) } };
        const persisted = await publish(correction, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, findings, ...clientDeps(asPrismaClient(prisma)), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, logger: fakeLogger(),
          scoringFamilyForEvent: () => ({ ...strokePlayScoringFamily, liveScores: { category: 'GOLF', persist, differsFromStored } }),
          domainEvents: testDomainEvents(), now: () => NOW,
        });
        return { findings, persist, differsFromStored, persisted };
      };

      it('raises FEED_RESULT_NOT_APPLIED on the event with how many results differ as its reason (written again on each raise), by its family\'s own count, and writes nothing', async () => {
        const { findings, persist, differsFromStored, persisted } = await publishPastWindow(2);

        expect(persist).not.toHaveBeenCalled();
        expect(persisted).toMatchObject({ updatesPersisted: 0 });
        expect(differsFromStored).toHaveBeenCalledWith(expect.anything(), { id: 'evt-1', fieldSource: CompetitionFieldSource.FEED }, correction);
        expect(findings.raisedOfProvider).toEqual([[{ id: PROVIDER_ROW_ID, code: ProviderCode.BALLDONTLIE }, [expect.objectContaining({
          kind: ProviderSyncFindingKind.FEED_RESULT_NOT_APPLIED, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: 'league-1', sportEventId: 'evt-1', reason: ProviderSyncFindingReason.RESULTS_DIFFER_FROM_STORED, reasonCount: 2,
        })]]]);
        expect(findings.resolvedOfEvent).toEqual([]);
      });

      it('resolves the event\'s FEED_RESULT_NOT_APPLIED when the refused batch agrees with what is stored, raising none', async () => {
        const { findings } = await publishPastWindow(0);

        expect(findings.raisedOfProvider).toEqual([]);
        expect(findings.resolvedOfEvent).toEqual([[{ kind: ProviderSyncFindingKind.FEED_RESULT_NOT_APPLIED, sportLeagueId: 'league-1', sportEventId: 'evt-1' }]]);
      });

      it('asks nothing and raises nothing for a cancelled event\'s batch, which is no correction', async () => {
        const cancelled = completedEnded(73, 0, 'CANCELLED');
        const { findings, differsFromStored } = await publishPastWindow(2, cancelled);

        expect(differsFromStored).not.toHaveBeenCalled();
        expect(findings.raisedOfProvider).toEqual([]);
        expect(findings.resolvedOfEvent).toEqual([]);
      });
    });

    describe('a championship year that has begun to close (#4017)', () => {
      // Two hours after its end, so inside its correction window: only the year refuses the batch.
      const publishInClosedYear = async (differing: number, event = completedEnded(2)) => {
        const findings = recordingFindings();
        const persist = jest.fn();
        const differsFromStored = jest.fn().mockResolvedValue(differing);
        const persisted = await publish(correction, SCOPE, { years: FROZEN_CHAMPIONSHIP_YEARS, findings, ...clientDeps(asPrismaClient({ sportEvent: { findUnique: jest.fn().mockResolvedValue(event) } })), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, logger: fakeLogger(),
          scoringFamilyForEvent: () => ({ ...strokePlayScoringFamily, liveScores: { category: 'GOLF', persist, differsFromStored } }),
          domainEvents: testDomainEvents(), now: () => NOW,
        });
        return { findings, persist, persisted };
      };

      it('writes no result inside the correction window, says so with a YEAR_CLOSED row on the run, and raises how many results differ with the closed year as the reason', async () => {
        const { findings, persist, persisted } = await publishInClosedYear(2);

        expect(persist).not.toHaveBeenCalled();
        expect(persisted).toMatchObject({
          updatesReturned: 1, updatesPersisted: 0, updatesSkipped: 1, changed: [],
          writeDiagnostics: { rows: [{ entityType: SyncWriteSubject.SPORT_EVENT, disposition: SyncWriteDisposition.YEAR_CLOSED, providerCode: ProviderCode.BALLDONTLIE, internalId: 'evt-1' }] },
        });
        expect(findings.raisedOfProvider).toEqual([[{ id: PROVIDER_ROW_ID, code: ProviderCode.BALLDONTLIE }, [expect.objectContaining({
          kind: ProviderSyncFindingKind.FEED_RESULT_NOT_APPLIED, sportEventId: 'evt-1', reason: ProviderSyncFindingReason.CHAMPIONSHIP_YEAR_CLOSED, reasonCount: 2,
        })]]]);
      });

      it('writes nothing for an event still in progress either, and resolves the finding when what the feed sends agrees with what is stored', async () => {
        const { findings, persist } = await publishInClosedYear(0, completedEnded(2, 0, 'IN_PROGRESS'));

        expect(persist).not.toHaveBeenCalled();
        expect(findings.raisedOfProvider).toEqual([]);
        expect(findings.resolvedOfEvent).toEqual([[{ kind: ProviderSyncFindingKind.FEED_RESULT_NOT_APPLIED, sportLeagueId: 'league-1', sportEventId: 'evt-1' }]]);
      });
    });

    it('hands a batch to its scoring family past the window while the event holds a Game not decided, whose final is still to come (#3786)', async () => {
      const persist = jest.fn().mockResolvedValue({ updatesPersisted: 1, updatesSkipped: 0, writeDiagnostics: emptySyncWriteDiagnostics(), changed: [] });
      const prisma = { sportEvent: { findUnique: jest.fn().mockResolvedValue(completedEnded(24 * 30, 1)) } };

      await publish(correction, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, findings: NO_FINDINGS, ...clientDeps(asPrismaClient(prisma)), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, logger: fakeLogger(),
        scoringFamilyForEvent: () => ({ ...strokePlayScoringFamily, liveScores: { category: 'GOLF', persist, differsFromStored: noneDiffer } }),
        domainEvents: testDomainEvents(), now: () => NOW,
      });

      expect(persist).toHaveBeenCalledTimes(1);
    });
  });

  describe('the event\'s scoring family', () => {
    // Golf is the only sport, and stroke play accepts GOLF, so a family that accepts no live
    // scores (one whose results an admin enters) is injected as the event's family.
    const adminEnteredFamily: ScoringFamilyModule = { ...strokePlayScoringFamily, liveScores: null };

    it('warns and writes nothing when the event\'s scoring family accepts no live-score category', async () => {
      const prisma = {
        sportEvent: { findUnique: jest.fn().mockResolvedValue(storedEvent({ id: 'evt-1', status: 'IN_PROGRESS', sportLeagueSeason: { sportLeague: { id: 'league-1', scoringFamily: 'STROKE_PLAY', sport: { sport: 'GOLF' }, syncProviders: syncProviderRowsOf(null)} } })) },
        sportEventRound: { findMany: jest.fn() },
        sportLeagueParticipantProviderMapping: { findMany: jest.fn() },
        sportEventParticipant: { findMany: jest.fn() },
        sportEventParticipantRound: { upsert: jest.fn(), findMany: jest.fn() },
        sportEventParticipantStanding: { upsert: jest.fn(), findMany: jest.fn() },
      };
      const logger = fakeLogger();
      const result: LiveScoreResult = {
        category: 'GOLF',
        externalEventId: 'evt-ext-1',
        rounds: [{ participantExternalId: 'rory', round: 1, strokes: 70, scoreToPar: -2, status: 'FINISHED' }],
      };

      const persisted = await publish(result, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), findings: NO_FINDINGS,
        ...clientDeps(asPrismaClient(prisma)),
        domainEvents: testDomainEvents(), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID,
        logger,
        scoringFamilyForEvent: () => adminEnteredFamily,
      });

      expect(persisted).toMatchObject({ updatesReturned: 1, updatesPersisted: 0, updatesSkipped: 1 });
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'liveScore.publish.categoryNotAccepted',
          data: expect.objectContaining({ category: 'GOLF', acceptedCategory: null }),
        }),
        expect.any(String),
      );
      expect(prisma.sportEventParticipantRound.upsert).not.toHaveBeenCalled();
    });
  });

  describe('game scores (#1496)', () => {
    const games: LiveScoreResult = {
      category: 'GAME',
      games: [{ providerGameId: 'g1', homeTeamExternalId: '1', awayTeamExternalId: '2', state: 'FINAL', homeScore: 27, awayScore: 24 }],
    };
    const persisted = { updatesReturned: 1, updatesPersisted: 1, updatesSkipped: 0, writeDiagnostics: { summary: { total: 0, unchanged: 0, created: 0, updated: 0, deleted: 0 }, rows: [] }, changed: [{ sportEventId: 'evt-1', wrote: [EventWrite.MATCH_STATUS_MOVED] }] };
    const inProgressEvent = () => ({ findUnique: jest.fn().mockResolvedValue(storedEvent({ id: 'evt-1', status: 'IN_PROGRESS', sportLeagueSeason: { sportLeague: { id: 'league-1', scoringFamily: 'HEAD_TO_HEAD', sport: { sport: 'NFL' }, syncProviders: syncProviderRowsOf(null)} } })) });

    it('hands a GAME batch to the event\'s family writer when it takes game scores, with the event it resolved', async () => {
      const persist = jest.fn().mockResolvedValue(persisted);

      const result = await publish(games, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), findings: NO_FINDINGS,
        ...clientDeps(asPrismaClient({ sportEvent: inProgressEvent() })),
        domainEvents: testDomainEvents(), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID,
        scoringFamilyForEvent: () => ({ ...strokePlayScoringFamily, liveScores: { category: 'GAME', persist, differsFromStored: noneDiffer } }),
      });

      expect(result).toBe(persisted);
      expect(persist).toHaveBeenCalledWith(expect.objectContaining({ providerCode: ProviderCode.BALLDONTLIE }), expect.objectContaining({ id: 'evt-1' }), games);
    });

    it('hands a draft week of games\' batch to the family writer, since its pairings are the feed\'s own games (#3278)', async () => {
      const persist = jest.fn().mockResolvedValue(persisted);
      const draftWeek = { findUnique: jest.fn().mockResolvedValue(storedEvent({
        id: 'evt-1', status: 'DRAFT',
        slots: [{ seasonSlot: { definition: { slotKind: 'WEEK', matchFormat: 'HEAD_TO_HEAD', competition: { fieldSource: 'FEED' } } } }],
        sportLeagueSeason: { sportLeague: { id: 'league-1', scoringFamily: 'HEAD_TO_HEAD', sport: { sport: 'NFL' }, syncProviders: syncProviderRowsOf(null) } },
      })) };

      const result = await publish(games, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), findings: NO_FINDINGS,
        ...clientDeps(asPrismaClient({ sportEvent: draftWeek })),
        domainEvents: testDomainEvents(), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID,
        scoringFamilyForEvent: () => ({ ...strokePlayScoringFamily, liveScores: { category: 'GAME', persist, differsFromStored: noneDiffer } }),
      });

      expect(result).toBe(persisted);
    });

    it('writes no score to a draft with a knockout round, whose bracket can still change (#3278)', async () => {
      const persist = jest.fn().mockResolvedValue(persisted);
      const draftBracket = { findUnique: jest.fn().mockResolvedValue(storedEvent({
        id: 'evt-1', status: 'DRAFT',
        slots: [{ seasonSlot: { definition: { slotKind: 'SEMIFINAL', matchFormat: 'HEAD_TO_HEAD', competition: { fieldSource: 'FEED' } } } }],
        sportLeagueSeason: { sportLeague: { id: 'league-1', scoringFamily: 'HEAD_TO_HEAD', sport: { sport: 'NFL' }, syncProviders: syncProviderRowsOf(null) } },
      })) };

      const result = await publish(games, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), findings: NO_FINDINGS,
        ...clientDeps(asPrismaClient({ sportEvent: draftBracket })),
        domainEvents: testDomainEvents(), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID,
        scoringFamilyForEvent: () => ({ ...strokePlayScoringFamily, liveScores: { category: 'GAME', persist, differsFromStored: noneDiffer } }),
      });

      expect(result).toMatchObject({ updatesPersisted: 0, updatesSkipped: 1 });
      expect(persist).not.toHaveBeenCalled();
    });

    it('derives each event a batch changed once, with every change reported for it, and none after a batch that changed nothing, so a sync tick that changes nothing reads nothing more (#3111)', async () => {
      const publishWith = async (changed: readonly EventChange[]) => {
        const deps = clientDeps(asPrismaClient({ sportEvent: inProgressEvent() }));
        await publish(games, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), findings: NO_FINDINGS, ...deps,
          domainEvents: testDomainEvents(), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID,
          scoringFamilyForEvent: () => ({ ...strokePlayScoringFamily, liveScores: { category: 'GAME', persist: jest.fn().mockResolvedValue({ ...persisted, changed }), differsFromStored: noneDiffer } }),
        });
        return deps.derivations.calls;
      };

      expect(await publishWith([
        { sportEventId: 'evt-1', wrote: [EventWrite.GAME_DECIDED] },
        { sportEventId: 'evt-2', wrote: [EventWrite.GAMES_CHANGED] },
        { sportEventId: 'evt-1', wrote: [EventWrite.MATCH_STATUS_MOVED] },
      ])).toEqual([
        { sportEventId: 'evt-1', wrote: [EventWrite.GAME_DECIDED, EventWrite.MATCH_STATUS_MOVED] },
        { sportEventId: 'evt-2', wrote: [EventWrite.GAMES_CHANGED] },
      ]);
      expect(await publishWith([{ sportEventId: 'evt-1', wrote: [] }])).toEqual([]);
    });

    it('tells the writer the event\'s competition takes its field from its seats when a slot\'s does, so its games link by kickoff, and from the feed otherwise (10h.2d)', async () => {
      const persist = jest.fn<ReturnType<GamePersist>, Parameters<GamePersist>>().mockResolvedValue(persisted);
      const competitionOf = (fieldSource: string) => ({ seasonSlot: { definition: { competition: { fieldSource } } } });
      const eventWith = (slots: unknown[]) => ({ findUnique: jest.fn().mockResolvedValue(storedEvent({ id: 'evt-1', status: 'IN_PROGRESS', slots, sportLeagueSeason: { sportLeague: { id: 'league-1', scoringFamily: 'HEAD_TO_HEAD', sport: { sport: 'NFL' }, syncProviders: syncProviderRowsOf(null)} } })) });
      const publishFor = (slots: unknown[]) => publish(games, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), findings: NO_FINDINGS,
        ...clientDeps(asPrismaClient({ sportEvent: eventWith(slots) })),
        domainEvents: testDomainEvents(), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID,
        scoringFamilyForEvent: () => ({ ...strokePlayScoringFamily, liveScores: { category: 'GAME', persist, differsFromStored: noneDiffer } }),
      });

      await publishFor([competitionOf('SEATS')]);
      await publishFor([competitionOf('FEED')]);

      expect(persist.mock.calls.map(([, event]) => event.fieldSource)).toEqual([CompetitionFieldSource.SEATS, CompetitionFieldSource.FEED]);
    });

    it('hands a GAME batch from the feed to a scheduled event\'s writer too, since the feed\'s first score is what starts its Match, slot and event (#2013)', async () => {
      const persist = jest.fn().mockResolvedValue(persisted);
      const scheduledEvent = { findUnique: jest.fn().mockResolvedValue(storedEvent({ id: 'evt-1', status: 'SCHEDULED', sportLeagueSeason: { sportLeague: { id: 'league-1', scoringFamily: 'HEAD_TO_HEAD', sport: { sport: 'NFL' }, syncProviders: syncProviderRowsOf(null)} } })) };

      const result = await publish(games, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), findings: NO_FINDINGS,
        ...clientDeps(asPrismaClient({ sportEvent: scheduledEvent })),
        domainEvents: testDomainEvents(), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID,
        scoringFamilyForEvent: () => ({ ...strokePlayScoringFamily, liveScores: { category: 'GAME', persist, differsFromStored: noneDiffer } }),
      });

      expect(result).toBe(persisted);
      expect(persist).toHaveBeenCalledWith(expect.objectContaining({ providerCode: ProviderCode.BALLDONTLIE }), expect.objectContaining({ id: 'evt-1' }), games);
    });

    it('warns and writes nothing when the event\'s family takes golf scores, not game scores', async () => {
      const persist = jest.fn();
      const logger = fakeLogger();

      const result = await publish(games, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), findings: NO_FINDINGS,
        ...clientDeps(asPrismaClient({ sportEvent: inProgressEvent() })),
        domainEvents: testDomainEvents(), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID,
        logger,
        scoringFamilyForEvent: () => ({ ...strokePlayScoringFamily, liveScores: { category: 'GOLF', persist, differsFromStored: noneDiffer } }),
      });

      expect(persist).not.toHaveBeenCalled();
      expect(result).toMatchObject({ updatesReturned: 1, updatesPersisted: 0, updatesSkipped: 1 });
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'liveScore.publish.categoryNotAccepted', data: expect.objectContaining({ category: 'GAME', acceptedCategory: 'GOLF' }) }),
        expect.any(String),
      );
    });
  });

  describe('race sessions (#2045)', () => {
    const race: LiveScoreResult = {
      category: 'RACE',
      externalEventId: 'f1-1108',
      sessions: [{
        providerSessionId: '5503', sessionType: 'Race', startsAt: '2025-05-25T13:00:00.000Z', isOfficial: true,
        runners: [{ participantExternalId: '31', status: 'FINISHED', position: 1 }, { participantExternalId: '33', status: 'DID_NOT_FINISH', position: null }],
      }],
    };
    const persisted = { updatesReturned: 2, updatesPersisted: 2, updatesSkipped: 0, writeDiagnostics: { summary: { total: 0, unchanged: 0, created: 0, updated: 0, deleted: 0 }, rows: [] }, changed: [{ sportEventId: 'evt-f1', wrote: [EventWrite.MATCH_STATUS_MOVED] }] };
    const inProgressRace = () => ({ findUnique: jest.fn().mockResolvedValue(storedEvent({ id: 'evt-f1', status: 'IN_PROGRESS', sportLeagueSeason: { sportLeague: { id: 'league-f1', scoringFamily: 'FINISH_POSITION', sport: { sport: 'AUTO_RACING' }, syncProviders: syncProviderRowsOf(null)} } })) });

    it('hands a RACE batch to the event\'s family writer when it takes race sessions, counting each runner as an update', async () => {
      const persist = jest.fn().mockResolvedValue(persisted);

      const result = await publish(race, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), findings: NO_FINDINGS,
        ...clientDeps(asPrismaClient({ sportEvent: inProgressRace() })),
        domainEvents: testDomainEvents(), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID,
        scoringFamilyForEvent: () => ({ ...strokePlayScoringFamily, liveScores: { category: 'RACE', persist, differsFromStored: noneDiffer } }),
      });

      expect(result).toBe(persisted);
      expect(persist).toHaveBeenCalledWith(expect.objectContaining({ providerCode: ProviderCode.BALLDONTLIE }), expect.objectContaining({ id: 'evt-f1' }), race);
    });

    it('writes nothing, and counts every runner skipped, when the event\'s family takes another category', async () => {
      const persist = jest.fn();

      const result = await publish(race, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), findings: NO_FINDINGS,
        ...clientDeps(asPrismaClient({ sportEvent: inProgressRace() })),
        domainEvents: testDomainEvents(), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID,
        scoringFamilyForEvent: () => ({ ...strokePlayScoringFamily, liveScores: { category: 'GOLF', persist, differsFromStored: noneDiffer } }),
      });

      expect(persist).not.toHaveBeenCalled();
      expect(result).toMatchObject({ updatesReturned: 2, updatesPersisted: 0, updatesSkipped: 2 });
    });
  });

  describe('the event\'s field this container read lately (#1163)', () => {
    const NOW = new Date('2026-10-28T20:00:00.000Z');
    const result: LiveScoreResult = {
      category: 'GOLF',
      externalEventId: 'evt-ext-1',
      rounds: [{ participantExternalId: 'rory', round: 1, strokes: 70, scoreToPar: -2, status: 'FINISHED' }],
    };
    const persisted = { updatesReturned: 1, updatesPersisted: 1, updatesSkipped: 0, writeDiagnostics: { summary: { total: 0, unchanged: 0, created: 0, updated: 0, deleted: 0 }, rows: [] }, changed: [{ sportEventId: 'evt-1', wrote: [EventWrite.MATCH_STATUS_MOVED] }] };

    /** A cache already holding event evt-1's field, as read by a viewer moments ago. */
    async function cacheHoldingTheField() {
      const fieldCache = new ReadCache<SportEventParticipantView[]>();
      await fieldCache.get('evt-1', NOW, async () => []);
      return fieldCache;
    }

    /** Whether the cache reads evt-1's field afresh, rather than answering with the one it holds. */
    async function readsAfresh(fieldCache: ReadCache<SportEventParticipantView[]>): Promise<boolean> {
      let read = false;
      await fieldCache.get('evt-1', NOW, async () => { read = true; return []; });
      return read;
    }

    function familyWriting(persist: () => Promise<typeof persisted>): ScoringFamilyModule {
      return { ...strokePlayScoringFamily, liveScores: { category: 'GOLF', persist, differsFromStored: noneDiffer } };
    }

    it('forgets the event\'s field once its live scores are written, so the next read of it is current', async () => {
      const fieldCache = await cacheHoldingTheField();

      await publish(result, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), findings: NO_FINDINGS,
        ...clientDeps(asPrismaClient({ sportEvent: buildSportEventStub() })),
        domainEvents: testDomainEvents(), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID,
        scoringFamilyForEvent: () => familyWriting(async () => persisted),
        fieldCache,
      });

      expect(await readsAfresh(fieldCache)).toBe(true);
    });

    it('raises an unmapped participant finding on the event\'s league for each feed id the writer could not match (#1999)', async () => {
      const findings = recordingFindings();

      await publish(result, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), findings,
        ...clientDeps(asPrismaClient({ sportEvent: buildSportEventStub() })),
        domainEvents: testDomainEvents(), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID,
        scoringFamilyForEvent: () => familyWriting(async () => ({ ...persisted, unmappedExternalIds: ['golfer-9'] })),
      });

      expect(findings.raised).toEqual([{ sportLeagueId: 'league-1', provider: { id: PROVIDER_ROW_ID, code: ProviderCode.BALLDONTLIE }, participants: [{ externalId: 'golfer-9', name: null }] }]);
    });

    it('raises a series finding on the match the writer found its Games do not fit, with its decided Games, and resolves those of the series it found fitting (#3656)', async () => {
      const findings = recordingFindings();

      await publish(result, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), findings,
        ...clientDeps(asPrismaClient({ sportEvent: buildSportEventStub() })),
        domainEvents: testDomainEvents(), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID,
        scoringFamilyForEvent: () => familyWriting(async () => ({ ...persisted, seriesFindings: [{ sportEventRoundMatchId: 'match-1', decidedGames: 8 }], fitSeriesMatchIds: ['match-2'] })),
      });

      const provider = { id: PROVIDER_ROW_ID, code: ProviderCode.BALLDONTLIE };
      expect(findings.raisedOfProvider).toEqual([[provider, [{
        kind: ProviderSyncFindingKind.SERIES_GAMES_DO_NOT_FIT, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: 'league-1', sportEventId: 'evt-1',
        sportEventRoundMatchId: 'match-1', providerValue: null, providerValueName: null, reasonCount: 8,
      }]]]);
      expect(findings.resolvedMatchesOfProvider).toEqual([[provider, { kind: ProviderSyncFindingKind.SERIES_GAMES_DO_NOT_FIT, sportLeagueId: 'league-1', sportEventId: 'evt-1', sportEventRoundMatchIds: ['match-2'] }]]);
    });

    it('raises a fed result not applied on each match whose final the writer refused, with why, and resolves those whose final it wrote or already held (#3833)', async () => {
      const findings = recordingFindings();

      await publish(result, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), findings,
        ...clientDeps(asPrismaClient({ sportEvent: buildSportEventStub() })),
        domainEvents: testDomainEvents(), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID,
        scoringFamilyForEvent: () => familyWriting(async () => ({ ...persisted, refusedFinals: [{ sportEventRoundMatchId: 'match-1', reason: ProviderSyncFindingReason.RESULT_LOCKED_BY_NEXT_MATCH }], appliedFinalMatchIds: ['match-2'] })),
      });

      const provider = { id: PROVIDER_ROW_ID, code: ProviderCode.BALLDONTLIE };
      expect(findings.raisedOfProvider).toEqual([[provider, [{
        kind: ProviderSyncFindingKind.FEED_RESULT_NOT_APPLIED, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: 'league-1', sportEventId: 'evt-1',
        sportEventRoundMatchId: 'match-1', providerValue: null, providerValueName: null, reason: ProviderSyncFindingReason.RESULT_LOCKED_BY_NEXT_MATCH,
      }]]]);
      expect(findings.resolvedMatchesOfProvider).toContainEqual([provider, { kind: ProviderSyncFindingKind.FEED_RESULT_NOT_APPLIED, sportLeagueId: 'league-1', sportEventId: 'evt-1', sportEventRoundMatchIds: ['match-2'] }]);
    });

    it('fails the batch when raising the unmapped findings fails, so the run is tried again with the scores and nothing is swallowed (#3069)', async () => {
      const logger = fakeLogger();
      const findings = { ...recordingFindings(), raiseUnmappedParticipants: async () => { throw new Error('connection reset'); } };

      await expect(publish(result, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), findings, logger,
        ...clientDeps(asPrismaClient({ sportEvent: buildSportEventStub() })),
        domainEvents: testDomainEvents(), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID,
        scoringFamilyForEvent: () => familyWriting(async () => ({ ...persisted, unmappedExternalIds: ['golfer-9'] })),
      })).rejects.toThrow('connection reset');
    });

    it('forgets it too when writing the scores fails partway, since some may have been written', async () => {
      const fieldCache = await cacheHoldingTheField();

      await expect(publish(result, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), findings: NO_FINDINGS,
        ...clientDeps(asPrismaClient({ sportEvent: buildSportEventStub() })),
        domainEvents: testDomainEvents(), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID,
        scoringFamilyForEvent: () => familyWriting(async () => { throw new Error('connection reset'); }),
        fieldCache,
      })).rejects.toThrow('connection reset');

      expect(await readsAfresh(fieldCache)).toBe(true);
    });

    it('hands the scoring family\'s writer the app\'s domain event map, whose last write carries the event\'s rebuild, and asks for no rebuild itself (#1466, #1946)', async () => {
      const domainEvents = new RecordingDomainEvents();
      const persist = mockFn<NonNullable<ScoringFamilyModule['liveScores']>['persist']>(async () => persisted);

      await publish(result, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), findings: NO_FINDINGS,
        ...clientDeps(asPrismaClient({ sportEvent: buildSportEventStub() })),
        providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID,
        scoringFamilyForEvent: () => ({ ...strokePlayScoringFamily, liveScores: { category: 'GOLF', persist, differsFromStored: noneDiffer } }),
        domainEvents,
      });

      expect(persist).toHaveBeenCalledWith(expect.objectContaining({ domainEvents }), expect.anything(), expect.anything());
      expect(domainEvents.handedOutSportEventIds).toEqual([]);
    });

    it('asks for no rebuild when the scores are refused unwritten (#1435)', async () => {
      const domainEvents = new RecordingDomainEvents();
      const prisma = { sportEvent: { findUnique: jest.fn().mockResolvedValue(storedEvent({ id: 'evt-1', status: 'COMPLETED', sportLeagueSeason: { sportLeague: { id: 'league-1', scoringFamily: 'STROKE_PLAY', sport: { sport: 'GOLF' }, syncProviders: syncProviderRowsOf(null)} } })) } };

      await publish(result, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), findings: NO_FINDINGS, ...clientDeps(asPrismaClient(prisma)), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, logger: fakeLogger(), scoringFamilyForEvent: familiesAgreeing, domainEvents });

      expect(domainEvents.changedSportEventIds).toEqual([]);
    });

    it('keeps it when the scores are refused unwritten, since the field has not changed', async () => {
      const fieldCache = await cacheHoldingTheField();
      const prisma = { sportEvent: { findUnique: jest.fn().mockResolvedValue(storedEvent({ id: 'evt-1', status: 'COMPLETED', sportLeagueSeason: { sportLeague: { id: 'league-1', scoringFamily: 'STROKE_PLAY', sport: { sport: 'GOLF' }, syncProviders: syncProviderRowsOf(null)} } })) } };

      await publish(result, SCOPE, { years: OPEN_CHAMPIONSHIP_YEARS, now: () => new Date(), findings: NO_FINDINGS, ...clientDeps(asPrismaClient(prisma)), domainEvents: testDomainEvents(), providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, logger: fakeLogger(), scoringFamilyForEvent: familiesAgreeing, fieldCache });

      expect(await readsAfresh(fieldCache)).toBe(false);
    });
  });
});
