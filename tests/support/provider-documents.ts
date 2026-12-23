/**
 * Provider documents for tests (#3282): one wire document of each kind, as a load would send it.
 * A test overrides what it is about and leaves the rest.
 */
import { type ProviderDocumentWire, PROVIDER_DOCUMENT_SHAPE_VERSIONS } from '@poolmaster/shared/dto';

type WireOf<Kind extends ProviderDocumentWire['kind']> = Extract<ProviderDocumentWire, { kind: Kind }>;

export const DOCUMENT_LEAGUE_CODE = 'tour';
export const DOCUMENT_SEASON_ID = '2026';

const SOURCE = { providerCode: 'POOLMASTER', providerLeagueCode: DOCUMENT_LEAGUE_CODE } as const;

/** One event as an EVENTS document states it, and one game of a slate as a FIELD document does. */
export type EventWire = WireOf<'EVENTS'>['events'][number];
export type SlateGameWire = NonNullable<WireOf<'FIELD'>['event']['games']>[number];

/** An own event as an EVENTS or FIELD document states it. */
export function ownEventWire(externalId: string, name: string, startDate: string, endDate: string): WireOf<'EVENTS'>['events'][number] {
  return { idKind: 'EVENT', externalId, name, startDate, end: { at: endDate, precision: 'DATE_TIME' }, providerSlots: [] };
}

/** A Season's slate as an EVENTS or FIELD document states it. */
export function seasonSlateWire(externalId: string, startDate: string, providerSlots: WireOf<'EVENTS'>['events'][number]['providerSlots'] = []): WireOf<'EVENTS'>['events'][number] {
  return { idKind: 'SEASON_SLATE', externalId, startDate, providerSlots };
}

export function eventsDocumentWire(overrides: Partial<WireOf<'EVENTS'>> = {}): WireOf<'EVENTS'> {
  return {
    kind: 'EVENTS',
    shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.EVENTS,
    ...SOURCE,
    providerSeasonId: DOCUMENT_SEASON_ID,
    events: [ownEventWire('open-1', 'The Open', '2026-07-16T00:00:00.000Z', '2026-07-19T00:00:00.000Z')],
    ...overrides,
  };
}

export function fieldDocumentWire(overrides: Partial<WireOf<'FIELD'>> = {}): WireOf<'FIELD'> {
  return {
    kind: 'FIELD',
    shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.FIELD,
    ...SOURCE,
    eventReadId: 'open-1',
    event: {
      ...ownEventWire('open-1', 'The Open', '2026-07-16T00:00:00.000Z', '2026-07-19T00:00:00.000Z'),
      participants: [
        { externalId: 'g-1', name: 'Ada Stone', firstName: 'Ada', lastName: 'Stone', ranking: 1 },
        { externalId: 'g-2', name: 'Bea Lake', firstName: 'Bea', lastName: 'Lake', ranking: 2 },
      ],
    },
    ...overrides,
  };
}

export function scoresDocumentWire(overrides: Partial<WireOf<'SCORES'>> = {}): WireOf<'SCORES'> {
  return {
    kind: 'SCORES',
    shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.SCORES,
    ...SOURCE,
    eventReadId: DOCUMENT_SEASON_ID,
    scores: { category: 'GAME', games: [] },
    ...overrides,
  };
}

export function rosterDocumentWire(overrides: Partial<WireOf<'ROSTER'>> = {}): WireOf<'ROSTER'> {
  return {
    kind: 'ROSTER',
    shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.ROSTER,
    ...SOURCE,
    providerSeasonId: DOCUMENT_SEASON_ID,
    players: [{ externalId: 'p-1', name: 'Cy Reed', teamExternalId: 't-1', teamName: 'Harbor', positionCode: 'G' }],
    ...overrides,
  };
}

export function boxScoresDocumentWire(overrides: Partial<WireOf<'BOX_SCORES'>> = {}): WireOf<'BOX_SCORES'> {
  return {
    kind: 'BOX_SCORES',
    shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS.BOX_SCORES,
    ...SOURCE,
    eventReadId: DOCUMENT_SEASON_ID,
    lines: [{ providerGameId: 'game-1', playerExternalId: 'p-1', playerName: 'Cy Reed', teamExternalId: 't-1', stats: [{ stat: 'PASSING_YARDS', value: 212 }] }],
    ...overrides,
  };
}
