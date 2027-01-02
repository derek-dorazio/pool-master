import { DomainEventType } from '../../../packages/core-api/src/modules/domain-events';
import { NO_STANDING_OVERRIDES, factAt, standingOverrideOn } from '../../support/standing-overrides';
import { ADMIN_SOURCE as ROOT_ADMIN, ADMIN_SOURCE } from '../../support/fed-facts';
import { calledVia, viaAdmin, viaJobHandler, adminStart } from '../../support/in-memory-background-jobs';
import { EventWrite } from '../../../packages/core-api/src/modules/events/event-derivations';
import { AdminOverrideFact, AdminOverrideKind, MatchStatus, PeriodUnit, Sport, SportEventParticipantStatus, ProviderCode, type StandingAdminOverride, AutoWriteFlag } from '@poolmaster/shared/domain';
import { StrokePlayResultService, type GolfRoundScorePatch, type StrokePlayResultServiceDeps } from '../../../packages/core-api/src/modules/scoring-families/stroke-play/stroke-play-result-service';
import { scoringFamilyDefinitions } from '../../support/scoring-family-definitions';
import { InMemorySportEvents } from '../../support/in-memory-sport-events';
import { fakeLogger } from '../../support/fake-logger';
import { eventLiveStandingsJob } from '../../support/live-standings-jobs';
import { RecordingDomainEvents } from '../../support/recording-domain-events';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { NO_SETTLED_SLOTS } from '../../support/no-settled-slots';
import { expectDefined } from '../../support/expect-defined';
import { recordingDerivations } from '../../support/event-derivations';
import { testEventResults } from '../../support/event-results';
import { UNCONTENDED_EVENT_ROWS } from '../../support/in-memory-sport-events';
import type { GolfRoundUpdate } from '@poolmaster/shared/dto';

/** A test participant's id, fixed by its name, so a row names it by id as the feed does (#2114). */
const idOf = (name: string): string => `participant-${name.toLowerCase().replace(/\s+/g, '-')}`;

// Stroke-play results against an in-memory store (#2008): a golfer's round is their side result in
// the round's FIELD Game, and their standing carries the event totals and the rank. How a
// correction merges, how a standing is totalled and ranked, and what the sync writes. The writes
// against Postgres are in golf-round-scores.integration.

const SCHEDULED = new Date('2026-06-04T12:00:00.000Z');

/** A golf event with `rounds` Round rows (four unless given) of `holes` holes, a day apart from SCHEDULED, and two golfers. */
function setup({ rounds = 4, holes, ...eventOverrides }: { rounds?: number; holes?: number; sport?: Sport } = {}, now?: () => Date, onDerive?: (store: InMemorySportEvents) => unknown) {
  const store = new InMemorySportEvents();
  const sport = store.addSport(Sport.GOLF);
  const event = store.addEvent({ providerRef: { providerCode: ProviderCode.BALLDONTLIE, externalId: 'golf-event-1' }, ...eventOverrides });
  // The uploads and test-data corrections below are a test event's: its places are worked out from to par.
  store.eventSlotOf(event.id, { isTestData: true });
  // A round takes its slot's hole count when it is made, so the count is set first.
  if (holes !== undefined) store.slotPeriods.set(store.eventSlotOf(event.id).id, { unit: PeriodUnit.HOLE, count: holes });
  void store.addRounds(event.id, Array.from({ length: rounds }, (_, index) => ({ roundNumber: index + 1, scheduledDate: new Date(SCHEDULED.getTime() + index * 24 * 60 * 60 * 1000) })));
  const ana = store.addParticipant(sport.id, 'Ana Park', { id: idOf('Ana Park'), externalId: 'ext-ana' });
  const ben = store.addParticipant(sport.id, 'Ben Cole', { id: idOf('Ben Cole') });
  const anaEntry = store.addToField(event.id, ana.id);
  const benEntry = store.addToField(event.id, ben.id);
  const domainEvents = new RecordingDomainEvents();
  const fieldGames = store.fieldGameRepo();
  // The writes' result changes reach the results step (#3113), which raises them over the recording.
  const derivations = recordingDerivations(() => onDerive?.(store), { results: testEventResults(domainEvents, store.sportEventRepo()) });
  const service = calledVia(new StrokePlayResultService({ overrides: NO_STANDING_OVERRIDES, derivations, ...NO_SETTLED_SLOTS,
    events: store.sportEventRepo(),
    rounds: store.roundRepo(),
    field: store.fieldRepo(),
    mappings: store.mappingRepo(),
    fieldGames,
    scoringFamilyDefinitions,
    ...UNCONTENDED_EVENT_ROWS,
    now: now ?? (() => new Date()),
  }), viaAdmin(), { persistRoundUpdatesForSportEvent: viaJobHandler });
  return { store, service, event, anaEntry, benEntry, sport, domainEvents, fieldGames, derivations };
}

/** A golfer's rounds as stored: their side results in the event's FIELD Games, in round order. */
const roundsOf = (store: InMemorySportEvents, entryId: string) => store.fieldSideRows
  .filter((row) => row.sportEventParticipantId === entryId)
  .sort((left, right) => left.roundNumber - right.roundNumber)
  .map(({ roundNumber, score, scoreToPar, periodsCompleted, status, gameStatus, gameCompletedAt }) => ({ roundNumber, score, scoreToPar, periodsCompleted, status, gameStatus, gameCompletedAt }));

const standingOf = (store: InMemorySportEvents, entryId: string) => store.standingRows.find((row) => row.sportEventParticipantId === entryId);

const row = (overrides = {}) => ({ strokes: 70, scoreToPar: -2, thru: 18, status: 'FINISHED' as const, ...overrides });

/** Golfers' rounds entered as a root admin's corrections enter them, one golfer at a time (a test event's whole rounds come from its loaded documents, #3290). */
async function enterRound(store: InMemorySportEvents, service: Pick<StrokePlayResultService, 'updateRoundScore'>, sportEventId: string, roundNumber: number, rows: ReadonlyArray<{ participantId: string } & GolfRoundScorePatch>): Promise<void> {
  const field = await store.fieldRepo().findBySportEvent(sportEventId);
  for (const { participantId, ...patch } of rows) {
    await service.updateRoundScore(sportEventId, roundNumber, expectDefined(field.find((entry) => entry.participantId === participantId), `${participantId} on the field`).id, patch, ADMIN_SOURCE);
  }
}

describe('StrokePlayResultService — events of another scoring family', () => {
  it('refuses a golfer\'s round for a horse racing event with 422 EVENT_SCORING_FAMILY_MISMATCH, writing no golf round', async () => {
    const { store, service, event, anaEntry } = setup({ sport: Sport.HORSE_RACING });
    const mismatch = { code: 'EVENT_SCORING_FAMILY_MISMATCH' };

    await expect(service.updateRoundScore(event.id, 1, anaEntry.id, { strokes: 70, scoreToPar: -2 }, ADMIN_SOURCE)).rejects.toMatchObject(mismatch);
    expect(store.fieldSideRows).toEqual([]);
  });
});

describe('StrokePlayResultService — a golfer\'s rounds', () => {
  it('stores each golfer\'s round on its FIELD Game, and totals each standing over their rounds', async () => {
    const { store, service, event, anaEntry } = setup();

    await enterRound(store, service, event.id, 1, [{ participantId: idOf('Ana Park'), ...row() }]);
    await enterRound(store, service, event.id, 2, [{ participantId: idOf('Ana Park'), ...row({ strokes: 68, scoreToPar: -4, status: null, thru: 9 }) }]);

    expect(roundsOf(store, anaEntry.id)).toEqual([
      expect.objectContaining({ roundNumber: 1, score: 70, scoreToPar: -2, periodsCompleted: 18, status: 'FINISHED' }),
      expect.objectContaining({ roundNumber: 2, score: 68, scoreToPar: -4, periodsCompleted: 9, status: null }),
    ]);
    expect(standingOf(store, anaEntry.id)).toMatchObject({ status: 'IN_PROGRESS', scoreToPar: -6, total: 138 });
  });

  it('marks a golfer who missed the cut ELIMINATED on the standing, with the round itself finished', async () => {
    const { service, store, event, anaEntry } = setup();

    await enterRound(store, service, event.id, 1, [{ participantId: idOf('Ana Park'), ...row({ status: 'FINISHED', missedCut: true }) }]);

    expect(standingOf(store, anaEntry.id)?.status).toBe('ELIMINATED');
    expect(roundsOf(store, anaEntry.id)).toEqual([expect.objectContaining({ status: 'FINISHED' })]);
  });

  it('keeps a round\'s Game in progress while any golfer in it is on the course, and completes it at the latest finish sent once every golfer has finished', async () => {
    const { service, store, event, anaEntry, benEntry } = setup();

    await enterRound(store, service, event.id, 1, [
      { participantId: idOf('Ana Park'), ...row({ completedAt: '2026-06-04T17:00:00.000Z' }) },
      { participantId: idOf('Ben Cole'), ...row({ status: null, thru: 12 }) },
    ]);
    expect(roundsOf(store, anaEntry.id)).toEqual([expect.objectContaining({ gameStatus: 'IN_PROGRESS', gameCompletedAt: null })]);

    await enterRound(store, service, event.id, 1, [{ participantId: idOf('Ben Cole'), ...row({ completedAt: '2026-06-04T18:30:00.000Z' }) }]);
    expect(roundsOf(store, benEntry.id)).toEqual([expect.objectContaining({ gameStatus: 'COMPLETED', gameCompletedAt: new Date('2026-06-04T18:30:00.000Z') })]);
  });
});

describe('StrokePlayResultService — the event\'s derivation (#3111)', () => {
  it('derives the event once after each golfer\'s round, after the round is stored, and nothing for a refused one', async () => {
    const storedAtDerive: Array<number | null> = [];
    const { service, event, anaEntry, derivations } = setup({}, undefined, (store) => storedAtDerive.push(roundsOf(store, anaEntry.id)[0]?.score ?? null));

    await expect(service.updateRoundScore(event.id, 5, anaEntry.id, { strokes: 70, scoreToPar: -2 }, ADMIN_SOURCE)).rejects.toMatchObject({ code: 'ROUND_BEYOND_SCHEDULE' });
    expect(derivations.derived).toEqual([]);

    await service.updateRoundScore(event.id, 1, anaEntry.id, row(), ADMIN_SOURCE);
    await service.updateRoundScore(event.id, 1, anaEntry.id, { strokes: 73, scoreToPar: 1 }, ADMIN_SOURCE);
    expect(derivations.derived).toEqual([event.id, event.id]);
    expect(storedAtDerive).toEqual([70, 73]);
    // Each writes the round's Game status, so each derives the event's locks and statuses (#3117).
    expect(derivations.calls.map((call) => call.wrote)).toEqual([[EventWrite.MATCH_STATUS_MOVED], [EventWrite.MATCH_STATUS_MOVED]]);
  });
});

