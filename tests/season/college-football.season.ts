/**
 * College football's postseason pick'ems and the title games' squares (test code): the vendor
 * sends the conference title games and the bowls with no place of their own, only a week counted
 * on across the season, so a root admin confirms each game on its slot through the API; the
 * events sync then places exactly those games, a pick'em on each slot is picked, played and
 * settled, and a squares grid on one title game settles on its quarter scores. See `season.season.ts` for what
 * the suite proves and `README.md` for how a run is built.
 */
import { claimSquaresBox, drawSquaresNumbers, getSeasonSlotGames, getSquaresBoard, listEventSquaresGames, setSeasonSlotGames } from '@poolmaster/contract/sdk';
import { must } from './harness';
import { addSyncedSeason, asksAboutSchedule, awaitOpenFinding, championshipYearOfItsOwn, contestFromSetup, coveredSlots, enter, keysLeaning, kickOffNow, openFindings, pickSlot, SCHEDULE_AHEAD_MS, seasonCast, seasonSlots, settledWinners, syncAndRelease, syncScores, type Backing, type Lean } from './journey';
import { SeasonRun } from './run';
import { runAutoReleaseSweep } from './sweeps';
import { NcaafWorld, type NcaafGameRow } from './world/ncaaf-world';

/** The vendor's week numbers, counted on across the season: the title games' weekend, then the bowls'. */
const TITLE_WEEK = 15;
const BOWL_WEEK = 16;

/**
 * The warnings a run of this row leaves open, by kind and severity: the world has no season before
 * this one, so no team has a rating to order a field by; and the league's slots placed by date
 * window (the CFP's) have no windows, as the run leaves them (a root admin journey of their own)
 * unset. The dates warning never names the title games' or bowls' slots, which are placed by
 * confirmed games and never by window (#2771).
 */
const FIELD_WARNING = 'FIELD_HAS_NO_ORDER WARNING';
const DATES_WARNING = 'SLOT_DATES_NEEDED WARNING';
/** Every game's final, the home side's then the away side's: the vendor sends each by the quarter, even quarters and the rest in the fourth. */
const FINAL = [31, 17] as const;
/** A final's running score at the end of each quarter, as the vendor sends it. */
function byQuarter(total: number): number[] {
  const quarter = Math.floor(total / 4);
  return [quarter, quarter * 2, quarter * 3, total];
}
/** The slots whose games the root admin confirms: placed by confirmed games, so never named as needing dates. */
const CONFIRMED_SLOTS = ['CONFERENCE_CHAMPIONSHIPS', 'BOWLS'] as const;

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

/**
 * Open findings, as kind and severity: the field warning only on the row's own events and
 * the dates warning only on its league and about neither confirmed slot, any other finding as it is.
 */
function asKinds(findings: Awaited<ReturnType<typeof openFindings>>, sportLeagueId: string, eventIds: ReadonlySet<string>, confirmedSlotIds: ReadonlySet<string>) {
  return findings.map((finding) => {
    const kind = `${finding.kind} ${finding.severity}`;
    const expected = (kind === FIELD_WARNING && eventIds.has(finding.sportEvent?.id ?? '')) || (kind === DATES_WARNING && finding.sportLeague.id === sportLeagueId && !confirmedSlotIds.has(finding.seasonSlot?.id ?? ''));
    return expected ? kind : { kind, syncKind: finding.syncKind, value: finding.providerValue, names: finding.providerValueName, slot: finding.seasonSlot?.id, event: finding.sportEvent?.id };
  });
}

