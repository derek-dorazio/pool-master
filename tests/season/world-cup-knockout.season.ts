/**
 * A synced tournament knockout's Clutch Card played through the API (test code, #3878): the World
 * Cup read from the fake vendor, whose matches carry their stage, which the knockout slots' provider
 * mappings place. The vendor lists the round of 32's fixtures, the first events sync gives the
 * Season its nations, the roster sync reads the edition's squads, and the root admin seats the
 * round of 32 from the published bracket (a third-placed team's seat with its group). The stronger
 * nation is at home and wins every match, round by round; each round's box scores rate the
 * players. Once the third-place match is final the finalists' tier set is built, and in each league a
 * BEST member picks the best-rated players and a WORST member the worst for the final's Clutch
 * Card, which settles once the final's box scores are read. See `README.md` for how a run is built.
 */
import { getContestLeaderboard, getEvent, getEventBracket, getSeasonSlotBracketSeats, getSportLeagueSettings, listEventParticipants, listPlatformScoringProfiles, setSeasonSlotBracketSeats, updateEventParticipants, updateIngestionSchedule } from '@poolmaster/contract/sdk';
import { scoreOfText } from '../support/score-text';
import { awaitJobsIdle, must } from './harness';
import { asksAboutSchedule, awaitJob, awaitPickRoom, contestFromSetup, enter, entrySlotOf, keysLeaning, kickOffNow, openFindings, pickRoster, SCHEDULE_AHEAD_MS, seasonCast, seasonSlots, settledWinners, syncEvents, syncField, syncReferenceSeason, syncScores, type SeasonSlot, type SyncedLeague } from './journey';
import { SeasonRun } from './run';
import { runAutoReleaseSweep } from './sweeps';
import { FifaWorld, type FifaMatchRow, type FifaNation } from './world/fifa-world';

const CLUTCH_CARD = 'world-cup-clutch-card-final';
/**
 * The edition the run plays: the vendor's document names only the editions it serves (2018, 2022,
 * 2026), whose Seasons the reference data holds, so the run plays the reference data's 2026 Season,
 * moved to now, rather than a year of its own. The knockout slots' codes are its stages' orders.
 */
const EDITION = 2026;
/**
 * The knockout's rounds in play order, one wave each: the third-place match is played the day
 * before the final, and the final's player tier set is built once the slot before it has completed.
 */
const WAVES: readonly SeasonSlot['slotKind'][] = ['ROUND_OF_32', 'ROUND_OF_16', 'QUARTERFINAL', 'SEMIFINAL', 'THIRD_PLACE', 'FINAL'];
/** The vendor's name for each round's stage. */
const STAGE_NAMES: Partial<Record<SeasonSlot['slotKind'], string>> = {
  ROUND_OF_32: 'Round of 32', ROUND_OF_16: 'Round of 16', QUARTERFINAL: 'Quarter-finals', SEMIFINAL: 'Semi-finals', THIRD_PLACE: 'Play-off for third place', FINAL: 'Final',
};

let run: SeasonRun | undefined;

afterEach(async () => {
  await run?.stop();
  run = undefined;
});

/** One match of a wave: its round's slot, and its two nations, the stronger first. */
interface WaveMatch {
  slotKind: SeasonSlot['slotKind'];
  stronger: FifaNation;
  weaker: FifaNation;
}