describe('StrokePlayResultService — round completion', () => {
  it('completes a round\'s Game at the time of the write when every golfer has finished and none sent a finish time, and stores a round sent with no holes as played through its slot\'s 18', async () => {
    const asOf = new Date('2026-06-04T20:00:00.000Z');
    const { service, store, event, anaEntry } = setup({ holes: 18 }, () => asOf);

    await enterRound(store, service, event.id, 1, [
      { participantId: idOf('Ana Park'), strokes: 70, scoreToPar: -2, status: 'FINISHED' },
      { participantId: idOf('Ben Cole'), ...row() },
    ]);

    expect(roundsOf(store, anaEntry.id)).toEqual([expect.objectContaining({ periodsCompleted: 18, gameStatus: 'COMPLETED', gameCompletedAt: asOf })]);
  });
});

describe('StrokePlayResultService — single-cell correction', () => {
  it('a correction that sends strokes and to par updates the round and the event to-par, and states no place', async () => {
    const { service, store, event, anaEntry, benEntry } = setup();
    await enterRound(store, service, event.id, 1, [
      { participantId: idOf('Ana Park'), ...row({ strokes: 70, scoreToPar: -2 }) },
      { participantId: idOf('Ben Cole'), ...row({ strokes: 71, scoreToPar: -1 }) },
    ]);

    await service.updateRoundScore(event.id, 1, anaEntry.id, { strokes: 73, scoreToPar: 1 }, ADMIN_SOURCE);

    expect(roundsOf(store, anaEntry.id)).toEqual([expect.objectContaining({ status: 'FINISHED', score: 73, scoreToPar: 1, periodsCompleted: 18 })]);
    expect([benEntry.id, anaEntry.id].map((id) => standingOf(store, id)))
      .toEqual([
        expect.objectContaining({ position: null, total: 71, scoreToPar: -1 }),
        expect.objectContaining({ position: null, total: 73, scoreToPar: 1 }),
      ]);
  });

  it('a correction that finishes the round\'s last golfer completes the round\'s Game at the finish time it sends', async () => {
    const { service, store, event, anaEntry, benEntry } = setup();
    await enterRound(store, service, event.id, 1, [
      { participantId: idOf('Ana Park'), ...row({ completedAt: '2026-06-04T17:00:00.000Z' }) },
      { participantId: idOf('Ben Cole'), ...row({ status: null, thru: 12 }) },
    ]);

    await service.updateRoundScore(event.id, 1, benEntry.id, { thru: 18, status: 'FINISHED', completedAt: '2026-06-04T18:45:00.000Z' }, ADMIN_SOURCE);

    expect(roundsOf(store, anaEntry.id)).toEqual([expect.objectContaining({ gameStatus: 'COMPLETED', gameCompletedAt: new Date('2026-06-04T18:45:00.000Z') })]);
  });

  it('refuses a field row that is not on this event with 404 EVENT_PARTICIPANT_NOT_FOUND', async () => {
    const { service, event } = setup();

    await expect(service.updateRoundScore(event.id, 1, 'missing', { strokes: 70 }, ADMIN_SOURCE))
      .rejects.toMatchObject({ code: 'EVENT_PARTICIPANT_NOT_FOUND' });
  });

  // #398 — the server never fills in strokes or to par (#116), so a correction that would
  // create a golfer's round must carry both.
  it.each([
    ['thru only', { thru: 9 }],
    ['status only', { status: 'FINISHED' as const }],
    ['strokes without to par', { strokes: 70 }],
    ['to par without strokes', { scoreToPar: -2 }],
  ])('refuses a correction with %s for a golfer with no stored round with 422 ROUND_VALUES_REQUIRED, writing nothing', async (_label, patch) => {
    const { store, service, event, anaEntry } = setup();

    await expect(service.updateRoundScore(event.id, 1, anaEntry.id, patch, ADMIN_SOURCE))
      .rejects.toMatchObject({ code: 'ROUND_VALUES_REQUIRED' });
    expect(store.roundRows).toHaveLength(4);
    expect(store.fieldSideRows).toEqual([]);
  });

  it('a correction with strokes and to par for a golfer with no stored round creates the round with exactly those values', async () => {
    const { store, service, event, anaEntry } = setup();

    await service.updateRoundScore(event.id, 1, anaEntry.id, { strokes: 71, scoreToPar: -1 }, ADMIN_SOURCE);

    expect(roundsOf(store, anaEntry.id)).toEqual([expect.objectContaining({ status: null, score: 71, scoreToPar: -1, periodsCompleted: null })]);
  });
});

describe('StrokePlayResultService — an override\'s round, named by its Game side (#3284)', () => {
  const ADMIN_SOURCE = { kind: 'ADMIN', userId: 'root-admin', note: 'The card was signed for another score.' } as const;
  const WHEN = new Date('2026-06-04T20:00:00.000Z');

  /** The event with both golfers' round 1 stored, and the Game side that holds Ana's. */
  async function withRoundOne() {
    const fixture = setup();
    await enterRound(fixture.store, fixture.service, fixture.event.id, 1, [
      { participantId: idOf('Ana Park'), ...row({ strokes: 70, scoreToPar: -2 }) },
      { participantId: idOf('Ben Cole'), ...row({ strokes: 71, scoreToPar: -1 }) },
    ]);
    // A golf event's places are stated, by the feed or by a place entry: never worked out from a round entered by hand (#3870).
    await fixture.service.writePlace(fixture.event.id, fixture.anaEntry.id, { position: 1, displayPosition: '1' }, ADMIN_SOURCE, WHEN);
    await fixture.service.writePlace(fixture.event.id, fixture.benEntry.id, { position: 2, displayPosition: '2' }, ADMIN_SOURCE, WHEN);
    const side = expectDefined(fixture.store.fieldSideRows.find((each) => each.sportEventParticipantId === fixture.anaEntry.id), 'Ana\'s round 1');
    return { ...fixture, at: { gameId: side.gameId, sideNumber: side.sideNumber } };
  }

  it('writes the round whole on the golfer the side holds; the standing\'s totals follow it, and the places stand as stated, since a root admin\'s round on a real event states no place (#3284)', async () => {
    const { service, store, event, anaEntry, benEntry, at } = await withRoundOne();

    await service.correctRound(event.id, at, { strokes: 73, scoreToPar: 1, thru: 18, status: 'FINISHED' }, ADMIN_SOURCE, WHEN);

    expect(roundsOf(store, anaEntry.id)).toEqual([expect.objectContaining({ score: 73, scoreToPar: 1, periodsCompleted: 18, status: 'FINISHED' })]);
    expect(standingOf(store, anaEntry.id)).toEqual(expect.objectContaining({ total: 73, scoreToPar: 1, position: 1 }));
    expect(standingOf(store, benEntry.id)).toEqual(expect.objectContaining({ position: 2 }));
    expect(roundsOf(store, benEntry.id)).toEqual([expect.objectContaining({ score: 71 })]);
  });

  it('clears the round for a null round, keeping the side\'s row with no strokes, to par, holes or status', async () => {
    const { service, store, event, anaEntry, at } = await withRoundOne();

    await service.correctRound(event.id, at, null, ADMIN_SOURCE, WHEN);

    expect(roundsOf(store, anaEntry.id)).toEqual([expect.objectContaining({ score: null, scoreToPar: null, periodsCompleted: null, status: null })]);
  });

  it('refuses a side the Game does not have with 404 EVENT_PARTICIPANT_NOT_FOUND, writing nothing', async () => {
    const { service, store, event, anaEntry, at } = await withRoundOne();

    await expect(service.correctRound(event.id, { ...at, sideNumber: 99 }, { strokes: 60, scoreToPar: -12, thru: 18, status: 'FINISHED' }, ADMIN_SOURCE, WHEN))
      .rejects.toMatchObject({ code: 'EVENT_PARTICIPANT_NOT_FOUND' });
    expect(roundsOf(store, anaEntry.id)).toEqual([expect.objectContaining({ score: 70 })]);
  });
});

// #375, #2008 — nothing is scored after the 18th hole of the event's last round. An admin cannot
// create a round the event does not have: its rounds are its Round rows.
describe('StrokePlayResultService — admin rounds are bounded by the event schedule', () => {
  it('refuses a single-cell correction for a round beyond the event\'s scheduled rounds with 422 ROUND_BEYOND_SCHEDULE, writing nothing', async () => {
    const { store, service, event, anaEntry } = setup();

    await expect(service.updateRoundScore(event.id, 5, anaEntry.id, { strokes: 70 }, ADMIN_SOURCE))
      .rejects.toMatchObject({ code: 'ROUND_BEYOND_SCHEDULE' });
    expect(store.roundRows).toHaveLength(4);
    expect(store.fieldSideRows).toEqual([]);
  });

  it('refuses holes completed past the round\'s last, its slot\'s 18, with 422 ROUND_THRU_BEYOND_HOLES, writing no score', async () => {
    const { store, service, event, anaEntry } = setup({ holes: 18 });

    await expect(service.updateRoundScore(event.id, 1, anaEntry.id, { strokes: 70, scoreToPar: -2, thru: 19 }, ADMIN_SOURCE))
      .rejects.toMatchObject({ code: 'ROUND_THRU_BEYOND_HOLES' });
    expect(store.fieldSideRows).toEqual([]);

    await service.updateRoundScore(event.id, 1, anaEntry.id, { strokes: 70, scoreToPar: -2, thru: 18 }, ADMIN_SOURCE);
    expect(roundsOf(store, anaEntry.id).map((round) => round.periodsCompleted)).toEqual([18]);
  });

  it('stores a finished round reported with no holes as played through every hole its slot gives a round, and leaves it unknown on a slot with no hole count', async () => {
    const { store, service, event, anaEntry } = setup({ holes: 9 });

    await service.updateRoundScore(event.id, 1, anaEntry.id, { strokes: 35, scoreToPar: -1, status: 'FINISHED' }, ADMIN_SOURCE);
    expect(roundsOf(store, anaEntry.id).map((round) => round.periodsCompleted)).toEqual([9]);

    const noHoles = setup();
    await noHoles.service.updateRoundScore(noHoles.event.id, 1, noHoles.anaEntry.id, { strokes: 35, scoreToPar: -1, status: 'FINISHED' }, ADMIN_SOURCE);
    expect(roundsOf(noHoles.store, noHoles.anaEntry.id).map((round) => round.periodsCompleted)).toEqual([null]);
  });

  it('still accepts the event\'s last scheduled round', async () => {
    const { store, service, event } = setup();

    await enterRound(store, service, event.id, 4, [{ participantId: idOf('Ana Park'), ...row() }]);

    expect(store.fieldSideRows).toHaveLength(1);
    expect(store.roundRows).toHaveLength(4);
  });

  it('refuses scores for an event with no rounds yet with 422 ROUND_BEYOND_SCHEDULE, creating none: rounds come only from its schedule', async () => {
    const { store, service, event } = setup({ rounds: 0 });

    await expect(enterRound(store, service, event.id, 1, [{ participantId: idOf('Ana Park'), ...row() }]))
      .rejects.toMatchObject({ code: 'ROUND_BEYOND_SCHEDULE' });
    expect(store.roundRows).toEqual([]);
  });
});

