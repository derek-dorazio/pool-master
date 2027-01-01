import { viaJobHandler } from '../../support/in-memory-background-jobs';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { expect } from '@jest/globals';
import { testDomainEvents } from '../../support/domain-events';
import { asJobUnit,
  cleanupTestData,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  integrationSyncFindings, integrationAdapters,
  integrationEventDerivations, providerRowIdOf } from '../helpers';
import { PeriodUnit, SeasonSlotStatus, Sport, SportEventStatus, ProviderCode } from '@poolmaster/shared/domain';
import { publishLiveScoreUpdate, type LiveScorePublisherDeps } from '../../../packages/core-api/src/modules/ingestion/core/score-publisher';
import { scoringFamilyForEvent } from '../../../packages/core-api/src/modules/scoring-families';
import { feedScopeOf, fixtureTourId, freshEventEdition, mapEventToProvider } from '../../support/event-edition';

/** Publishes scores as a scores job does, for the event the test linked the result's id to. */
const publishLinked = async (result: Extract<ProviderLiveScores, { category: 'GOLF' }>, deps: LiveScorePublisherDeps) => viaJobHandler(() => asJobUnit(async () => publishLiveScoreUpdate(result, await feedScopeOf(getPrisma(), { providerCode: deps.providerCode, externalId: result.externalEventId }), deps)));
import { expectDefined } from '../../support/expect-defined';
import { sportRowKeys } from '../../support/sport-rows';
import { oneEventSlotId, setEventSlotPeriods } from '../../support/test-slots';
import { createSlottedEvent } from '../../support/slotted-events';
import { secondParticipantStanding } from '../../support/unreachable-states';
import type { ProviderLiveScores } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';

/** The seeded BALLDONTLIE Provider row the syncs' findings are raised under (#3406), read once the database is set up. */
let PROVIDER_ROW_ID: string;

// #435 — scores land only in rounds an admin scheduled, so each event gets the four-round
// schedule an admin-created event starts with.

/** The event's four rounds, a day apart, in its one slot (#2006), of 18 holes each (#2047). */
async function addFourRounds(prisma: ReturnType<typeof getPrisma>, sportEventId: string): Promise<void> {
  const sportEventSlotId = await oneEventSlotId(prisma, sportEventId);
  await setEventSlotPeriods(prisma, sportEventId, { unit: PeriodUnit.HOLE, count: 18 });
  await prisma.sportEventRound.createMany({
    data: [1, 2, 3, 4].map((roundNumber) => ({ sportEventId, sportEventSlotId, roundNumber, scheduledDate: new Date(Date.UTC(2026, 4, 6 + roundNumber, 12)) })),
  });
}

/** The golfer's rounds as stored: their side results in the rounds' FIELD Games, in round order. */
async function roundsOf(sportEventParticipantId: string) {
  const results = await getPrisma().sportEventRoundMatchGameSideResult.findMany({
    where: { side: { sportEventParticipantId } },
    select: { score: true, scoreToPar: true, periodsCompleted: true, status: true, game: { select: { match: { select: { sportEventRound: { select: { roundNumber: true } } } } } } },
  });
  return results
    .map(({ game, ...result }) => ({ roundNumber: game.match.sportEventRound.roundNumber, ...result }))
    .sort((left, right) => left.roundNumber - right.roundNumber);
}

beforeAll(async () => { await setupIntegrationTests(); PROVIDER_ROW_ID = await providerRowIdOf(ProviderCode.BALLDONTLIE); });
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

