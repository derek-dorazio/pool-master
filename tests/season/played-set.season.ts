/**
 * A loaded head-to-head set plays to its end on a fresh site (test code, #3290, #3291, #3703): each
 * set below is sent as the QA load sends it and its event released, then played through its last
 * document by `playedThrough` (each game's start restated as just past) and sent again. Every series
 * is then final, its Game 1 with the rest, from the documents alone: seated next-round games take
 * their scores in the sync that fills their sides, and nothing is read from a vendor. The NBA plays
 * best-of-seven series after a play-in; MLS plays its 34 regular-season matchweeks (#3857), then a wild
 * card game, best-of-three series whose drawn games go to a shoot-out, and single games. MLS also runs
 * a tiered, a budget and a random draw contest on its playoffs from its setups (`roster-journeys.ts`),
 * set up before play and settled by it; the NBA's run in `basketball-playoff-sets.season.ts`.
 */
import { getEventSchedule, releaseEvent } from '@poolmaster/contract/sdk';
import { Sport } from '@poolmaster/shared/domain';
import { dueMomentsOf, loadCommittedSet, playCommittedSet } from './committed-set';
import { expectDefined } from '../support/expect-defined';
import { must } from './harness';
import { openFindings } from './journey';
import { ROSTER_CONTEST_TYPES, rosterJourneysOn } from './roster-journeys';
import { SeasonRun } from './run';
import { leagueEventsListed } from '../support/league-event-reads';

/** Each set, and the sport whose roster contests it settles here, where this row is where they run. */
const SETS: ReadonlyArray<readonly [string, Sport | null]> = [
  ['basketball-2026-nba-playoffs/nba', null],
  ['soccer-2025-mls/mls', Sport.SOCCER],
];

let run: SeasonRun | undefined;

afterEach(async () => {
  await run?.stop();
  run = undefined;
});

test.each(SETS)('a loaded and released set played through its last document has every match of every event final, Game 1 of each series with the rest, with no finding left open (%s)', async (set, rosterSport) => {
  const started = await SeasonRun.start([], () => ({}));
  run = started;
  const { committed, sportLeagueId, eventIds, eventIdOf } = await loadCommittedSet(started.admin, set);
  for (const eventId of eventIds) await must(releaseEvent({ client: started.admin, path: { eventId } }), `Release ${set}'s event ${eventId}`);

  // Roster contests run on the set's seated postseason, found by its id at the test data provider.
  const rosters = rosterSport === null ? null : await rosterJourneysOn(started, rosterSport, sportLeagueId, eventIdOf(expectDefined(committed.seats.at(0), `${set}'s seated postseason`).eventExternalId), set);

  // One send of the whole set through its last due moment; `playCommittedSet` refuses a document
  // the API did not take, and checks every event of the league is final and no finding of it open.
  await playCommittedSet(started.admin, committed, dueMomentsOf(committed).slice(-1));

  const events = await leagueEventsListed(started.admin, sportLeagueId);
  expect(events).toHaveLength(new Set(committed.documents.flatMap(({ document }) => (document.kind === 'EVENTS' ? document.events.map((event) => event.externalId) : []))).size);
  for (const event of events) {
    const { matches } = await must(getEventSchedule({ client: started.admin, path: { eventId: event.id } }), `Read the matches of ${event.name}`);
    expect(matches.length).toBeGreaterThan(0);
    expect(matches.filter((match) => !match.isFinal).map((match) => `${event.name} ${match.id}`)).toEqual([]);
  }
  expect((await openFindings(started.admin)).map((finding) => `${finding.kind} ${finding.sportLeague.name}`)).toEqual([]);
  if (rosters !== null) for (const contestType of ROSTER_CONTEST_TYPES) await rosters.expectSettled(contestType);
  expect([started.vendor.unscripted, started.vendor.violations, started.vendor.failures]).toEqual([[], [], []]);
});
