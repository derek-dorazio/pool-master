import { DomainEventType } from '../../../packages/core-api/src/modules/domain-events';
import { calledVia, viaAdmin, viaJobHandler } from '../../support/in-memory-background-jobs';
import { EventWrite } from '../../../packages/core-api/src/modules/events/event-derivations';
import { GameSideStatus, Sport, SportEventParticipantStatus, ProviderCode } from '@poolmaster/shared/domain';
import {
  RaceResultService,
} from '../../../packages/core-api/src/modules/scoring-families/finish-position/race-result-service';
import { InMemorySportEvents } from '../../support/in-memory-sport-events';
import type { RaceSessionUpdate } from '@poolmaster/shared/dto';
import { NO_SETTLED_SLOTS } from '../../support/no-settled-slots';
import { expectDefined } from '../../support/expect-defined';
import { UNCONTENDED_SCOPE_LOCKS } from '../../support/in-memory-sport-events';

/** A test participant's id, fixed by its name, so a row names it by id as the feed does (#2114). */
const idOf = (name: string): string => `participant-${name.toLowerCase().replace(/\s+/g, '-')}`;

// The feed's finishing order against an in-memory store (#622, #2045): the sessions it writes, how a
// correction merges, and the standings a write leaves behind. The Prisma adapter's writes against
// Postgres are in race-results.integration.

const NOW = new Date('2026-05-02T22:30:00.000Z');

/** The session types the event's league plays as Rounds, as its session type mappings name them. */
let playedSessionTypes: string[] = ['Race'];

async function setup(sport: Sport = Sport.HORSE_RACING, settledSlots: Pick<typeof NO_SETTLED_SLOTS.settledSlots, 'raiseIfSettled'> = NO_SETTLED_SLOTS.settledSlots) {
  const store = new InMemorySportEvents();
  const sportRow = store.addSport(sport);
  const event = store.addEvent({ sport });
  // A race is its event's round 1 (#2008).
  await store.addRounds(event.id, [{ roundNumber: 1, scheduledDate: NOW }]);
  const [arrow, bolt, comet] = ['Arrow', 'Bolt', 'Comet'].map((name) => {
    const participant = store.addParticipant(sportRow.id, name, { id: idOf(name), externalId: `feed-${name}` });
    return store.addToField(event.id, participant.id);
  });
  const scratchedHorse = store.addParticipant(sportRow.id, 'Drift', { id: idOf('Drift') });
  const scratched = store.addToField(event.id, scratchedHorse.id, { status: SportEventParticipantStatus.WITHDRAWN });
  const service = calledVia(new RaceResultService({ settledSlots,
    field: store.fieldRepo(),
    mappings: store.mappingRepo(),
    fieldGames: store.fieldGameRepo(),
    rounds: store.roundRepo(),
    sessionTypes: { findEventPlayedSessions: async () => ({ every: false, types: new Set(playedSessionTypes) }) },
    ...UNCONTENDED_SCOPE_LOCKS,
    now: () => NOW,
  }), viaAdmin(), { persistSessionUpdatesForSportEvent: viaJobHandler });
  return { store, service, event, arrow, bolt, comet, scratched };
}

