import { StartPrecision } from '@poolmaster/shared/domain';
import { ProviderDocumentSchema, type ProviderDocumentWire } from '../../../packages/shared/dto';
import { zodToJsonSchema, zodToWireJsonSchema } from '../../../packages/shared/dto/json-schema';
import {
  boxScoresDocumentWire,
  eventsDocumentWire,
  fieldDocumentWire,
  ownEventWire,
  rosterDocumentWire,
  scoresDocumentWire,
  seasonSlateWire,
  type SlateGameWire,
} from '../../support/provider-documents';

// Provider documents (#3282): one schema per sync kind, each with a wire side (ISO strings) and a
// decoded side (Dates), held together by one date codec.

const SLATE_PLACE = { matchType: 'SEASON_PLACE', seasonType: 'POSTSEASON', place: 1 } as const;
const SLATE_GAME: SlateGameWire = {
  games: [{ providerGameId: 'game-1', gameNumber: 1 }],
  slotPlace: SLATE_PLACE,
  teams: { homeExternalId: 't-1', awayExternalId: 't-2' },
  scheduledAt: { at: '2026-01-10T18:00:00.000Z', precision: 'DATE_TIME' },
};

const WEEK_6 = { matchType: 'SEASON_PLACE', seasonType: 'WHOLE_SEASON', place: 6 } as const;

const EVERY_KIND: readonly (readonly [string, ProviderDocumentWire])[] = [
  ['EVENTS', eventsDocumentWire({
    events: [
      ownEventWire('open-1', 'The Open', '2026-07-16T00:00:00.000Z', '2026-07-19T00:00:00.000Z'),
      seasonSlateWire('2026', '2026-01-10T00:00:00.000Z', [{ place: SLATE_PLACE, startsAt: '2026-01-10T18:00:00.000Z', startsAtPrecision: StartPrecision.DATE_TIME, endsAt: '2026-01-11T21:00:00.000Z', endsAtPrecision: StartPrecision.DATE_TIME }]),
    ],
    leagueParticipants: [{ externalId: 't-1', name: 'Harbor', abbreviation: 'HAR', conference: { providerCode: 'EAST' } }],
    regularSeasonGames: [{ providerGameId: 'game-9', startsAt: '2025-11-02T18:00:00.000Z', startsAtPrecision: StartPrecision.DATE_TIME, completed: true, teams: ['t-1', 't-2'] }],
    weekPolls: [{ place: WEEK_6, ranks: [{ teamExternalId: 't-1', rank: 1 }, { teamExternalId: 't-2', rank: 2 }] }],
  })],
  ['FIELD', fieldDocumentWire({
    eventReadId: '2026',
    event: { ...seasonSlateWire('2026', '2026-01-10T00:00:00.000Z'), participants: [{ externalId: 't-1', name: 'Harbor' }], games: [SLATE_GAME] },
  })],
  ['SCORES', scoresDocumentWire({
    scores: { category: 'GAME', games: [{ providerGameId: 'game-1', homeTeamExternalId: 't-1', awayTeamExternalId: 't-2', scheduledAt: '2026-01-10T18:00:00.000Z', state: 'FINAL', homeScore: 3, awayScore: 1 }] },
  })],
  ['ROSTER', rosterDocumentWire()],
  ['BOX_SCORES', boxScoresDocumentWire()],
];

