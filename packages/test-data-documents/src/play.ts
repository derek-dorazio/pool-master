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
 * One moment a set is played through: every game and slot that starts by `through` (one of the
 * set's own instants) has started, and `startedAt` (a real instant, a moment ago, taken after the
 * load before this moment) is when the feed says it did.
 */
export type PlayStep = { readonly through: string; readonly startedAt: Date };

/**
 * The set played through `steps`, in order: every game and every slot that starts by a step's
 * `through` is restated to start at the `startedAt` of the first step that covers it. That is a game
 * in each FIELD document that places it (a series' later games by their own starts) and each SCORES
 * document that scores it, a race's session in each SCORES document that reports it, and a slot (a
 * tournament's or a race's start, which its contests lock by) in each EVENTS and FIELD document that
 * states it, and its end too once that is covered. A game or slot starting after the last step's
 * `through` keeps its start. `offset` is the move the set's first load chose (`loadedOffsetOf`), so a
 * restated start lands at its `startedAt` once the sender moves it.
 *
 * A caller playing a set one moment at a time adds a step per moment, its `startedAt` taken after
 * the load before it (#3755): that load can have set a next round's teams, and a kickoff before its
 * matchup existed is one no feed could state (#3734), while a game an earlier step started keeps its
 * start, as a finished game's kickoff never moves. Refuses a step that goes back from the one before
 * it, in its moment or its start.
 */
export function playedThrough(set: DocumentSet, input: { readonly offset: WeekOffset; readonly steps: readonly PlayStep[] }): DocumentSet {
  const steps = input.steps.map(({ through, startedAt }) => {
    const at = Date.parse(through);
    if (Number.isNaN(at)) throw new Error(`"${through}" is not an instant`);
    // The committed instant the sender moves to the start.
    return { through: at, startedAt: startedAt.getTime(), restated: new Date(startedAt.getTime() - input.offset.weeks * WEEK_MS).toISOString() };
  });
  steps.forEach((step, index) => {
    const before = steps[index - 1];
    if (before !== undefined && (step.through < before.through || step.startedAt < before.startedAt)) throw new Error(`Step ${String(index + 1)} goes back from the step before it`);
  });
  const restatedAt: RestatedAt = (at) => steps.find((step) => Date.parse(at) <= step.through)?.restated ?? null;
  const documents = set.documents.map((each) => ({ ...each, document: restatedDocument(each.document, restatedAt) }));
  return documentSetOf(
    { ...set.manifest, documents: documents.map(({ file, dueAt }) => ({ file, ...(dueAt !== null && { dueAt }) })) },
    new Map(documents.map(({ file, document }) => [file, document])),
    set.seats,
  );
}

/** The restated start of an instant the set states: the committed instant of the step that first covers it, or null when no step does. */
type RestatedAt = (at: string) => string | null;

type ProviderSlot = { readonly startsAt: string; readonly startsAtPrecision: 'DATE' | 'DATE_TIME'; readonly endsAt: string; readonly endsAtPrecision: 'DATE' | 'DATE_TIME' };

/**
 * The slots with each one a step covers restated to start a moment ago, to the time: a
 * feed reports a start that has happened by its time, though it listed the day alone before (#3290).
 * A slot whose end a step covers too has every game of it restated, so its end, its latest game's
 * start, is restated with them (#3715): left where the feed first stated it, the end falls after the
 * games' own starts, and a completed slot dated by its games reads that as a game moved out of it.
 */
function restatedSlots<Slot extends ProviderSlot>(slots: readonly Slot[], restatedAt: RestatedAt): Slot[] {
  return slots.map((slot) => {
    const startsAt = restatedAt(slot.startsAt);
    if (startsAt === null) return slot;
    const begun = { ...slot, startsAt, startsAtPrecision: 'DATE_TIME' as const };
    const endsAt = restatedAt(slot.endsAt);
    return endsAt === null ? begun : { ...begun, endsAt, endsAtPrecision: 'DATE_TIME' as const };
  });
}

/** A stated start, restated to the time once a step covers it. */
function restatedStartOf<Start extends { readonly at: string; readonly precision: 'DATE' | 'DATE_TIME' }>(start: Start, restatedAt: RestatedAt): Start {
  const at = restatedAt(start.at);
  return at === null ? start : { ...start, at, precision: 'DATE_TIME' };
}

function restatedDocument(document: TestDataDocument, restatedAt: RestatedAt): TestDataDocument {
  if (document.kind === 'EVENTS') {
    return { ...document, events: document.events.map((event) => ({ ...event, providerSlots: restatedSlots(event.providerSlots, restatedAt) })) };
  }
  if (document.kind === 'FIELD') {
    const { games } = document.event;
    return {
      ...document,
      event: {
        ...document.event,
        providerSlots: restatedSlots(document.event.providerSlots, restatedAt),
        ...(games !== undefined && {
          games: games.map((match) => ({
            ...match,
            scheduledAt: match.scheduledAt === null ? null : restatedStartOf(match.scheduledAt, restatedAt),
            // A series states each game after its first with its own start.
            games: match.games.map((game) => (game.startsAt === undefined ? game : { ...game, startsAt: restatedStartOf(game.startsAt, restatedAt) })),
          })),
        }),
      },
    };
  }
  if (document.kind === 'SCORES' && document.scores.category === 'RACE') {
    return {
      ...document,
      scores: { ...document.scores, sessions: document.scores.sessions.map((session) => ({ ...session, startsAt: session.startsAt === null ? null : (restatedAt(session.startsAt) ?? session.startsAt) })) },
    };
  }
  if (document.kind === 'SCORES' && document.scores.category === 'GAME') {
    return {
      ...document,
      scores: { ...document.scores, games: document.scores.games.map((game) => (game.scheduledAt === undefined ? game : { ...game, scheduledAt: restatedAt(game.scheduledAt) ?? game.scheduledAt })) },
    };
  }
  return document;
}
