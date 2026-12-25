/**
 * College football's regular-season weeks (test code, #2165): the vendor sends each week's games at
 * the week counted on across the season and each week's poll, and the events sync stores a week's
 * poll the first time it reads it whole. A ranked pick'em on week 1 takes picks only on the games of
 * the poll's ranked teams, and so does a confidence pick'em beside it; a survivor runs over the last
 * three weeks, and a week whose poll the vendor has not published by its games is raised to the root
 * admin until it arrives, or until the root admin enters it: the vendor never publishes week 1's, and
 * its ranked pick'em plays on the admin's poll (#3898). Every game is played
 * through the sync and the contests settle. See `season.season.ts` for what the suite proves and
 * `README.md` for how a run is built.
 */
import { enterWeekPoll, listSportLeagueParticipants, previewWeekPoll } from '@poolmaster/contract/sdk';
import { must } from './harness';
import { addSyncedSeason, championshipYearOfItsOwn, contestFromSetup, coveredSlots, enter, keysLeaning, kickOffNow, openFindings, pickSlot, SCHEDULE_AHEAD_MS, seasonCast, seasonSlots, settledWinners, syncAndRelease, syncEvents, syncScores, type Backing, type Lean } from './journey';
import { SeasonRun } from './run';
import { runAutoReleaseSweep } from './sweeps';
import { NcaafWorld, type NcaafGameRow } from './world/ncaaf-world';

/**
 * The weeks the row plays: week 1's ranked pick'em, then the survivor over the regular season's last
 * three, which runs from its first week to the season's last. The weeks between have no game yet.
 */
const PICK_EM_WEEK = 1;
const SURVIVOR_WEEKS = [12, 13, 14] as const;
const WEEKS = [PICK_EM_WEEK, ...SURVIVOR_WEEKS] as const;
/** The week whose poll the vendor publishes late: raised as missing, then stored once it arrives. */
const LATE_POLL_WEEK = 13;
/** The week whose poll the vendor never publishes: raised as missing, then entered by the root admin (#3898). */
const FILLED_POLL_WEEK = PICK_EM_WEEK;

let run: SeasonRun | undefined;

afterAll(async () => {
  await run?.stop();
});

/** Open findings of this league's events, as kind and severity, with what they name. */
function ofEvents(findings: Awaited<ReturnType<typeof openFindings>>, eventIds: ReadonlySet<string>) {
  return findings
    .filter((finding) => eventIds.has(finding.sportEvent?.id ?? ''))
    .map((finding) => ({ kind: `${finding.kind} ${finding.severity}`, event: finding.sportEvent?.id, slot: finding.seasonSlot?.id }));
}

