/**
 * The full-season journey (test code): a new environment, a sport league synced from
 * the fake vendor in a championship year of its own, a league whose members are invited by email,
 * contests made from the league's setups, picks, results fed through the sync, settlement, a
 * correction and its re-settle, and the year's close with its year-in-review email. Every step goes
 * through the API but one: the Season's dates are moved around now (see `moveSeasonToNow`).
 *
 * The suite proves the wiring end to end; what each step decides in every case is the unit
 * suites' job (rules/testing-rules.md §2).
 */
import { acknowledgeAdminOverrideReplaced, getAdminOverride, getChampionship, getEventBracket, keepAdminOverride, listChampionshipYears, listContestResults, removeAdminOverride, saveGameSideLine } from '@poolmaster/contract/sdk';
import { automaticResettleDueNow, awaitJobsIdle, awaitMail, must } from './harness';
import { addSyncedSeason, championshipYearOfItsOwn, contestFromSetup, coveredSlots, enter, keysLeaning, kickOffNow, openFindings, pickSlot, SCHEDULE_AHEAD_MS, seasonCast, seasonSlots, settledWinners, syncAndRelease, syncScores, type Backing, type Lean, type Member } from './journey';
import { SeasonRun } from './run';
import { runAutoReleaseSweep, runChampionshipYearCheck } from './sweeps';
import { NflWorld, type NflGameRow } from './world/nfl-world';

const HOUR_MS = 60 * 60 * 1000;
/** Every game's final score: the home side wins, and the tiebreaker game's total is their sum. */
const HOME_SCORE = 24;
const AWAY_SCORE = 17;
const FINAL_TOTAL = HOME_SCORE + AWAY_SCORE;
const EXPECTED_WARNINGS = ['BRACKET_SEATS_EMPTY WARNING', 'FIELD_HAS_NO_ORDER WARNING'];

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

function findingKinds(findings: Awaited<ReturnType<typeof openFindings>>): string[] {
  return [...new Set(findings.map((finding) => `${finding.kind} ${finding.severity}`))].sort();
}

/** Prints what a failing findings check needs to be read: each finding's source and what the vendor was not scripted for. */
function explainUnexpected(findings: Awaited<ReturnType<typeof openFindings>>): void {
  if (findings.length === 0) return;
  console.error(JSON.stringify({
    findings: findings.map((finding) => ({ kind: finding.kind, syncKind: finding.syncKind, value: finding.providerValue, valueName: finding.providerValueName, event: finding.sportEvent?.id })),
    unscripted: run?.vendor.unscripted,
    violations: run?.vendor.violations,
    failures: run?.vendor.failures,
  }, null, 1));
}

