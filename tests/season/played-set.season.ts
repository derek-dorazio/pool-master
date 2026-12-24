/**
 * A loaded head-to-head set plays to its end on a fresh site (test code, #3290, #3291): the NBA
 * playoffs set is sent as the QA load sends it and its event released, then played through its last
 * document by `playedThrough` (each game's start restated as just past) and sent again. Every series
 * is then final, its Game 1 with the rest, from the documents alone: seated next-round games take
 * their scores in the sync that fills their sides, and nothing is read from a vendor.
 */
import { join } from 'node:path';
import { getEventBracket, listEvents, listSportLeagues } from '@poolmaster/contract/sdk';
import { loadedOffsetOf, playedThrough, readDocumentSet, sendDocumentSet, SendOutcome, WEEK_MS } from '@poolmaster/test-data-documents';
import { must } from './harness';
import { openFindings, SCHEDULE_AHEAD_MS } from './journey';
import { SeasonRun } from './run';

const SET = join(__dirname, '..', '..', 'packages', 'test-data-documents', 'sets', 'basketball-2026-nba-playoffs', 'nba');

/** What a document may answer once its set is played to the end: each is taken, or the same as one taken. */
const TAKEN = new Set<string>([SendOutcome.LOADED, SendOutcome.UNCHANGED, SendOutcome.SUPERSEDED, SendOutcome.RELEASED]);

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('a loaded and released NBA playoffs set played through its last document has every series final, Game 1 with the rest, with no finding left open', async () => {
  const started = await SeasonRun.start([], () => ({}));
  run = started;
  const committed = readDocumentSet(SET);
  await sendDocumentSet(committed, { client: started.admin, now: () => new Date(), firstStartAfterMs: SCHEDULE_AHEAD_MS, release: true });

  const offset = await loadedOffsetOf(started.admin, committed);
  const through = committed.documents.reduce((last, { dueAt }) => (dueAt !== null && dueAt > last ? dueAt : last), '');
  const played = playedThrough(committed, { through, offset, startedAt: new Date(Date.now() - 60_000), loadedAt: new Date() });
  const rows = await sendDocumentSet(played, { client: started.admin, now: () => new Date(Date.parse(through) + offset.weeks * WEEK_MS), firstStartAfterMs: 0, release: true });
  expect(rows.filter((row) => !TAKEN.has(row.outcome)).map((row) => `${row.file} ${row.kind} ${row.outcome} ${row.detail}`)).toEqual([]);

  const { sportLeagues } = await must(listSportLeagues({ client: started.admin }), 'List the sport leagues');
  const league = sportLeagues.find((each) => each.urlSegment === committed.manifest.sportLeagueUrlSegment);
  const { events } = await must(listEvents({ client: started.admin, query: { sportLeagueId: league?.id ?? '' } }), 'List the events');
  expect(events).toHaveLength(1);
  const { matches } = await must(getEventBracket({ client: started.admin, path: { eventId: events[0]?.id ?? '' } }), 'Read the bracket');
  expect(matches.length).toBeGreaterThan(0);
  expect(matches.filter((match) => !match.isFinal).map((match) => match.id)).toEqual([]);
  expect((await openFindings(started.admin)).map((finding) => `${finding.kind} ${finding.sportLeague.name}`)).toEqual([]);
  expect([started.vendor.unscripted, started.vendor.violations, started.vendor.failures]).toEqual([[], [], []]);
});