// #246 — event-side position: a test event's admin scores carry no feed place (#2352), so every
// score write re-ranks the whole event from its to-par, once, instead of each reader deriving it.
// #118, #435 — a playoff is not a round. Provider sync writes only the event's own rounds, so a
// stray round 5 from a feed never becomes a fifth round or moves anyone's 72-hole score.
describe('StrokePlayResultService — provider sync', () => {
  async function syncSetup(overrides: StrokePlayResultServiceDeps['overrides'] = NO_STANDING_OVERRIDES) {
    const store = new InMemorySportEvents();
    const sport = store.addSport(Sport.GOLF);
    const event = store.addEvent({ providerRef: { providerCode: ProviderCode.BALLDONTLIE, externalId: 'golf-event-1' } });
    const ana = store.addParticipant(sport.id, 'Ana Park', { id: idOf('Ana Park') });
    const ben = store.addParticipant(sport.id, 'Ben Cole', { id: idOf('Ben Cole') });
    const anaEntry = store.addToField(event.id, ana.id);
    const benEntry = store.addToField(event.id, ben.id);
    const mappedAt = new Date('2026-06-01T12:00:00.000Z');
    await store.mappingRepo().bind({ providerId: BALLDONTLIE_TEST_PROVIDER_ID, externalId: 'ext-ana', participantId: ana.id, sportLeagueId: ana.sportLeagueId, participantType: 'INDIVIDUAL', mappedAt });
    await store.mappingRepo().bind({ providerId: BALLDONTLIE_TEST_PROVIDER_ID, externalId: 'ext-ben', participantId: ben.id, sportLeagueId: ben.sportLeagueId, participantType: 'INDIVIDUAL', mappedAt });
    const logger = fakeLogger();
    const fieldGames = store.fieldGameRepo();
    const derivations = recordingDerivations();
    const service = calledVia(new StrokePlayResultService({ overrides, derivations, now: () => new Date(), ...NO_SETTLED_SLOTS, ...UNCONTENDED_EVENT_ROWS,
      events: store.sportEventRepo(),
      rounds: store.roundRepo(),
      field: store.fieldRepo(),
      mappings: store.mappingRepo(),
      fieldGames,
      scoringFamilyDefinitions,
      logger,
    }), viaAdmin(), { persistRoundUpdatesForSportEvent: viaJobHandler });
    return { store, service, event, anaEntry, benEntry, logger, fieldGames, derivations, sport };
  }

  const update = (participantExternalId: string, round: number, scoreToPar: number) => ({
    participantExternalId, round, strokes: 72 + scoreToPar, scoreToPar, thru: 18, status: 'FINISHED' as const,
  });
  const fourRounds = [1, 2, 3, 4].map((roundNumber) => ({ roundNumber, scheduledDate: SCHEDULED }));

  const positions = (store: InMemorySportEvents) =>
    Object.fromEntries(store.standingRows.map((standing) => [standing.sportEventParticipantId, [standing.position, standing.displayPosition]]));

  it('ranks the field the feed sends lower-is-better with ties shown as "T", and re-ranks everyone when the feed changes one golfer', async () => {
    const sync = await syncSetup();
    await sync.store.addRounds(sync.event.id, fourRounds);
    const cara = sync.store.addParticipant(sync.sport.id, 'Cara Diaz', { id: idOf('Cara Diaz') });
    const caraEntry = sync.store.addToField(sync.event.id, cara.id);
    await sync.store.mappingRepo().bind({ providerId: BALLDONTLIE_TEST_PROVIDER_ID, externalId: 'ext-cara', participantId: cara.id, sportLeagueId: cara.sportLeagueId, participantType: 'INDIVIDUAL', mappedAt: new Date('2026-06-01T12:00:00.000Z') });

    await sync.service.persistRoundUpdatesForSportEvent(sync.event.id, [update('ext-ana', 1, -2), update('ext-ben', 1, -2), update('ext-cara', 1, 1)], ProviderCode.BALLDONTLIE);
    expect(positions(sync.store)).toEqual({ [sync.anaEntry.id]: [1, 'T1'], [sync.benEntry.id]: [1, 'T1'], [caraEntry.id]: [3, '3'] });

    // One golfer's new round moves the others: only Cara's score changes, every rank moves.
    await sync.service.persistRoundUpdatesForSportEvent(sync.event.id, [update('ext-cara', 1, -5)], ProviderCode.BALLDONTLIE);
    expect(positions(sync.store)).toEqual({ [caraEntry.id]: [1, '1'], [sync.anaEntry.id]: [2, 'T2'], [sync.benEntry.id]: [2, 'T2'] });
  });

  it('leaves a golfer the feed sends as missing the cut unranked, and ranks the rest without them', async () => {
    const sync = await syncSetup();
    await sync.store.addRounds(sync.event.id, fourRounds);

    await sync.service.persistRoundUpdatesForSportEvent(sync.event.id, [update('ext-ana', 1, 3), { ...update('ext-ben', 1, -4), missedCut: true }], ProviderCode.BALLDONTLIE);

    expect(positions(sync.store)).toEqual({ [sync.anaEntry.id]: [1, '1'], [sync.benEntry.id]: [null, null] });
  });

  /** A feed's round 1 for Ana, then a root admin's override standing on it with her round as the admin left it (#3284). */
  async function overriddenRoundSetup(kind: AdminOverrideKind, admin: { strokes: number; scoreToPar: number }) {
    const standing: StandingAdminOverride[] = [];
    const sync = await syncSetup({ standingOverridesToWrite: (_scope, facts) => Promise.resolve(standing.filter((each) => facts.includes(each.fact))) });
    await sync.store.addRounds(sync.event.id, fourRounds);
    await sync.service.persistRoundUpdatesForSportEvent(sync.event.id, [update('ext-ana', 1, -2)], ProviderCode.BALLDONTLIE);
    const side = expectDefined(sync.store.fieldSideRows.find((each) => each.sportEventParticipantId === sync.anaEntry.id && each.roundNumber === 1));
    Object.assign(side, { score: admin.strokes, scoreToPar: admin.scoreToPar });
    standing.push(standingOverrideOn('game-1', { id: 'override-round', kind, subjectId: side.sideResultId, ...factAt(AdminOverrideFact.STROKE_PLAY_ROUND) }));
    // The in-memory store replaces a row on each write: read Ana's round 1 as it stands.
    return { ...sync, roundOne: () => expectDefined(sync.store.fieldSideRows.find((each) => each.sideResultId === side.sideResultId)) };
  }

  it('keeps a root admin\'s corrected golf round the feed disagrees with, and raises the feed-disagrees flag on its override (#3284)', async () => {
    const { service, event, roundOne } = await overriddenRoundSetup(AdminOverrideKind.CORRECTION, { strokes: 69, scoreToPar: -3 });

    const result = await service.persistRoundUpdatesForSportEvent(event.id, [update('ext-ana', 1, -2)], ProviderCode.BALLDONTLIE);

    expect([roundOne().score, roundOne().scoreToPar]).toEqual([69, -3]);
    expect(result.overrideFlags).toEqual([{ overrideId: 'override-round', flag: AutoWriteFlag.FEED_DISAGREES }]);
    expect(result.closedOverrideIds).toEqual([]);
  });

  it('writes the feed\'s different round over a root admin\'s fill, closes the fill and raises the fill-replaced flag (#3284)', async () => {
    const { service, event, roundOne } = await overriddenRoundSetup(AdminOverrideKind.FILL, { strokes: 69, scoreToPar: -3 });

    const result = await service.persistRoundUpdatesForSportEvent(event.id, [update('ext-ana', 1, -1)], ProviderCode.BALLDONTLIE);

    expect([roundOne().score, roundOne().scoreToPar]).toEqual([71, -1]);
    expect(result.closedOverrideIds).toEqual(['override-round']);
    expect(result.overrideFlags).toEqual([{ overrideId: 'override-round', flag: AutoWriteFlag.FILL_REPLACED }]);
  });

  it('closes a root admin\'s correction once the feed sends the same round, writing nothing new (#3284)', async () => {
    const { service, event, roundOne } = await overriddenRoundSetup(AdminOverrideKind.CORRECTION, { strokes: 69, scoreToPar: -3 });

    const result = await service.persistRoundUpdatesForSportEvent(event.id, [update('ext-ana', 1, -3)], ProviderCode.BALLDONTLIE);

    expect([roundOne().score, roundOne().scoreToPar]).toEqual([69, -3]);
    expect(result.closedOverrideIds).toEqual(['override-round']);
    expect(result.overrideFlags).toEqual([]);
  });

  it('decides only the round an override holds: a golfer the tick adds and one already stored with none are written as the feed sends them (#3284)', async () => {
    const { service, store, event, benEntry, roundOne } = await overriddenRoundSetup(AdminOverrideKind.CORRECTION, { strokes: 69, scoreToPar: -3 });

    await service.persistRoundUpdatesForSportEvent(event.id, [update('ext-ana', 1, -2), update('ext-ben', 1, 0)], ProviderCode.BALLDONTLIE);
    const result = await service.persistRoundUpdatesForSportEvent(event.id, [update('ext-ana', 1, -2), update('ext-ben', 1, 1)], ProviderCode.BALLDONTLIE);

    expect([roundOne().score, roundOne().scoreToPar]).toEqual([69, -3]);
    expect(roundsOf(store, benEntry.id)).toEqual([expect.objectContaining({ score: 73, scoreToPar: 1 })]);
    expect(result.overrideFlags).toEqual([{ overrideId: 'override-round', flag: AutoWriteFlag.FEED_DISAGREES }]);
  });

  /** A feed's tick placing Ana first and Ben second, then a root admin's place override standing on Ana's row with her place as the admin left it (#3284). */
  async function placedSetup(kind: AdminOverrideKind, admin: { position: number; displayPosition: string }) {
    const standing: StandingAdminOverride[] = [];
    const sync = await syncSetup({ standingOverridesToWrite: (_scope, facts) => Promise.resolve(standing.filter((each) => facts.includes(each.fact))) });
    await sync.store.addRounds(sync.event.id, fourRounds);
    await sync.service.persistRoundUpdatesForSportEvent(sync.event.id, [placed('ext-ana', -4, 1), placed('ext-ben', -2, 2)], ProviderCode.BALLDONTLIE);
    Object.assign(expectDefined(standingOf(sync.store, sync.anaEntry.id)), admin);
    standing.push(standingOverrideOn(sync.anaEntry.id, { id: 'override-place', kind, subjectId: sync.anaEntry.id, ...factAt(AdminOverrideFact.FIELD_ROW_PLACE, { sportEventId: sync.event.id, sportEventParticipantId: sync.anaEntry.id }) }));
    // The in-memory store replaces a row on each write: read Ana's place as it stands.
    return { ...sync, anaPlace: () => { const { position, displayPosition } = expectDefined(standingOf(sync.store, sync.anaEntry.id)); return { position, displayPosition }; } };
  }
  it('counts the refused feed rounds that differ from the stored ones, a round not stored among them, the last of a golfer\'s round sent twice and no unmapped golfer, writing nothing (#3798)', async () => {
    const { store, service, event } = await syncSetup();
    await store.addRounds(event.id, fourRounds);
    await service.persistRoundUpdatesForSportEvent(event.id, [update('ext-ana', 1, -2), update('ext-ben', 1, 0)], ProviderCode.BALLDONTLIE);
    const stored = store.fieldSideRows.map((each) => ({ ...each }));

    await expect(service.countRoundsDiffering(event.id, [update('ext-ana', 1, -2), update('ext-ben', 1, 0)], ProviderCode.BALLDONTLIE)).resolves.toBe(0);
    await expect(service.countRoundsDiffering(event.id, [update('ext-ana', 1, -3), update('ext-ben', 1, 1), update('ext-ben', 1, 0), update('ext-ana', 2, -1)], ProviderCode.BALLDONTLIE)).resolves.toBe(2);
    await expect(service.countRoundsDiffering(event.id, [update('ext-nobody', 1, -1)], ProviderCode.BALLDONTLIE)).resolves.toBe(0);
    await expect(service.countRoundsDiffering(event.id, [], ProviderCode.BALLDONTLIE)).resolves.toBe(0);
    expect(store.fieldSideRows).toEqual(stored);
  });

  /** A golfer's round 1 with the place the feed states for them. */
  const placed = (participantExternalId: string, scoreToPar: number, position: number, tied = false) => ({ ...update(participantExternalId, 1, scoreToPar), place: { position, tied } });

  it('keeps a root admin\'s corrected place the feed states differently, and raises the feed-disagrees flag on its override (#3284)', async () => {
    const { service, event, anaPlace } = await placedSetup(AdminOverrideKind.CORRECTION, { position: 2, displayPosition: 'T2' });

    const result = await service.persistRoundUpdatesForSportEvent(event.id, [placed('ext-ana', -5, 1)], ProviderCode.BALLDONTLIE);

    expect(anaPlace()).toEqual({ position: 2, displayPosition: 'T2' });
    expect(result.overrideFlags).toEqual([{ overrideId: 'override-place', flag: AutoWriteFlag.FEED_DISAGREES }]);
    expect(result.closedOverrideIds).toEqual([]);
  });

  it('closes a root admin\'s corrected place once the feed states the same place, shown the same way (#3284)', async () => {
    const { service, event, anaPlace } = await placedSetup(AdminOverrideKind.CORRECTION, { position: 2, displayPosition: 'T2' });

    const result = await service.persistRoundUpdatesForSportEvent(event.id, [placed('ext-ana', -5, 2, true)], ProviderCode.BALLDONTLIE);

    expect(anaPlace()).toEqual({ position: 2, displayPosition: 'T2' });
    expect(result.closedOverrideIds).toEqual(['override-place']);
    expect(result.overrideFlags).toEqual([]);
  });

  it('writes the feed\'s stated place over a root admin\'s filled place, closes the fill and raises the fill-replaced flag (#3284)', async () => {
    const { service, event, anaPlace } = await placedSetup(AdminOverrideKind.FILL, { position: 3, displayPosition: '3' });

    const result = await service.persistRoundUpdatesForSportEvent(event.id, [placed('ext-ana', -5, 1)], ProviderCode.BALLDONTLIE);

    expect(anaPlace()).toEqual({ position: 1, displayPosition: '1' });
    expect(result.closedOverrideIds).toEqual(['override-place']);
    expect(result.overrideFlags).toEqual([{ overrideId: 'override-place', flag: AutoWriteFlag.FILL_REPLACED }]);
  });

  it('leaves a held place as entered on a feed tick that states no place for the golfer, deciding nothing on its override, while the totals move (#3284)', async () => {
    const { service, store, event, anaEntry, anaPlace } = await placedSetup(AdminOverrideKind.CORRECTION, { position: 2, displayPosition: 'T2' });

    const result = await service.persistRoundUpdatesForSportEvent(event.id, [update('ext-ana', 1, -6)], ProviderCode.BALLDONTLIE);

    expect(anaPlace()).toEqual({ position: 2, displayPosition: 'T2' });
    expect(expectDefined(standingOf(store, anaEntry.id)).scoreToPar).toBe(-6);
    expect([result.overrideFlags, result.closedOverrideIds]).toEqual([[], []]);
  });

  it('leaves a held place as entered when a root admin corrects another golfer\'s round, whose fed place stays too while their totals move (#3284)', async () => {
    const { service, store, event, anaEntry, benEntry, anaPlace } = await placedSetup(AdminOverrideKind.CORRECTION, { position: 2, displayPosition: 'T2' });

    await service.updateRoundScore(event.id, 1, benEntry.id, { strokes: 60, scoreToPar: -12 }, { kind: 'ADMIN', userId: 'admin-1', note: 'The card was signed for 60.' });

    expect(anaPlace()).toEqual({ position: 2, displayPosition: 'T2' });
    expect(expectDefined(standingOf(store, benEntry.id))).toMatchObject({ position: 2, displayPosition: '2', scoreToPar: -12 });
    expect(expectDefined(standingOf(store, anaEntry.id)).scoreToPar).toBe(-4);
  });

  it('keeps every place the feed stated when a root admin corrects one golfer\'s round on a synced event, working none out from to par (#3284)', async () => {
    const { service, store, event, anaEntry, benEntry } = await syncSetup();
    await store.addRounds(event.id, fourRounds);
    await service.persistRoundUpdatesForSportEvent(event.id, [placed('ext-ana', -4, 1), placed('ext-ben', -2, 2)], ProviderCode.BALLDONTLIE);
    const placeOf = (rowId: string) => { const { position, displayPosition } = expectDefined(standingOf(store, rowId)); return { position, displayPosition }; };

    await service.updateRoundScore(event.id, 1, benEntry.id, { strokes: 60, scoreToPar: -12 }, { kind: 'ADMIN', userId: 'admin-1', note: 'The card was signed for 60.' });

    expect([placeOf(anaEntry.id), placeOf(benEntry.id)]).toEqual([{ position: 1, displayPosition: '1' }, { position: 2, displayPosition: '2' }]);
    expect(expectDefined(standingOf(store, benEntry.id)).scoreToPar).toBe(-12);
  });

  it('writes a root admin\'s place on the golfer\'s standing, keeping its status and totals, clears it with a null, and refuses 409 EVENT_PLACE_NO_STANDING for a row with none (#3284)', async () => {
    const { service, store, event, anaEntry } = await placedSetup(AdminOverrideKind.CORRECTION, { position: 1, displayPosition: '1' });
    const before = expectDefined(standingOf(store, anaEntry.id));
    const admin = { kind: 'ADMIN' as const, userId: 'admin-1', note: 'Won the playoff.' };

    await service.writePlace(event.id, anaEntry.id, { position: 2, displayPosition: 'T2' }, admin, new Date());
    expect(expectDefined(standingOf(store, anaEntry.id))).toMatchObject({ position: 2, displayPosition: 'T2', status: before.status, total: before.total, scoreToPar: before.scoreToPar });
    await service.writePlace(event.id, anaEntry.id, null, admin, new Date());
    expect(expectDefined(standingOf(store, anaEntry.id))).toMatchObject({ position: null, displayPosition: null, total: before.total });
    await expect(service.writePlace(event.id, 'field-row-none', { position: 1, displayPosition: '1' }, admin, new Date())).rejects.toMatchObject({ code: 'EVENT_PLACE_NO_STANDING' });
  });

  it('hands a root admin\'s changed place to the results step, and nothing for the place written again as it stands (#3113)', async () => {
    const { service, event, anaEntry, derivations } = await placedSetup(AdminOverrideKind.CORRECTION, { position: 1, displayPosition: '1' });
    const admin = { kind: 'ADMIN' as const, userId: 'admin-1', note: 'Won the playoff.' };
    derivations.results.length = 0;

    await service.writePlace(event.id, anaEntry.id, { position: 2, displayPosition: 'T2' }, admin, new Date());
    await service.writePlace(event.id, anaEntry.id, { position: 2, displayPosition: 'T2' }, admin, new Date());

    expect(derivations.results).toEqual([{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId: event.id }]);
  });

  it('skips and logs a round the event does not have, so the golfer keeps their 72-hole score', async () => {
    const { store, service, event, anaEntry, logger } = await syncSetup();
    await store.addRounds(event.id, fourRounds);

    const result = await service.persistRoundUpdatesForSportEvent(
      event.id,
      [1, 2, 3, 4].map((round) => update('ext-ana', round, -2)).concat(update('ext-ana', 5, -1)),
      ProviderCode.BALLDONTLIE
    );

    expect(result).toMatchObject({ updatesReturned: 5, updatesPersisted: 4, updatesSkipped: 1 });
    expect(store.roundRows.filter((round) => round.sportEventId === event.id).map((round) => round.roundNumber)).toEqual([1, 2, 3, 4]);
    expect(standingOf(store, anaEntry.id)?.scoreToPar).toBe(-8);
    expect(logger.warn).toHaveBeenCalledWith(
      { action: 'liveScore.golf.unscheduledRoundSkipped', data: { sportEventId: event.id, roundNumbers: [5] } },
      expect.any(String),
    );
  });

  it('records the feed\'s final call on the event\'s slots, and reports a status moved so the publisher derives the slot, even when no score moved, and records none before it', async () => {
    const { store, service, event } = await syncSetup();
    await store.addRounds(event.id, fourRounds);
    const rounds = [1, 2, 3, 4].map((round) => update('ext-ana', round, -1));

    await service.persistRoundUpdatesForSportEvent(event.id, rounds, ProviderCode.BALLDONTLIE);
    expect(store.feedFinalAtByEvent.has(event.id)).toBe(false);
    store.backgroundJobs.length = 0;

    const called = await service.persistRoundUpdatesForSportEvent(event.id, rounds, ProviderCode.BALLDONTLIE, { final: true });

    // The final call moves the rounds' Games: the event's locks are derived with its statuses (#3111).
    expect(called.changed).toEqual([{ sportEventId: event.id, wrote: [EventWrite.MATCH_STATUS_MOVED], results: [{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId: event.id }] }]);
    expect(store.feedFinalAtByEvent.get(event.id)).toBeInstanceOf(Date);
  });

  it('writes nothing, queues no job and reports no change on a later tick that repeats the feed\'s final call with no score moved', async () => {
    const { store, service, event } = await syncSetup();
    await store.addRounds(event.id, fourRounds);
    const rounds = [1, 2, 3, 4].map((round) => update('ext-ana', round, -1));
    await service.persistRoundUpdatesForSportEvent(event.id, rounds, ProviderCode.BALLDONTLIE, { final: true });
    const firstCall = store.feedFinalAtByEvent.get(event.id);
    store.backgroundJobs.length = 0;

    const repeated = await service.persistRoundUpdatesForSportEvent(event.id, rounds, ProviderCode.BALLDONTLIE, { final: true });

    expect(repeated.changed).toEqual([{ sportEventId: event.id, wrote: [], results: [] }]);
    expect(store.backgroundJobs).toEqual([]);
    expect(store.feedFinalAtByEvent.get(event.id)).toBe(firstCall);
  });

  it('writes nothing, queues no job and moves no results version on a later tick that repeats the feed\'s final call with only a golfer it cannot place', async () => {
    const { store, service, event } = await syncSetup();
    await store.addRounds(event.id, fourRounds);
    await service.persistRoundUpdatesForSportEvent(event.id, [1, 2, 3, 4].map((round) => update('ext-ana', round, -1)), ProviderCode.BALLDONTLIE, { final: true });
    const version = (store.resultsVersions.get(event.id) ?? 0);
    store.backgroundJobs.length = 0;

    const repeated = await service.persistRoundUpdatesForSportEvent(event.id, [update('ext-unknown', 1, -1)], ProviderCode.BALLDONTLIE, { final: true });

    expect(repeated.changed).toEqual([{ sportEventId: event.id, wrote: [], results: [] }]);
    expect(store.backgroundJobs).toEqual([]);
    expect((store.resultsVersions.get(event.id) ?? 0)).toBe(version);
  });

  /** Each of the event's rounds, by number, with its FIELD Match status (none before it has one). */
  const roundStatuses = (store: InMemorySportEvents, sportEventId: string) => store.roundRows
    .filter((round) => round.sportEventId === sportEventId)
    .map((round) => [round.roundNumber, store.fieldMatchStatusByRound.get(round.id) ?? null]);

  describe('a root admin\'s call-off of one round (#3700)', () => {
    const AT = new Date('2026-06-06T12:00:00.000Z');
    /** A tournament with round 1 played, and a root admin's correction of a round's Game status standing once a test adds it. */
    async function callOffSetup() {
      const standing: StandingAdminOverride[] = [];
      const sync = await syncSetup({ standingOverridesToWrite: (_scope, facts) => Promise.resolve(standing.filter((each) => facts.includes(each.fact))) });
      await sync.store.addRounds(sync.event.id, fourRounds);
      await sync.service.persistRoundUpdatesForSportEvent(sync.event.id, [update('ext-ana', 1, -1), update('ext-ben', 1, 2)], ProviderCode.BALLDONTLIE);
      const gameOf = async (roundNumber: number) => expectDefined(await sync.fieldGames.findRoundGame(sync.event.id, roundNumber) ?? undefined);
      /** The admin's correction holding the round's Game CANCELLED, as the call-off's entry records it. */
      const correct = async (roundNumber: number) => {
        const { gameId } = await gameOf(roundNumber);
        standing.push(standingOverrideOn(gameId, { id: `override-round-${String(roundNumber)}`, kind: AdminOverrideKind.CORRECTION, ...factAt(AdminOverrideFact.GAME_STATUS, { sportEventId: sync.event.id, gameId }) }));
      };
      return { ...sync, gameOf, correct, standing };
    }

    it('reads a round never played as a Game to create at its first status, creates it CANCELLED with the call-off, and answers the Game, which then reads as called off', async () => {
      const { service, event, store } = await callOffSetup();

      const plan = await service.roundToCallOff(event.id, 4);
      const called = await service.callOffRound(event.id, 4, ROOT_ADMIN, AT);

      expect(plan).toEqual({ refusal: null, games: [{ gameId: null, status: MatchStatus.SCHEDULED }] });
      expect(roundStatuses(store, event.id)).toEqual([[1, MatchStatus.COMPLETED], [2, null], [3, null], [4, MatchStatus.CANCELLED]]);
      expect(await service.roundToCallOff(event.id, 4)).toEqual({ refusal: null, games: [{ gameId: expectDefined(called.gameIds[0]), status: MatchStatus.CANCELLED }] });
    });

    it('fails the call-off, rather than answering no Game, when its write leaves the round with none', async () => {
      const { service, event, fieldGames } = await callOffSetup();
      const read = fieldGames.findRoundGame.bind(fieldGames);
      // Read before the write as the store holds it; after it, as a store that lost the round's Game.
      jest.spyOn(fieldGames, 'findRoundGame').mockImplementationOnce(read).mockResolvedValueOnce(null);

      await expect(service.callOffRound(event.id, 4, ROOT_ADMIN, AT)).rejects.toThrow(/has no FIELD Game after its call-off wrote one/);
    });

    it('refuses a round under way or played with 409 MATCH_ALREADY_PLAYED, read before the write and thrown by it, and a round the event does not have with 422 ROUND_BEYOND_SCHEDULE', async () => {
      const { service, event } = await callOffSetup();

      expect((await service.roundToCallOff(event.id, 1)).refusal).toMatchObject({ code: 'MATCH_ALREADY_PLAYED', status: 409 });
      await expect(service.callOffRound(event.id, 1, ROOT_ADMIN, AT)).rejects.toMatchObject({ code: 'MATCH_ALREADY_PLAYED' });
      await expect(service.roundToCallOff(event.id, 5)).rejects.toMatchObject({ code: 'ROUND_BEYOND_SCHEDULE' });
    });

    it('writes a round\'s Game status back as a removed correction does, putting a called-off round back on the schedule, and refuses a Game that is no round\'s of the event with 404', async () => {
      const { service, event, store, gameOf } = await callOffSetup();
      await service.callOffRound(event.id, 4, ROOT_ADMIN, AT);

      await service.writeGameStatus(event.id, (await gameOf(4)).gameId, MatchStatus.SCHEDULED, ROOT_ADMIN, AT);

      expect(roundStatuses(store, event.id)).toEqual([[1, MatchStatus.COMPLETED], [2, null], [3, null], [4, MatchStatus.SCHEDULED]]);
      await expect(service.writeGameStatus(event.id, 'no-such-game', MatchStatus.SCHEDULED, ROOT_ADMIN, AT)).rejects.toMatchObject({ code: 'BRACKET_MATCH_NOT_FOUND' });
    });

    it('holds a called-off round the feed then scores, writing none of its strokes and flagging the correction, while the round the feed sends beside it is written', async () => {
      const { service, event, store, anaEntry, correct } = await callOffSetup();
      await service.callOffRound(event.id, 4, ROOT_ADMIN, AT);
      await correct(4);

      const result = await service.persistRoundUpdatesForSportEvent(event.id, [update('ext-ana', 2, 0), update('ext-ana', 4, 1)], ProviderCode.BALLDONTLIE);

      expect(roundStatuses(store, event.id)).toEqual([[1, MatchStatus.COMPLETED], [2, MatchStatus.COMPLETED], [3, null], [4, MatchStatus.CANCELLED]]);
      expect(roundsOf(store, anaEntry.id).map(({ roundNumber }) => roundNumber)).toEqual([1, 2]);
      expect(result.overrideFlags).toEqual([{ overrideId: 'override-round-4', flag: AutoWriteFlag.FEED_DISAGREES }]);
      expect(result.closedOverrideIds).toEqual([]);
    });

    it('closes the correction once the feed calls the tournament off, and passes over a correction whose Game the event no longer holds and a round the feed says nothing of', async () => {
      const { service, event, standing, correct } = await callOffSetup();
      await service.callOffRound(event.id, 4, ROOT_ADMIN, AT);
      await correct(4);
      await correct(1);
      standing.push(standingOverrideOn('gone-game', { id: 'override-gone', kind: AdminOverrideKind.CORRECTION, ...factAt(AdminOverrideFact.GAME_STATUS, { sportEventId: event.id, gameId: 'gone-game' }) }));

      const quiet = await service.persistRoundUpdatesForSportEvent(event.id, [update('ext-ana', 2, 0)], ProviderCode.BALLDONTLIE);
      const result = await service.persistRoundUpdatesForSportEvent(event.id, [], ProviderCode.BALLDONTLIE, { cancelled: true });

      expect([quiet.overrideFlags, quiet.closedOverrideIds]).toEqual([[], []]);
      expect(result.closedOverrideIds).toEqual(['override-round-4']);
    });
  });

  it('cancels every round not yet decided when the feed calls the tournament off, a round never played included, keeps a round played, and reports its match statuses moved and its rounds cancelled, so the event\'s statuses and its locks are worked out again (18.A)', async () => {
    const { store, service, event } = await syncSetup();
    await store.addRounds(event.id, fourRounds);
    await service.persistRoundUpdatesForSportEvent(event.id, [update('ext-ana', 1, -1), update('ext-ben', 1, 2), { ...update('ext-ana', 2, 0), thru: 9, status: null }], ProviderCode.BALLDONTLIE);
    store.backgroundJobs.length = 0;

    const cancelled = await service.persistRoundUpdatesForSportEvent(event.id, [], ProviderCode.BALLDONTLIE, { cancelled: true });

    expect(roundStatuses(store, event.id)).toEqual([[1, MatchStatus.COMPLETED], [2, MatchStatus.CANCELLED], [3, MatchStatus.CANCELLED], [4, MatchStatus.CANCELLED]]);
    expect(cancelled.changed).toEqual([{ sportEventId: event.id, wrote: [EventWrite.MATCH_STATUS_MOVED, EventWrite.GAMES_CANCELLED], results: [{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId: event.id }] }]);
  });

  it('records the feed\'s call-off as its final word on the tournament, once, so a slot with a round played completes on it (#2384)', async () => {
    const { store, service, event } = await syncSetup();
    await store.addRounds(event.id, fourRounds);
    await service.persistRoundUpdatesForSportEvent(event.id, [update('ext-ana', 1, -1), update('ext-ben', 1, 2)], ProviderCode.BALLDONTLIE);
    expect(store.feedFinalAtByEvent.has(event.id)).toBe(false);

    await service.persistRoundUpdatesForSportEvent(event.id, [], ProviderCode.BALLDONTLIE, { cancelled: true });
    const calledOffAt = store.feedFinalAtByEvent.get(event.id);
    store.backgroundJobs.length = 0;
    await service.persistRoundUpdatesForSportEvent(event.id, [], ProviderCode.BALLDONTLIE, { cancelled: true });

    expect(calledOffAt).toBeInstanceOf(Date);
    expect(store.feedFinalAtByEvent.get(event.id)).toBe(calledOffAt);
    expect(store.backgroundJobs).toEqual([]);
  });

  describe('the feed\'s last word while a golfer\'s row could not be read (#4494)', () => {
    const played = (golfer: string, count: number) => Array.from({ length: count }, (_, index) => update(golfer, index + 1, -1));
    const unread = { golferExternalIds: ['ext-ben'], unnamed: false, notStartedExternalIds: [] };
    const lastWordAfter = async (...batches: [GolfRoundUpdate[], Parameters<StrokePlayResultService['persistRoundUpdatesForSportEvent']>[3]][]) => {
      const { store, service, event } = await syncSetup();
      await store.addRounds(event.id, fourRounds);
      for (const [rounds, sent] of batches) await service.persistRoundUpdatesForSportEvent(event.id, rounds, ProviderCode.BALLDONTLIE, sent);
      return store.feedFinalAtByEvent.has(event.id);
    };

    it('is not taken while that golfer has no result for the last round, and is taken by the next batch that reads them', async () => {
      await expect(lastWordAfter([[...played('ext-ana', 4)], { final: true, unread }])).resolves.toBe(false);
      await expect(lastWordAfter([[...played('ext-ana', 4), ...played('ext-ben', 3)], {}], [played('ext-ana', 4), { final: true, unread }])).resolves.toBe(false);
      await expect(lastWordAfter([played('ext-ana', 4), { final: true, unread }], [[...played('ext-ana', 4), ...played('ext-ben', 4)], { final: true }])).resolves.toBe(true);
    });

    it('is taken when that golfer\'s stored rounds already reach the last one, or they were cut', async () => {
      await expect(lastWordAfter([[...played('ext-ana', 4), ...played('ext-ben', 4)], {}], [played('ext-ana', 4), { final: true, unread }])).resolves.toBe(true);
      await expect(lastWordAfter([[...played('ext-ana', 4), ...played('ext-ben', 1), { ...update('ext-ben', 2, 9), missedCut: true }], {}], [played('ext-ana', 4), { final: true, unread }])).resolves.toBe(true);
    });

    it.each([SportEventParticipantStatus.WITHDRAWN, SportEventParticipantStatus.ELIMINATED])('is taken on two stored rounds for that golfer when their field row is marked %s by hand, as their standing still says they are playing', async (status) => {
      const { store, service, event, benEntry } = await syncSetup();
      await store.addRounds(event.id, fourRounds);
      await service.persistRoundUpdatesForSportEvent(event.id, [...played('ext-ana', 2), ...played('ext-ben', 2)], ProviderCode.BALLDONTLIE);
      await service.persistRoundUpdatesForSportEvent(event.id, played('ext-ana', 4), ProviderCode.BALLDONTLIE, { final: true, unread });
      expect(store.feedFinalAtByEvent.has(event.id)).toBe(false);

      benEntry.status = status;
      await service.persistRoundUpdatesForSportEvent(event.id, played('ext-ana', 4), ProviderCode.BALLDONTLIE, { final: true, unread });

      expect(store.feedFinalAtByEvent.has(event.id)).toBe(true);
    });

    it('waits, when the row names no golfer, on a golfer of the field with no stored round, and not on one the batch read as not started', async () => {
      const unnamed = (...notStartedExternalIds: string[]) => ({ final: true, unread: { golferExternalIds: [], unnamed: true, notStartedExternalIds } });
      await expect(lastWordAfter([played('ext-ana', 4), unnamed()])).resolves.toBe(false);
      await expect(lastWordAfter([played('ext-ana', 4), unnamed('ext-ben')])).resolves.toBe(true);
    });

    it('waits on every golfer the batch says nothing of when the row names none, and on nobody for a golfer our field does not hold', async () => {
      await expect(lastWordAfter([[...played('ext-ana', 3), ...played('ext-ben', 3)], {}], [played('ext-ana', 4), { final: true, unread: { golferExternalIds: [], unnamed: true, notStartedExternalIds: [] } }])).resolves.toBe(false);
      await expect(lastWordAfter([played('ext-ana', 4), { final: true, unread: { golferExternalIds: ['ext-unknown'], unnamed: false, notStartedExternalIds: [] } }])).resolves.toBe(true);
    });

    it('holds a call-off the same way: not while that golfer lacks the last round everyone finished, and taken once they have it', async () => {
      await expect(lastWordAfter([[...played('ext-ana', 2), ...played('ext-ben', 1)], {}], [played('ext-ana', 2), { cancelled: true, unread }])).resolves.toBe(false);
      await expect(lastWordAfter([[...played('ext-ana', 2), ...played('ext-ben', 2)], {}], [played('ext-ana', 2), { cancelled: true, unread }])).resolves.toBe(true);
    });

    it('counts no round a golfer who read is still playing, nor one already called off: a call-off in round 2 is taken on the round 1 that golfer has, and one in round 1 on nobody\'s', async () => {
      const halfway = (round: number): GolfRoundUpdate => ({ ...update('ext-ana', round, 0), thru: 9, status: null });
      await expect(lastWordAfter([[...played('ext-ana', 1), ...played('ext-ben', 1)], {}], [[...played('ext-ana', 1), halfway(2)], { cancelled: true, unread }])).resolves.toBe(true);
      await expect(lastWordAfter([[...played('ext-ana', 1)], {}], [[...played('ext-ana', 1), halfway(2)], { cancelled: true, unread }])).resolves.toBe(false);
      await expect(lastWordAfter([[halfway(1)], { cancelled: true, unread }])).resolves.toBe(true);
      await expect(lastWordAfter([[...played('ext-ana', 1), ...played('ext-ben', 1), halfway(2)], { cancelled: true }], [played('ext-ana', 1), { cancelled: true, unread }])).resolves.toBe(true);
    });
  });

  it('cancels every round of a tournament the feed calls off before a shot is played, so its slot is cancelled', async () => {
    const { store, service, event } = await syncSetup();
    await store.addRounds(event.id, fourRounds);

    const cancelled = await service.persistRoundUpdatesForSportEvent(event.id, [], ProviderCode.BALLDONTLIE, { cancelled: true });

    expect(roundStatuses(store, event.id)).toEqual([1, 2, 3, 4].map((roundNumber) => [roundNumber, MatchStatus.CANCELLED]));
    expect(cancelled.changed).toEqual([{ sportEventId: event.id, wrote: [EventWrite.MATCH_STATUS_MOVED, EventWrite.GAMES_CANCELLED], results: [{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId: event.id }] }]);
  });

  it('cancels a round still being played when the feed\'s call to cancel comes on the same tick as its scores', async () => {
    const { store, service, event } = await syncSetup();
    await store.addRounds(event.id, fourRounds);
    await service.persistRoundUpdatesForSportEvent(event.id, [update('ext-ana', 1, -1), update('ext-ben', 1, 2)], ProviderCode.BALLDONTLIE);

    await service.persistRoundUpdatesForSportEvent(event.id, [{ ...update('ext-ana', 2, 0), thru: 9, status: null }], ProviderCode.BALLDONTLIE, { cancelled: true });

    expect(roundStatuses(store, event.id)).toEqual([[1, MatchStatus.COMPLETED], [2, MatchStatus.CANCELLED], [3, MatchStatus.CANCELLED], [4, MatchStatus.CANCELLED]]);
  });

  it('reports a called-off round the feed scores again as a cancelled Game, which its slot\'s lock reads, and a round scored in play as a status move alone', async () => {
    const { store, service, event } = await syncSetup();
    await store.addRounds(event.id, fourRounds);
    const played = await service.persistRoundUpdatesForSportEvent(event.id, [update('ext-ana', 1, -1), update('ext-ben', 1, 2)], ProviderCode.BALLDONTLIE);
    await service.persistRoundUpdatesForSportEvent(event.id, [{ ...update('ext-ana', 2, 0), thru: 9, status: null }], ProviderCode.BALLDONTLIE, { cancelled: true });

    const rescored = await service.persistRoundUpdatesForSportEvent(event.id, [update('ext-ana', 2, -3)], ProviderCode.BALLDONTLIE);

    expect(played.changed).toEqual([{ sportEventId: event.id, wrote: [EventWrite.MATCH_STATUS_MOVED], results: [{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId: event.id }] }]);
    expect(rescored.changed).toEqual([{ sportEventId: event.id, wrote: [EventWrite.MATCH_STATUS_MOVED, EventWrite.GAMES_CANCELLED], results: [{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId: event.id }] }]);
  });

  it('writes nothing and queues no job on a later tick that repeats the feed\'s call to cancel', async () => {
    const { store, service, event } = await syncSetup();
    await store.addRounds(event.id, fourRounds);
    await service.persistRoundUpdatesForSportEvent(event.id, [], ProviderCode.BALLDONTLIE, { cancelled: true });
    store.backgroundJobs.length = 0;

    await service.persistRoundUpdatesForSportEvent(event.id, [], ProviderCode.BALLDONTLIE, { cancelled: true });

    expect(store.backgroundJobs).toEqual([]);
  });

  describe('a called-off round counts for nobody in the event\'s own standing either (#3529)', () => {
    /** Round 1 played (Ana -1, Ben +2), then Ana +5 through 9 holes of round 2: she trails Ben on the live to-par. */
    async function partWayThroughRoundTwo() {
      const setup = await syncSetup();
      await setup.store.addRounds(setup.event.id, fourRounds);
      await setup.service.persistRoundUpdatesForSportEvent(setup.event.id, [update('ext-ana', 1, -1), update('ext-ben', 1, 2)], ProviderCode.BALLDONTLIE);
      return setup;
    }
    const partRound = { ...update('ext-ana', 2, 5), strokes: 41, thru: 9, status: null };
    const totals = (store: InMemorySportEvents, entryId: string) => {
      const standing = standingOf(store, entryId);
      return { total: standing?.total, scoreToPar: standing?.scoreToPar, displayPosition: standing?.displayPosition };
    };

    it('leaves the strokes of a round the feed calls off on a later tick out of the golfer\'s total, to-par and computed place, standing on the finished rounds', async () => {
      const { store, service, event, anaEntry, benEntry } = await partWayThroughRoundTwo();
      await service.persistRoundUpdatesForSportEvent(event.id, [partRound], ProviderCode.BALLDONTLIE);
      expect(totals(store, anaEntry.id)).toEqual({ total: 112, scoreToPar: 4, displayPosition: '2' });

      await service.persistRoundUpdatesForSportEvent(event.id, [], ProviderCode.BALLDONTLIE, { cancelled: true });

      expect(totals(store, anaEntry.id)).toEqual({ total: 71, scoreToPar: -1, displayPosition: '1' });
      expect(totals(store, benEntry.id)).toEqual({ total: 74, scoreToPar: 2, displayPosition: '2' });
    });

    it('leaves the strokes out when the call-off comes on the same tick as the round\'s scores', async () => {
      const { store, service, event, anaEntry } = await partWayThroughRoundTwo();

      await service.persistRoundUpdatesForSportEvent(event.id, [partRound], ProviderCode.BALLDONTLIE, { cancelled: true });

      expect(totals(store, anaEntry.id)).toEqual({ total: 71, scoreToPar: -1, displayPosition: '1' });
    });

    it('puts the round back in the standing when the feed scores the called-off round again, taking the call-off back', async () => {
      const { store, service, event, anaEntry } = await partWayThroughRoundTwo();
      await service.persistRoundUpdatesForSportEvent(event.id, [partRound], ProviderCode.BALLDONTLIE, { cancelled: true });

      await service.persistRoundUpdatesForSportEvent(event.id, [update('ext-ana', 2, 3)], ProviderCode.BALLDONTLIE);

      expect(totals(store, anaEntry.id)).toEqual({ total: 146, scoreToPar: 2, displayPosition: 'T1' });
    });

    it('puts back the strokes of every golfer in the round when the feed scores only one golfer\'s called-off round again', async () => {
      const { store, service, event, anaEntry, benEntry } = await partWayThroughRoundTwo();
      const benPartRound = { ...update('ext-ben', 2, 1), strokes: 37, thru: 9, status: null };
      await service.persistRoundUpdatesForSportEvent(event.id, [partRound, benPartRound], ProviderCode.BALLDONTLIE, { cancelled: true });
      expect(totals(store, benEntry.id)).toEqual({ total: 74, scoreToPar: 2, displayPosition: '2' });

      await service.persistRoundUpdatesForSportEvent(event.id, [update('ext-ana', 2, 3)], ProviderCode.BALLDONTLIE);

      // Ben is not named, and his nine holes of round 2 count again with the round.
      expect(totals(store, benEntry.id)).toEqual({ total: 111, scoreToPar: 3, displayPosition: '2' });
      expect(totals(store, anaEntry.id)).toEqual({ total: 146, scoreToPar: 2, displayPosition: '1' });
    });
  });

  it('skips a score for a round on an event with no round schedule rather than creating the round', async () => {
    const { store, service, event, logger } = await syncSetup();

    const result = await service.persistRoundUpdatesForSportEvent(event.id, [update('ext-ana', 1, -2)], ProviderCode.BALLDONTLIE);

    expect(result).toMatchObject({ updatesPersisted: 0, updatesSkipped: 1 });
    expect(store.roundRows.filter((round) => round.sportEventId === event.id)).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(
      { action: 'liveScore.golf.unscheduledRoundSkipped', data: { sportEventId: event.id, roundNumbers: [1] } },
      expect.any(String),
    );
  });

  it('completes a round\'s Game at the finish time the feed sends once both golfers have finished it', async () => {
    const { store, service, event, anaEntry } = await syncSetup();
    await store.addRounds(event.id, fourRounds);

    await service.persistRoundUpdatesForSportEvent(event.id, [
      { ...update('ext-ana', 1, -2), completedAt: '2026-06-04T17:10:00.000Z' },
      { ...update('ext-ben', 1, 1), completedAt: '2026-06-04T18:20:00.000Z' },
    ], ProviderCode.BALLDONTLIE);

    expect(roundsOf(store, anaEntry.id)).toEqual([expect.objectContaining({ gameStatus: 'COMPLETED', gameCompletedAt: new Date('2026-06-04T18:20:00.000Z') })]);
  });

  it('gives two golfers tied after 72 holes the same event score and both "T1"', async () => {
    const { store, service, event, anaEntry, benEntry } = await syncSetup();
    await store.addRounds(event.id, fourRounds);

    await service.persistRoundUpdatesForSportEvent(event.id, [
      update('ext-ana', 1, -3), update('ext-ana', 2, -3), update('ext-ana', 3, -3), update('ext-ana', 4, -3),
      update('ext-ben', 1, -6), update('ext-ben', 2, -2), update('ext-ben', 3, -2), update('ext-ben', 4, -2),
    ], ProviderCode.BALLDONTLIE);

    expect([anaEntry.id, benEntry.id].map((id) => [standingOf(store, id)?.scoreToPar, standingOf(store, id)?.displayPosition])).toEqual([[-12, 'T1'], [-12, 'T1']]);
  });

  it('stores the places the feed states, 1 and 2, for two golfers level on to-par after a playoff, not "T1" and "T1"', async () => {
    const { store, service, event, anaEntry, benEntry } = await syncSetup();
    await store.addRounds(event.id, fourRounds);
    const placed = (position: number) => ({ place: { position, tied: false } });

    await service.persistRoundUpdatesForSportEvent(event.id, [
      ...[1, 2, 3, 4].map((round) => ({ ...update('ext-ana', round, -3), ...placed(2) })),
      ...[1, 2, 3, 4].map((round) => ({ ...update('ext-ben', round, -3), ...placed(1) })),
    ], ProviderCode.BALLDONTLIE);

    expect([anaEntry.id, benEntry.id].map((id) => [standingOf(store, id)?.scoreToPar, standingOf(store, id)?.position, standingOf(store, id)?.displayPosition]))
      .toEqual([[-12, 2, '2'], [-12, 1, '1']]);
  });

  it('shows a place the feed states as shared with a "T", and leaves a golfer the feed places nowhere after the cut unplaced', async () => {
    const { store, service, event, anaEntry, benEntry } = await syncSetup();
    await store.addRounds(event.id, fourRounds);

    await service.persistRoundUpdatesForSportEvent(event.id, [
      { ...update('ext-ana', 1, -1), place: { position: 4, tied: true } },
      { ...update('ext-ben', 1, -9), status: 'FINISHED', missedCut: true as const },
    ], ProviderCode.BALLDONTLIE);

    expect(standingOf(store, anaEntry.id)).toMatchObject({ position: 4, displayPosition: 'T4' });
    expect(standingOf(store, benEntry.id)).toMatchObject({ status: 'ELIMINATED', position: null, displayPosition: null });
  });

  it('keeps the feed\'s place for a golfer a later tick does not name, rather than re-ranking them on to-par', async () => {
    const { store, service, event, anaEntry, benEntry } = await syncSetup();
    await store.addRounds(event.id, fourRounds);
    await service.persistRoundUpdatesForSportEvent(event.id, [
      { ...update('ext-ana', 1, -2), place: { position: 2, tied: false } },
      { ...update('ext-ben', 1, -2), place: { position: 1, tied: false } },
    ], ProviderCode.BALLDONTLIE);

    await service.persistRoundUpdatesForSportEvent(event.id, [{ ...update('ext-ana', 2, -1), place: { position: 1, tied: false } }], ProviderCode.BALLDONTLIE);

    expect(standingOf(store, anaEntry.id)).toMatchObject({ position: 1, displayPosition: '1' });
    expect(standingOf(store, benEntry.id)).toMatchObject({ position: 1, displayPosition: '1' });
  });

  it('gives a cut golfer no side in the rounds after the cut: their sides come only from the rounds the feed reports them in', async () => {
    const { store, service, event, anaEntry, benEntry } = await syncSetup();
    await store.addRounds(event.id, fourRounds);

    await service.persistRoundUpdatesForSportEvent(event.id, [
      update('ext-ana', 1, -1), update('ext-ana', 2, -1), update('ext-ana', 3, -1),
      update('ext-ben', 1, 4), { ...update('ext-ben', 2, 5), status: 'FINISHED', missedCut: true as const },
    ], ProviderCode.BALLDONTLIE);

    expect(roundsOf(store, benEntry.id).map((round) => round.roundNumber)).toEqual([1, 2]);
    expect(roundsOf(store, anaEntry.id).map((round) => round.roundNumber)).toEqual([1, 2, 3]);
    expect(standingOf(store, benEntry.id)).toMatchObject({ status: 'ELIMINATED', position: null });
  });

  it('skips and logs an update past the round\'s last hole, its slot\'s 18, so playoff holes never reach a round score', async () => {
    const { store, service, event, logger } = await syncSetup();
    store.slotPeriods.set(store.eventSlotOf(event.id).id, { unit: PeriodUnit.HOLE, count: 18 });
    await store.addRounds(event.id, fourRounds);

    const result = await service.persistRoundUpdatesForSportEvent(
      event.id,
      [update('ext-ana', 4, -2), { ...update('ext-ben', 4, -3), thru: 19 }],
      ProviderCode.BALLDONTLIE
    );

    expect(result).toMatchObject({ updatesReturned: 2, updatesPersisted: 1, updatesSkipped: 1 });
    expect(store.fieldSideRows).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledWith(
      { action: 'liveScore.golf.holeBeyondRoundSkipped', data: { sportEventId: event.id, externalId: 'ext-ben', round: 4, thru: 19, holes: 18 } },
      expect.any(String),
    );
  });

  describe('a live tick writes only what changed (#1164)', () => {
    async function scheduledSyncSetup() {
      const setup = await syncSetup();
      await setup.store.addRounds(setup.event.id, fourRounds);
      return setup;
    }

    it('a tick that repeats the last scores writes nothing and reports every row UNCHANGED', async () => {
      const { store, service, event, fieldGames } = await scheduledSyncSetup();
      const tick = [update('ext-ana', 1, -2), update('ext-ben', 1, 1)];
      await service.persistRoundUpdatesForSportEvent(event.id, tick, ProviderCode.BALLDONTLIE);
      const standingsAfterFirstTick = store.standingRows.map((row) => ({ ...row }));
      const writes = jest.spyOn(fieldGames, 'applyResults');

      const result = await service.persistRoundUpdatesForSportEvent(event.id, tick, ProviderCode.BALLDONTLIE);

      expect(writes).not.toHaveBeenCalled();
      expect(result.writeDiagnostics.summary).toEqual({ total: 4, unchanged: 4, created: 0, updated: 0, deleted: 0 });
      expect(store.standingRows).toEqual(standingsAfterFirstTick);
    });

    it('writes only the golfer whose round changed, in one write with every standing it moves, and re-ranks the field', async () => {
      const { store, service, event, anaEntry, benEntry, fieldGames } = await scheduledSyncSetup();
      await service.persistRoundUpdatesForSportEvent(event.id, [update('ext-ana', 1, -2), update('ext-ben', 1, 1)], ProviderCode.BALLDONTLIE);
      const writes = jest.spyOn(fieldGames, 'applyResults');

      const result = await service.persistRoundUpdatesForSportEvent(event.id, [update('ext-ana', 1, -2), update('ext-ben', 1, -4)], ProviderCode.BALLDONTLIE);

      expect(writes).toHaveBeenCalledTimes(1);
      const [, apply] = writes.mock.calls[0];
      expect(apply.games.flatMap((game) => game.sides)).toEqual([expect.objectContaining({ sportEventParticipantId: benEntry.id, scoreToPar: -4 })]);
      // Ben's new score moves both ranks, so both standings are written.
      expect(apply.standings.map((standing) => [standing.sportEventParticipantId, standing.displayPosition]))
        .toEqual(expect.arrayContaining([[anaEntry.id, '2'], [benEntry.id, '1']]));
      expect(apply.standings).toHaveLength(2);
      // Ana's round is unchanged; Ben's round, and both standings (Ana's rank moved), are updated.
      expect(result.writeDiagnostics.summary).toMatchObject({ unchanged: 1, updated: 3, created: 0 });
      expect([anaEntry.id, benEntry.id].map((id) => standingOf(store, id)?.displayPosition)).toEqual(['2', '1']);
    });

    it.each([
      [
        'only holes played (thru) changed, so the round\'s holes thru moves',
        { thru: 10 },
        { periodsCompleted: 10 },
        { status: 'IN_PROGRESS', displayPosition: '1' },
        // A standing keeps no holes thru (#2008), so it is unchanged.
        { updated: 1, unchanged: 1 },
      ],
      [
        'only the status changed, to a withdrawal (DID_NOT_FINISH), so the standing is WITHDRAWN and unranked',
        { status: 'DID_NOT_FINISH' as const },
        { status: 'DID_NOT_FINISH' },
        { status: 'WITHDRAWN', position: null, displayPosition: null },
        { updated: 2, unchanged: 0 },
      ],
    ])('rewrites a round, and its standing where it moves, when %s', async (_label, change, expectedRound, expectedStanding, expectedSummary) => {
      const first = { strokes: 34, scoreToPar: -2, thru: 9, status: null };
      const { store, service, event, anaEntry } = await scheduledSyncSetup();
      const tick = (values: object) => service.persistRoundUpdatesForSportEvent(event.id, [{ participantExternalId: 'ext-ana', round: 1, ...first, ...values }], ProviderCode.BALLDONTLIE);
      await tick({});

      const result = await tick(change);

      expect(roundsOf(store, anaEntry.id)).toEqual([expect.objectContaining(expectedRound)]);
      expect(result.writeDiagnostics.summary).toMatchObject(expectedSummary);
      expect(standingOf(store, anaEntry.id)).toMatchObject(expectedStanding);
    });

    it('when a payload carries the same golfer\'s round twice, stores the later one with a single write', async () => {
      const { store, service, event, anaEntry, fieldGames } = await scheduledSyncSetup();
      const writes = jest.spyOn(fieldGames, 'applyResults');

      const result = await service.persistRoundUpdatesForSportEvent(event.id, [update('ext-ana', 1, -1), update('ext-ana', 1, -3)], ProviderCode.BALLDONTLIE);

      expect(writes).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ updatesReturned: 2, updatesPersisted: 1, updatesSkipped: 0 });
      expect(roundsOf(store, anaEntry.id).map((round) => round.scoreToPar)).toEqual([-3]);
      expect(standingOf(store, anaEntry.id)?.scoreToPar).toBe(-3);
      expect(result.writeDiagnostics.summary).toMatchObject({ created: 2, total: 2 });
    });

    it('recreates a missing standing on a tick whose rounds did not change, so a standing a failed tick lost is put right', async () => {
      const { store, service, event, anaEntry } = await scheduledSyncSetup();
      await service.persistRoundUpdatesForSportEvent(event.id, [update('ext-ana', 1, -2)], ProviderCode.BALLDONTLIE);
      store.standingRows = [];

      await service.persistRoundUpdatesForSportEvent(event.id, [update('ext-ana', 1, -2)], ProviderCode.BALLDONTLIE);

      expect(standingOf(store, anaEntry.id)).toMatchObject({ scoreToPar: -2, displayPosition: '1' });
    });
  });
});