describe('provider documents', () => {
  it.each(EVERY_KIND)('reads a %s document sent as JSON and writes it back as the same JSON, so a downloaded document loads unchanged', (_kind, wire) => {
    const decoded = ProviderDocumentSchema.decode(wire);

    expect(ProviderDocumentSchema.encode(decoded)).toEqual(wire);
  });

  it('reads every date of a document as a Date, whichever part of it the date is in', () => {
    const [, events] = EVERY_KIND[0];
    const [, field] = EVERY_KIND[1];
    const decodedEvents = ProviderDocumentSchema.decode(events);
    const decodedField = ProviderDocumentSchema.decode(field);

    if (decodedEvents.kind !== 'EVENTS' || decodedField.kind !== 'FIELD') throw new Error('The documents were read as another kind.');
    expect(decodedEvents.events[0].startDate).toEqual(new Date('2026-07-16T00:00:00.000Z'));
    expect(decodedEvents.events[1].providerSlots[0].endsAt).toEqual(new Date('2026-01-11T21:00:00.000Z'));
    expect(decodedEvents.regularSeasonGames?.[0].startsAt).toEqual(new Date('2025-11-02T18:00:00.000Z'));
    expect(decodedField.event.games?.[0].scheduledAt?.at).toEqual(new Date('2026-01-10T18:00:00.000Z'));
  });

  it('refuses a date that is not an ISO 8601 datetime, naming where it is', () => {
    const parsed = ProviderDocumentSchema.safeParse(eventsDocumentWire({ events: [ownEventWire('open-1', 'The Open', '16 July 2026', '2026-07-19T00:00:00.000Z')] }));

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['events.0.startDate']);
  });

  it('refuses a document of a kind it does not know', () => {
    expect(ProviderDocumentSchema.safeParse({ ...eventsDocumentWire(), kind: 'STANDINGS' }).success).toBe(false);
  });

  it('refuses a document written in another version of its kind\'s shape', () => {
    expect(ProviderDocumentSchema.safeParse({ ...rosterDocumentWire(), shapeVersion: 2 }).success).toBe(false);
  });

  it('refuses a Season document with no Season id and an event document with no id its event is read by', () => {
    const noSeason = { ...eventsDocumentWire(), providerSeasonId: undefined };
    const noEvent = { ...fieldDocumentWire(), eventReadId: undefined };

    expect(ProviderDocumentSchema.safeParse(noSeason).success).toBe(false);
    expect(ProviderDocumentSchema.safeParse(noEvent).success).toBe(false);
  });

  it('refuses a Season\'s slate that carries a name, and an own event that carries none', () => {
    const named = { ...seasonSlateWire('2026', '2026-01-10T00:00:00.000Z'), name: 'Playoffs' };
    const unnamed = { ...ownEventWire('open-1', 'The Open', '2026-07-16T00:00:00.000Z', '2026-07-19T00:00:00.000Z'), name: undefined };

    expect(ProviderDocumentSchema.safeParse({ ...eventsDocumentWire(), events: [named] }).success).toBe(false);
    expect(ProviderDocumentSchema.safeParse({ ...eventsDocumentWire(), events: [unnamed] }).success).toBe(false);
  });

  it('refuses a scheduled game that names one team without the other', () => {
    const oneTeam = { ...SLATE_GAME, teams: { homeExternalId: 't-1' } };
    const document = { ...fieldDocumentWire(), event: { ...seasonSlateWire('2026', '2026-01-10T00:00:00.000Z'), participants: [], games: [oneTeam] } };

    expect(ProviderDocumentSchema.safeParse(document).success).toBe(false);
  });

  it('reads an EVENTS document written before week polls exactly as before: no week has a poll', () => {
    const decoded = ProviderDocumentSchema.decode(eventsDocumentWire());

    if (decoded.kind !== 'EVENTS') throw new Error('The document was read as another kind.');
    expect(decoded.weekPolls).toBeUndefined();
  });

  it.each([
    ['two polls for one week', [{ place: WEEK_6, ranks: [{ teamExternalId: 't-1', rank: 1 }] }, { place: WEEK_6, ranks: [{ teamExternalId: 't-2', rank: 1 }] }]],
    ['a poll that ranks one team twice', [{ place: WEEK_6, ranks: [{ teamExternalId: 't-1', rank: 1 }, { teamExternalId: 't-1', rank: 2 }] }]],
    ['a poll that ranks no team', [{ place: WEEK_6, ranks: [] }]],
    ['a rank below 1', [{ place: WEEK_6, ranks: [{ teamExternalId: 't-1', rank: 0 }] }]],
  ])('refuses an EVENTS document with %s (#2165)', (_case, weekPolls) => {
    expect(ProviderDocumentSchema.safeParse({ ...eventsDocumentWire(), weekPolls }).success).toBe(false);
  });

  it('publishes a document\'s dates as date-time strings, the side a route takes and answers', () => {
    const published = JSON.stringify(zodToWireJsonSchema(ProviderDocumentSchema));

    expect(published).toContain('"format":"date-time"');
  });

  it('refuses to publish a document through the one-sided converter, whose output has no JSON form for a Date', () => {
    expect(() => zodToJsonSchema(ProviderDocumentSchema)).toThrow('Date cannot be represented in JSON Schema');
  });
});
