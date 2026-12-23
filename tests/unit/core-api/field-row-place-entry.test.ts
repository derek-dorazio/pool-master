import { jest } from '@jest/globals';
import {
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideLockScope,
  ParticipantStandingStatus,
  ScoringFamily,
  Sport,
  type AdminOverrideKey,
  type AdminOverrideScope,
  type AdminOverrideStoredValue,
  type FactSource,
  type SportEvent,
  type StandingAdminOverride,
  ProviderSyncKind,
} from '@poolmaster/shared/domain';
import type { FieldStanding } from '@poolmaster/shared/db';
import { AdminOverrideEntries } from '../../../packages/core-api/src/modules/admin-overrides/admin-entry';
import type { FieldRowPlace } from '../../../packages/core-api/src/modules/admin-overrides/fact-policies';
import { FieldRowPlaceEntry } from '../../../packages/core-api/src/modules/events/field-row-place-entry';
import { eventPlaceIsFed } from '../../../packages/core-api/src/modules/scoring-families/event-place-source';
import { factAt, standingOverrideOn } from '../../support/standing-overrides';

// A root admin's place for one field row (#3284): only where the event's place is fed, a correction
// over the feed's stated place or a fill where it stated none, with one FIELD_ROW_PLACE override on
// the field row opened with the write.

const EVENT_ID = 'event-golf';
const ROW_ID = 'field-row-ana';
const NOW = new Date('2027-04-10T12:00:00.000Z');
const NOTE = 'The playoff was won at the second extra hole.';
const ADMIN = { userId: 'admin-1', note: NOTE };

/** Ana's standing as the feed stated it: shares third. */
function fedStanding(place: Pick<FieldStanding, 'position' | 'displayPosition'> = { position: 3, displayPosition: 'T3' }): FieldStanding {
  return { id: 'standing-1', sportEventParticipantId: ROW_ID, ...place, status: ParticipantStandingStatus.COMPLETE, asOf: NOW, total: 276, scoreToPar: -12, createdAt: NOW };
}

/** The entry over an event of a scoring family, a test event or not, with Ana's standing or none, and the place override that stands on it, if any. */
interface EntrySetup { family?: ScoringFamily; isTest?: boolean; standing?: FieldStanding | null; standingOverride?: StandingAdminOverride | null; onField?: boolean }

function entry({ family = ScoringFamily.STROKE_PLAY, isTest = false, standing = fedStanding(), standingOverride = null, onField = true }: EntrySetup = {}) {
  const standings: FieldStanding[] = standing === null ? [] : [standing];
  const writePlace = jest.fn(async (_eventId: string, rowId: string, place: FieldRowPlace | null, _source: FactSource, _at: Date) => {
    const before = standings.find((each) => each.sportEventParticipantId === rowId);
    if (before !== undefined) Object.assign(before, { position: place?.position ?? null, displayPosition: place?.displayPosition ?? null });
  });
  const opened: Array<{ subject: AdminOverrideKey; kind: AdminOverrideKind; enteredByUserId: string | null; note: string }> = [];
  const closed: Array<{ id: string; closedValue: AdminOverrideStoredValue | null }> = [];
  // Each step in order: the event's lock, and each read of the standing, so a test can see the lock comes first.
  const steps: string[] = [];
  const overrides = {
    lock: async (scope: AdminOverrideScope) => { steps.push(`lock ${scope.kind} ${scope.kind === AdminOverrideLockScope.SPORT_EVENT ? scope.sportEventId : scope.kind}`); },
    standingOverride: async (_subject: AdminOverrideKey): Promise<StandingAdminOverride | null> => standingOverride,
    open: async (opening: (typeof opened)[number]) => { opened.push(opening); return standingOverrideOn(ROW_ID, { id: 'opened', kind: opening.kind, ...factAt(AdminOverrideFact.FIELD_ROW_PLACE, { sportEventId: EVENT_ID, sportEventParticipantId: ROW_ID }) }); },
    closeByAdmin: async (id: string, close: { reason: string; closedValue: AdminOverrideStoredValue | null }) => { closed.push({ id, closedValue: close.closedValue }); return true; },
    openMany: async () => { throw new Error('A place entry opens one override.'); },
    closeManyByAdmin: async () => { throw new Error('A place entry closes one override.'); },
  };
  const event = { id: EVENT_ID, sport: Sport.GOLF, scoringFamily: family } as SportEvent;
  const placeEntry = new FieldRowPlaceEntry({
    sportEvents: { findById: async (id) => (id === EVENT_ID ? event : null), findHandEntryState: async (id: string) => (id === EVENT_ID ? { testEvent: isTest, fedKinds: isTest ? [] : [ProviderSyncKind.SCORES] } : null) },
    field: { findById: async (id) => (id === ROW_ID && onField ? { id: ROW_ID, sportEventId: EVENT_ID } as Awaited<ReturnType<ConstructorParameters<typeof FieldRowPlaceEntry>[0]['field']['findById']>> : null) },
    fieldGames: { findStandingsOfRows: async (ids) => { steps.push('read standing'); return standings.filter((each) => ids.includes(each.sportEventParticipantId)); } },
    places: { writePlace },
    overrides,
    entries: new AdminOverrideEntries({ overrides, scopeLocks: overrides }),
    now: () => NOW,
  });
  return { placeEntry, writePlace, opened, closed, steps, standings };
}

