import { finishPositionDocuments } from '@poolmaster/test-data-documents/writer';

const written = finishPositionDocuments({
  source: { providerCode: 'TEST_DATA', providerLeagueCode: 'test-series' },
  providerSeasonId: '2025',
  sessionType: 'Race',
  events: [
    {
      externalId: 'monaco', name: 'Monaco Grand Prix', slotKey: 'MONACO', startDay: '2025-05-25', endDay: '2025-05-25', startsAt: '2025-05-25T13:00:00.000Z', venue: 'Circuit de Monaco',
      field: [
        { externalId: 'd-1', name: 'Ada Stone', nationality: 'GB', ranking: 1, result: { status: 'FINISHED', position: 1 } },
        { externalId: 'd-2', name: 'Bea Lake', result: { status: 'FINISHED', position: 1 } },
        { externalId: 'd-3', name: 'Cy Reed', result: { status: 'DID_NOT_FINISH', position: null } },
      ],
    },
    { externalId: 'derby', name: 'The Derby', slotKey: 'DERBY', startDay: '2025-05-03', endDay: '2025-05-04', field: [{ externalId: 'h-1', name: 'Swift', result: { status: 'FINISHED', position: 1 } }] },
  ],
});

const documentAt = (index: number) => {
  const entry = written[index] as (typeof written)[number] | undefined;
  if (entry === undefined) throw new Error(`No document ${String(index)}`);
  return entry.document;
};

describe('a finish-position Season as documents', () => {
  it('writes the EVENTS document, then each event\'s FIELD and SCORES documents in date order, each SCORES document due once the race\'s last day is over', () => {
    expect(written.map(({ document, dueAt }) => [document.kind, 'eventReadId' in document ? document.eventReadId : null, dueAt])).toEqual([
      ['EVENTS', null, null],
      ['FIELD', 'derby', null], ['SCORES', 'derby', '2025-05-05T00:00:00.000Z'],
      ['FIELD', 'monaco', null], ['SCORES', 'monaco', '2025-05-26T00:00:00.000Z'],
    ]);
  });

  it('lists each event\'s race as its one session of the league\'s session type, at the race\'s start, or at its first day\'s start where it has no set moment', () => {
    const events = documentAt(0);
    if (events.kind !== 'EVENTS') throw new Error('The first document is the EVENTS one');
    expect(events.events.map((event) => [event.externalId, event.sessions])).toEqual([
      ['derby', [{ providerSessionId: 'derby', sessionType: 'Race', startsAt: '2025-05-03T00:00:00.000Z' }]],
      ['monaco', [{ providerSessionId: 'monaco', sessionType: 'Race', startsAt: '2025-05-25T13:00:00.000Z' }]],
    ]);
  });

  it('states a race with a set moment as a slot that runs from that moment to itself, as the feed states a timed event, and a race known by its days as those days (#3707)', () => {
    const events = documentAt(0);
    if (events.kind !== 'EVENTS') throw new Error('The first document is the EVENTS one');
    expect(events.events.map((event) => [event.externalId, event.providerSlots])).toEqual([
      ['derby', [{ place: { matchType: 'PROVIDER_CODE', code: 'DERBY' }, startsAt: '2025-05-03T00:00:00.000Z', startsAtPrecision: 'DATE', endsAt: '2025-05-04T00:00:00.000Z', endsAtPrecision: 'DATE' }]],
      ['monaco', [{ place: { matchType: 'PROVIDER_CODE', code: 'MONACO' }, startsAt: '2025-05-25T13:00:00.000Z', startsAtPrecision: 'DATE_TIME', endsAt: '2025-05-25T13:00:00.000Z', endsAtPrecision: 'DATE_TIME' }]],
    ]);
  });

  it('states each runner\'s nationality and ranking in the field, no odds as no feed sends them, and leaves out what the description does not state', () => {
    const field = documentAt(3);
    if (field.kind !== 'FIELD') throw new Error('Not the FIELD document');
    expect(field.event.participants).toEqual([
      { externalId: 'd-1', name: 'Ada Stone', nationality: 'GB', ranking: 1 },
      { externalId: 'd-2', name: 'Bea Lake' },
      { externalId: 'd-3', name: 'Cy Reed' },
    ]);
  });

  it('states the race as run, official, with every runner\'s status and place: a dead heat repeats the place and a runner who went out has none', () => {
    const scores = documentAt(4);
    if (scores.kind !== 'SCORES' || scores.scores.category !== 'RACE') throw new Error('Not a race SCORES document');
    expect(scores.scores.externalEventId).toBe('monaco');
    expect(scores.scores.sessions).toEqual([{
      providerSessionId: 'monaco', sessionType: 'Race', startsAt: '2025-05-25T13:00:00.000Z', isOfficial: true,
      runners: [
        { participantExternalId: 'd-1', status: 'FINISHED', position: 1 },
        { participantExternalId: 'd-2', status: 'FINISHED', position: 1 },
        { participantExternalId: 'd-3', status: 'DID_NOT_FINISH', position: null },
      ],
    }]);
  });
});
