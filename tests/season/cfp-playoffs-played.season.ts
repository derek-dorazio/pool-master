/**
 * The committed college football playoff set plays to its end on a fresh site (test code, #3734):
 * a fixed bracket whose every moment loads its FIELD, naming the next round's games, before the
 * SCORES that set those games' teams. Each result that sets the last open side of a match whose
 * Game holds no feed id has the field read again, so every Game after the first round takes its
 * feed id, its scores land and its box scores load, whether the set is played one due moment at a
 * time or sent at once through its last moment.
 */
import { join } from 'node:path';
import { getEventBracket, listEvents, listSportLeagues } from '@poolmaster/contract/sdk';
import { loadedOffsetOf, playedThrough, readDocumentSet, sendDocumentSet, SendOutcome, WEEK_MS, type DocumentSet, type PlayStep } from '@poolmaster/test-data-documents';
import { must } from './harness';
import { SCHEDULE_AHEAD_MS } from './journey';
import { SeasonRun } from './run';

const SET = join(__dirname, '..', '..', 'packages', 'test-data-documents', 'sets', 'american-football-2025-cfp', 'ncaamf');

/** What a document may answer once its set is played to the end: each is taken, or the same as one taken. */
const TAKEN = new Set<string>([SendOutcome.LOADED, SendOutcome.UNCHANGED, SendOutcome.SUPERSEDED, SendOutcome.RELEASED]);
/** A document after the moment a send plays through waits for a later send. */
const WAITS = SendOutcome.NOT_DUE;

let run: SeasonRun | undefined;

afterEach(async () => {
  await run?.stop();
  run = undefined;
});

/** The set loaded and released on a fresh site, then played through each moment `moments` names, in turn. */
async function playedSet(moments: (committed: DocumentSet) => readonly string[]) {
  const started = await SeasonRun.start([], () => ({}));
  run = started;
  const committed = readDocumentSet(SET);
  await sendDocumentSet(committed, { client: started.admin, now: () => new Date(), firstStartAfterMs: SCHEDULE_AHEAD_MS, release: true });
  const offset = await loadedOffsetOf(started.admin, committed);
  // A game is its match's only when it kicks off after both teams were set (10h.2d): each moment's
  // step is taken after the load before it, so no game starts before the load that set its teams,
  // and a game an earlier moment started keeps its start (#3755).
  const steps: PlayStep[] = [];
  const refused: string[] = [];
  for (const through of moments(committed)) {
    steps.push({ through, startedAt: new Date() });
    const rows = await sendDocumentSet(playedThrough(committed, { offset, steps }), { client: started.admin, now: () => new Date(Date.parse(through) + offset.weeks * WEEK_MS), firstStartAfterMs: 0, release: true });
    refused.push(...rows.filter((row) => !TAKEN.has(row.outcome) && row.outcome !== WAITS).map((row) => `${row.file} ${row.kind} ${row.outcome} ${row.detail}`));
  }
  const { sportLeagues } = await must(listSportLeagues({ client: started.admin }), 'List the sport leagues');
  const league = sportLeagues.find((each) => each.urlSegment === committed.manifest.sportLeagueUrlSegment);
  const { events } = await must(listEvents({ client: started.admin, query: { sportLeagueId: league?.id ?? '' } }), 'List the events');
  const { matches } = await must(getEventBracket({ client: started.admin, path: { eventId: events[0]?.id ?? '' } }), 'Read the bracket');
  return { refused, events, matches };
}

const dueMoments = (committed: DocumentSet) => [...new Set(committed.documents.flatMap(({ dueAt }) => (dueAt === null ? [] : [dueAt])))].sort();

test('the college football playoff set played one due moment at a time has every match final, each document taken, its box scores with them (#3734)', async () => {
  const { refused, events, matches } = await playedSet(dueMoments);

  expect(refused).toEqual([]);
  expect(events).toHaveLength(1);
  expect(matches.length).toBe(11);
  expect(matches.filter((match) => !match.isFinal).map((match) => `${String(match.roundNumber)}-${String(match.matchNumber)}`)).toEqual([]);
});

test('the college football playoff set sent at once through its last moment has every match final, each document taken, its box scores with them (#3734)', async () => {
  const { refused, matches } = await playedSet((committed) => dueMoments(committed).slice(-1));

  expect(refused).toEqual([]);
  expect(matches.filter((match) => !match.isFinal).map((match) => `${String(match.roundNumber)}-${String(match.matchNumber)}`)).toEqual([]);
});