describe('StrokePlayResultService — leaderboard rebuild (#1466)', () => {
  it('writes the event\'s live standings job with the results, and wakes the runner after it', async () => {
    const { store, service, event, anaEntry, domainEvents } = setup();

    await enterRound(store, service, event.id, 1, [{ participantId: anaEntry.participantId, ...row() }]);

    // The round's Game moved, so its slot's status is refreshed with it (#2013).
    expect(store.backgroundJobs).toEqual([ eventLiveStandingsJob(event.id, adminStart())]);
    expect(domainEvents.changedSportEventIds).toEqual([event.id]);
  });

  it('hands out no rebuild and wakes no runner when the results write fails, and the failure reaches the caller (#3113: results are recorded after the write)', async () => {
    const { store, event, anaEntry, domainEvents, fieldGames } = setup();
    const failing = calledVia(new StrokePlayResultService({ overrides: NO_STANDING_OVERRIDES, derivations: recordingDerivations(), now: () => new Date(), ...NO_SETTLED_SLOTS,
      events: store.sportEventRepo(),
      rounds: store.roundRepo(),
      field: store.fieldRepo(),
      mappings: store.mappingRepo(),
      fieldGames: { ...fieldGames, applyResults: () => Promise.reject(new Error('results write failed')) },
      scoringFamilyDefinitions,
      ...UNCONTENDED_EVENT_ROWS,
    }), viaAdmin(), { persistRoundUpdatesForSportEvent: viaJobHandler });

    await expect(failing.updateRoundScore(event.id, 1, anaEntry.id, row(), ADMIN_SOURCE)).rejects.toThrow('results write failed');
    expect(domainEvents.handedOutSportEventIds).toEqual([]);
    expect(domainEvents.changedSportEventIds).toEqual([]);
  });
});

