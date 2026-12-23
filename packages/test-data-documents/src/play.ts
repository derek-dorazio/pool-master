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
 * The set with every game that starts by `through` (one of the set's own instants) restated to start
 * at `startedAt` (a real instant, a moment ago): in each FIELD document that places it and each
 * SCORES document that scores it. `offset` is the move the set's first load chose
 * (`loadedOffsetOf`), so the restated start lands at `startedAt` once the sender moves it. A game
 * starting after `through` keeps its start, and a set with no games (golf, races) is unchanged.
 */
export function playedThrough(set: DocumentSet, input: { readonly through: string; readonly offset: WeekOffset; readonly startedAt: Date }): DocumentSet {
  const through = Date.parse(input.through);
  if (Number.isNaN(through)) throw new Error(`"${input.through}" is not an instant`);
  // The committed instant the sender moves to `startedAt`.
  const restated = new Date(input.startedAt.getTime() - input.offset.weeks * WEEK_MS).toISOString();
  const started = (at: string) => Date.parse(at) <= through;
  const documents = set.documents.map((each) => ({ ...each, document: restatedDocument(each.document, started, restated) }));
  return documentSetOf(
    { ...set.manifest, documents: documents.map(({ file, dueAt }) => ({ file, ...(dueAt !== null && { dueAt }) })) },
    new Map(documents.map(({ file, document }) => [file, document])),
    set.seats,
  );
}

function restatedDocument(document: TestDataDocument, started: (at: string) => boolean, restated: string): TestDataDocument {
  if (document.kind === 'FIELD' && document.event.games !== undefined) {
    return {
      ...document,
      event: { ...document.event, games: document.event.games.map((match) => (match.scheduledAt !== null && started(match.scheduledAt.at) ? { ...match, scheduledAt: { ...match.scheduledAt, at: restated } } : match)) },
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