describe('eventPlaceIsFed', () => {
  it('answers fed only for a stroke play event a feed syncs: a race\'s and a bracket\'s places are worked out from results, and so is every test event\'s', () => {
    const answers = Object.values(ScoringFamily).map((scoringFamily) => [scoringFamily, eventPlaceIsFed({ scoringFamily }, { isTestEvent: false }), eventPlaceIsFed({ scoringFamily }, { isTestEvent: true })]);

    expect(answers).toEqual([
      [ScoringFamily.STROKE_PLAY, true, false],
      [ScoringFamily.FINISH_POSITION, false, false],
      [ScoringFamily.HEAD_TO_HEAD, false, false],
    ]);
  });
});

describe('FieldRowPlaceEntry', () => {
  it('saves a place over the feed\'s on a synced stroke play event as the admin\'s, shown "T2" when tied, and opens a CORRECTION override on the field row with the admin and the note', async () => {
    const { placeEntry, writePlace, opened } = entry();

    const answer = await placeEntry.enter(EVENT_ID, ROW_ID, { position: 2, tied: true }, ADMIN);

    expect(answer).toEqual({ place: { position: 2, displayPosition: 'T2' }, adminOverrideId: 'opened' });
    expect(writePlace).toHaveBeenCalledWith(EVENT_ID, ROW_ID, { position: 2, displayPosition: 'T2' }, { kind: 'ADMIN', userId: 'admin-1', note: NOTE }, NOW);
    expect(opened).toEqual([{ subject: { fact: AdminOverrideFact.FIELD_ROW_PLACE, subjectId: ROW_ID }, kind: AdminOverrideKind.CORRECTION, enteredByUserId: 'admin-1', enteredAt: NOW, note: NOTE }]);
  });

  it('opens a FILL where the feed has stated no place for a row that has a standing', async () => {
    const { placeEntry, opened } = entry({ standing: fedStanding({ position: null, displayPosition: null }) });

    await placeEntry.enter(EVENT_ID, ROW_ID, { position: 1, tied: false }, ADMIN);

    expect(opened.map(({ kind }) => kind)).toEqual([AdminOverrideKind.FILL]);
  });

  it('takes the event\'s lock before it reads the row\'s standing, so the score sync cannot write between the read and the entry', async () => {
    const { placeEntry, steps } = entry();

    await placeEntry.enter(EVENT_ID, ROW_ID, { position: 1, tied: false }, ADMIN);

    expect(steps).toEqual([`lock SPORT_EVENT ${EVENT_ID}`, 'read standing']);
  });

  it.each([
    [ScoringFamily.FINISH_POSITION, false],
    [ScoringFamily.HEAD_TO_HEAD, false],
    [ScoringFamily.STROKE_PLAY, true],
  ])('refuses 422 EVENT_PLACE_WORKED_OUT where the event\'s place is worked out (%s, test event %s), writing nothing and taking no lock', async (family, isTest) => {
    const { placeEntry, writePlace, opened, steps } = entry({ family, isTest });

    await expect(placeEntry.enter(EVENT_ID, ROW_ID, { position: 1, tied: false }, ADMIN)).rejects.toMatchObject({ code: 'EVENT_PLACE_WORKED_OUT', statusCode: 422 });
    expect([writePlace.mock.calls, opened, steps]).toEqual([[], [], []]);
  });

  it('refuses 404 EVENT_PARTICIPANT_NOT_FOUND for a row not on the event\'s field, and for an unknown event', async () => {
    await expect(entry({ onField: false }).placeEntry.enter(EVENT_ID, ROW_ID, { position: 1, tied: false }, ADMIN)).rejects.toMatchObject({ code: 'EVENT_PARTICIPANT_NOT_FOUND', statusCode: 404 });
    await expect(entry().placeEntry.offer('event-unknown', ROW_ID)).rejects.toMatchObject({ code: 'EVENT_PARTICIPANT_NOT_FOUND', statusCode: 404 });
  });

  it('refuses 409 EVENT_PLACE_NO_STANDING for a row with no standing yet, writing nothing', async () => {
    const { placeEntry, writePlace, opened } = entry({ standing: null });

    await expect(placeEntry.enter(EVENT_ID, ROW_ID, { position: 1, tied: false }, ADMIN)).rejects.toMatchObject({ code: 'EVENT_PLACE_NO_STANDING', statusCode: 409 });
    expect([writePlace.mock.calls, opened]).toEqual([[], []]);
  });

  it('refuses 409 ADMIN_OVERRIDE_SAME_AS_FEED for the place the row already holds, shown the same way, writing nothing', async () => {
    const { placeEntry, writePlace, opened } = entry();

    await expect(placeEntry.enter(EVENT_ID, ROW_ID, { position: 3, tied: true }, ADMIN)).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_SAME_AS_FEED', statusCode: 409 });
    expect([writePlace.mock.calls, opened]).toEqual([[], []]);
  });

  it('refuses 409 ADMIN_OVERRIDE_REMOVE_TO_RESTORE for the feed\'s place a standing correction holds out, and supersedes the correction with any other place', async () => {
    const correction = standingOverrideOn(ROW_ID, { id: 'standing-correction', kind: AdminOverrideKind.CORRECTION, heldFeedValue: { position: 3, displayPosition: 'T3' }, ...factAt(AdminOverrideFact.FIELD_ROW_PLACE, { sportEventId: EVENT_ID, sportEventParticipantId: ROW_ID }) });
    const held = entry({ standing: fedStanding({ position: 1, displayPosition: '1' }), standingOverride: correction });

    await expect(held.placeEntry.enter(EVENT_ID, ROW_ID, { position: 3, tied: true }, ADMIN)).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_REMOVE_TO_RESTORE', statusCode: 409 });
    await held.placeEntry.enter(EVENT_ID, ROW_ID, { position: 2, tied: false }, ADMIN);
    expect(held.closed).toEqual([{ id: 'standing-correction', closedValue: { position: 1, displayPosition: '1' } }]);
    expect(held.opened.map(({ kind }) => kind)).toEqual([AdminOverrideKind.CORRECTION]);
  });

  it('offers the entry with the row\'s place and the override holding it where the place is fed, and not where it is worked out or the row has no standing', async () => {
    const correction = standingOverrideOn(ROW_ID, { id: 'standing-correction', kind: AdminOverrideKind.CORRECTION, ...factAt(AdminOverrideFact.FIELD_ROW_PLACE, { sportEventId: EVENT_ID, sportEventParticipantId: ROW_ID }) });

    await expect(entry({ standingOverride: correction }).placeEntry.offer(EVENT_ID, ROW_ID)).resolves.toEqual({ place: { position: 3, displayPosition: 'T3' }, enterable: true, adminOverrideId: 'standing-correction' });
    await expect(entry({ family: ScoringFamily.FINISH_POSITION }).placeEntry.offer(EVENT_ID, ROW_ID)).resolves.toEqual({ place: { position: 3, displayPosition: 'T3' }, enterable: false, adminOverrideId: null });
    await expect(entry({ isTest: true }).placeEntry.offer(EVENT_ID, ROW_ID)).resolves.toMatchObject({ enterable: false });
    await expect(entry({ standing: null }).placeEntry.offer(EVENT_ID, ROW_ID)).resolves.toEqual({ place: null, enterable: false, adminOverrideId: null });
  });
});
