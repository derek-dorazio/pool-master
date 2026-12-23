import { offsetBetween, shiftedDocument, weeksFrom, WEEK_MS } from '@poolmaster/test-data-documents/shift';
import { strokePlayDocuments } from '@poolmaster/test-data-documents/writer';

const season = strokePlayDocuments({
  source: { providerCode: 'TEST_DATA', providerLeagueCode: 'test-tour' },
  providerSeasonId: '2025',
  events: [{
    externalId: 'open', name: 'The Open', slotKey: 'THE_OPEN', startDay: '2025-07-17', endDay: '2025-07-20', rounds: 4, par: 71, holesPerRound: 18,
    field: [{ externalId: 'g-1', name: 'Ada Stone', rounds: [70, 70, 70, 70] }],
  }],
});
const [events, field] = season.map(({ document }) => document) as [NonNullable<(typeof season)[number]>['document'], NonNullable<(typeof season)[number]>['document']];

describe('moving a document\'s dates', () => {
  it('moves every instant the contract types as a datetime by whole weeks and leaves every other value as it is', () => {
    if (events.kind !== 'EVENTS') throw new Error('The first document is the EVENTS one');
    const moved = shiftedDocument(events, { weeks: 52 });
    if (moved.kind !== 'EVENTS') throw new Error('The kind is kept');
    const event = moved.events[0] as (typeof moved.events)[number] | undefined;
    if (event === undefined) throw new Error('The event is kept');
    const later = (instant: string) => new Date(Date.parse(instant) + 52 * WEEK_MS).toISOString();
    expect(event).toMatchObject({ startDate: later('2025-07-17T00:00:00.000Z'), end: { at: later('2025-07-20T00:00:00.000Z'), precision: 'DATE' }, name: 'The Open', rounds: 4 });
    expect(event.providerSlots).toEqual([{ place: { matchType: 'PROVIDER_CODE', code: 'THE_OPEN' }, startsAt: later('2025-07-17T00:00:00.000Z'), startsAtPrecision: 'DATE', endsAt: later('2025-07-20T00:00:00.000Z'), endsAtPrecision: 'DATE' }]);
    // A day-only date stays at the start of its day, and keeps its weekday.
    expect(new Date(event.startDate).getUTCHours()).toBe(0);
    expect(new Date(event.startDate).getUTCDay()).toBe(new Date('2025-07-17T00:00:00.000Z').getUTCDay());
  });

  it('moves a FIELD document\'s event and keeps its field as stated', () => {
    if (field.kind !== 'FIELD') throw new Error('The second document is the FIELD one');
    const moved = shiftedDocument(field, { weeks: 1 });
    if (moved.kind !== 'FIELD') throw new Error('The kind is kept');
    expect(moved.event.startDate).toBe('2025-07-24T00:00:00.000Z');
    expect(moved.event.participants).toEqual(field.event.participants);
  });

  it('refuses a move that is not a whole number of weeks', () => {
    expect(() => shiftedDocument(events, { weeks: 1.5 })).toThrow('whole weeks');
  });

  it('starts the first event on or after the asked moment, never before it', () => {
    const from = new Date('2025-07-17T00:00:00.000Z');
    expect(weeksFrom(from, new Date(from.getTime() + 52 * WEEK_MS))).toEqual({ weeks: 52 });
    expect(weeksFrom(from, new Date(from.getTime() + 52 * WEEK_MS + 1))).toEqual({ weeks: 53 });
  });

  it('reads back the move a loaded document was given, and refuses one that is not whole weeks', () => {
    expect(offsetBetween('2025-07-17T00:00:00.000Z', '2026-07-16T00:00:00.000Z')).toEqual({ weeks: 52 });
    expect(() => offsetBetween('2025-07-17T00:00:00.000Z', '2026-07-17T00:00:00.000Z')).toThrow('not a whole number of weeks');
  });
});
