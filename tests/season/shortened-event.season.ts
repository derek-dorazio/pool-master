/**
 * A tournament shortened to three of its four rounds, on loaded documents (test code, #3679): the
 * LPGA Tour fed by the provider that takes documents, two four-round tournaments with a tiered
 * roster contest on each in every cast league. The feed states three rounds for the first and then
 * calls it final after three; the second's feed sends three rounds and stops, and the root admin
 * completes its slot. Each contest settles on the three rounds played: the fourth, which nobody
 * played and nobody called off, counts for nobody (#3529, concepts *unplayed round*), and no golfer
 * is charged for it. The event keeps every round, and the first's EVENT_ROUNDS_MISMATCH stays open.
 * See `season.season.ts` for what the suite proves and `README.md` for how a run is built.
 */
import { getContestLeaderboard, listEvents, setEventSlotStatus } from '@poolmaster/contract/sdk';
import { awaitJobsIdle, must } from './harness';
import { contestFromSetup, enter, entrySlotOf, keysLeaning, openFindings, pickRoster, SCHEDULE_AHEAD_MS, seasonCast, seasonSlots, settledWinners, type Member } from './journey';
import { GOLFERS, loadedGolfLeague, PAR, strokesOf } from './loaded-golf';
import { SeasonRun } from './run';
import { runAutoReleaseSweep } from './sweeps';
import { scoreOfText } from '../support/score-text';