test('college football\'s title games and bowls are confirmed on their slots by a root admin, then picked, played and settled through the API, and squares on one title game settle on its quarter scores', async () => {
  const world = new NcaafWorld(4);
  const active = await SeasonRun.start(['ncaaf'], () => world.routes());
  run = active;
  const year = await championshipYearOfItsOwn(active.admin);
  const league = await addSyncedSeason(active, 'ncaamf', 'ncaaf', year);

  // Each conference's title game (its first two teams, the first the feed's home side), and two
  // bowls between conferences' third teams, all kicking off together later. Both slots are played at
  // neutral sites, so every game shows neither side at home and picks back the feed's sides.
  const kickoff = new Date(Date.now() + SCHEDULE_AHEAD_MS);
  const titleGames = [0, 1, 2, 3].map((index) => world.schedule(year, TITLE_WEEK, world.conference(index)[0], world.conference(index)[1], kickoff));
  const bowls = [[0, 1], [2, 3]].map(([home, visitor]) => world.schedule(year, BOWL_WEEK, world.conference(home)[2], world.conference(visitor)[2], kickoff));

  // A root admin confirms each slot's games from the feed's unplaced games.
  const slots = await seasonSlots(active.admin, league);
  const slotOf = (key: string) => {
    const slot = slots.find((each) => each.key === key);
    if (!slot) throw new Error(`College football has no ${key} slot`);
    return slot;
  };
  const confirm = async (key: string, games: readonly NcaafGameRow[]) => {
    const seasonSlotId = slotOf(key).id;
    const { slot } = await must(getSeasonSlotGames({ client: active.admin, path: { seasonSlotId } }), `Read ${key}'s feed games`);
    expect(slot.confirmable).toBe(true);
    const gameIds = games.map((game) => String(game.id));
    expect(gameIds.every((gameId) => slot.games.some((each) => each.gameId === gameId))).toBe(true);
    await must(setSeasonSlotGames({ client: active.admin, path: { seasonSlotId }, body: { gameIds } }), `Confirm ${key}'s games`);
  };
  const [titleSlot, bowlSlot] = CONFIRMED_SLOTS;
  await confirm(titleSlot, titleGames);
  await confirm(bowlSlot, bowls);

  const events = await syncAndRelease(active, league, runAutoReleaseSweep);
  const eventOf = async (key: string) => {
    const sportEventId = (await seasonSlots(active.admin, league)).find((each) => each.key === key)?.sportEventId;
    const event = events.find((each) => each.id === sportEventId);
    if (!event || event.status === 'DRAFT') throw new Error(`Slot ${key} has no released event (${JSON.stringify(events.map((each) => [each.name, each.status]))})`);
    return event.id;
  };
  const titleEventId = await eventOf(titleSlot);
  const bowlEventId = await eventOf(bowlSlot);

  // A pick'em on each, in both leagues: a BEST member backs every home side, a WORST member every away side.
  const cast = await seasonCast(active, 'Season Suite College');
  const backingOf = (lean: Lean): Backing => (lean === 'BEST' ? 'HOME' : 'AWAY');
  const plays = [];
  for (const castLeague of cast) {
    const pickEms = [];
    for (const [templateKey, eventId] of [['conference-championships-pick-em-straight-up', titleEventId], ['bowls-pick-em-straight-up', bowlEventId]] as const) {
      const pickEm = await contestFromSetup(castLeague.commissioner.client, castLeague.leagueId, league.id, templateKey, [eventId], `${castLeague.name} ${templateKey}`);
      const [pickEmSlot] = await coveredSlots(castLeague.commissioner.client, pickEm.id);
      for (const [member, lean] of castLeague.leans) {
        const state = await pickSlot(member, pickEm.id, await enter(member, pickEm.id), pickEmSlot.contestSeasonSlotId, backingOf(lean), true);
        expect(state.status).toBe('SUBMITTED');
      }
      pickEms.push(pickEm);
    }
    // Squares on the title games' default game: each member claims a row of ten boxes, then the
    // commissioner draws the digits, which closes claiming.
    const { defaultSportEventRoundMatchGameId: squaresGameId } = await must(listEventSquaresGames({ client: castLeague.commissioner.client, path: { eventId: titleEventId } }), 'List the title games\' squares games');
    if (squaresGameId === null) throw new Error('The conference title games offer no squares game');
    const squares = await contestFromSetup(castLeague.commissioner.client, castLeague.leagueId, league.id, 'conference-championships-squares', [titleEventId], `${castLeague.name} title game squares`, { squaresGameId });
    for (const [row, member] of castLeague.members.entries()) {
      const contestEntryId = await enter(member, squares.id);
      for (let column = 0; column < 10; column += 1) {
        await must(claimSquaresBox({ client: member.client, path: { contestId: squares.id, rowIndex: row, columnIndex: column }, body: { contestEntryId } }), `${member.key} claims a box`);
      }
    }
    expect((await must(drawSquaresNumbers({ client: castLeague.commissioner.client, path: { contestId: squares.id } }), 'Draw the squares digits')).digits).not.toBeNull();
    plays.push({ castLeague, pickEms, squaresId: squares.id });
  }

  // The vendor brings every game forward to kick off now; every home side wins, the scores sync
  // reads the finals and the pick'ems settle.
  await kickOffNow(active, league, [titleEventId, bowlEventId], (to) => world.bringForward([...titleGames, ...bowls], to));
  for (const game of [...titleGames, ...bowls]) world.finish(game, ...FINAL);
  await syncScores(active, [titleEventId, bowlEventId]);
  // Every slot an event plays has now started and the feed never states the schedule complete, so
  // the findings check's next run asks the root admin whether it is (#2644, #3723). The row waits for that
  // run, so it reads its findings after it every time, not only when a tick happened to come first.
  await awaitOpenFinding(active.admin, asksAboutSchedule(league.seasonId), 'asking whether the Season\'s schedule is complete');

  expect(active.vendor.unscripted).toEqual([]);
  expect(active.vendor.violations).toEqual([]);
  expect(active.vendor.failures).toEqual([]);
  const confirmedSlotIds = new Set((await seasonSlots(active.admin, league)).filter((slot) => CONFIRMED_SLOTS.some((key) => key === slot.key)).map((slot) => slot.id));
  const findings = await openFindings(active.admin);
  expect(findings.filter(asksAboutSchedule(league.seasonId))).toHaveLength(1);
  expect(asKinds(findings.filter((finding) => !asksAboutSchedule(league.seasonId)(finding)), league.id, new Set([titleEventId, bowlEventId]), confirmedSlotIds).filter((each) => each !== FIELD_WARNING && each !== DATES_WARNING)).toEqual([]);
  for (const { castLeague, pickEms, squaresId } of plays) {
    const winners = await settledWinners(castLeague, year, pickEms.map((pickEm) => pickEm.id), 60_000);
    expect(pickEms.map((pickEm) => [pickEm.name, winners(pickEm.id)])).toEqual(pickEms.map((pickEm) => [pickEm.name, keysLeaning(castLeague, 'BEST')]));

    // The squares grid settled on its game's quarter scores, side 1's team down the side: each
    // moment is won by the box at those last digits, the member holding it or nobody.
    const board = await must(getSquaresBoard({ client: castLeague.commissioner.client, path: { contestId: squaresId } }), 'Read the squares grid');
    expect(board.contestStatus).toBe('COMPLETED');
    const [home, away] = FINAL.map(byQuarter);
    const [rows, columns] = board.winners.at(-1)?.rowScore === FINAL[0] ? [home, away] : [away, home];
    expect(board.winners.map((moment) => [moment.periodNumber, moment.rowScore, moment.columnScore])).toEqual([1, 2, 3, 4].map((period, index) => [period, rows[index], columns[index]]));
    const digits = board.digits;
    if (digits === null) throw new Error('The squares digits were never drawn');
    for (const moment of board.winners) {
      const row = digits.rowDigits.indexOf((moment.rowScore ?? Number.NaN) % 10);
      const column = digits.columnDigits.indexOf((moment.columnScore ?? Number.NaN) % 10);
      expect([row, column].every((index) => index >= 0)).toBe(true);
      expect(moment.contestEntryId).toBe(board.boxes.find((box) => box.rowIndex === row && box.columnIndex === column)?.contestEntryId ?? null);
    }
  }
});