test('college football\'s weekly poll is stored by the events sync or, where the vendor never sends it, entered by the root admin, a ranked pick\'em picks only the poll\'s games, and a survivor runs over three weeks', async () => {
  // Seven teams a conference: 28, enough for the root admin to rank a whole top 25.
  const world = new NcaafWorld(7);
  const active = await SeasonRun.start(['ncaaf'], () => world.routes());
  run = active;
  const year = await championshipYearOfItsOwn(active.admin);
  const league = await addSyncedSeason(active, 'ncaamf', 'ncaaf', year);

  // Two games a week, every home side a team that is at home in no other week, all kicking off
  // together later, a second apart. Each week's poll ranks only the first game's home side, so a
  // ranked slate is that one game, and every week's survivor pick of a home side is a team not picked before.
  const kickoff = Date.now() + SCHEDULE_AHEAD_MS;
  const weekGames = WEEKS.map((week, weekIndex) => {
    const [ranked, unranked] = [0, 1].map((game) => {
      const base = weekIndex * 4 + game * 2;
      return world.schedule(year, week, world.teams[base], world.teams[base + 1], new Date(kickoff + (weekIndex * 2 + game) * 1000));
    });
    return { week, ranked, unranked };
  });
  const rankedGameOf = (week: number): NcaafGameRow => {
    const found = weekGames.find((each) => each.week === week);
    if (found === undefined) throw new Error(`The row plays no week ${String(week)}`);
    return found.ranked;
  };
  for (const week of WEEKS) if (week !== LATE_POLL_WEEK && week !== FILLED_POLL_WEEK) world.publishPoll(year, week, [rankedGameOf(week).home]);

  const events = await syncAndRelease(active, league, runAutoReleaseSweep);
  // The sync made each week's event as it read the games; the next asks for the weeks' polls.
  await syncEvents(active, league);
  const slots = await seasonSlots(active.admin, league);
  const slotOf = (week: number) => {
    const slot = slots.find((each) => each.key === `WEEK_${String(week)}`);
    if (!slot) throw new Error(`College football has no week ${String(week)} slot`);
    return slot;
  };
  const eventOfWeek = (week: number) => {
    const event = events.find((each) => each.id === slotOf(week).sportEventId);
    if (!event || event.status === 'DRAFT') throw new Error(`Week ${String(week)} has no released event (${JSON.stringify(events.map((each) => [each.name, each.status]))})`);
    return event.id;
  };
  const eventIds = new Set(WEEKS.map(eventOfWeek));

  // The late week's and the unpublished week's games start within a day and neither has a poll:
  // the root admin is told of both, and no other week is named.
  const pollMissing = async () => ofEvents(await openFindings(active.admin), eventIds).filter((finding) => finding.kind === 'POLL_MISSING WARNING');
  const missingOf = (week: number) => ({ kind: 'POLL_MISSING WARNING', event: eventOfWeek(week), slot: slotOf(week).id });
  expect(await pollMissing()).toEqual(expect.arrayContaining([missingOf(FILLED_POLL_WEEK), missingOf(LATE_POLL_WEEK)]));
  expect(await pollMissing()).toHaveLength(2);

  // The root admin enters the unpublished week's poll (#3898): the ranked game's home side first, then
  // 24 teams that play no game that week, so the week's ranked slate is that one game, as a feed's poll
  // would make it. The preview names the poll's size; the entry resolves the week's finding.
  const { participants } = await must(listSportLeagueParticipants({ client: active.admin, path: { sportLeagueId: league.id } }), 'List the league\'s teams');
  const participantOf = (team: { full_name: string }) => {
    const found = participants.find((each) => each.name === team.full_name);
    if (!found) throw new Error(`${team.full_name} is not one of the league's teams`);
    return found.id;
  };
  const filledWeek = weekGames.find((each) => each.week === FILLED_POLL_WEEK);
  if (!filledWeek) throw new Error(`The row plays no week ${String(FILLED_POLL_WEEK)}`);
  const playing = new Set([filledWeek.ranked, filledWeek.unranked].flatMap((game) => [game.home.id, game.visitor.id]));
  const ranked = [filledWeek.ranked.home, ...world.teams.filter((team) => !playing.has(team.id)).slice(0, 24)];
  const seasonSlotId = slotOf(FILLED_POLL_WEEK).id;
  expect(await must(previewWeekPoll({ client: active.admin, path: { seasonSlotId } }), 'Preview the week\'s poll')).toMatchObject({ pollRankCount: 25 });
  await must(enterWeekPoll({ client: active.admin, path: { seasonSlotId }, body: { ranks: ranked.map((team, index) => ({ participantId: participantOf(team), rank: index + 1 })), note: 'The poll as the AP published it.' } }), 'Enter the week\'s poll');
  expect(await pollMissing()).toEqual([missingOf(LATE_POLL_WEEK)]);

  // The vendor publishes it; the next sync stores it and the finding resolves.
  world.publishPoll(year, LATE_POLL_WEEK, [rankedGameOf(LATE_POLL_WEEK).home]);
  await syncEvents(active, league);
  expect(ofEvents(await openFindings(active.admin), eventIds).filter((finding) => finding.kind.startsWith('POLL_MISSING'))).toEqual([]);

  const cast = await seasonCast(active, 'Season Suite College Weeks');
  const backingOf = (lean: Lean): Backing => (lean === 'BEST' ? 'HOME' : 'AWAY');
  const plays = [];
  for (const castLeague of cast) {
    const { commissioner: { client: commissioner }, leagueId, leans } = castLeague;
    // A ranked pick'em on week 1: its slate is the poll's one ranked game, which a BEST member
    // backs at home and a WORST member away.
    const pickEm = await contestFromSetup(commissioner, leagueId, league.id, 'ncaamf-pick-em-straight-up', [eventOfWeek(PICK_EM_WEEK)], `${castLeague.name} Top 25`);
    const [pickEmSlot] = await coveredSlots(commissioner, pickEm.id);
    for (const [member, lean] of leans) {
      const state = await pickSlot(member, pickEm.id, await enter(member, pickEm.id), pickEmSlot.contestSeasonSlotId, backingOf(lean), true);
      const ranked = rankedGameOf(PICK_EM_WEEK);
      expect(state.games.filter((game) => game.inSlate).map((game) => new Set(game.sides.map((side) => side.team?.name)))).toEqual([new Set([ranked.home.full_name, ranked.visitor.full_name])]);
      expect(state.status).toBe('SUBMITTED');
    }

    // A confidence pick'em on the same week, made once the commissioner confirms the straight-up one
    // on its slots (#3468): the ranked game picked the same way, with its one confidence point.
    const confidence = await contestFromSetup(commissioner, leagueId, league.id, 'ncaamf-pick-em-confidence', [eventOfWeek(PICK_EM_WEEK)], `${castLeague.name} Top 25 Confidence`, { confirmedSameFormatContestIds: [pickEm.id] });
    const [confidenceSlot] = await coveredSlots(commissioner, confidence.id);
    for (const [member, lean] of leans) {
      const state = await pickSlot(member, confidence.id, await enter(member, confidence.id), confidenceSlot.contestSeasonSlotId, backingOf(lean), true);
      expect([state.status, state.games.filter((game) => game.inSlate).map((game) => game.pick?.confidence)]).toEqual(['SUBMITTED', [1]]);
    }

    // A survivor over weeks 12 to 14, picked the same way; in North the commissioner makes no pick in the middle week.
    const survivor = await contestFromSetup(commissioner, leagueId, league.id, 'ncaamf-survivor', SURVIVOR_WEEKS.map(eventOfWeek), `${castLeague.name} Survivor`);
    const survivorSlots = await coveredSlots(commissioner, survivor.id);
    const skipper = castLeague === cast[0] ? castLeague.commissioner : undefined;
    for (const [member, lean] of leans) {
      const entryId = await enter(member, survivor.id);
      for (const slot of survivorSlots.filter((each) => member !== skipper || each.key !== `WEEK_${String(SURVIVOR_WEEKS[1])}`)) await pickSlot(member, survivor.id, entryId, slot.contestSeasonSlotId, backingOf(lean), true);
    }
    plays.push({ castLeague, pickEm, confidence, survivor, skipper });
  }

  // The vendor brings every game forward to kick off now; every home side wins, the scores sync
  // reads the finals and the contests settle.
  const games = weekGames.flatMap(({ ranked, unranked }) => [ranked, unranked]);
  await kickOffNow(active, league, [...eventIds], (to) => world.bringForward(games, to));
  for (const game of games) world.finish(game, 28, 14);
  await syncScores(active, [...eventIds]);

  expect(active.vendor.unscripted).toEqual([]);
  expect(active.vendor.violations).toEqual([]);
  expect(active.vendor.failures).toEqual([]);
  expect(ofEvents(await openFindings(active.admin), eventIds).filter((finding) => finding.kind !== 'FIELD_HAS_NO_ORDER WARNING')).toEqual([]);
  for (const { castLeague, pickEm, confidence, survivor, skipper } of plays) {
    const winners = await settledWinners(castLeague, year, [pickEm.id, confidence.id, survivor.id], 60_000);
    expect(winners(pickEm.id)).toEqual(keysLeaning(castLeague, 'BEST'));
    expect(winners(confidence.id)).toEqual(keysLeaning(castLeague, 'BEST'));
    expect(winners(survivor.id)).toEqual(keysLeaning(castLeague, 'BEST').filter((key) => key !== skipper?.key));
  }
});
