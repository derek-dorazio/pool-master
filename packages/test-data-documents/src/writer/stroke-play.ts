/**
 * Documents of a stroke-play league (#3290): its events played over rounds on a par, each golfer
 * scored in strokes per round. Driven by the scoring family alone; nothing here names a league,
 * and every value comes from the description it is given.
 *
 * A league's events come as one EVENTS document for the Season, then a FIELD document per event,
 * then a SCORES document per round played: each states every round so far, the way a feed does
 * during play, and is due once its round's day is over. The last one calls the event final.
 *
 * It states every value a stroke-play feed states, so test data runs the fed path: each golfer's
 * leaderboard place as well as their strokes (`place`, #2352), never leaving the API to work it out.
 */
import { GameSideStatus } from '@poolmaster/contract';
import { shapeVersionOf, type DocumentOf } from '../documents';
import { dayInstant, daysAfter, type DocumentSource, type WrittenDocument } from './source';

export type StrokePlayGolfer = {
  /** The provider's id for the golfer: the same in every event's field. */
  readonly externalId: string;
  readonly name: string;
  readonly nationality?: string;
  readonly ranking?: number;
  readonly oddsToWin?: number;
  /** Strokes per round played; a withdrawal's last entry is the partial round. */
  readonly rounds: readonly number[];
  /** How the golfer's event ended, where not by playing every round. */
  readonly finish?: { readonly kind: 'MISSED_CUT' } | { readonly kind: 'WITHDREW'; readonly thru: number };
};

export type StrokePlayEvent = {
  readonly externalId: string;
  readonly name: string;
  /** The key of the slot definition the event is played in, as the league's identity mappings name it. */
  readonly slotKey: string;
  /** YYYY-MM-DD, the first and last day of play. */
  readonly startDay: string;
  readonly endDay: string;
  readonly venue?: string;
  readonly location?: string;
  readonly rounds: number;
  /** Par for one round. */
  readonly par: number;
  /** The holes of one round: a finished round's `thru`. */
  readonly holesPerRound: number;
  readonly field: readonly StrokePlayGolfer[];
};

export type StrokePlaySeason = {
  readonly source: DocumentSource;
  readonly providerSeasonId: string;
  readonly events: readonly StrokePlayEvent[];
};

/** Every document of the Season, in load order. */
export function strokePlayDocuments(season: StrokePlaySeason): WrittenDocument<DocumentOf<'EVENTS' | 'FIELD' | 'SCORES'>>[] {
  const events = [...season.events].sort((a, b) => a.startDay.localeCompare(b.startDay) || a.externalId.localeCompare(b.externalId));
  return [
    { document: eventsDocument(season, events), dueAt: null },
    ...events.flatMap((event) => [
      { document: fieldDocument(season.source, event), dueAt: null },
      ...Array.from({ length: event.rounds }, (_unused, index) => ({ document: scoresDocument(season.source, event, index + 1), dueAt: daysAfter(event.startDay, index + 1) })),
    ]),
  ];
}

function eventOf(event: StrokePlayEvent) {
  const startDate = dayInstant(event.startDay);
  const endDate = dayInstant(event.endDay);
  return {
    idKind: 'EVENT' as const,
    externalId: event.externalId,
    name: event.name,
    startDate,
    end: { at: endDate, precision: 'DATE' as const },
    rounds: event.rounds,
    ...(event.venue !== undefined && { venue: event.venue }),
    ...(event.location !== undefined && { location: event.location }),
    providerSlots: [{ place: { matchType: 'PROVIDER_CODE' as const, code: event.slotKey }, startsAt: startDate, startsAtPrecision: 'DATE' as const, endsAt: endDate, endsAtPrecision: 'DATE' as const }],
  };
}

function eventsDocument(season: StrokePlaySeason, events: readonly StrokePlayEvent[]): DocumentOf<'EVENTS'> {
  return { kind: 'EVENTS', shapeVersion: shapeVersionOf('EVENTS'), ...season.source, providerSeasonId: season.providerSeasonId, events: events.map(eventOf) };
}

function fieldDocument(source: DocumentSource, event: StrokePlayEvent): DocumentOf<'FIELD'> {
  return {
    kind: 'FIELD',
    shapeVersion: shapeVersionOf('FIELD'),
    ...source,
    eventReadId: event.externalId,
    event: {
      ...eventOf(event),
      participants: event.field.map((golfer) => ({
        externalId: golfer.externalId,
        name: golfer.name,
        ...(golfer.nationality !== undefined && { nationality: golfer.nationality }),
        ...(golfer.ranking !== undefined && { ranking: golfer.ranking }),
        ...(golfer.oddsToWin !== undefined && { odds: { toWin: golfer.oddsToWin, eventExternalId: event.externalId } }),
      })),
    },
  };
}

/**
 * The event's scores once `throughRound` rounds are played: each golfer's rounds so far, with the
 * place a feed's leaderboard shows after them on each of the golfer's rounds.
 */
function scoresDocument(source: DocumentSource, event: StrokePlayEvent, throughRound: number): DocumentOf<'SCORES'> {
  const places = placesAfter(event, throughRound);
  const rounds = event.field.flatMap((golfer) => golfer.rounds.slice(0, throughRound).map((strokes, index) => {
    const round = index + 1;
    const last = round === golfer.rounds.length;
    const withdrawal = last && golfer.finish?.kind === 'WITHDREW' ? golfer.finish : null;
    const place = places.get(golfer.externalId);
    return {
      participantExternalId: golfer.externalId,
      round,
      strokes,
      scoreToPar: strokes - event.par,
      thru: withdrawal?.thru ?? event.holesPerRound,
      status: withdrawal === null ? GameSideStatus.FINISHED : GameSideStatus.DID_NOT_FINISH,
      ...(last && golfer.finish?.kind === 'MISSED_CUT' && { missedCut: true }),
      ...(place !== undefined && { place }),
    };
  }));
  return {
    kind: 'SCORES',
    shapeVersion: shapeVersionOf('SCORES'),
    ...source,
    eventReadId: event.externalId,
    scores: { category: 'GOLF', externalEventId: event.externalId, rounds, ...(throughRound === event.rounds && { final: true }) },
  };
}

/**
 * Each golfer's leaderboard place after `throughRound` rounds, as a feed shows it: by fewest
 * strokes over the rounds played, a shared total shown as tied ("T2"). A golfer out of the event
 * by then (missed the cut or withdrew) has no place, as a feed states none.
 */
function placesAfter(event: StrokePlayEvent, throughRound: number): Map<string, { position: number; tied: boolean }> {
  const playing = event.field
    .filter((golfer) => golfer.finish === undefined || throughRound < golfer.rounds.length)
    .map((golfer) => ({ externalId: golfer.externalId, total: golfer.rounds.slice(0, throughRound).reduce((sum, strokes) => sum + strokes, 0) }));
  const count = (total: number) => playing.filter((each) => each.total === total).length;
  return new Map(playing.map((golfer) => [golfer.externalId, {
    position: playing.filter((each) => each.total < golfer.total).length + 1,
    tied: count(golfer.total) > 1,
  }]));
}