test('a synced season is set up, picked, scored with a root admin\'s fill and correction over the feed, settled, corrected, re-settled and closed through the API', async () => {
  const world = new NflWorld(4);
  run = await SeasonRun.start(['nfl'], () => world.routes());
  const year = await championshipYearOfItsOwn(run.admin);
  const league = await addSyncedSeason(run, 'nfl', 'nfl', year);

  // The vendor's season: two games in every regular-season week and one in every postseason round,
  // all starting together soon, so every slot of the year is dated and played within the run.
  const firstKickoff = Date.now() + SCHEDULE_AHEAD_MS;
  const gamesBySlot = new Map<string, NflGameRow[]>();
  league.slots.forEach((slot, index) => {
    const feedPlace = slot.place;
    if (feedPlace === null) throw new Error(`The NFL's slot ${slot.key} has no feed place`);
    const at = (offset: number) => new Date(firstKickoff + index * 1000 + offset);
    const team = (shift: number) => world.teams[(index + shift) % world.teams.length];
    const place = { postseason: feedPlace.seasonType !== 'REGULAR_SEASON', week: feedPlace.place ?? Number.NaN };
    gamesBySlot.set(slot.key, feedPlace.seasonType === 'REGULAR_SEASON'
      ? [world.schedule(year, place, team(0), team(1), at(0)), world.schedule(year, place, team(2), team(3), at(500))]
      : [world.schedule(year, place, team(0), team(1), at(0))]);
  });

  const events = await syncAndRelease(run, league, runAutoReleaseSweep);
  // Two warnings are the world's, not defects: it has no season before this one, so no team has a
  // rating to order a field by; and nobody seats the postseason bracket, which this row does not play.
  const findings = await openFindings(run.admin);
  explainUnexpected(findings.filter((finding) => !EXPECTED_WARNINGS.includes(`${finding.kind} ${finding.severity}`)));
  expect(findingKinds(findings)).toEqual(EXPECTED_WARNINGS);
  const released = events.filter((event) => event.status !== 'DRAFT');
  const slots = await seasonSlots(run.admin, league);
  const eventOfSlot = (key: string) => {
    const slot = slots.find((each) => each.key === key);
    const event = released.find((each) => each.id === slot?.sportEventId);
    if (!event) throw new Error(`Slot ${key} has no released event (${JSON.stringify(events.map((each) => [each.name, each.status]))})`);
    return event.id;
  };
  const weekKeys = league.slots.filter((slot) => slot.place?.seasonType === 'REGULAR_SEASON').map((slot) => slot.key);
  const pickEmWeek = weekKeys[2];
  const survivorWeeks = weekKeys.slice(-3);

  const cast = await seasonCast(run, 'Season Suite League');
  // Each member backs the side their lean says: the better side is the home side, which wins every game.
  const backingOf = (lean: Lean): Backing => (lean === 'BEST' ? 'HOME' : 'AWAY');
  const plays = [];
  for (const castLeague of cast) {
    const { commissioner, leagueId, leans } = castLeague;
    // A straight-up and a confidence pick'em on one week: the second preset of a format on the
    // same week is made once the commissioner confirms the first (#3468). In the straight-up
    // pick'em North's commissioner guesses the tiebreaker game's total exactly; everyone else
    // guesses the lowest.
    const pickEms = [];
    for (const templateKey of ['nfl-pick-em-straight-up', 'nfl-pick-em-confidence']) {
      const pickEm = await contestFromSetup(commissioner.client, leagueId, league.id, templateKey, [eventOfSlot(pickEmWeek)], `${castLeague.name} ${templateKey}`, { confirmedSameFormatContestIds: pickEms.map(({ contest }) => contest.id) });
      const [slot] = await coveredSlots(commissioner.client, pickEm.id);
      for (const [member, lean] of leans) {
        const guess = templateKey === 'nfl-pick-em-straight-up' && member === castLeague.tieBreaker ? FINAL_TOTAL : undefined;
        const state = await pickSlot(member, pickEm.id, await enter(member, pickEm.id), slot.contestSeasonSlotId, backingOf(lean), true, guess);
        expect(state.tiebreaker?.kind).toBe('GAME_TOTAL_POINTS');
      }
      pickEms.push({ contest: pickEm, slot });
    }
    // A survivor over the last three weeks. In North the commissioner, who backs the home side,
    // makes no pick in the middle week, so is out a week before the end but outlasts the away side.
    const survivor = await contestFromSetup(commissioner.client, leagueId, league.id, 'nfl-survivor', survivorWeeks.map(eventOfSlot), `${castLeague.name} Survivor`);
    const survivorSlots = await coveredSlots(commissioner.client, survivor.id);
    const skipper = castLeague === cast[0] ? commissioner : undefined;
    for (const [member, lean] of leans) {
      const entryId = await enter(member, survivor.id);
      for (const slot of survivorSlots.filter((each) => member !== skipper || each.key !== survivorWeeks[1])) await pickSlot(member, survivor.id, entryId, slot.contestSeasonSlotId, backingOf(lean), true);
    }
    plays.push({ castLeague, pickEms, survivor, skipper });
  }

  // The vendor brings every game forward to kick off now, then the home side wins every one; the sync reads it.
  await kickOffNow(run, league, released.map((event) => event.id), (to) => world.bringForward(world.games, to));

  // A fill (#3281): while the first week's first game is played the vendor sends no quarters, so
  // the root admin enters each side's first quarter, with a note. No contest covers that
  // week, so nothing settles on it.
  const admin = run.admin;
  const overriddenEvent = eventOfSlot(weekKeys[0]);
  const [overriddenMatch] = (await must(getEventBracket({ client: admin, path: { eventId: overriddenEvent } }), 'Read the first week\'s games')).matches;
  const overriddenGame = overriddenMatch.games[0];
  // Each side's line of the game, its first quarter only (#3284): one request per side, each one override.
  const enterFirstQuarter = async (note: string) => {
    for (const sideNumber of [1, 2]) {
      await must(saveGameSideLine({ client: admin, path: { eventId: overriddenEvent, gameId: overriddenGame.id, sideNumber }, body: { periodScores: [{ kind: 'REGULAR', periodNumber: 1, score: 3 }], note } }), `Enter side ${String(sideNumber)}'s first quarter`);
    }
  };
  const overrideFindings = async (kind: string) => (await openFindings(admin)).filter((finding) => finding.kind === kind && finding.sportEvent?.id === overriddenEvent);
  await enterFirstQuarter('Entered from the scoreboard while the feed was behind.');

  for (const game of world.games) world.play(game, 'final', HOME_SCORE, AWAY_SCORE);
  await syncScores(run, released.map((event) => event.id));

  // The vendor's final carries its own quarters, which replace each side's fill and say so; the
  // root admin acknowledges each, and the feed's quarters stay.
  const replaced = await overrideFindings('ADMIN_FILL_REPLACED');
  expect(replaced.map((finding) => [...finding.actions].sort())).toEqual([['ACKNOWLEDGE_REPLACED_FILL', 'PUT_VALUE_BACK'], ['ACKNOWLEDGE_REPLACED_FILL', 'PUT_VALUE_BACK']]);
  for (const finding of replaced) await must(acknowledgeAdminOverrideReplaced({ client: admin, path: { overrideId: finding.adminOverride?.id ?? '' } }), 'Acknowledge the replaced fill');
  expect(await overrideFindings('ADMIN_FILL_REPLACED')).toEqual([]);

  // A correction (#3281): the root admin enters that same first-quarter score over the feed's. The
  // next scores sync leaves each side's correction standing and says the feed disagrees. The admin
  // keeps one, and removes the other, whose removal queues the sync that writes the feed's quarters back.
  await enterFirstQuarter('The official scoresheet has it at three each.');
  await syncScores(run, [overriddenEvent]);
  const disagreeing = await overrideFindings('FEED_DISAGREES_WITH_OVERRIDE');
  expect(disagreeing.map((finding) => [...finding.actions].sort())).toEqual([['KEEP_OVERRIDE', 'REMOVE_OVERRIDE'], ['KEEP_OVERRIDE', 'REMOVE_OVERRIDE']]);
  const [keptId, removedId] = disagreeing.map((finding) => finding.adminOverride?.id ?? '');
  const removedSince = new Date();
  await must(keepAdminOverride({ client: admin, path: { overrideId: keptId }, body: { note: 'The scoresheet is the league\'s record.' } }), 'Keep the correction');
  const removal = await must(removeAdminOverride({ client: admin, path: { overrideId: removedId } }), 'Remove the correction');
  await awaitJobsIdle(admin, removedSince);
  expect(removal.consequence).toMatchObject({ action: 'REMOVE_OVERRIDE', removal: 'SYNCS_FEED', automaticResettle: null });
  expect((await must(getAdminOverride({ client: admin, path: { overrideId: keptId } }), 'Read the kept correction')).adminOverride).toMatchObject({ kind: 'CORRECTION', status: 'KEPT_OVER_FEED' });
  expect((await must(getAdminOverride({ client: admin, path: { overrideId: removedId } }), 'Read the removed correction')).adminOverride).toMatchObject({ kind: 'CORRECTION', status: 'CLOSED', closeReason: 'RELEASED_BY_ADMIN' });
  expect(await overrideFindings('FEED_DISAGREES_WITH_OVERRIDE')).toEqual([]);

  for (const { castLeague, pickEms, survivor, skipper } of plays) {
    const winners = await settledWinners(castLeague, year, [...pickEms.map(({ contest }) => contest.id), survivor.id], 60_000);
    // Both pick'ems go to everyone who backed the home side. In North two members tie: on the
    // confidence pick'em, where they guessed the tiebreaker alike, they share the win; on the
    // straight-up one the commissioner's exact guess breaks the tie and wins alone.
    const [straightUp, confidence] = pickEms;
    expect([confidence.contest.name, winners(confidence.contest.id)]).toEqual([confidence.contest.name, keysLeaning(castLeague, 'BEST')]);
    const guesser = castLeague.tieBreaker;
    expect([straightUp.contest.name, winners(straightUp.contest.id)]).toEqual([straightUp.contest.name, guesser ? [guesser.key] : keysLeaning(castLeague, 'BEST')]);
    // The survivor goes to whoever backed the home side every week; the rest place by the week they went out, level where they went out together.
    const lasting = keysLeaning(castLeague, 'BEST').filter((key) => key !== skipper?.key);
    expect([survivor.name, winners(survivor.id)]).toEqual([survivor.name, lasting]);
    const finishOf = async (member: Member) => (await must(listContestResults({ client: member.client, path: { id: castLeague.leagueId }, query: { year, squadId: member.squadId } }), 'List the team\'s results'))
      .contests.find((each) => each.contestId === survivor.id)?.squadFinish?.place;
    // How many weeks short of the end each member went out: the away side in the first week, the skipper in the middle one.
    const shortOf = (member: Member, lean: Lean) => (lean === 'WORST' ? 3 : member === skipper ? 2 : 0);
    const shorts = castLeague.leans.map(([member, lean]) => shortOf(member, lean));
    const finishes = [];
    for (const [member] of castLeague.leans) finishes.push([member.key, await finishOf(member)]);
    expect(finishes).toEqual(castLeague.leans.map(([member, lean]) => [member.key, 1 + shorts.filter((short) => short < shortOf(member, lean)).length]));
  }

  // The vendor corrects the pick'em week's first game: the away side won it. The sync raises the
  // change, which re-settles the slot by itself half an hour later (#3060), once, for both leagues'
  // contests on it.
  const [corrected] = gamesBySlot.get(pickEmWeek) ?? [];
  world.play(corrected, 'final', 17, 24);
  // Read before the correction, whose automatic Re-settle job is queued with its finding.
  const since = new Date();
  await syncScores(run, [eventOfSlot(pickEmWeek)]);
  const raised = (await openFindings(run.admin)).filter((finding) => !EXPECTED_WARNINGS.includes(`${finding.kind} ${finding.severity}`));
  explainUnexpected(raised.filter((finding) => finding.kind !== 'RESULT_CHANGED_AFTER_SETTLEMENT'));
  expect(raised.map((finding) => finding.kind)).toEqual(['RESULT_CHANGED_AFTER_SETTLEMENT']);
  await automaticResettleDueNow(plays[0].pickEms[0].slot.seasonSlotId);
  await awaitJobsIdle(run.admin, since);
  // Now each side won one game, so every member of each league ties the straight-up pick'em on
  // picks: in South, where all guessed the tiebreaker alike, they all share the win; in North the
  // commissioner's exact guess (the tiebreaker game, the week's last, was not corrected) wins alone.
  for (const { castLeague, pickEms: [straightUp] } of plays) {
    const winners = await settledWinners(castLeague, year, [straightUp.contest.id], 0);
    const guesser = castLeague.tieBreaker;
    expect(winners(straightUp.contest.id)).toEqual(guesser ? [guesser.key] : castLeague.members.map((member) => member.key).sort());
  }

  // Once every slot of the year is final and its correction window has passed, the daily check
  // closes the year: each league's standings are kept and each member gets their year in review
  // from each league they play in.
  const closeAt = new Date(Date.now() + 6 * HOUR_MS);
  await run.whileStopped(() => runChampionshipYearCheck(closeAt));
  await awaitJobsIdle(run.admin, new Date(Date.now() - 60_000));
  for (const { castLeague } of plays) {
    const { years } = await must(listChampionshipYears({ client: castLeague.commissioner.client, path: { id: castLeague.leagueId } }), `List ${castLeague.name}'s championship years`);
    expect(years.find((each) => each.year === year)?.isOver).toBe(true);
    await must(getChampionship({ client: castLeague.commissioner.client, path: { id: castLeague.leagueId, year } }), `Read ${castLeague.name}'s closed year`);
    for (const member of castLeague.members) {
      const review = await awaitMail(run.mail, member.email, (mail) => mail.subject.includes(String(year)) && mail.subject.includes(castLeague.name));
      expect(review).toBeDefined();
    }
  }

  expect(run.vendor.unscripted).toEqual([]);
  expect(run.vendor.violations).toEqual([]);
  expect(run.vendor.failures).toEqual([]);
});