describe('RaceResultService — the feed\'s race sessions (#2045)', () => {
  // The provider's code, as its feed's live scores name it.
  const PROVIDER = ProviderCode.BALLDONTLIE;
  const runner = (name: string, position: number | null, status: GameSideStatus = GameSideStatus.FINISHED) => ({ participantExternalId: `feed-${name}`, status, position });
  const session = (overrides: Partial<RaceSessionUpdate> = {}): RaceSessionUpdate => ({
    providerSessionId: '5503',
    sessionType: 'Race',
    startsAt: '2026-05-02T20:00:00.000Z',
    isOfficial: true,
    runners: [runner('Arrow', 1), runner('Bolt', 2), runner('Comet', null, GameSideStatus.DID_NOT_FINISH)],
    ...overrides,
  });
  const practice = session({ providerSessionId: '5501', sessionType: 'Practice', startsAt: '2026-05-01T12:00:00.000Z', runners: [runner('Comet', 1), runner('Arrow', 2)] });

  beforeEach(() => { playedSessionTypes = ['Race']; });

  it('writes the race as the event\'s Round 1 Game with each driver\'s result and the standings, leaving practice unwritten', async () => {
    const { store, service, event, arrow, bolt, comet } = await setup(Sport.AUTO_RACING);

    const outcome = await service.persistSessionUpdatesForSportEvent(event.id, [practice, session()], PROVIDER);

    expect(store.fieldSideRows.map((side) => [side.sportEventParticipantId, side.status, side.position])).toEqual([
      [arrow.id, GameSideStatus.FINISHED, 1],
      [bolt.id, GameSideStatus.FINISHED, 2],
      [comet.id, GameSideStatus.DID_NOT_FINISH, null],
    ]);
    expect(store.fieldSideRows.every((side) => side.gameCompletedAt?.getTime() === NOW.getTime())).toBe(true);
    expect(store.standingRows.map((standing) => [standing.sportEventParticipantId, standing.position])).toEqual([
      [arrow.id, 1], [bolt.id, 2], [comet.id, null],
    ]);
    expect(outcome).toMatchObject({ updatesReturned: 5, updatesPersisted: 3, updatesSkipped: 2, unmappedExternalIds: [] });
  });

  it('reports the race\'s match status moved and its results changed, so the publisher derives its locks and statuses and records its results version once for the batch (#3113)', async () => {
    const { store, service, event } = await setup(Sport.AUTO_RACING);

    const outcome = await service.persistSessionUpdatesForSportEvent(event.id, [session()], PROVIDER);

    // The publisher's derive records the results: the feed write itself writes no rebuild.
    expect(store.backgroundJobs).toEqual([]);
    expect(outcome.changed).toEqual([{ sportEventId: event.id, wrote: [EventWrite.MATCH_STATUS_MOVED], results: [{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId: event.id }] }]);
  });

  it('writes a race under way as in progress, with no completion time', async () => {
    const { store, service, event } = await setup(Sport.AUTO_RACING);

    await service.persistSessionUpdatesForSportEvent(event.id, [session({ isOfficial: false })], PROVIDER);

    expect(store.fieldSideRows.map((side) => side.gameCompletedAt)).toEqual([null, null, null]);
  });

  it('writes nothing, and reports no change for the publisher to derive, when the feed sends the same results again', async () => {
    const { service, event } = await setup(Sport.AUTO_RACING);
    await service.persistSessionUpdatesForSportEvent(event.id, [session()], PROVIDER);

    const again = await service.persistSessionUpdatesForSportEvent(event.id, [session()], PROVIDER);

    expect([again.updatesPersisted, again.changed]).toEqual([0, []]);
  });

  it('skips a driver no participant is mapped to and names them, writing the rest', async () => {
    const { store, service, event } = await setup(Sport.AUTO_RACING);

    const outcome = await service.persistSessionUpdatesForSportEvent(event.id, [session({ runners: [runner('Arrow', 1), runner('Nobody', 2)] })], PROVIDER);

    expect(store.fieldSideRows).toHaveLength(1);
    expect(outcome).toMatchObject({ updatesPersisted: 1, updatesSkipped: 1, unmappedExternalIds: ['feed-Nobody'] });
  });

  it('writes nothing for a session the event has no Round for, such as a second played type the event was built without', async () => {
    playedSessionTypes = ['Race', 'Sprint'];
    const { store, service, event } = await setup(Sport.AUTO_RACING);
    const sprint = session({ providerSessionId: '5504', sessionType: 'Sprint', startsAt: '2026-05-01T10:00:00.000Z' });

    // The sprint is Round 1 and the race Round 2, which this one-round event does not have.
    const outcome = await service.persistSessionUpdatesForSportEvent(event.id, [sprint, session()], PROVIDER);

    expect(store.fieldSideRows).toHaveLength(3);
    expect(outcome.updatesSkipped).toBe(3);
  });

  it('writes a corrected race again, reporting each driver whose result moved as updated', async () => {
    const { store, service, event, arrow, bolt } = await setup(Sport.AUTO_RACING);
    await service.persistSessionUpdatesForSportEvent(event.id, [session()], PROVIDER);

    const corrected = await service.persistSessionUpdatesForSportEvent(event.id, [session({ runners: [runner('Arrow', 2), runner('Bolt', 1), runner('Comet', null, GameSideStatus.DID_NOT_FINISH)] })], PROVIDER);

    const placed = new Map(store.fieldSideRows.map((side) => [side.sportEventParticipantId, side.position]));
    expect([placed.get(arrow.id), placed.get(bolt.id)]).toEqual([2, 1]);
    expect(corrected.writeDiagnostics.summary).toMatchObject({ updated: 3, created: 0 });
  });

  it('skips a mapped driver who is not on the event\'s field, without naming them unmapped', async () => {
    const { store, service, event } = await setup(Sport.AUTO_RACING);
    store.addParticipant(store.sports[0].id, 'Reserve', { id: idOf('Reserve'), externalId: 'feed-Reserve' });

    const outcome = await service.persistSessionUpdatesForSportEvent(event.id, [session({ runners: [runner('Arrow', 1), runner('Reserve', 2)] })], PROVIDER);

    expect(outcome).toMatchObject({ updatesPersisted: 1, updatesSkipped: 1, unmappedExternalIds: [] });
  });

  it('shows runners in a dead heat as sharing a "T" place on their standings', async () => {
    const { store, service, event, arrow, bolt, comet } = await setup(Sport.HORSE_RACING);
    await service.persistSessionUpdatesForSportEvent(event.id, [session({ runners: [runner('Arrow', 1), runner('Bolt', 1), runner('Comet', 3)] })], PROVIDER);
    const display = Object.fromEntries(store.standingRows.map((standing) => [standing.sportEventParticipantId, standing.displayPosition]));
    expect(display).toEqual({ [arrow.id]: 'T1', [bolt.id]: 'T1', [comet.id]: '3' });
  });

  it('marks a runner that did not start withdrawn from the event on its standing', async () => {
    const { store, service, event, comet } = await setup(Sport.HORSE_RACING);
    await service.persistSessionUpdatesForSportEvent(event.id, [session({ runners: [runner('Arrow', 1), runner('Bolt', 2), runner('Comet', null, GameSideStatus.DID_NOT_START)] })], PROVIDER);
    expect(store.standingRows.find((standing) => standing.sportEventParticipantId === comet.id)?.status).toBe('WITHDRAWN');
  });

  it('plays no session the provider has not scheduled yet, writing nothing for it', async () => {
    const { store, service, event } = await setup(Sport.AUTO_RACING);

    const outcome = await service.persistSessionUpdatesForSportEvent(event.id, [session({ startsAt: null })], PROVIDER);

    expect(store.fieldSideRows).toEqual([]);
    expect(outcome.updatesPersisted).toBe(0);
  });

  it('stamps the feed\'s race with the current time when the service has no clock of its own', async () => {
    const { store, event } = await setup(Sport.AUTO_RACING);
    const service = calledVia(new RaceResultService({ now: () => new Date(), ...NO_SETTLED_SLOTS, ...UNCONTENDED_SCOPE_LOCKS,
      field: store.fieldRepo(), mappings: store.mappingRepo(),
      fieldGames: store.fieldGameRepo(), rounds: store.roundRepo(), sessionTypes: { findEventPlayedSessions: async () => ({ every: false, types: new Set(['Race']) }) },
    }), viaAdmin(), { persistSessionUpdatesForSportEvent: viaJobHandler });
    const before = Date.now();

    await service.persistSessionUpdatesForSportEvent(event.id, [session()], PROVIDER);

    expect(store.standingRows.every((standing) => (standing.asOf?.getTime() ?? 0) >= before)).toBe(true);
  });

  it('writes nothing when the league plays no session the feed sent', async () => {
    playedSessionTypes = [];
    const { store, service, event } = await setup(Sport.AUTO_RACING);

    const outcome = await service.persistSessionUpdatesForSportEvent(event.id, [session()], PROVIDER);

    expect(store.fieldSideRows).toEqual([]);
    expect(outcome).toMatchObject({ updatesReturned: 3, updatesPersisted: 0, updatesSkipped: 3 });
  });
});

