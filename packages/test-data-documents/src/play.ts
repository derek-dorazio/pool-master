/**
 * Playing a loaded set ahead of real time (#3291): a game has started when its feed says so. The set
 * is moved to start a few days out, so a game the documents state a score for would still be ahead
 * by the real clock; these restate that game's start as just past, the way a feed reports a kickoff
 * that has happened, and the sender then sends its score. Nothing moves a clock and nothing writes a
 * kickoff directly: the restated start reaches the API as a document, through the load route.
 */
import { documentSetOf, type DocumentSet } from './document-set';
import type { TestDataDocument } from './documents';
import { WEEK_MS, type WeekOffset } from './shift';

/**
 * The set with every game and every slot that starts by `through` (one of the set's own instants)
 * restated to start at `startedAt` (a real instant, a moment ago): a game in each FIELD document that
 * places it (a series' later games by their own starts) and each SCORES document that scores it, a race's session in each SCORES document that
 * reports it, and a slot (a tournament's or a race's start,
 * which its contests lock by) in each EVENTS and FIELD document that states it, and its end too once
 * that is by `through`. `offset` is the move
 * the set's first load chose (`loadedOffsetOf`), so the restated start lands at `startedAt` once the
 * sender moves it. A game or slot starting after `through` keeps its start.
 *
 * `loadedAt` is when the last load the restatement follows ended, and the start is never earlier
 * (#3734): that load can have set a next round's teams, and a kickoff before its matchup existed is
 * one no feed could state, so its game would never be linked to its match. A `startedAt` before
 * `loadedAt` is taken as `loadedAt`.
 *
 * The limit: every game started by `through` takes the one instant. A caller playing a set one
 * moment at a time cannot move it forward at each moment, as every finished game's kickoff would
 * move too (a completed slot changed after it completed), so such a caller floors at its first
 * load, and a later round's restated start can still come before the load that set its teams.
 * #3755 restates each game at the step that started it instead.
 */
export function playedThrough(set: DocumentSet, input: { readonly through: string; readonly offset: WeekOffset; readonly startedAt: Date; readonly loadedAt: Date }): DocumentSet {
  const through = Date.parse(input.through);
  if (Number.isNaN(through)) throw new Error(`"${input.through}" is not an instant`);
  const startedAt = Math.max(input.startedAt.getTime(), input.loadedAt.getTime());
  // The committed instant the sender moves to the start.
  const restated = new Date(startedAt - input.offset.weeks * WEEK_MS).toISOString();
  const started = (at: string) => Date.parse(at) <= through;
  const documents = set.documents.map((each) => ({ ...each, document: restatedDocument(each.document, started, restated) }));
  return documentSetOf(
    { ...set.manifest, documents: documents.map(({ file, dueAt }) => ({ file, ...(dueAt !== null && { dueAt }) })) },
    new Map(documents.map(({ file, document }) => [file, document])),
    set.seats,
  );
}

type ProviderSlot = { readonly startsAt: string; readonly startsAtPrecision: 'DATE' | 'DATE_TIME'; readonly endsAt: string; readonly endsAtPrecision: 'DATE' | 'DATE_TIME' };

/**
 * The slots with each one that starts by `through` restated to start a moment ago, to the time: a
 * feed reports a start that has happened by its time, though it listed the day alone before (#3290).
 * A slot that also ends by `through` has every game of it restated, so its end, its latest game's
 * start, is restated with them (#3715): left where the feed first stated it, the end falls after the
 * games' own starts, and a completed slot dated by its games reads that as a game moved out of it.
 */
function restatedSlots<Slot extends ProviderSlot>(slots: readonly Slot[], started: (at: string) => boolean, restated: string): Slot[] {
  return slots.map((slot) => {
    if (!started(slot.startsAt)) return slot;
    const begun = { ...slot, startsAt: restated, startsAtPrecision: 'DATE_TIME' as const };
    return started(slot.endsAt) ? { ...begun, endsAt: restated, endsAtPrecision: 'DATE_TIME' as const } : begun;
  });
}

function restatedDocument(document: TestDataDocument, started: (at: string) => boolean, restated: string): TestDataDocument {
  if (document.kind === 'EVENTS') {
    return { ...document, events: document.events.map((event) => ({ ...event, providerSlots: restatedSlots(event.providerSlots, started, restated) })) };
  }
  if (document.kind === 'FIELD') {
    const { games } = document.event;
    return {
      ...document,
      event: {
        ...document.event,
        providerSlots: restatedSlots(document.event.providerSlots, started, restated),
        ...(games !== undefined && {
          games: games.map((match) => ({
            ...match,
            ...(match.scheduledAt !== null && started(match.scheduledAt.at) && { scheduledAt: { ...match.scheduledAt, at: restated, precision: 'DATE_TIME' as const } }),
            // A series states each game after its first with its own start.
            games: match.games.map((game) => (game.startsAt !== undefined && started(game.startsAt.at) ? { ...game, startsAt: { ...game.startsAt, at: restated, precision: 'DATE_TIME' as const } } : game)),
          })),
        }),
      },
    };
  }
  if (document.kind === 'SCORES' && document.scores.category === 'RACE') {
    return {
      ...document,
      scores: { ...document.scores, sessions: document.scores.sessions.map((session) => (session.startsAt !== null && started(session.startsAt) ? { ...session, startsAt: restated } : session)) },
    };
  }
  if (document.kind === 'SCORES' && document.scores.category === 'GAME') {
    return {
      ...document,
      scores: { ...document.scores, games: document.scores.games.map((game) => (game.scheduledAt !== undefined && started(game.scheduledAt) ? { ...game, scheduledAt: restated } : game)) },
    };
  }
  return document;
}
