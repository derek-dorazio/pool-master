/**
 * A seeded bracket with unseeded places plays to its champion from a loaded set (test code, #3695):
 * the NCAA men's soccer set is sent as the QA load sends it, its 16 national seeds seated in the
 * second round and its 32 unseeded teams in the first, and its event released; and the NCAA women's
 * hockey set, its five seeds in the quarterfinals and six unseeded teams in a first-round play-in
 * whose winners fill the quarterfinals' unseeded seats. Each cast league's
 * members fill a bracket contest by seed while it is ahead, an unseeded team counting below every
 * seed, and the set is then played through its last document by `playedThrough`. Every match is
 * final, from the documents alone, with no finding left open and nothing read from a vendor.
 */
import { join } from 'node:path';
import { getEventBracket, listEventParticipants, listEvents, listSportLeagues } from '@poolmaster/contract/sdk';
import { loadedOffsetOf, playedThrough, readDocumentSet, sendDocumentSet, SendOutcome, WEEK_MS } from '@poolmaster/test-data-documents';
import { must } from './harness';
import { contestFromSetup, coveredSlots, enter, openFindings, pickBySeed, SCHEDULE_AHEAD_MS, seasonCast } from './journey';
import { SeasonRun } from './run';

const SETS_FOLDER = join(__dirname, '..', '..', 'packages', 'test-data-documents', 'sets');
const SETS = {
  soccer: join(SETS_FOLDER, 'soccer-2025-ncaa-tournaments', 'ncaams'),
  hockey: join(SETS_FOLDER, 'hockey-2026-ncaa-tournaments', 'ncaawh'),
};

/** What a document may answer once its set is played to the end: each is taken, or the same as one taken. */
const TAKEN = new Set<string>([SendOutcome.LOADED, SendOutcome.UNCHANGED, SendOutcome.SUPERSEDED, SendOutcome.RELEASED]);

let run: SeasonRun | undefined;

// Each row starts its own run on a fresh database, so each stops its own, passed or failed.
afterEach(async () => {
  await run?.stop();
  run = undefined;
});

/** One loaded set with unseeded places, as its bracket reads once seated and once played. */
interface UnseededSet {
  set: string;
  bracket: string;
  /** The field's seeds, in order. */
  seeds: number[];
  /** How many of the field's teams have no seed. */
  unseeded: number;
  /** Every match of the bracket, play-in games included. */
  matches: number;
}

/**
 * Sends a set, releases it, has each cast league's members fill a bracket by seed while it is
 * ahead, and plays it through its last document: every match final, a champion, no finding open
 * and nothing read from a vendor.
 */
async function playsToChampion({ set, bracket, seeds, unseeded, matches: matchCount }: UnseededSet, castName: string): Promise<void> {
  const started = await SeasonRun.start([], () => ({}));
  run = started;
  const committed = readDocumentSet(set);
  await sendDocumentSet(committed, { client: started.admin, now: () => new Date(), firstStartAfterMs: SCHEDULE_AHEAD_MS, release: true });

  const { sportLeagues } = await must(listSportLeagues({ client: started.admin }), 'List the sport leagues');
  const league = sportLeagues.find((each) => each.urlSegment === committed.manifest.sportLeagueUrlSegment);
  if (league === undefined) throw new Error(`No sport league ${committed.manifest.sportLeagueUrlSegment}`);
  const { events } = await must(listEvents({ client: started.admin, query: { sportLeagueId: league.id } }), 'List the events');
  expect(events.map((event) => event.status)).toEqual(['SCHEDULED']);
  const eventId = events[0]?.id ?? '';

  // The field's seeds are its seats': the seeded teams' own, and none for the unseeded teams.
  const { participants } = await must(listEventParticipants({ client: started.admin, path: { eventId } }), 'Read the field');
  expect(participants.flatMap((row) => (row.seedNumber === null ? [] : [row.seedNumber])).sort((left, right) => left - right)).toEqual(seeds);
  expect(participants.filter((row) => row.seedNumber === null)).toHaveLength(unseeded);

  // Each cast league's members fill a bracket by seed, the better or the worse, while it is ahead.
  const cast = await seasonCast(started, castName);
  for (const castLeague of cast) {
    const contest = await contestFromSetup(castLeague.commissioner.client, castLeague.leagueId, league.id, bracket, [eventId], `${castLeague.name} ${bracket}`);
    const [slot] = await coveredSlots(castLeague.commissioner.client, contest.id);
    for (const [member, lean] of castLeague.leans) {
      expect((await pickBySeed(member, contest.id, await enter(member, contest.id), slot.contestSeasonSlotId, lean)).status).toBe('SUBMITTED');
    }
  }

  const offset = await loadedOffsetOf(started.admin, committed);
  const through = committed.documents.reduce((last, { dueAt }) => (dueAt !== null && dueAt > last ? dueAt : last), '');
  const played = playedThrough(committed, { through, offset, startedAt: new Date(Date.now() - 60_000), loadedAt: new Date() });
  const rows = await sendDocumentSet(played, { client: started.admin, now: () => new Date(Date.parse(through) + offset.weeks * WEEK_MS), firstStartAfterMs: 0, release: true });
  expect(rows.filter((row) => !TAKEN.has(row.outcome)).map((row) => `${row.file} ${row.kind} ${row.outcome} ${row.detail}`)).toEqual([]);

  const { matches } = await must(getEventBracket({ client: started.admin, path: { eventId } }), 'Read the bracket');
  expect(matches).toHaveLength(matchCount);
  expect(matches.filter((match) => !match.isFinal).map((match) => `${match.slot.slotKind} ${String(match.matchNumber)}`)).toEqual([]);
  expect(matches.find((match) => match.slot.slotKind === 'FINAL')?.sides.some((side) => side.outcome === 'WON')).toBe(true);
  expect((await openFindings(started.admin)).map((finding) => `${finding.kind} ${finding.sportLeague.name}`)).toEqual([]);
  expect([started.vendor.unscripted, started.vendor.violations, started.vendor.failures]).toEqual([[], [], []]);
}

test('a loaded NCAA men\'s soccer set seats its 16 national seeds and 32 unseeded places, releases, takes bracket picks and plays through its last document with every match final and no finding open', async () => {
  await playsToChampion({ set: SETS.soccer, bracket: 'ncaa-men-soccer-bracket-doubling', seeds: Array.from({ length: 16 }, (_, index) => index + 1), unseeded: 32, matches: 47 }, 'Season Suite Unseeded Bracket');
});

test('a loaded NCAA women\'s hockey set seats its five seeds and six unseeded first-round teams, whose play-in winners fill the quarterfinals, and plays to its champion with no finding open', async () => {
  await playsToChampion({ set: SETS.hockey, bracket: 'ncaa-women-hockey-bracket-doubling', seeds: [1, 2, 3, 4, 5], unseeded: 6, matches: 10 }, 'Season Suite Unseeded Hockey');
});
