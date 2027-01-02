import { DomainEventType } from '../../../packages/core-api/src/modules/domain-events';
import { calledVia, viaAdmin, viaJobHandler } from '../../support/in-memory-background-jobs';
import { EventWrite } from '../../../packages/core-api/src/modules/events/event-derivations';
import { AdminOverrideFact, AdminOverrideKind, GameSideStatus, ParticipantStandingStatus, Sport, SportEventParticipantStatus, ProviderCode, type StandingAdminOverride } from '@poolmaster/shared/domain';
import {
  RaceResultService,
} from '../../../packages/core-api/src/modules/scoring-families/finish-position/race-result-service';
import { InMemorySportEvents } from '../../support/in-memory-sport-events';
import type { RaceSessionUpdate } from '@poolmaster/shared/dto';
import type { FieldGameRepository } from '@poolmaster/shared/db';
import { NO_SETTLED_SLOTS } from '../../support/no-settled-slots';
import { expectDefined } from '../../support/expect-defined';
import { UNCONTENDED_EVENT_ROWS } from '../../support/in-memory-sport-events';
import { scoringFamilyDefinitions } from '../../support/scoring-family-definitions';
import { recordingDerivations } from '../../support/event-derivations';
import { factAt, NO_STANDING_OVERRIDES, standingOverrideOn } from '../../support/standing-overrides';

/** A test participant's id, fixed by its name, so a row names it by id as the feed does (#2114). */
const idOf = (name: string): string => `participant-${name.toLowerCase().replace(/\s+/g, '-')}`;

// A race's results against an in-memory store (#622, #2045, #3284): the feed's sessions it writes, a
// root admin's correction of one runner, and the standings a write leaves behind. The Prisma adapter's writes against
// Postgres are in race-results.integration.

const NOW = new Date('2026-05-02T22:30:00.000Z');

/** The session types the event's league plays as Rounds, as its session type mappings name them. */
let playedSessionTypes: string[] = ['Race'];

/** The root admin overrides of runners' results standing when the feed writes: none unless a test enters one. */
let standingResults: StandingAdminOverride[] = [];