describe('pool-master-eux.2: Golf participant standing persistence', () => {
  it('persists round thru and one standing row per event participant', async () => {
    const prisma = getPrisma();

    await prisma.sport.upsert({
      where: { sport: Sport.GOLF },
      create: {
        sport: Sport.GOLF,
        ...sportRowKeys(Sport.GOLF),
      },
      update: {},
    });
    const participant = await prisma.sportLeagueParticipant.create({
      data: {
        sportLeagueId: await fixtureTourId(prisma),
        name: 'Golf Standing Player',
        participantType: 'INDIVIDUAL',
        status: 'ACTIVE',
      },
    });
    await prisma.sportLeagueParticipantProviderMapping.create({
      data: {
        participantId: participant.id,
        sportLeagueId: participant.sportLeagueId,
        providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'INDIVIDUAL',
        externalId: 'golf-standing-player-1',
      },
    });
    const event = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: 'Golf Standing Invitational', status: 'IN_PROGRESS', slots: [{ startsAt: new Date('2026-05-07T12:00:00.000Z'), endsAt: new Date('2026-05-10T22:00:00.000Z') }] });
    await addFourRounds(prisma, event.id);
    await mapEventToProvider(prisma, event.id, { providerCode: ProviderCode.BALLDONTLIE, externalId: 'golf-standing-event-1' });
    const sportEventParticipant = await prisma.sportEventParticipant.create({
      data: {
        sportEventId: event.id,
        participantId: participant.id,
      },
    });

    const persisted = await publishLinked(
      {
        category: 'GOLF',
        notStartedExternalIds: [],
        failedRows: [],
        externalEventId: 'golf-standing-event-1',
        rounds: [
          {
            participantExternalId: 'golf-standing-player-1',
            round: 1,
            strokes: 68,
            scoreToPar: -4,
            status: 'FINISHED',
          },
          {
            participantExternalId: 'golf-standing-player-1',
            round: 2,
            strokes: 33,
            scoreToPar: -3,
            thru: 9,
            status: null,
          },
        ],
      },
      { years: integrationAdapters().championshipYears, now: () => new Date(),
        ports: integrationAdapters(),
        providerCode: ProviderCode.BALLDONTLIE, providerRowId: PROVIDER_ROW_ID, domainEvents: testDomainEvents(),
        scoringFamilyForEvent, findings: integrationSyncFindings(), derivations: integrationEventDerivations(),
      },
    );

    expect(persisted).toMatchObject({
      updatesReturned: 2,
      updatesPersisted: 2,
      updatesSkipped: 0,
      writeDiagnostics: {
        summary: {
          total: 3,
          unchanged: 0,
          created: 3,
          updated: 0,
          deleted: 0,
        },
      },
    });

    // Each round is the golfer's side result in that round's FIELD Game (#2008); a finished round
    // with no thru sent counts every hole its slot gives a round.
    await expect(roundsOf(sportEventParticipant.id)).resolves.toEqual([
      { roundNumber: 1, score: 68, scoreToPar: -4, periodsCompleted: 18, status: 'FINISHED' },
      { roundNumber: 2, score: 33, scoreToPar: -3, periodsCompleted: 9, status: null },
    ]);
    // The standing's holes thru is the current round's, read off it, never stored.
    await expect(prisma.sportEventParticipantStanding.findUniqueOrThrow({ where: { sportEventParticipantId: sportEventParticipant.id } }))
      .resolves.toMatchObject({ status: 'IN_PROGRESS', scoreToPar: -7, total: 101 });
    // One standing per event participant, enforced by the core table.
    await expect(secondParticipantStanding(prisma, sportEventParticipant.id)).rejects.toThrow();
  });
});