describe('StrokePlayResultService — a round changed after its slot settled (18.B)', () => {
  it('hands each changed round\'s slot to the settled-slot step before the write, and nothing for a round sent again unchanged', async () => {
    const { store, event, anaEntry, fieldGames } = setup();
    const named: string[][] = [];
    const service = calledVia(new StrokePlayResultService({ overrides: NO_STANDING_OVERRIDES, derivations: recordingDerivations(),
      now: () => new Date(),
      events: store.sportEventRepo(), rounds: store.roundRepo(), field: store.fieldRepo(), mappings: store.mappingRepo(),
      fieldGames, scoringFamilyDefinitions, ...UNCONTENDED_EVENT_ROWS,
      settledSlots: { raiseIfSettled: (_sportEventId, seasonSlotIds) => { named.push([...seasonSlotIds]); return Promise.resolve(); } },
    }), viaAdmin(), { persistRoundUpdatesForSportEvent: viaJobHandler });
    const round1Slot = expectDefined((await store.roundRepo().findBySportEvent(event.id)).find((round) => round.roundNumber === 1), 'round 1').slot.seasonSlotId;

    await service.updateRoundScore(event.id, 1, anaEntry.id, row(), ADMIN_SOURCE);
    await service.updateRoundScore(event.id, 1, anaEntry.id, { strokes: 70, scoreToPar: -2 }, ADMIN_SOURCE);
    await service.updateRoundScore(event.id, 1, anaEntry.id, { strokes: 71, scoreToPar: -1 }, ADMIN_SOURCE);

    expect(named).toEqual([[round1Slot], [], [round1Slot]]);
  });

  it('writes no round when the settled-slot step fails, and the failure reaches the caller', async () => {
    const { store, event, anaEntry, fieldGames } = setup();
    const service = calledVia(new StrokePlayResultService({ overrides: NO_STANDING_OVERRIDES, derivations: recordingDerivations(),
      now: () => new Date(),
      events: store.sportEventRepo(), rounds: store.roundRepo(), field: store.fieldRepo(), mappings: store.mappingRepo(),
      fieldGames, scoringFamilyDefinitions, ...UNCONTENDED_EVENT_ROWS,
      settledSlots: { raiseIfSettled: () => Promise.reject(new Error('findings write failed')) },
    }), viaAdmin(), { persistRoundUpdatesForSportEvent: viaJobHandler });

    await expect(service.updateRoundScore(event.id, 1, anaEntry.id, row(), ADMIN_SOURCE)).rejects.toThrow('findings write failed');

    expect(store.fieldSideRows).toEqual([]);
  });
});