test('a synced World Cup knockout seated by the root admin is played round by round from the fake vendor, and its final\'s Clutch Card, picked from the tier set built once the third-place match is rated, goes to every member who picked the best-rated players', async () => {
  const fifa = new FifaWorld(EDITION, 32);
  run = await SeasonRun.start(['worldcup'], () => fifa.routes(), ['fifa']);
  const active = run;
  // The earlier a nation is listed, the stronger it plays.
  for (const [index, nation] of fifa.nations.entries()) fifa.strength(nation, fifa.nations.length - index);

  // The roster and box score syncs every minute, so the Clutch Card's players and stats are read in time.
  await must(updateIngestionSchedule({ client: active.admin, body: { ROSTER: { intervals: { IN_SEASON: { intervalMinutes: 1 } } }, BOX_SCORES: { enabled: true, intervals: { IN_SEASON: { intervalMinutes: 1 } } } } }), 'Sync rosters and box scores every minute');
  const league = await syncReferenceSeason(active, 'world-cup', 'worldcup', EDITION);
  const stageOf = (slotKind: SeasonSlot['slotKind']) => {
    const order = league.slots.find((slot) => slot.slotKind === slotKind)?.place?.place;
    const name = STAGE_NAMES[slotKind];
    if (order === null || order === undefined || name === undefined) throw new Error(`The World Cup's ${slotKind} slot has no feed stage`);
    return { order, name };
  };
  const roundOf32 = (await seasonSlots(active.admin, league)).find((slot) => slot.slotKind === 'ROUND_OF_32');
  if (!roundOf32) throw new Error('The World Cup Season has no round of 32');

  // The vendor lists the round of 32's fixtures, the nations in seat order: match m's side 1 the
  // (2m - 1)th nation, at home, its side 2 the next. The first sync gives the Season its nations.
  const firstSeats = (await must(getSeasonSlotBracketSeats({ client: active.admin, path: { seasonSlotId: roundOf32.id } }), 'Read the round of 32\'s seats')).slot;
  const seatNation = (seat: { matchNumber: number | null; startingSideNumber: number | null }) => {
    const nation = fifa.nations.at(((seat.matchNumber ?? 0) - 1) * 2 + (seat.startingSideNumber ?? 0) - 1);
    if (nation === undefined) throw new Error(`The world has no nation for seat ${String(seat.matchNumber)}/${String(seat.startingSideNumber)}`);
    return nation;
  };
  const kickoff = new Date(Date.now() + SCHEDULE_AHEAD_MS);
  const matchNumbers = [...new Set(firstSeats.seats.map((seat) => seat.matchNumber ?? 0))].sort((left, right) => left - right);
  let games: FifaMatchRow[] = matchNumbers.map((matchNumber, index) => fifa.schedule(stageOf('ROUND_OF_32'), seatNation({ matchNumber, startingSideNumber: 1 }), seatNation({ matchNumber, startingSideNumber: 2 }), new Date(kickoff.getTime() + index * 1000)));
  const rosterSince = new Date();
  await syncEvents(active, league);
  // The roster sync reads the squads once the events sync has mapped their nations.
  await awaitJob(active.admin, 'SYNC_LEAGUE_ROSTER', rosterSince);
  await awaitJobsIdle(active.admin, rosterSince);

  // The root admin seats the round of 32 as the bracket is published: each seat its nation, and a
  // third-placed team's seat its group too, each a different group.
  const seats = (await must(getSeasonSlotBracketSeats({ client: active.admin, path: { seasonSlotId: roundOf32.id } }), 'Read the round of 32\'s seats')).slot;
  const participantOf = (nation: FifaNation) => {
    const listed = seats.teams.find((team) => team.name === nation.name);
    if (!listed) throw new Error(`${nation.name} is not one of the Season's teams`);
    return listed.participantId;
  };
  const thirdsGroups = [...seats.groups];
  await must(setSeasonSlotBracketSeats({
    client: active.admin,
    path: { seasonSlotId: roundOf32.id },
    body: {
      seats: seats.seats.map((seat) => {
        const participantId = participantOf(seatNation(seat));
        if (!seat.groupSetPerSeason) return { seatId: seat.id, participantId };
        const group = thirdsGroups.shift();
        if (!group) throw new Error('The round of 32 has more third-placed seats than groups');
        return { seatId: seat.id, participantId, seedGroupId: group.id };
      }),
    },
  }), 'Seat the round of 32');

  // The next sync places the round of 32's matches, by their stage, on the knockout's event, which releases.
  await syncEvents(active, league);
  const eventId = (await seasonSlots(active.admin, league)).find((slot) => slot.id === roundOf32.id)?.sportEventId ?? undefined;
  if (eventId === undefined) throw new Error(`The knockout has no event; open findings: ${JSON.stringify(await openFindings(active.admin))}`);
  await syncField(active, eventId);
  // The vendor sends no ranking, and the edition is the league's first fed one, so nothing orders the
  // field: the root admin enters FIFA's ranking before the tournament, which tiers it, as each
  // nation's fill.
  const { participants: field } = await must(listEventParticipants({ client: active.admin, path: { eventId } }), 'List the knockout\'s field');
  let since = new Date();
  await must(updateEventParticipants({
    client: active.admin,
    path: { eventId },
    body: { note: 'FIFA\'s world ranking before the tournament.', participants: field.map((row) => ({ sportEventParticipantId: row.id, ranking: fifa.nations.indexOf(fifa.nationNamed(row.participant.name)) + 1 })) },
  }), 'Enter the field\'s rankings');
  await awaitJobsIdle(active.admin, since);
  // The next field sync values the draft's field by them: its tiers.
  await syncField(active, eventId);
  since = new Date();
  await active.whileStopped(runAutoReleaseSweep);
  await awaitJobsIdle(active.admin, since);
  const { event: knockout } = await must(getEvent({ client: active.admin, path: { eventId } }), 'Read the knockout');
  // Seated and tiered, it releases: its ready checks all pass.
  expect(knockout.status).toBe('SCHEDULED');

  const cast = await seasonCast(active, 'Season Suite World Cup');
  const cards: Array<{ castLeague: (typeof cast)[number]; id: string }> = [];
  let scoredAt = new Date();
  for (const [index, wave] of WAVES.entries()) {
    if (index > 0) {
      // The wave's matches: each of its round's bracket matches whose two nations are now known.
      const matches = await waveMatches(active, fifa, league, eventId, wave);
      if (matches.length === 0) throw new Error(`No ${wave} match has both nations`);
      if (wave === 'FINAL') {
        // The final's Clutch Card picks from the tier set built once the third-place match's final
        // box scores are read and the players rated again: until then it cannot open.
        await awaitJob(active.admin, 'BUILD_PLAYER_TIER_SETS', scoredAt);
      }
      const startsAt = new Date(Date.now() + SCHEDULE_AHEAD_MS);
      games = matches.map((match, number) => fifa.schedule(stageOf(match.slotKind), match.stronger, match.weaker, new Date(startsAt.getTime() + number * 1000)));
      await syncEvents(active, league);
      await syncField(active, eventId);
    }
    if (wave === 'FINAL') {
      // In each league the final's Clutch Card: a BEST member picks the best-rated players, a WORST member the worst.
      for (const castLeague of cast) {
        const card = await contestFromSetup(castLeague.commissioner.client, castLeague.leagueId, league.id, CLUTCH_CARD, [eventId], `${castLeague.name} Final Clutch Card`);
        const entrySlotId = await entrySlotOf(castLeague.commissioner.client, card.id);
        for (const [member, lean] of castLeague.leans) {
          const entryId = await enter(member, card.id);
          await awaitPickRoom(member, card.id, entryId);
          await pickRoster(member, card.id, entryId, entrySlotId, lean);
        }
        cards.push({ castLeague, id: card.id });
      }
    }
    // The vendor brings the wave forward to kick off now; the stronger nation, at home, wins every match.
    const played = games;
    await kickOffNow(active, league, [eventId], (to) => fifa.bringForward(played, to));
    for (const game of played) fifa.finish(game, 2, 1);
    scoredAt = new Date();
    await syncScores(active, [eventId]);
  }

  expect(active.vendor.unscripted).toEqual([]);
  expect(active.vendor.violations).toEqual([]);
  expect(active.vendor.failures).toEqual([]);
  // The row plays only the knockout: the root admin may already be asked about the Season's schedule (#2644).
  expect((await openFindings(active.admin)).filter((finding) => !asksAboutSchedule(league.seasonId)(finding)).map((finding) => `${finding.kind} ${finding.severity}`)).toEqual([]);
  expect(cards).toHaveLength(cast.length);
  for (const castLeague of cast) {
    const own = cards.filter((card) => card.castLeague === castLeague).map((card) => card.id);
    // A Clutch Card settles only once its Games' final box scores are read, a minute or two after the final.
    const winners = await settledWinners(castLeague, EDITION, own, 300_000);
    for (const card of own) expect(winners(card)).toEqual(keysLeaning(castLeague, 'BEST'));
  }

  // One BEST entry's points, traced: each picked player's line in the final as the vendor states
  // it, weighted by the league's scoring profile, and the entry's total their sum.
  const [firstLeague] = cast;
  const best = firstLeague.leans.find(([, lean]) => lean === 'BEST')?.[0];
  if (!best) throw new Error('The cast has no BEST member');
  const { sportLeague } = await must(getSportLeagueSettings({ client: active.admin, path: { sportLeagueId: league.id } }), 'Read the World Cup');
  const { platformScoringProfiles } = await must(listPlatformScoringProfiles({ client: active.admin }), 'List the scoring profiles');
  const weights = platformScoringProfiles.find((profile) => profile.id === sportLeague.platformScoringProfileId)?.weights ?? [];
  expect(weights.length).toBeGreaterThan(0);
  const final = fifa.matches.find((match) => match.stage.name === STAGE_NAMES.FINAL);
  if (!final) throw new Error('The world played no final');
  const vendorLine = (name: string) => {
    const player = fifa.players.find((each) => each.name === name);
    if (!player) throw new Error(`The world has no player named ${name}`);
    // A player whose nation is not in the final plays no Game the card covers.
    return player.nation === final.home || player.nation === final.away ? fifa.lineOf(player) : null;
  };
  const tracedPoints = (name: string) => {
    const line = vendorLine(name);
    if (!line) return null;
    return weights.reduce((sum, weight) => sum + (line[VENDOR_STAT[weight.stat] ?? unweighted(weight.stat)] / weight.perUnits) * weight.points, 0);
  };
  const cardId = cards.find((card) => card.castLeague === firstLeague)?.id ?? '';
  const board = await must(getContestLeaderboard({ client: best.client, path: { contestId: cardId } }), 'Read the final\'s Clutch Card');
  const entry = board.entries.find((each) => each.squadId === best.squadId);
  if (!entry) throw new Error('The BEST member has no entry on the board');
  const nameOf = (rowId: string) => board.participants.find((row) => row.id === rowId)?.participant.name ?? rowId;
  const picked = entry.picks.map((pick) => nameOf(pick.sportEventParticipantId));
  expect(entry.picks.map((pick) => [nameOf(pick.sportEventParticipantId), pick.composite?.points ?? null])).toEqual(picked.map((name) => [name, tracedPoints(name)]));
  // The card counts its best picks only (its counting rule); the rest are dropped, the lowest first.
  const traced = picked.map((name) => tracedPoints(name) ?? 0);
  const counted = [...traced].sort((left, right) => right - left).slice(0, board.countingRule.count);
  expect(entry.picks.filter((pick) => !pick.isDropped).map((pick) => tracedPoints(nameOf(pick.sportEventParticipantId)) ?? 0).sort((left, right) => left - right)).toEqual([...counted].sort((left, right) => left - right));
  const total = counted.reduce((sum, points) => sum + points, 0);
  expect(total).toBeGreaterThan(0);
  expect(scoreOfText(entry.totalScoreText)).toBe(total);
});