const TIERED = 'golf-tiered-pick-6-all-count';
const HELD = [1, 2, 3, 4] as const;
const PLAYED = [1, 2, 3] as const;

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('a four-round tournament played to three rounds settles its contests on the three, whether the feed calls it final or the root admin completes its slot, charging no golfer for the fourth', async () => {
  run = await SeasonRun.start([], () => ({}));
  const admin = run.admin;
  const { league, year, load, eventsDocument, fieldDocument, scoresDocument } = await loadedGolfLeague(run, 'season-suite-shortened');
  const [firstSlot, secondSlot] = league.slots;
  const feedFinal = { externalId: 'season-suite-feed-final', name: 'Feed Final Open', slotKey: firstSlot.key };
  const adminComplete = { externalId: 'season-suite-admin-complete', name: 'Admin Complete Open', slotKey: secondSlot.key };
  const loadBoth = async (start: Date, feedFinalRounds: number) => {
    const at = [{ ...feedFinal, start, rounds: feedFinalRounds }, { ...adminComplete, start, rounds: HELD.length }];
    await load(eventsDocument(at), 'Load the Season\'s events');
    for (const tournament of at) await load(fieldDocument(tournament), `Load ${tournament.name}'s field`);
  };

  // Both are scheduled ahead with four rounds, so their contests take entries; the release sweep releases them.
  await loadBoth(new Date(Date.now() + SCHEDULE_AHEAD_MS), HELD.length);
  const since = new Date();
  await run.whileStopped(runAutoReleaseSweep);
  await awaitJobsIdle(admin, since);
  const { events } = await must(listEvents({ client: admin, query: { sportLeagueId: league.id } }), 'List the league\'s events');
  // Each tournament's event by the feed's id for it (an event takes its name from its slot).
  const eventOf = ({ externalId }: { externalId: string }) => {
    const event = events.find((each) => each.status !== 'DRAFT' && each.providerMappings.some((mapping) => mapping.externalId === externalId));
    if (!event) throw new Error(`${externalId} was not released: ${JSON.stringify(events.map((each) => [each.providerMappings.map((mapping) => mapping.externalId), each.status]))}`);
    return event;
  };
  const [feedFinalEvent, adminCompleteEvent] = [eventOf(feedFinal), eventOf(adminComplete)];

  const cast = await seasonCast(run, 'Season Suite Shortened');
  // The winner's score over the three rounds played: what a league's tie breaker guesses.
  const winningToPar = PLAYED.length * (strokesOf(0) - PAR);
  const guessOf = (castLeague: (typeof cast)[number], member: Member) => (member === castLeague.tieBreaker ? winningToPar : undefined);
  const plays = [];
  for (const castLeague of cast) {
    const { commissioner: { client: commissioner }, leagueId, leans } = castLeague;
    for (const event of [feedFinalEvent, adminCompleteEvent]) {
      const contest = await contestFromSetup(commissioner, leagueId, league.id, TIERED, [event.id], `${castLeague.name} ${event.id}`);
      const entrySlotId = await entrySlotOf(commissioner, contest.id);
      for (const [member, lean] of leans) await pickRoster(member, contest.id, await enter(member, contest.id), entrySlotId, lean, guessOf(castLeague, member));
      plays.push({ castLeague, contest });
    }
  }

  // The tournaments are brought forward to now; the first one's feed now states three rounds.
  await loadBoth(new Date(Date.now() - 60_000), PLAYED.length);
  expect(await openFindings(admin)).toContainEqual(expect.objectContaining({ kind: 'EVENT_ROUNDS_MISMATCH', reasonCount: PLAYED.length }));
  // The first is called final after three rounds; the second's feed sends three and says no more.
  await load(scoresDocument(feedFinal, PLAYED, { final: true }), 'Load the first tournament\'s scores, final');
  await load(scoresDocument(adminComplete, PLAYED, { final: false }), 'Load the second tournament\'s scores');
  // The root admin completes the second tournament's slot, which its feed never does.
  const slot = (await seasonSlots(admin, league)).find((each) => each.key === adminComplete.slotKey);
  if (!slot) throw new Error(`No Season slot ${adminComplete.slotKey}`);
  const completed = new Date();
  await must(setEventSlotStatus({ client: admin, path: { eventId: adminCompleteEvent.id, seasonSlotId: slot.id }, body: { toStatus: 'COMPLETED' } }), 'Complete the second tournament\'s slot');
  await awaitJobsIdle(admin, completed);

  // Each golfer's score over the three rounds played, by name.
  const threeRoundsToPar = new Map(GOLFERS.map((golfer, index) => [`${golfer.firstName} ${golfer.lastName}`, PLAYED.length * (strokesOf(index) - PAR)]));
  for (const { castLeague, contest } of plays) {
    const winners = await settledWinners(castLeague, year, [contest.id], 60_000);
    // A league's tie breaker guessed the winner's three-round score exactly; with none, its BEST members share the win.
    expect(winners(contest.id)).toEqual(castLeague.tieBreaker ? [castLeague.tieBreaker.key] : keysLeaning(castLeague, 'BEST'));
    const board = await must(getContestLeaderboard({ client: castLeague.commissioner.client, path: { contestId: contest.id } }), `Read ${castLeague.name}'s leaderboard`);
    const golferOf = new Map(board.participants.map((row) => [row.id, row.participant.name]));
    const picks = board.entries.flatMap((entry) => entry.picks);
    expect(picks.length).toBeGreaterThan(0);
    // No golfer is charged for the round nobody played: each counts the three rounds they played.
    expect(picks.map((pick) => [pick.golf?.unplayedRoundNumbers, scoreOfText(pick.golf?.scoreToParText)]))
      .toEqual(picks.map((pick) => [[], threeRoundsToPar.get(golferOf.get(pick.sportEventParticipantId) ?? '')]));
  }

  // The events keep every round; the feed stating three rounds for the first stays a warning until
  // the fourth is called off.
  const { events: after } = await must(listEvents({ client: admin, query: { sportLeagueId: league.id } }), 'List the league\'s events after');
  const heldNow = (id: string) => after.filter((each) => each.id === id).map((each) => [each.roundCount, each.status]);
  expect([heldNow(feedFinalEvent.id), heldNow(adminCompleteEvent.id)]).toEqual([[[HELD.length, 'COMPLETED']], [[HELD.length, 'COMPLETED']]]);
  expect(await openFindings(admin)).toContainEqual(expect.objectContaining({ kind: 'EVENT_ROUNDS_MISMATCH', reasonCount: PLAYED.length }));
  expect([run.vendor.unscripted, run.vendor.violations, run.vendor.failures]).toEqual([[], [], []]);
});
