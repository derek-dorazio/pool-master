/**
 * Parts of a document set (#3290): one event of a set, and a set addressed to another league. A
 * set's documents are as a provider states them for its own league; these keep every stated value
 * and change only which event the set holds and which league and provider league it names.
 */
import { documentSetOf, type DocumentSet } from './document-set';

/**
 * The set narrowed to one event: its EVENTS document stating that event alone, the event's own
 * documents (field, scores, box scores) and the documents that state the whole league (its
 * teams and roster). The seats kept are that event's.
 */
export function oneEventOfSet(set: DocumentSet, eventExternalId: string): DocumentSet {
  const documents = set.documents
    .filter(({ document }) => !('eventReadId' in document) || document.eventReadId === eventExternalId)
    .map((each) => {
      if (each.document.kind !== 'EVENTS') return each;
      const events = each.document.events.filter((event) => event.externalId === eventExternalId);
      if (events.length !== 1) throw new Error(`The set states no event "${eventExternalId}"`);
      return { ...each, document: { ...each.document, events } };
    });
  return documentSetOf(
    { ...set.manifest, documents: documents.map(({ file, dueAt }) => ({ file, ...(dueAt !== null && { dueAt }) })) },
    new Map(documents.map(({ file, document }) => [file, document])),
    set.seats.filter((seats) => seats.eventExternalId === eventExternalId),
  );
}

/**
 * The set addressed to another sport league through another provider league: every document
 * names `providerLeagueCode`, and the manifest names it and the league's URL segment. For a league
 * that has the definitions the set's events are placed by (a copy of the set's own league).
 */
export function setForLeague(set: DocumentSet, league: { readonly sportLeagueUrlSegment: string; readonly providerLeagueCode: string }): DocumentSet {
  return documentSetOf(
    {
      ...set.manifest,
      sportLeagueUrlSegment: league.sportLeagueUrlSegment,
      providerLeague: { ...set.manifest.providerLeague, code: league.providerLeagueCode, name: `${set.manifest.providerLeague.name} ${league.providerLeagueCode}` },
      documents: set.documents.map(({ file, dueAt }) => ({ file, ...(dueAt !== null && { dueAt }) })),
    },
    new Map(set.documents.map(({ file, document }) => [file, { ...document, providerLeagueCode: league.providerLeagueCode }])),
    set.seats,
  );
}