/** The vendor's field for each stat the soccer scoring profile weights. */
const VENDOR_STAT: Partial<Record<string, 'goals' | 'assists' | 'shots_on_target'>> = {
  GOALS: 'goals',
  ASSISTS: 'assists',
  SHOTS_ON_TARGET: 'shots_on_target',
};

function unweighted(stat: string): never {
  throw new Error(`The World Cup's scoring profile weights ${stat}, which the vendor's player lines do not state`);
}

/** The bracket's matches of the wave's round still to play whose two nations are known, the stronger first. */
async function waveMatches(active: SeasonRun, world: FifaWorld, league: SyncedLeague, eventId: string, wave: SeasonSlot['slotKind']): Promise<WaveMatch[]> {
  const slots = await seasonSlots(active.admin, league);
  const { matches } = await must(getEventBracket({ client: active.admin, path: { eventId } }), 'Read the bracket');
  const { participants } = await must(listEventParticipants({ client: active.admin, path: { eventId } }), 'List the field');
  const nationOf = (fieldRowId: string | null | undefined) => {
    const row = participants.find((each) => each.id === fieldRowId);
    return row ? world.nationNamed(row.participant.name) : null;
  };
  return matches.flatMap((match) => {
    const slotKind = slots.find((slot) => slot.id === match.slot.seasonSlotId)?.slotKind;
    if (slotKind !== wave || match.isFinal) return [];
    const [one, two] = [1, 2].map((side) => nationOf(match.sides.find((each) => each.sideNumber === side)?.sportEventParticipantId));
    if (!one || !two) return [];
    return [world.strengthOf(one) >= world.strengthOf(two) ? { slotKind, stronger: one, weaker: two } : { slotKind, stronger: two, weaker: one }];
  });
}
