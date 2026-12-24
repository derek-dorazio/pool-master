/**
 * March Madness's own set-up against played data (test code, #3290 slice H, #3291): the committed
 * men's and women's NCAA tournament sets are sent to one fresh site as the QA load sends them,
 * each onto its own league, and played to their last documents. Each tournament's First Four feeds
 * its round of 64 through the play-in links, and its final is played in its league's own periods.
 * Every league's reference rows (rounds, seats, play-in links, periods, setups) are the
 * migrations' own.
 */
import { getEvent, getEventBracket, getSeasonSlotBracketSeats, listContestConfigTemplates, listEventParticipants, releaseEvent } from '@poolmaster/contract/sdk';
import { ContestFormat } from '@poolmaster/shared/domain';
import { sendDocumentSet, SendOutcome, type DocumentSet } from '@poolmaster/test-data-documents';
import { loadCommittedSet, loadedBoxScoreLines, playCommittedSet, statedBoxScoreLines } from './committed-set';
import { must } from './harness';
import { openFindings, SCHEDULE_AHEAD_MS } from './journey';
import { SeasonRun } from './run';

const LIMIT_MS = 20 * 60 * 1000;

let run: SeasonRun | undefined;

beforeAll(async () => {
  run = await SeasonRun.start([], () => ({}));
}, LIMIT_MS);

afterAll(async () => {
  await run?.stop();
});

function started(): SeasonRun {
  if (run === undefined) throw new Error('The site did not start');
  return run;
}

/** The set's one event, loaded as a draft. */
async function loadedPlayoffs(folder: string): Promise<{ committed: DocumentSet; sportLeagueId: string; eventId: string }> {
  const { committed, sportLeagueId, eventIds } = await loadCommittedSet(started().admin, folder);
  expect(eventIds).toHaveLength(1);
  return { committed, sportLeagueId, eventId: eventIds[0] ?? '' };
}

/** Plays the set to its last document; each Game then holds exactly the box score lines its documents state (#2031). */
async function playedToTheEnd(committed: DocumentSet, sportLeagueId: string): Promise<void> {
  await playCommittedSet(started().admin, committed, new Date(Date.now() - 60_000));
  // The final's document states no half or quarter scores, which its squares slot needs (#3758): the one finding a played set leaves.
  expect((await openFindings(started().admin)).filter((finding) => finding.sportLeague.id === sportLeagueId).map((finding) => finding.kind)).toEqual(['PERIOD_SCORES_DISAGREE']);
  expect(await loadedBoxScoreLines(sportLeagueId)).toEqual(statedBoxScoreLines(committed));
}

/** The files a second send of the set loads when nothing new is due: none. */
async function loadedAgain(committed: DocumentSet): Promise<string[]> {
  const rows = await sendDocumentSet(committed, { client: started().admin, now: () => new Date(), firstStartAfterMs: SCHEDULE_AHEAD_MS });
  return rows.filter((row) => row.outcome === SendOutcome.LOADED).map((row) => row.file);
}

test.each([
  ['men\'s', 'basketball-2026-ncaa-tournaments/ncaamb', 'ncaa-men-squares', { unit: 'HALF', count: 2 }, 'Michigan Wolverines', 'UConn Huskies', ['Howard Bison', 'Texas Longhorns', 'Prairie View A&M Panthers', 'Miami (OH) RedHawks']],
  ['women\'s', 'basketball-2026-ncaa-tournaments/ncaawb', 'ncaa-women-squares', { unit: 'QUARTER', count: 4 }, 'UCLA Bruins', 'South Carolina Gamecocks', ['Nebraska Cornhuskers', 'Missouri State Lady Bears', 'Southern Jaguars', 'Virginia Cavaliers']],
] as const)('loads the played 2026 %s March Madness with its First Four: each game\'s teams on its play-in seats, its winner linked into an empty round-of-64 seat and carried there, its final played in the periods its league plays, and its champion', async (_which, folder, squaresSetup, periods, champion, runnerUp, firstFourWinners) => {
  const a = started().admin;
  const { committed, sportLeagueId, eventId } = await loadedPlayoffs(folder);
  await must(releaseEvent({ client: a, path: { eventId } }), 'Release the tournament');
  const event = (await must(getEvent({ client: a, path: { eventId } }), 'Read the tournament')).event;
  expect([event.status, event.roundCount]).toEqual(['SCHEDULED', 7]);
  const field = (await must(listEventParticipants({ client: a, path: { eventId } }), 'Read the field')).participants;
  expect(field).toHaveLength(68);
  const nameOf = (rowId: string | null | undefined) => field.find((row) => row.id === rowId)?.participant.name ?? null;

  // The First Four's eight teams hold its play-in seats; each game's winner goes to a round-of-64 seat that holds no team.
  const [playInSlot, roundOf64Slot] = event.slots;
  const playIn = (await must(getSeasonSlotBracketSeats({ client: a, path: { seasonSlotId: playInSlot.id } }), 'Read the play-in seats')).slot;
  const roundOf64 = (await must(getSeasonSlotBracketSeats({ client: a, path: { seasonSlotId: roundOf64Slot.id } }), 'Read the round of 64 seats')).slot;
  expect(playIn.seats.every((seat) => seat.seed === null && seat.participantId !== null)).toBe(true);
  expect(playIn.seats).toHaveLength(8);
  expect(playIn.playInLinks.map((link) => [link.matchNumber, link.outcome])).toEqual([[1, 'WINNER'], [2, 'WINNER'], [3, 'WINNER'], [4, 'WINNER']]);
  const fedSeats = playIn.playInLinks.map((link) => roundOf64.seats.find((seat) => seat.id === link.toSeatId));
  expect(fedSeats.map((seat) => seat?.participantId)).toEqual([null, null, null, null]);
  expect(await loadedAgain(committed)).toEqual([]);

  await playedToTheEnd(committed, sportLeagueId);
  const bracket = (await must(getEventBracket({ client: a, path: { eventId } }), 'Read the bracket')).matches;
  expect(bracket).toHaveLength(67);
  expect(bracket.every((match) => match.status === 'COMPLETED')).toBe(true);
  // Each First Four game's winner is carried onto the round-of-64 side it advances to.
  const carried = bracket.filter((match) => match.roundNumber === 1).map((match) => {
    const next = bracket.find((each) => each.id === match.advancesTo?.matchId);
    return nameOf(next?.sides.find((side) => side.sideNumber === match.advancesTo?.sideNumber)?.sportEventParticipantId);
  });
  expect(carried).toEqual(firstFourWinners);
  const final = bracket.find((match) => match.roundNumber === 7);
  // The men play two halves and the women four quarters (#786), each read from the final's slot
  // (#2047), and the league's own squares setup is its default.
  expect(final?.slot.periods).toEqual(periods);
  const squares = (await must(listContestConfigTemplates({ client: a, query: { sportLeagueId } }), 'List the league\'s setups')).templates.filter((template) => template.contestFormat === ContestFormat.SQUARES);
  expect(squares.map((template) => [template.templateKey, template.isDefault])).toEqual([[squaresSetup, true]]);
  expect([nameOf(final?.sides.find((side) => side.outcome === 'WON')?.sportEventParticipantId), nameOf(final?.sides.find((side) => side.outcome === 'LOST')?.sportEventParticipantId)]).toEqual([champion, runnerUp]);
}, LIMIT_MS);

test('the fake vendor was never asked for anything', () => {
  expect([started().vendor.unscripted, started().vendor.violations, started().vendor.failures]).toEqual([[], [], []]);
});