async function setup(sport: Sport = Sport.HORSE_RACING, settledSlots: Pick<typeof NO_SETTLED_SLOTS.settledSlots, 'raiseIfSettled'> = NO_SETTLED_SLOTS.settledSlots, fieldGamesOf: (repo: FieldGameRepository) => FieldGameRepository = (repo) => repo) {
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
  const service = calledVia(new RaceResultService({ overrides: { standingOverridesToWrite: async () => standingResults }, derivations: recordingDerivations(), settledSlots,
    events: store.sportEventRepo(),
    scoringFamilyDefinitions,
    field: store.fieldRepo(),
    mappings: store.mappingRepo(),
    fieldGames: fieldGamesOf(store.fieldGameRepo()),
    rounds: store.roundRepo(),
    playedSessions: { ofScoresSync: async () => ({ every: false, types: new Set(playedSessionTypes) }) },
    ...UNCONTENDED_EVENT_ROWS,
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

  beforeEach(() => { playedSessionTypes = ['Race']; standingResults = []; });

  it('writes the race as the event\'s Round 1 Game with each driver\'s result and the standings, leaving practice unwritten', async () => {
    const { store, service, event, arrow, bolt, comet } = await setup(Sport.AUTO_RACING);

    const outcome = await service.persistSessionUpdatesForSportEvent(event.id, [practice, session()], [], PROVIDER);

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

    const outcome = await service.persistSessionUpdatesForSportEvent(event.id, [session()], [], PROVIDER);

    // The publisher's derive records the results: the feed write itself writes no rebuild.
    expect(store.backgroundJobs).toEqual([]);
    expect(outcome.changed).toEqual([{ sportEventId: event.id, wrote: [EventWrite.MATCH_STATUS_MOVED], results: [{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId: event.id }] }]);
  });

  it('counts the runners of a refused race session whose finish differs from the stored one, leaving out a session the event does not play, one with no start and an unmapped runner, a runner with no stored result among them, writing nothing (#3798)', async () => {
    const { store, service, event } = await setup(Sport.AUTO_RACING);
    await service.persistSessionUpdatesForSportEvent(event.id, [session()], [], PROVIDER);
    const stored = store.fieldSideRows.map((side) => ({ ...side }));

    await expect(service.countFinishesDiffering(event.id, [session()], PROVIDER)).resolves.toBe(0);
    await expect(service.countFinishesDiffering(event.id, [practice, session({ runners: [runner('Arrow', 2), runner('Bolt', 1), runner('Comet', null, GameSideStatus.DID_NOT_FINISH), { participantExternalId: 'feed-Nobody', status: GameSideStatus.FINISHED, position: 4 }] })], PROVIDER)).resolves.toBe(2);
    await expect(service.countFinishesDiffering(event.id, [practice], PROVIDER)).resolves.toBe(0);
    // A session with no start yet is no round of the event; a runner on the field with no stored result differs.
    await expect(service.countFinishesDiffering(event.id, [session({ startsAt: null })], PROVIDER)).resolves.toBe(0);
    store.fieldSideRows.splice(store.fieldSideRows.findIndex((side) => side.position === 2), 1);
    await expect(service.countFinishesDiffering(event.id, [session()], PROVIDER)).resolves.toBe(1);
    expect(store.fieldSideRows).toEqual(stored.filter((side) => side.position !== 2));
  });

  it('writes a race under way as in progress, with no completion time', async () => {
    const { store, service, event } = await setup(Sport.AUTO_RACING);

    await service.persistSessionUpdatesForSportEvent(event.id, [session({ isOfficial: false })], [], PROVIDER);

    expect(store.fieldSideRows.map((side) => side.gameCompletedAt)).toEqual([null, null, null]);
  });

  it('writes nothing, and reports no change for the publisher to derive, when the feed sends the same results again', async () => {
    const { service, event } = await setup(Sport.AUTO_RACING);
    await service.persistSessionUpdatesForSportEvent(event.id, [session()], [], PROVIDER);

    const again = await service.persistSessionUpdatesForSportEvent(event.id, [session()], [], PROVIDER);

    expect([again.updatesPersisted, again.changed]).toEqual([0, []]);
  });

  it('skips a driver no participant is mapped to and names them, writing the rest', async () => {
    const { store, service, event } = await setup(Sport.AUTO_RACING);

    const outcome = await service.persistSessionUpdatesForSportEvent(event.id, [session({ runners: [runner('Arrow', 1), runner('Nobody', 2)] })], [], PROVIDER);

    expect(store.fieldSideRows).toHaveLength(1);
    expect(outcome).toMatchObject({ updatesPersisted: 1, updatesSkipped: 1, unmappedExternalIds: ['feed-Nobody'] });
  });

  it('numbers the sessions it writes past one that could not be read, so a race is never written as the unread sprint\'s Round (#4494)', async () => {
    playedSessionTypes = ['Race', 'Sprint'];
    const { store, service, event } = await setup(Sport.AUTO_RACING);
    const sprint = { providerSessionId: '5504', sessionType: 'Sprint', startsAt: '2026-05-01T10:00:00.000Z' };

    // The unread sprint is Round 1, so the race is Round 2, which this one-round event does not have.
    await service.persistSessionUpdatesForSportEvent(event.id, [session()], [sprint], PROVIDER);

    expect(store.fieldSideRows).toEqual([]);
  });

  it('writes nothing for a session the event has no Round for, such as a second played type the event was built without', async () => {
    playedSessionTypes = ['Race', 'Sprint'];
    const { store, service, event } = await setup(Sport.AUTO_RACING);
    const sprint = session({ providerSessionId: '5504', sessionType: 'Sprint', startsAt: '2026-05-01T10:00:00.000Z' });

    // The sprint is Round 1 and the race Round 2, which this one-round event does not have.
    const outcome = await service.persistSessionUpdatesForSportEvent(event.id, [sprint, session()], [], PROVIDER);

    expect(store.fieldSideRows).toHaveLength(3);
    expect(outcome.updatesSkipped).toBe(3);
  });

  /** Bolt placed third by a root admin's correction over the feed's second (#3284), with its override standing on Bolt's side. */
  async function boltCorrectedToThird() {
    const setupResult = await setup(Sport.AUTO_RACING);
    const { store, service, event, bolt } = setupResult;
    await service.persistSessionUpdatesForSportEvent(event.id, [session()], [], PROVIDER);
    const side = expectDefined(store.fieldSideRows.find((each) => each.sportEventParticipantId === bolt.id));
    await service.correctResult(event.id, side, { status: GameSideStatus.FINISHED, position: 3 }, { kind: 'ADMIN', userId: 'admin-1', note: 'The stewards placed Bolt third.' }, NOW);
    standingResults = [standingOverrideOn(side.gameId, { id: 'override-bolt', kind: AdminOverrideKind.CORRECTION, subjectId: side.sideResultId, ...factAt(AdminOverrideFact.RACE_RESULT, { sportEventId: event.id, gameId: side.gameId, sideNumber: side.sideNumber }) })];
    return setupResult;
  }

  it('leaves a runner a root admin corrected as entered when the feed sends its own result again, ranks the event on the admin\'s place, and flags the override (#3284)', async () => {
    const { store, service, event, arrow, bolt } = await boltCorrectedToThird();

    const outcome = await service.persistSessionUpdatesForSportEvent(event.id, [session({ runners: [runner('Arrow', 1), runner('Bolt', 2), runner('Comet', 3)] })], [], PROVIDER);

    const placed = new Map(store.fieldSideRows.map((side) => [side.sportEventParticipantId, side.position]));
    expect(placed.get(bolt.id)).toBe(3);
    expect(store.standingRows.find((standing) => standing.sportEventParticipantId === bolt.id)?.position).toBe(3);
    expect(store.standingRows.find((standing) => standing.sportEventParticipantId === arrow.id)?.position).toBe(1);
    expect(outcome.overrideFlags.map((flag) => flag.overrideId)).toEqual(['override-bolt']);
    expect(outcome.closedOverrideIds).toEqual([]);
  });

  it('closes the override of a runner a root admin corrected once the feed sends the admin\'s result, writing the rest of the race (#3284)', async () => {
    const { store, service, event, bolt, comet } = await boltCorrectedToThird();

    const outcome = await service.persistSessionUpdatesForSportEvent(event.id, [session({ runners: [runner('Arrow', 1), runner('Bolt', 3), runner('Comet', 2)] })], [], PROVIDER);

    const placed = new Map(store.fieldSideRows.map((side) => [side.sportEventParticipantId, side.position]));
    expect([placed.get(bolt.id), placed.get(comet.id)]).toEqual([3, 2]);
    expect(outcome.closedOverrideIds).toEqual(['override-bolt']);
    expect(outcome.overrideFlags).toEqual([]);
  });

  it('closes the override of a runner a root admin corrected when the feed sends every result as it stands, writing no Game (#3284)', async () => {
    const { store, service, event, bolt } = await boltCorrectedToThird();
    const before = store.fieldSideRows.map((side) => ({ ...side }));

    const outcome = await service.persistSessionUpdatesForSportEvent(event.id, [session({ runners: [runner('Arrow', 1), runner('Bolt', 3), runner('Comet', null, GameSideStatus.DID_NOT_FINISH)] })], [], PROVIDER);

    expect(outcome.closedOverrideIds).toEqual(['override-bolt']);
    expect(outcome.changed).toEqual([]);
    expect(store.fieldSideRows.find((side) => side.sportEventParticipantId === bolt.id)?.position).toBe(3);
    expect(store.fieldSideRows.map((side) => side.position)).toEqual(before.map((side) => side.position));
  });

  it('stays quiet on a correction when the feed sends again the result the override already holds out, keeping the admin\'s place (#3284)', async () => {
    const { store, service, event, bolt } = await boltCorrectedToThird();
    standingResults = standingResults.map((standing) => ({ ...standing, heldFeedValue: { status: GameSideStatus.FINISHED, position: 2 }, heldFeedValueAt: NOW }));

    const outcome = await service.persistSessionUpdatesForSportEvent(event.id, [session()], [], PROVIDER);

    expect(store.fieldSideRows.find((side) => side.sportEventParticipantId === bolt.id)?.position).toBe(3);
    expect(outcome.closedOverrideIds).toEqual([]);
    expect(outcome.overrideFlags.map((flag) => flag.overrideId)).toEqual(['override-bolt']);
  });

  it('writes the feed\'s result over a runner a root admin filled with none, closing the fill (#3284)', async () => {
    const { store, service, event, comet } = await setup(Sport.AUTO_RACING);
    await service.persistSessionUpdatesForSportEvent(event.id, [session()], [], PROVIDER);
    const side = expectDefined(store.fieldSideRows.find((each) => each.sportEventParticipantId === comet.id));
    await service.correctResult(event.id, side, null, { kind: 'ADMIN', userId: 'admin-1', note: 'Result under review.' }, NOW);
    standingResults = [standingOverrideOn(side.gameId, { id: 'override-comet', kind: AdminOverrideKind.FILL, subjectId: side.sideResultId, ...factAt(AdminOverrideFact.RACE_RESULT, { sportEventId: event.id, gameId: side.gameId, sideNumber: side.sideNumber }) })];

    const outcome = await service.persistSessionUpdatesForSportEvent(event.id, [session()], [], PROVIDER);

    expect(store.fieldSideRows.find((each) => each.sportEventParticipantId === comet.id)?.status).toBe(GameSideStatus.DID_NOT_FINISH);
    expect(outcome.closedOverrideIds).toEqual(['override-comet']);
  });

  it('clears one runner\'s result when a root admin\'s fill is removed, keeping the side\'s row and the runner\'s standing with no place (#3284)', async () => {
    const { store, service, event, bolt } = await setup(Sport.AUTO_RACING);
    await service.persistSessionUpdatesForSportEvent(event.id, [session()], [], PROVIDER);
    const side = expectDefined(store.fieldSideRows.find((each) => each.sportEventParticipantId === bolt.id));

    await service.correctResult(event.id, side, null, { kind: 'ADMIN', userId: 'admin-1', note: 'No result.' }, NOW);

    const cleared = expectDefined(store.fieldSideRows.find((each) => each.sportEventParticipantId === bolt.id));
    expect([cleared.status, cleared.position]).toEqual([null, null]);
    const standing = expectDefined(store.standingRows.find((each) => each.sportEventParticipantId === bolt.id));
    expect([standing.position, standing.displayPosition, standing.status]).toEqual([null, null, ParticipantStandingStatus.ACTIVE]);
  });

  it('saves no place for a runner a root admin says did not finish, whatever place was sent (#3284)', async () => {
    const { store, service, event, bolt } = await setup(Sport.AUTO_RACING);
    await service.persistSessionUpdatesForSportEvent(event.id, [session()], [], PROVIDER);
    const side = expectDefined(store.fieldSideRows.find((each) => each.sportEventParticipantId === bolt.id));

    await service.correctResult(event.id, side, { status: GameSideStatus.DID_NOT_FINISH, position: 2 }, { kind: 'ADMIN', userId: 'admin-1', note: 'Retired on lap 40.' }, NOW);

    const corrected = expectDefined(store.fieldSideRows.find((each) => each.sportEventParticipantId === bolt.id));
    expect([corrected.status, corrected.position]).toEqual([GameSideStatus.DID_NOT_FINISH, null]);
  });

  it('leaves the event\'s standing on the race when a root admin corrects the earlier sprint (#3284)', async () => {
    playedSessionTypes = ['Race', 'Sprint'];
    const { store, service, event, arrow, bolt } = await setup(Sport.AUTO_RACING);
    await store.addRounds(event.id, [{ roundNumber: 2, scheduledDate: NOW }]);
    const sprint = session({ providerSessionId: '5504', sessionType: 'Sprint', startsAt: '2026-05-01T10:00:00.000Z' });
    await service.persistSessionUpdatesForSportEvent(event.id, [sprint, session()], [], PROVIDER);
    const ranked = store.standingRows.map((standing) => [standing.sportEventParticipantId, standing.position]);
    const sprintBolt = expectDefined(store.fieldSideRows.find((each) => each.sportEventParticipantId === bolt.id && each.roundNumber === 1));

    await service.correctResult(event.id, sprintBolt, { status: GameSideStatus.FINISHED, position: 1 }, { kind: 'ADMIN', userId: 'admin-1', note: 'Sprint penalty reversed.' }, NOW);

    expect(store.standingRows.map((standing) => [standing.sportEventParticipantId, standing.position])).toEqual(ranked);
    expect(ranked.slice(0, 2)).toEqual([[arrow.id, 1], [bolt.id, 2]]);
  });

  it('writes a runner the feed newly places beside a runner a root admin corrected, deciding only the corrected one (#3284)', async () => {
    const { store, service, event, comet } = await setup(Sport.AUTO_RACING);
    await service.persistSessionUpdatesForSportEvent(event.id, [session({ runners: [runner('Arrow', 1), runner('Bolt', 2)] })], [], PROVIDER);
    const bolt = expectDefined(store.fieldSideRows[1]);
    await service.correctResult(event.id, bolt, { status: GameSideStatus.FINISHED, position: 3 }, { kind: 'ADMIN', userId: 'admin-1', note: 'Placed third.' }, NOW);
    standingResults = [standingOverrideOn(bolt.gameId, { id: 'override-bolt', kind: AdminOverrideKind.CORRECTION, subjectId: bolt.sideResultId, ...factAt(AdminOverrideFact.RACE_RESULT, { sportEventId: event.id, gameId: bolt.gameId, sideNumber: bolt.sideNumber }) })];

    const outcome = await service.persistSessionUpdatesForSportEvent(event.id, [session()], [], PROVIDER);

    expect(store.fieldSideRows.find((each) => each.sportEventParticipantId === comet.id)?.status).toBe(GameSideStatus.DID_NOT_FINISH);
    expect(outcome.overrideFlags.map((flag) => flag.overrideId)).toEqual(['override-bolt']);
  });

  it('answers the side result id its write gave the corrected runner, and fails rather than answer one when the write names no row for the runner (#3731)', async () => {
    const { store, service, event } = await setup(Sport.AUTO_RACING);
    await service.persistSessionUpdatesForSportEvent(event.id, [session()], [], PROVIDER);
    const bolt = expectDefined(store.fieldSideRows[1]);
    const written = await service.correctResult(event.id, bolt, { status: GameSideStatus.FINISHED, position: 3 }, { kind: 'ADMIN', userId: 'admin-1', note: 'Placed third.' }, NOW);
    expect(written.sideResultId).toBe(store.fieldSideRows.find((each) => each.sportEventParticipantId === bolt.sportEventParticipantId)?.sideResultId);

    const silent = await setup(Sport.AUTO_RACING, undefined, (repo) => ({ ...repo, applyResults: async (...args) => { await repo.applyResults(...args); return { sideResults: [] }; } }));
    await silent.service.persistSessionUpdatesForSportEvent(silent.event.id, [session()], [], PROVIDER);
    const silentBolt = expectDefined(silent.store.fieldSideRows[1]);
    await expect(silent.service.correctResult(silent.event.id, silentBolt, { status: GameSideStatus.FINISHED, position: 3 }, { kind: 'ADMIN', userId: 'admin-1', note: 'Placed third.' }, NOW))
      .rejects.toThrow('was not answered by its write');
  });

  it('refuses a correction of a side the race\'s Game does not have with 404 EVENT_PARTICIPANT_NOT_FOUND, writing nothing', async () => {
    const { store, service, event } = await setup(Sport.AUTO_RACING);
    await service.persistSessionUpdatesForSportEvent(event.id, [session()], [], PROVIDER);
    const [first] = store.fieldSideRows;
    const before = store.fieldSideRows.map((side) => ({ ...side }));

    await expect(service.correctResult(event.id, { gameId: expectDefined(first).gameId, sideNumber: 99 }, { status: GameSideStatus.FINISHED, position: 1 }, { kind: 'ADMIN', userId: 'admin-1', note: 'No such runner.' }, NOW))
      .rejects.toMatchObject({ code: 'EVENT_PARTICIPANT_NOT_FOUND' });
    expect(store.fieldSideRows).toEqual(before);
  });

  it('refuses a correction on an event whose scoring family keeps no race results with 422 EVENT_SCORING_FAMILY_MISMATCH, writing nothing', async () => {
    const { store, service, event } = await setup(Sport.GOLF);

    await expect(service.correctResult(event.id, { gameId: 'any-game', sideNumber: 1 }, { status: GameSideStatus.FINISHED, position: 1 }, { kind: 'ADMIN', userId: 'admin-1', note: 'Not a race.' }, NOW))
      .rejects.toMatchObject({ code: 'EVENT_SCORING_FAMILY_MISMATCH' });
    expect(store.fieldSideRows).toEqual([]);
  });

  it('corrects one runner\'s result in the admin\'s name with the race left official, ranking the event\'s standing again (#3284)', async () => {
    const { store, arrow, bolt } = await boltCorrectedToThird();

    const ranked = new Map(store.standingRows.map((standing) => [standing.sportEventParticipantId, standing.position]));
    expect([ranked.get(arrow.id), ranked.get(bolt.id)]).toEqual([1, 3]);
    expect(store.fieldSideRows.every((side) => side.gameCompletedAt?.getTime() === NOW.getTime())).toBe(true);
  });

  it('writes a corrected race again, reporting each driver whose result moved as updated', async () => {
    const { store, service, event, arrow, bolt } = await setup(Sport.AUTO_RACING);
    await service.persistSessionUpdatesForSportEvent(event.id, [session()], [], PROVIDER);

    const corrected = await service.persistSessionUpdatesForSportEvent(event.id, [session({ runners: [runner('Arrow', 2), runner('Bolt', 1), runner('Comet', null, GameSideStatus.DID_NOT_FINISH)] })], [], PROVIDER);

    const placed = new Map(store.fieldSideRows.map((side) => [side.sportEventParticipantId, side.position]));
    expect([placed.get(arrow.id), placed.get(bolt.id)]).toEqual([2, 1]);
    expect(corrected.writeDiagnostics.summary).toMatchObject({ updated: 3, created: 0 });
  });

  it('skips a mapped driver who is not on the event\'s field, without naming them unmapped', async () => {
    const { store, service, event } = await setup(Sport.AUTO_RACING);
    store.addParticipant(store.sports[0].id, 'Reserve', { id: idOf('Reserve'), externalId: 'feed-Reserve' });

    const outcome = await service.persistSessionUpdatesForSportEvent(event.id, [session({ runners: [runner('Arrow', 1), runner('Reserve', 2)] })], [], PROVIDER);

    expect(outcome).toMatchObject({ updatesPersisted: 1, updatesSkipped: 1, unmappedExternalIds: [] });
  });

  it('shows runners in a dead heat as sharing a "T" place on their standings', async () => {
    const { store, service, event, arrow, bolt, comet } = await setup(Sport.HORSE_RACING);
    await service.persistSessionUpdatesForSportEvent(event.id, [session({ runners: [runner('Arrow', 1), runner('Bolt', 1), runner('Comet', 3)] })], [], PROVIDER);
    const display = Object.fromEntries(store.standingRows.map((standing) => [standing.sportEventParticipantId, standing.displayPosition]));
    expect(display).toEqual({ [arrow.id]: 'T1', [bolt.id]: 'T1', [comet.id]: '3' });
  });

  it('marks a runner that did not start withdrawn from the event on its standing', async () => {
    const { store, service, event, comet } = await setup(Sport.HORSE_RACING);
    await service.persistSessionUpdatesForSportEvent(event.id, [session({ runners: [runner('Arrow', 1), runner('Bolt', 2), runner('Comet', null, GameSideStatus.DID_NOT_START)] })], [], PROVIDER);
    expect(store.standingRows.find((standing) => standing.sportEventParticipantId === comet.id)?.status).toBe('WITHDRAWN');
  });

  it('plays no session the provider has not scheduled yet, writing nothing for it', async () => {
    const { store, service, event } = await setup(Sport.AUTO_RACING);

    const outcome = await service.persistSessionUpdatesForSportEvent(event.id, [session({ startsAt: null })], [], PROVIDER);

    expect(store.fieldSideRows).toEqual([]);
    expect(outcome.updatesPersisted).toBe(0);
  });

  it('stamps the feed\'s race with the current time when the service has no clock of its own', async () => {
    const { store, event } = await setup(Sport.AUTO_RACING);
    const service = calledVia(new RaceResultService({ overrides: NO_STANDING_OVERRIDES, derivations: recordingDerivations(), now: () => new Date(), ...NO_SETTLED_SLOTS, ...UNCONTENDED_EVENT_ROWS,
      events: store.sportEventRepo(), scoringFamilyDefinitions, field: store.fieldRepo(), mappings: store.mappingRepo(),
      fieldGames: store.fieldGameRepo(), rounds: store.roundRepo(), playedSessions: { ofScoresSync: async () => ({ every: false, types: new Set(['Race']) }) },
    }), viaAdmin(), { persistSessionUpdatesForSportEvent: viaJobHandler });
    const before = Date.now();

    await service.persistSessionUpdatesForSportEvent(event.id, [session()], [], PROVIDER);

    expect(store.standingRows.every((standing) => (standing.asOf?.getTime() ?? 0) >= before)).toBe(true);
  });

  it('writes nothing when the league plays no session the feed sent', async () => {
    playedSessionTypes = [];
    const { store, service, event } = await setup(Sport.AUTO_RACING);

    const outcome = await service.persistSessionUpdatesForSportEvent(event.id, [session()], [], PROVIDER);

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

  beforeEach(() => { playedSessionTypes = ['Race']; standingResults = []; });

  it('hands the race\'s slot to the settled-slot step before the feed\'s corrected race is written, and nothing for a race sent again unchanged', async () => {
    const { named, settledSlots } = recordingSettledSlots();
    const { store, service, event } = await setup(Sport.AUTO_RACING, settledSlots);
    const raceSlot = expectDefined((await store.roundRepo().findBySportEvent(event.id))[0], 'race round').slot.seasonSlotId;

    await service.persistSessionUpdatesForSportEvent(event.id, [race('Arrow', 'Bolt')], [], PROVIDER);
    await service.persistSessionUpdatesForSportEvent(event.id, [race('Arrow', 'Bolt')], [], PROVIDER);
    await service.persistSessionUpdatesForSportEvent(event.id, [race('Bolt', 'Arrow')], [], PROVIDER);

    expect(named).toEqual([[raceSlot], [raceSlot]]);
  });

  it('writes nothing when the settled-slot step fails, and the failure reaches the caller', async () => {
    const { store, service, event } = await setup(Sport.HORSE_RACING, { raiseIfSettled: () => Promise.reject(new Error('findings write failed')) });

    await expect(service.persistSessionUpdatesForSportEvent(event.id, [race('Arrow', 'Bolt')], [], PROVIDER)).rejects.toThrow('findings write failed');

    expect(store.fieldSideRows).toEqual([]);
  });
});