// Live-score persistence through `publishLiveScoreUpdate`, against real rows. Each golfer's round
// lands as their side result in the round's FIELD Game (#2008); their standing, with its totals,
// is recomputed with it.
describe('Golf live-score persistence', () => {
  const PROVIDER = ProviderCode.BALLDONTLIE;

  async function createLiveField(suffix: string, golferKeys: string[]) {
    const prisma = getPrisma();
    await prisma.sport.upsert({
      where: { sport: Sport.GOLF },
      create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
      update: {},
    });
    const createEvent = async (tag: string) => {
      const row = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: `Live ${suffix} ${tag}`, status: 'IN_PROGRESS', slots: [{ startsAt: new Date('2026-05-07T12:00:00.000Z') }] });
      await addFourRounds(prisma, row.id);
      return row;
    };
    const [created, otherEvent] = [await createEvent('a'), await createEvent('b')];
    // Only the named event is the provider's, so scoping to it is observable.
    const event = { ...created, externalId: `live-${suffix}-${created.id}` };
    await mapEventToProvider(prisma, event.id, { providerCode: PROVIDER, externalId: event.externalId });
    const sepByKey = new Map<string, string>();
    const otherSepByKey = new Map<string, string>();
    for (const key of golferKeys) {
      const externalId = `${suffix}-${key}`;
      const participant = await prisma.sportLeagueParticipant.create({
        data: { sportLeagueId: await fixtureTourId(prisma), name: `Golfer ${externalId}`, participantType: 'INDIVIDUAL' },
      });
      await prisma.sportLeagueParticipantProviderMapping.create({
        data: { participantId: participant.id, sportLeagueId: participant.sportLeagueId, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'INDIVIDUAL', externalId },
      });
      // The same golfer is also in a second event, so scoping to the named event is observable.
      sepByKey.set(key, (await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id } })).id);
      otherSepByKey.set(key, (await prisma.sportEventParticipant.create({ data: { sportEventId: otherEvent.id, participantId: participant.id } })).id);
    }
    return { event, sepByKey, otherSepByKey };
  }

  async function standingOf(sportEventParticipantId: string) {
    return getPrisma().sportEventParticipantStanding.findUnique({ where: { sportEventParticipantId } });
  }

  it('writes each round and standing only for the named event', async () => {
    const { event, sepByKey, otherSepByKey } = await createLiveField('scoped', ['rory', 'tiger']);

    const persisted = await publishLinked({
      category: 'GOLF',
      notStartedExternalIds: [],
      failedRows: [],
      externalEventId: event.externalId,
      rounds: [
        { participantExternalId: 'scoped-rory', round: 1, strokes: 70, scoreToPar: -2, status: 'FINISHED' },
        { participantExternalId: 'scoped-tiger', round: 1, strokes: 37, scoreToPar: 1, thru: 9, status: null },
      ],
    }, { years: integrationAdapters().championshipYears, now: () => new Date(), ports: integrationAdapters(), providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, domainEvents: testDomainEvents(), scoringFamilyForEvent, findings: integrationSyncFindings(), derivations: integrationEventDerivations() });

    expect(persisted).toMatchObject({ updatesReturned: 2, updatesPersisted: 2, updatesSkipped: 0 });
    expect(await standingOf(expectDefined(sepByKey.get('rory')))).toMatchObject({
      status: 'COMPLETE',
      scoreToPar: -2,
      total: 70,
    });
    expect(await standingOf(expectDefined(sepByKey.get('tiger')))).toMatchObject({
      status: 'IN_PROGRESS',
      scoreToPar: 1,
      total: 37,
    });
    expect(await getPrisma().sportEventRoundMatchSide.count({
      where: { sportEventParticipantId: { in: [...otherSepByKey.values()] } },
    })).toBe(0);
  });

  it('records non-finishers as WITHDRAWN and a missed cut as ELIMINATED on the cross-sport standing', async () => {
    const { event, sepByKey } = await createLiveField('status', ['dnf', 'dsq', 'cut']);

    await publishLinked({
      category: 'GOLF',
      notStartedExternalIds: [],
      failedRows: [],
      externalEventId: event.externalId,
      rounds: [
        { participantExternalId: 'status-dnf', round: 1, strokes: 75, scoreToPar: 3, status: 'DID_NOT_FINISH' },
        { participantExternalId: 'status-dsq', round: 1, strokes: 75, scoreToPar: 3, status: 'DISQUALIFIED' },
        { participantExternalId: 'status-cut', round: 1, strokes: 78, scoreToPar: 6, status: 'FINISHED', missedCut: true },
      ],
    }, { years: integrationAdapters().championshipYears, now: () => new Date(), ports: integrationAdapters(), providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, domainEvents: testDomainEvents(), scoringFamilyForEvent, findings: integrationSyncFindings(), derivations: integrationEventDerivations() });

    expect((await standingOf(expectDefined(sepByKey.get('dnf'))))?.status).toBe('WITHDRAWN');
    expect((await standingOf(expectDefined(sepByKey.get('dsq'))))?.status).toBe('WITHDRAWN');
    expect((await standingOf(expectDefined(sepByKey.get('cut'))))?.status).toBe('ELIMINATED');
  });

  it('reports an identical second poll as unchanged rows, not fresh writes', async () => {
    const { event } = await createLiveField('idempotent', ['rory']);
    const result = {
      category: 'GOLF' as const,
      notStartedExternalIds: [],
      failedRows: [],
      externalEventId: event.externalId,
      rounds: [{ participantExternalId: 'idempotent-rory', round: 1, strokes: 34, scoreToPar: -2, thru: 9, status: null }],
    };
    const deps = { years: integrationAdapters().championshipYears, ports: integrationAdapters(), providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, domainEvents: testDomainEvents(), scoringFamilyForEvent, findings: integrationSyncFindings(), derivations: integrationEventDerivations(), now: () => new Date() };

    await publishLinked(result, deps);
    const second = await publishLinked(result, deps);

    expect(second.writeDiagnostics.summary).toEqual({ total: 2, unchanged: 2, created: 0, updated: 0, deleted: 0 });
    expect(second.writeDiagnostics.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({
        entityType: 'SportEventRoundMatchGameSideResult',
        disposition: 'UNCHANGED',
        after: expect.objectContaining({ scoreToPar: -2, thru: 9 }),
      }),
      expect.objectContaining({
        entityType: 'SportEventParticipantStanding',
        disposition: 'UNCHANGED',
        after: expect.objectContaining({ eventScoreToPar: -2, eventStrokes: 34 }),
      }),
    ]));
  });

  it('writes the feed\'s first round score to an event still scheduled and starts its slot and the event in the same publish, with no refresh job, since that score is what starts the event (#2013, #3111)', async () => {
    const { event, sepByKey } = await createLiveField('first-score', ['rory']);
    await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: 'SCHEDULED', autoLifecycleEnabled: true } });

    const persisted = await publishLinked({
      category: 'GOLF',
      notStartedExternalIds: [],
      failedRows: [],
      externalEventId: event.externalId,
      rounds: [{ participantExternalId: 'first-score-rory', round: 1, strokes: 70, scoreToPar: -2, status: 'FINISHED' }],
    }, { years: integrationAdapters().championshipYears, now: () => new Date(), ports: integrationAdapters(), providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, domainEvents: testDomainEvents(), scoringFamilyForEvent, findings: integrationSyncFindings(), derivations: integrationEventDerivations() });

    expect(persisted).toMatchObject({ updatesReturned: 1, updatesPersisted: 1, updatesSkipped: 0 });
    expect(await standingOf(expectDefined(sepByKey.get('rory')))).not.toBeNull();
    const slot = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { seasonSlot: { select: { status: true } } } });
    expect(slot.seasonSlot.status).toBe(SeasonSlotStatus.IN_PROGRESS);
    await expect(getPrisma().sportEvent.findUniqueOrThrow({ where: { id: event.id }, select: { status: true } })).resolves.toEqual({ status: SportEventStatus.IN_PROGRESS });
  });

  it.each(['DRAFT', 'COMPLETED', 'CANCELLED'] as const)(
    'writes no round or standing to a %s event, since live scores are accepted only while an event is scheduled or in progress',
    async (status) => {
      const { event, sepByKey } = await createLiveField(`closed-${status.toLowerCase()}`, ['rory']);
      await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status } });

      const persisted = await publishLinked({
        category: 'GOLF',
        notStartedExternalIds: [],
        failedRows: [],
        externalEventId: event.externalId,
        rounds: [{ participantExternalId: `closed-${status.toLowerCase()}-rory`, round: 1, strokes: 70, scoreToPar: -2, status: 'FINISHED' }],
      }, { years: integrationAdapters().championshipYears, now: () => new Date(), ports: integrationAdapters(), providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, domainEvents: testDomainEvents(), scoringFamilyForEvent, findings: integrationSyncFindings(), derivations: integrationEventDerivations() });

      expect(persisted).toMatchObject({ updatesReturned: 1, updatesPersisted: 0, updatesSkipped: 1 });
      expect(await getPrisma().sportEventRoundMatchGameSideResult.count({
        where: { game: { sportEventId: event.id } },
      })).toBe(0);
      expect(await standingOf(expectDefined(sepByKey.get('rory')))).toBeNull();
    },
  );

  it('writes nothing for a round the provider sent without strokes', async () => {
    const { event, sepByKey } = await createLiveField('nostrokes', ['rory']);

    const persisted = await publishLinked({
      category: 'GOLF',
      notStartedExternalIds: [],
      failedRows: [],
      externalEventId: event.externalId,
      rounds: [{ participantExternalId: 'nostrokes-rory', round: 1, strokes: null, scoreToPar: -2, status: null }],
    }, { years: integrationAdapters().championshipYears, now: () => new Date(), ports: integrationAdapters(), providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, domainEvents: testDomainEvents(), scoringFamilyForEvent, findings: integrationSyncFindings(), derivations: integrationEventDerivations() });

    expect(persisted).toMatchObject({ updatesReturned: 1, updatesPersisted: 0, updatesSkipped: 1 });
    expect(await getPrisma().sportEventRoundMatchGameSideResult.count({
      where: { game: { sportEventId: event.id } },
    })).toBe(0);
    expect(await standingOf(expectDefined(sepByKey.get('rory')))).toBeNull();
  });

  it('skips a round whose provider id maps to no participant, and persists the rest', async () => {
    const { event } = await createLiveField('unmapped', ['rory']);

    const persisted = await publishLinked({
      category: 'GOLF',
      notStartedExternalIds: [],
      failedRows: [],
      externalEventId: event.externalId,
      rounds: [
        { participantExternalId: 'unmapped-rory', round: 1, strokes: 70, scoreToPar: -2, status: 'FINISHED' },
        { participantExternalId: 'nobody-we-know', round: 1, strokes: 80, scoreToPar: 8, status: 'FINISHED' },
      ],
    }, { years: integrationAdapters().championshipYears, now: () => new Date(), ports: integrationAdapters(), providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, domainEvents: testDomainEvents(), scoringFamilyForEvent, findings: integrationSyncFindings(), derivations: integrationEventDerivations() });

    expect(persisted).toMatchObject({ updatesReturned: 2, updatesPersisted: 1, updatesSkipped: 1 });
    expect(await getPrisma().sportEventRoundMatchGameSideResult.count({
      where: { game: { sportEventId: event.id } },
    })).toBe(1);
  });
});