describe('RaceResultService — an order changed after its slot settled (18.B)', () => {
  const PROVIDER = ProviderCode.BALLDONTLIE;
  const runner = (name: string, position: number) => ({ participantExternalId: `feed-${name}`, status: GameSideStatus.FINISHED, position });
  const race = (first: string, second: string): RaceSessionUpdate => ({
    providerSessionId: '5503', sessionType: 'Race', startsAt: '2026-05-02T20:00:00.000Z', isOfficial: true,
    runners: [runner(first, 1), runner(second, 2), { participantExternalId: 'feed-Comet', status: GameSideStatus.DID_NOT_FINISH, position: null }],
  });

  /** The settled-slot step, recording the slots each write names before it is made. */
  function recordingSettledSlots() {
    const named: string[][] = [];
    return { named, settledSlots: { raiseIfSettled: (_sportEventId: string, seasonSlotIds: Iterable<string>) => { named.push([...seasonSlotIds]); return Promise.resolve(); } } };
  }

  beforeEach(() => { playedSessionTypes = ['Race']; });

  it('hands the race\'s slot to the settled-slot step before the feed\'s corrected race is written, and nothing for a race sent again unchanged', async () => {
    const { named, settledSlots } = recordingSettledSlots();
    const { store, service, event } = await setup(Sport.AUTO_RACING, settledSlots);
    const raceSlot = expectDefined((await store.roundRepo().findBySportEvent(event.id))[0], 'race round').slot.seasonSlotId;

    await service.persistSessionUpdatesForSportEvent(event.id, [race('Arrow', 'Bolt')], PROVIDER);
    await service.persistSessionUpdatesForSportEvent(event.id, [race('Arrow', 'Bolt')], PROVIDER);
    await service.persistSessionUpdatesForSportEvent(event.id, [race('Bolt', 'Arrow')], PROVIDER);

    expect(named).toEqual([[raceSlot], [raceSlot]]);
  });

  it('writes nothing when the settled-slot step fails, and the failure reaches the caller', async () => {
    const { store, service, event } = await setup(Sport.HORSE_RACING, { raiseIfSettled: () => Promise.reject(new Error('findings write failed')) });

    await expect(service.persistSessionUpdatesForSportEvent(event.id, [race('Arrow', 'Bolt')], PROVIDER)).rejects.toThrow('findings write failed');

    expect(store.fieldSideRows).toEqual([]);
  });
});
