/**
 * A synced golf tournament's roster contests (test code): the PGA TOUR from the fake vendor, a
 * league of members, a tiered roster whose every golfer counts, a budget roster and a random draw
 * that count an entry's best scores only (six picked, four count; three dealt, two count) on one
 * tournament, rosters picked, the tournament brought forward and played through the sync, and the
 * contests settled. The vendor dates a tournament by day only, so the run cannot schedule one a few
 * minutes ahead: it is scheduled for tomorrow, picked, then moved to today by the vendor, as a real
 * one brought forward would be. See `season.season.ts` for what the suite proves and `README.md`
 * for how a run is built.
 */
import { listCups, listEventParticipants, runContestDraw, updateProviderLeague } from '@poolmaster/contract/sdk';
import { automaticResettleDueNow, awaitJobsIdle, must, sleep } from './harness';
import { addSyncedSeason, championshipYearOfItsOwn, stateScheduleComplete, contestFromSetup, enter, entrySlotOf, keysLeaning, openFindings, pickRoster, seasonCast, seasonSlots, settledWinners, syncAndRelease, syncEvents, syncScores, type Member } from './journey';
import { SeasonRun } from './run';
import { runAutoReleaseSweep } from './sweeps';
import { GolfWorld, vendorDay } from './world/golf-world';
import { scoreOfText } from '../support/score-text';
import { openedLineupBoard } from '../support/opened-lineups';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Time the row needs from its start to the last pick, with room to spare (it takes about a minute). */
const PICKING_ROOM_MS = 20 * 60 * 1000;
/** The stat correction window the reference data gives every provider league. */
const GOLF_STAT_CORRECTION_HOURS = 48;
/** Every golfer's score counts: the tiered roster. */
const TIERED = 'golf-tiered-pick-6-all-count';
/** The league's default budget roster: six golfers, the best four scores count. */
const BUDGET = 'golf-budget-pick-6-best-4';
/** The draw deals three golfers, the best two scores count. */
const DRAW = 'golf-random-draw-3-best-2';
/** How many of an entry's golfers count, by setup, where fewer count than are picked. */
const COUNTED: ReadonlyMap<string, number> = new Map([[BUDGET, 4], [DRAW, 2]]);

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

