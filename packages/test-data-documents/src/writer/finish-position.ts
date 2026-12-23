/**
 * Documents of a finish-position league (#3290): its events are races, each runner placed by the
 * order they finish in. Driven by the scoring family alone; nothing here names a league, and every
 * value comes from the description it is given, the session type the league's feed plays included.
 *
 * A league's events come as one EVENTS document for the Season, then a FIELD document per event,
 * then one SCORES document per event once its race is run: the race as the one session the event
 * lists, official, with every runner's status and place, the way a race feed states a result. It
 * is due once the race's last day is over.
 */
import type { GameSideStatus } from '@poolmaster/contract';
import { shapeVersionOf, type DocumentOf } from '../documents';
import { dayInstant, daysAfter, type DocumentSource, type WrittenDocument } from './source';

export type FinishPositionRunner = {
  /** The provider's id for the runner: the same in every event's field. */
  readonly externalId: string;
  readonly name: string;
  readonly nationality?: string;
  readonly ranking?: number;
  /** No odds: no feed of ours sends them, so a test field has none until a root admin enters them (FIELD_ROW_ODDS_TO_WIN). */
  /** How the runner's race ended: FINISHED with a place (a dead heat repeats it), or how they went out, with none. */
  readonly result: { readonly status: GameSideStatus; readonly position: number | null };
};

export type FinishPositionEvent = {
  readonly externalId: string;
  readonly name: string;
  /** The key of the slot definition the event is played in, as the league's identity mappings name it. */
  readonly slotKey: string;
  /** YYYY-MM-DD, the first and last day of the event. */
  readonly startDay: string;
  readonly endDay: string;
  /** When the race starts, where it has a set moment; the start of its first day otherwise. */
  readonly startsAt?: string;
  readonly venue?: string;
  readonly location?: string;
  readonly field: readonly FinishPositionRunner[];
};

export type FinishPositionSeason = {
  readonly source: DocumentSource;
  readonly providerSeasonId: string;
  /** The type of the session a race is, exactly as the league's feed names it: the one session type the league plays as a Round. */
  readonly sessionType: string;
  readonly events: readonly FinishPositionEvent[];
};

/** Every document of the Season, in load order. */
export function finishPositionDocuments(season: FinishPositionSeason): WrittenDocument<DocumentOf<'EVENTS' | 'FIELD' | 'SCORES'>>[] {
  const events = [...season.events].sort((a, b) => a.startDay.localeCompare(b.startDay) || a.externalId.localeCompare(b.externalId));
  return [
    { document: eventsDocument(season, events), dueAt: null },
    ...events.flatMap((event) => [
      { document: fieldDocument(season, event), dueAt: null },
      { document: scoresDocument(season, event), dueAt: daysAfter(event.endDay, 1) },
    ]),
  ];
}

/** The race's one session, the event's Round: the provider's id for it is the event's own, since the event is that race. */
function sessionOf(season: FinishPositionSeason, event: FinishPositionEvent) {
  return { providerSessionId: event.externalId, sessionType: season.sessionType, startsAt: event.startsAt ?? dayInstant(event.startDay) };
}

function eventOf(season: FinishPositionSeason, event: FinishPositionEvent) {
  const startDate = dayInstant(event.startDay);
  const endDate = dayInstant(event.endDay);
  return {
    idKind: 'EVENT' as const,
    externalId: event.externalId,
    name: event.name,
    startDate,
    end: { at: endDate, precision: 'DATE' as const },
    ...(event.venue !== undefined && { venue: event.venue }),
    ...(event.location !== undefined && { location: event.location }),
    providerSlots: [{ place: { matchType: 'PROVIDER_CODE' as const, code: event.slotKey }, ...slotSpanOf(event, startDate, endDate) }],
    sessions: [sessionOf(season, event)],
  };
}

/**
 * The slot's span, as a feed states it (#3707). A race with a set moment is the slot's one session,
 * so the slot runs from that session to itself, stated as a moment as the Formula 1 feed states its
 * events and as a head-to-head slot runs from its first game's kickoff to its last; a race known
 * only by its days is stated as those days.
 */
function slotSpanOf(event: FinishPositionEvent, startDate: string, endDate: string) {
  return event.startsAt === undefined
    ? { startsAt: startDate, startsAtPrecision: 'DATE' as const, endsAt: endDate, endsAtPrecision: 'DATE' as const }
    : { startsAt: event.startsAt, startsAtPrecision: 'DATE_TIME' as const, endsAt: event.startsAt, endsAtPrecision: 'DATE_TIME' as const };
}

function eventsDocument(season: FinishPositionSeason, events: readonly FinishPositionEvent[]): DocumentOf<'EVENTS'> {
  return { kind: 'EVENTS', shapeVersion: shapeVersionOf('EVENTS'), ...season.source, providerSeasonId: season.providerSeasonId, events: events.map((event) => eventOf(season, event)) };
}

function fieldDocument(season: FinishPositionSeason, event: FinishPositionEvent): DocumentOf<'FIELD'> {
  return {
    kind: 'FIELD',
    shapeVersion: shapeVersionOf('FIELD'),
    ...season.source,
    eventReadId: event.externalId,
    event: {
      ...eventOf(season, event),
      participants: event.field.map((runner) => ({
        externalId: runner.externalId,
        name: runner.name,
        ...(runner.nationality !== undefined && { nationality: runner.nationality }),
        ...(runner.ranking !== undefined && { ranking: runner.ranking }),
      })),
    },
  };
}

/** The race as run: its session official, with every runner's status and place. */
function scoresDocument(season: FinishPositionSeason, event: FinishPositionEvent): DocumentOf<'SCORES'> {
  return {
    kind: 'SCORES',
    shapeVersion: shapeVersionOf('SCORES'),
    ...season.source,
    eventReadId: event.externalId,
    scores: {
      category: 'RACE',
      externalEventId: event.externalId,
      sessions: [{
        ...sessionOf(season, event),
        isOfficial: true,
        runners: event.field.map((runner) => ({ participantExternalId: runner.externalId, status: runner.result.status, position: runner.result.position })),
      }],
    },
  };
}