test('a synced golf tournament\'s roster contests are set up in two leagues, picked, played with a cut, a withdrawal, a disqualification and a shared place, settled, corrected and re-settled through the API', async () => {
  // The tournament is set for tomorrow, so its picks close at the coming midnight UTC: a run that
  // starts too close to it waits until it has passed, so the tournament cannot start mid-picking.
  const untilMidnight = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() + 1) - Date.now();
  if (untilMidnight < PICKING_ROOM_MS) await sleep(untilMidnight + 60_000);
  const world = new GolfWorld(30);
  run = await SeasonRun.start(['pga'], () => world.routes());
  // The feed's date-only end puts a tournament's end at the start of its last day, so the run's
  // one-hour stat correction window would close before the tournament is played: the row takes
  // the PGA TOUR's 48 hours back, so a scorecard correction is still read.
  const pga = run.providerLeagueIds.get('pga');
  if (pga === undefined) throw new Error('The provider has no pga league');
  await must(updateProviderLeague({ client: run.admin, path: { providerId: run.providerId, providerLeagueId: pga }, body: { statCorrectionHours: GOLF_STAT_CORRECTION_HOURS } }), 'Give golf its correction window back');
  const year = await championshipYearOfItsOwn(run.admin);
  const league = await addSyncedSeason(run, 'pga', 'pga', year);
  const [slot] = league.slots;
  const tournament = world.schedule(year, slot.name ?? slot.key, vendorDay(new Date(Date.now() + DAY_MS)));

  const events = await syncAndRelease(run, league, runAutoReleaseSweep);
  expect(await openFindings(run.admin)).toEqual([]);
  // The vendor's feed never says the Season's schedule is whole: a root admin states it, so the
  // season cup, over every slot, can crown once its one tournament is final (#2644).
  await stateScheduleComplete(run, league);
  const event = events.find((each) => each.status !== 'DRAFT');
  if (!event) throw new Error(`The tournament was not released: ${JSON.stringify(events.map((each) => [each.name, each.status]))}`);

  const cast = await seasonCast(run, 'Season Suite Golf');
  // How the tournament ends: the field's order, the world ranking's, with the 3rd level with the
  // 2nd (a shared place), the 27th and 28th missing the cut, the 29th withdrawing and the 30th
  // disqualified. The winner, the 1st, finishes 16 under par.
  const golfers = world.golfers;
  const out = new Map([[golfers[26], 'CUT'], [golfers[27], 'CUT'], [golfers[28], 'WD'], [golfers[29], 'DQ']] as const);
  const winningToPar = -16;
  /** A league's tie breaker guesses the winner's score exactly on the tiered roster; everyone else guesses the lowest the contest takes. */
  const guessOf = (castLeague: (typeof cast)[number], member: Member, templateKey: string) => (member === castLeague.tieBreaker && templateKey === TIERED ? winningToPar : undefined);
  const plays = [];
  for (const castLeague of cast) {
    const { commissioner: { client: commissioner }, leagueId, leans, members } = castLeague;
    // A tiered and a budget roster: a BEST member takes the best of the field's order, a WORST member the worst.
    const picked = [];
    for (const templateKey of [TIERED, BUDGET]) {
      const contest = await contestFromSetup(commissioner, leagueId, league.id, templateKey, [event.id], `${castLeague.name} ${templateKey}`);
      const entrySlotId = await entrySlotOf(commissioner, contest.id);
      for (const [member, lean] of leans) {
        const tiebreaker = await pickRoster(member, contest.id, await enter(member, contest.id), entrySlotId, lean, guessOf(castLeague, member, templateKey));
        expect(tiebreaker?.kind).toBe('WINNING_SCORE_TO_PAR');
      }
      picked.push(contest);
    }
    // A random draw: every member enters, and the commissioner's draw deals their rosters.
    const drawn = await contestFromSetup(commissioner, leagueId, league.id, DRAW, [event.id], `${castLeague.name} random draw`);
    for (const member of members) await enter(member, drawn.id);
    await must(runContestDraw({ client: commissioner, path: { contestId: drawn.id } }), 'Run the draw');
    plays.push({ castLeague, tiered: picked[0], budget: picked[1], drawn });
  }

  // The vendor brings the tournament forward to yesterday, a day whose lock has passed in any zone, and starts it, then it finishes.
  world.start(tournament, vendorDay(new Date(Date.now() - DAY_MS)));
  await syncEvents(run, league);
  world.finish(tournament, golfers, { out, levelWithPrevious: new Set([golfers[2]]) });
  expect(world.roundScores(tournament, golfers[0]).reduce((sum, score) => sum + score - 72, 0)).toBe(winningToPar);
  await syncScores(run, [event.id]);
  // A vendor reply the world could not make, or one off the vendor's document, explains the rest.
  expect(run.vendor.unscripted).toEqual([]);
  expect(run.vendor.violations).toEqual([]);
  expect(run.vendor.failures).toEqual([]);
  expect(await openFindings(run.admin)).toEqual([]);

  const board = (castLeague: (typeof cast)[number], contestId: string) => openedLineupBoard(castLeague.commissioner.client, contestId);
  const totals = new Map<string, number | null>();
  // The field stands as the vendor sent it: the golfers who are out by how they went out, and the
  // two level golfers sharing 2nd.
  const { participants } = await must(listEventParticipants({ client: run.admin, path: { eventId: event.id } }), 'Read the field');
  const byName = (golfer: (typeof golfers)[number]) => participants.find((each) => each.participant.name === golfer.display_name);
  // How each went out is their last round's status, and their standing is out: cut, or withdrawn (a disqualification too).
  const outcome = (index: number) => {
    const row = byName(golfers[index]);
    const last = [...(row?.rounds ?? [])].sort((left, right) => right.roundNumber - left.roundNumber).at(0);
    return [row?.standing?.status, last?.status];
  };
  expect([26, 27, 28, 29].map(outcome)).toEqual([['ELIMINATED', 'FINISHED'], ['ELIMINATED', 'FINISHED'], ['WITHDRAWN', 'DID_NOT_FINISH'], ['WITHDRAWN', 'DISQUALIFIED']]);
  expect([1, 2].map((index) => byName(golfers[index])?.standing?.displayPosition)).toEqual(['T2', 'T2']);
  for (const { castLeague, tiered, budget, drawn } of plays) {
    const winners = await settledWinners(castLeague, year, [tiered, budget, drawn].map((contest) => contest.id), 60_000);
    // The budget roster goes to every BEST member: in North two of them, level on score and on
    // their guesses, share it. On the tiered roster the league's tie breaker's exact guess breaks the tie.
    expect(winners(budget.id)).toEqual(keysLeaning(castLeague, 'BEST'));
    expect(winners(tiered.id)).toEqual(castLeague.tieBreaker ? [castLeague.tieBreaker.key] : keysLeaning(castLeague, 'BEST'));
    const drawWinners = winners(drawn.id) ?? [];
    expect(drawWinners.length).toBeGreaterThan(0);
    for (const winner of drawWinners) expect(castLeague.members.map((member) => member.key)).toContain(winner);

    // Where fewer golfers count than an entry holds, its best scores count and the rest are
    // dropped: the total is the counted golfers' scores, none of them worse than a dropped one.
    for (const [contest, templateKey] of [[budget, BUDGET], [drawn, DRAW]] as const) {
      const { entries } = await board(castLeague, contest.id);
      expect(entries.length).toBeGreaterThan(0);
      for (const entry of entries) {
        const toPar = (dropped: boolean) => entry.lineup.picks.filter((pick) => pick.isDropped === dropped).map((pick) => scoreOfText(pick.totalText) ?? Number.NaN);
        const [counted, dropped] = [toPar(false), toPar(true)];
        expect([counted.length, counted.length + dropped.length]).toEqual([COUNTED.get(templateKey), entry.lineup.picks.length]);
        expect(dropped.length).toBeGreaterThan(0);
        expect(scoreOfText(entry.totalText)).toBe(counted.reduce((sum, score) => sum + score, 0));
        expect(Math.max(...counted)).toBeLessThanOrEqual(Math.min(...dropped));
      }
    }

    // A WORST roster's out golfers are charged for the rounds they did not play. The budget
    // roster's BEST entries share 1st place.
    for (const contest of [tiered, budget]) {
      const { entries } = await board(castLeague, contest.id);
      for (const entry of entries) totals.set(entry.id, scoreOfText(entry.totalText));
      if (contest === budget) {
        const worst = new Set(castLeague.leans.filter(([, lean]) => lean === 'WORST').map(([member]) => member.squadId));
        expect(entries.filter((entry) => worst.has(entry.squad.id)).some((entry) => entry.lineup.picks.some((pick) => (pick.golf?.unplayedRoundNumbers.length ?? 0) > 0))).toBe(true);
        const best = new Set(keysLeaning(castLeague, 'BEST').map((key) => castLeague.members.find((member) => member.key === key)?.squadId));
        expect(entries.filter((entry) => best.has(entry.squad.id)).map((entry) => [entry.position, entry.tied])).toEqual([...best].map(() => [1, best.size > 1]));
      }
    }

    // Each league's season cup counts its tiered and budget rosters. The vendor sends this one
    // tournament, and the Season's schedule was stated complete, so it is the only real slot of the
    // run's Season: once both rosters are final the cup crowns on its own, a BEST member first.
    const { cups } = await must(listCups({ client: castLeague.commissioner.client, path: { id: castLeague.leagueId }, query: { championshipYear: year } }), `List ${castLeague.name}'s cups`);
    const seasonCup = cups.find((cup) => cup.nameKind === 'SEASON');
    expect(seasonCup?.status).toBe('CROWNED');
    expect(seasonCup?.contests.map((contest) => contest.contestId).sort()).toEqual([tiered.id, budget.id].sort());
    expect(keysLeaning(castLeague, 'BEST')).toContain(castLeague.members.find((member) => member.squadId === seasonCup?.standings[0]?.squadId)?.key);
  }

  // A scorecard correction after the results are final: the winner's last round was a stroke
  // more. The sync raises the change, which re-settles the tournament's slot by itself half an hour
  // later (#3060), once, for both leagues' contests on it. Every BEST roster holds the winner, so each is a stroke
  // worse; a WORST roster does not hold them and stands as it was; the winners stay.
  world.correct(tournament, golfers[0], 1);
  // Read before the correction, whose automatic Re-settle job is queued with its finding.
  const since = new Date();
  await syncScores(run, [event.id]);
  expect((await openFindings(run.admin)).map((finding) => finding.kind)).toEqual(['RESULT_CHANGED_AFTER_SETTLEMENT']);
  const seasonSlotId = (await seasonSlots(run.admin, league)).find((each) => each.key === slot.key)?.id;
  if (!seasonSlotId) throw new Error('The tournament\'s slot is not in the Season');
  await automaticResettleDueNow(seasonSlotId);
  await awaitJobsIdle(run.admin, since);
  // The re-settle corrects contests each league's crowned cup counts: the cup keeps its crowned
  // standings and a finding names each cup for the root admin.
  const cupFindings = (await openFindings(run.admin)).filter((finding) => finding.kind === 'CUP_CHANGED_AFTER_CROWNING');
  expect(cupFindings.map((finding) => finding.cup?.leagueName ?? '').sort((left, right) => left.localeCompare(right))).toEqual(cast.map((castLeague) => castLeague.name).sort((left, right) => left.localeCompare(right)));
  for (const { castLeague, tiered, budget } of plays) {
    const best = new Set(keysLeaning(castLeague, 'BEST').map((key) => castLeague.members.find((member) => member.key === key)?.squadId));
    for (const contest of [tiered, budget]) {
      const { entries } = await board(castLeague, contest.id);
      expect(entries.map((entry) => [entry.squad.name, scoreOfText(entry.totalText)])).toEqual(entries.map((entry) => [entry.squad.name, (totals.get(entry.id) ?? Number.NaN) + (best.has(entry.squad.id) ? 1 : 0)]));
    }
    const winners = await settledWinners(castLeague, year, [tiered.id, budget.id], 0);
    expect(winners(budget.id)).toEqual(keysLeaning(castLeague, 'BEST'));
    expect(winners(tiered.id)).toEqual(castLeague.tieBreaker ? [castLeague.tieBreaker.key] : keysLeaning(castLeague, 'BEST'));
  }
});
