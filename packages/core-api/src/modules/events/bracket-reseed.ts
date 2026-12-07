/**
 * Reseeded brackets (#722): the pure rules for a round whose teams are placed by seed rather
 * than by the links of the round before it. A league whose later rounds reseed (the NFL after Wild Card weekend) pairs them so that in each
 * conference the best seed left hosts the worst, and the other two meet.
 *
 * A round is reseeded when the slot of the round before it pairs its winners by reseeding
 * (`SlotPairing.RESEEDED`). Its teams are
 * the winners of the round before plus any team placed straight into it (a bye), and each stays
 * in its own seed group (its region or conference), unless the round has no match in that group and
 * a league-wide one (a final between conference champions, #2557). A side an earlier match's link fills keeps that winner.
 * A bye whose seat waits out the pairing (the NFL's 1 seeds, #2749) is named on no side until the
 * round is set: it enters from its seat (`ReseedBye`), in its seat's group, and counts as entering
 * only while no side of its round names it, so a set round never counts it twice.
 */

import { isMatchUnplayed, reseedsNextSlot, MatchStatus, sideParticipantId, winnerParticipantId, type SportEventRoundMatch, hasPeriodScores } from '@poolmaster/shared/domain';

/** Both sides of one match of a reseeded round, as the admin sets them: the host on side 2. */
export interface RoundMatchup {
  matchNumber: number;
  sides: readonly { sideNumber: number; sportEventParticipantId: string }[];
}

/**
 * A team entering a reseeded round on a bye (#2749): its field row, the round, and its seat's seed
 * group. From the Season seats (`reseededByes`), the one reading of who waits out a pairing.
 */
export interface ReseedBye {
  roundNumber: number;
  sportEventParticipantId: string;
  seedGroupId: string | null;
}

/** The byes entering a round that no side of the round names yet: once placed, a bye holds its side. */
function byesToCome(round: readonly Pick<SportEventRoundMatch, 'id' | 'sides' | 'roundNumber'>[], roundNumber: number, byes: readonly ReseedBye[]): ReseedBye[] {
  const named = new Set(round.flatMap((match) => SIDES.map((side) => sideOf(match, side))));
  return byes.filter((bye) => bye.roundNumber === roundNumber && !named.has(bye.sportEventParticipantId));
}

/** A bye's seed group in its round (`groupInRound`), named as the round's matches of that group name it. */
function byeGroup(round: readonly Pick<SportEventRoundMatch, 'seedGroupId' | 'seedGroupName'>[], bye: ReseedBye): { seedGroupId: string | null; seedGroupName: string | null } {
  const seedGroupName = round.find((match) => match.seedGroupId === bye.seedGroupId)?.seedGroupName ?? null;
  return groupInRound(round, { seedGroupId: bye.seedGroupId, seedGroupName });
}

/** One team entering a reseeded round: its field row, its seed and the seed group it plays in. */
interface EnteringTeam {
  sportEventParticipantId: string;
  seedNumber: number | null;
  /** The match's seed group it comes from, by id; its name only words a problem. */
  seedGroupId: string | null;
  seedGroupName: string | null;
  /** The match and side it already holds in the round: a bye's, or a link's winner's. */
  fixedAt: { matchNumber: number; sideNumber: number } | null;
}

/**
 * The side the host of a reseeded game takes, and its visitor's (#2016): side 2 is the home side,
 * as the sync places a home team.
 */
const HOST_SIDE = 2;
const VISITOR_SIDE = 1;
/** A match's sides by number, the host's first. */
const SIDES = [HOST_SIDE, VISITOR_SIDE] as const;

function sideOf(match: Pick<SportEventRoundMatch, 'id' | 'sides'>, sideNumber: number): string | null {
  return sideParticipantId(match, sideNumber);
}

function winnerOf(match: SportEventRoundMatch): string | null {
  return match.status === MatchStatus.COMPLETED ? winnerParticipantId(match) : null;
}

/** Each side a link fills, as the match it fills and that side. */
function linkedSides(matches: readonly SportEventRoundMatch[]): { matchId: string; sideNumber: number }[] {
  return matches.flatMap((match) => (match.advancesToMatchId === null || match.advancesToSideNumber === null ? [] : [{ matchId: match.advancesToMatchId, sideNumber: match.advancesToSideNumber }]));
}

function isLinked(linked: readonly { matchId: string; sideNumber: number }[], matchId: string, sideNumber: number): boolean {
  return linked.some((each) => each.matchId === matchId && each.sideNumber === sideNumber);
}

/**
 * The rounds whose teams are placed by reseeding: each whose round before sits in a slot the model
 * pairs by reseeding (`reseedsNextSlot`: a slot's pairing says how its winners meet after it), as
 * the seated bracket leaves that round unlinked; never inferred from the links (#1926). The first
 * round has no round before, so it is never reseeded.
 */
export function reseededRounds(bracket: readonly Pick<SportEventRoundMatch, 'roundNumber' | 'slot'>[]): Set<number> {
  const reseedingRounds = new Set(bracket.filter((match) => reseedsNextSlot(match.slot)).map((match) => match.roundNumber));
  return new Set(bracket.filter((match) => reseedingRounds.has(match.roundNumber - 1)).map((match) => match.roundNumber));
}

/** One seed group of a reseeded round whose open places do not match the winners still to come into it. */
export interface ReseededPlaceGap {
  roundNumber: number;
  seedGroupId: string | null;
  /** The group's name, for the blocker's words; null with `seedGroupId`. */
  seedGroupName: string | null;
  /** Sides of the round's matches in the region that nothing names and no link fills. */
  openPlaces: number;
  /** Matches of the round before in the region that link nowhere: their winners are placed by seed. */
  winnersToCome: number;
}

/**
 * Every seed group of a reseeded round, before release, whose open places differ from the winners
 * still to come from the round before: a bye team left out (more places) or a team too many named
 * (fewer). It counts the round before's matches, not its named teams, since in a round after a
 * reseeded round those are placed later too.
 */
export function findReseededPlaceGaps(bracket: readonly SportEventRoundMatch[], byes: readonly ReseedBye[] = []): ReseededPlaceGap[] {
  const fedSides = linkedSides(bracket);
  const gaps: ReseededPlaceGap[] = [];
  for (const roundNumber of [...reseededRounds(bracket)].sort((left, right) => left - right)) {
    const round = bracket.filter((match) => match.roundNumber === roundNumber);
    const unlinkedBefore = bracket.filter((match) => match.roundNumber === roundNumber - 1 && match.advancesToMatchId === null)
      .map((match) => ({ ...match, ...groupInRound(round, match) }));
    const comingByes = byesToCome(round, roundNumber, byes).map((bye) => byeGroup(round, bye));
    for (const group of seedGroupsOf([...round, ...unlinkedBefore, ...comingByes])) {
      const openPlaces = round
        .filter((match) => match.seedGroupId === group.seedGroupId)
        .flatMap((match) => SIDES.filter((side) => sideOf(match, side) === null && !isLinked(fedSides, match.id, side)))
        .length;
      const winnersToCome = unlinkedBefore.filter((match) => match.seedGroupId === group.seedGroupId).length
        + comingByes.filter((bye) => bye.seedGroupId === group.seedGroupId).length;
      if (openPlaces !== winnersToCome) gaps.push({ roundNumber, ...group, openPlaces, winnersToCome });
    }
  }
  return gaps;
}

/**
 * The seed group a winner of `from` plays in within a reseeded round (#2557): its own match's group
 * where the round has a match in that group; otherwise the round's league-wide matches (no group)
 * where it has any, as a final between the winners of two groups does (the NFL's Super Bowl). A
 * winner whose group has no match and no league-wide match to go to keeps its group, so the gap is
 * named by it. One rule for every league. Two champions of equal seed tie in `bySeed`, so the winner
 * of the earlier match of the round before takes the host's side: such a final is at a neutral
 * site, where the side is only display order.
 */
function groupInRound(round: readonly Pick<SportEventRoundMatch, 'seedGroupId'>[], from: Pick<SportEventRoundMatch, 'seedGroupId' | 'seedGroupName'>): { seedGroupId: string | null; seedGroupName: string | null } {
  const leagueWide = !round.some((match) => match.seedGroupId === from.seedGroupId) && round.some((match) => match.seedGroupId === null);
  return leagueWide ? { seedGroupId: null, seedGroupName: null } : { seedGroupId: from.seedGroupId, seedGroupName: from.seedGroupName };
}

/** The seed groups of some matches, each once by id in first-match order, with the name it shows. */
function seedGroupsOf(matches: readonly Pick<SportEventRoundMatch, 'seedGroupId' | 'seedGroupName'>[]): { seedGroupId: string | null; seedGroupName: string | null }[] {
  const groups = new Map<string | null, string | null>();
  for (const match of matches) if (!groups.has(match.seedGroupId)) groups.set(match.seedGroupId, match.seedGroupName);
  return [...groups].map(([seedGroupId, seedGroupName]) => ({ seedGroupId, seedGroupName }));
}

/** "The best seed first": a team with no seed sorts after every seeded one. */
function bySeed(left: EnteringTeam, right: EnteringTeam): number {
  return (left.seedNumber ?? Number.MAX_SAFE_INTEGER) - (right.seedNumber ?? Number.MAX_SAFE_INTEGER);
}

/**
 * Why a reseeded round cannot be placed yet, or null: the round before has a match without a
 * result, or the round has started.
 */
export function roundPlacementBlocker(bracket: readonly SportEventRoundMatch[], roundNumber: number): { code: 'BRACKET_ROUND_NOT_FINISHED' | 'BRACKET_ROUND_ALREADY_PLAYED'; reason: string } | null {
  const unfinished = bracket.filter((match) => match.roundNumber === roundNumber - 1 && match.status !== MatchStatus.COMPLETED);
  if (unfinished.length > 0) {
    return {
      code: 'BRACKET_ROUND_NOT_FINISHED',
      reason: `match${unfinished.length === 1 ? '' : 'es'} ${unfinished.map((match) => match.matchNumber).join(', ')} of round ${roundNumber - 1} ${unfinished.length === 1 ? 'has' : 'have'} no result yet`,
    };
  }
  // A game with a quarter score (#772) has started, though its status may still read SCHEDULED.
  const started = bracket.filter((match) => match.roundNumber === roundNumber
    && (!isMatchUnplayed(match.status) || hasPeriodScores(match)));
  if (started.length > 0) {
    return {
      code: 'BRACKET_ROUND_ALREADY_PLAYED',
      reason: `match${started.length === 1 ? '' : 'es'} ${started.map((match) => match.matchNumber).join(', ')} of round ${roundNumber} ${started.length === 1 ? 'has' : 'have'} started`,
    };
  }
  return null;
}

/**
 * Every team entering a reseeded round. The winners of the round before play in that match's
 * region; a team named in the round that did not play the round before is a bye, and a side a
 * link fills keeps its winner. Both hold their place.
 */
function enteringTeams(bracket: readonly SportEventRoundMatch[], roundNumber: number, seedOf: ReadonlyMap<string, number | null>, byes: readonly ReseedBye[]): EnteringTeam[] {
  const previous = bracket.filter((match) => match.roundNumber === roundNumber - 1);
  const round = bracket.filter((match) => match.roundNumber === roundNumber);
  const playedBefore = new Set(previous.flatMap((match) => SIDES.map((side) => sideOf(match, side))).filter((id): id is string => id !== null));
  const fedSides = linkedSides(previous);
  const fixed = new Map<string, EnteringTeam>();
  for (const match of round) {
    for (const side of SIDES) {
      const rowId = sideOf(match, side);
      if (rowId === null) continue;
      if (isLinked(fedSides, match.id, side) || !playedBefore.has(rowId)) {
        fixed.set(rowId, { sportEventParticipantId: rowId, seedNumber: seedOf.get(rowId) ?? null, seedGroupId: match.seedGroupId, seedGroupName: match.seedGroupName, fixedAt: { matchNumber: match.matchNumber, sideNumber: side } });
      }
    }
  }
  const winners = previous
    .filter((match) => match.advancesToMatchId === null)
    .flatMap((match) => {
      const rowId = winnerOf(match);
      return rowId === null || fixed.has(rowId)
        ? []
        : [{ sportEventParticipantId: rowId, seedNumber: seedOf.get(rowId) ?? null, ...groupInRound(round, match), fixedAt: null }];
    });
  const seated = byesToCome(round, roundNumber, byes).map((bye) => ({
    sportEventParticipantId: bye.sportEventParticipantId,
    seedNumber: seedOf.get(bye.sportEventParticipantId) ?? null,
    ...byeGroup(round, bye),
    fixedAt: null,
  }));
  return [...fixed.values(), ...winners, ...seated];
}

/**
 * The reseeded pairing the server proposes for a round, or the problems that stop one. In each
 * region the teams are paired best seed with worst, then second best with second worst; the
 * better seed hosts, unless the worse one already holds the host's side. A pair with a team that
 * already holds its place goes to that match; the others fill the open matches in match-number
 * order.
 */
export function proposeRoundMatchups(
  bracket: readonly SportEventRoundMatch[],
  roundNumber: number,
  seedOf: ReadonlyMap<string, number | null>,
  byes: readonly ReseedBye[] = [],
): { matchups: RoundMatchup[]; problems: string[] } {
  const round = bracket.filter((match) => match.roundNumber === roundNumber).sort((left, right) => left.matchNumber - right.matchNumber);
  const teams = enteringTeams(bracket, roundNumber, seedOf, byes);
  const problems: string[] = [];
  const placed = new Map<number, { host: string | null; visitor: string | null }>(round.map((match) => [match.matchNumber, { host: null, visitor: null }]));

  for (const group of seedGroupsOf(round)) {
    const where = group.seedGroupName === null ? `round ${roundNumber}` : `round ${roundNumber} in ${group.seedGroupName}`;
    const matches = round.filter((match) => match.seedGroupId === group.seedGroupId);
    const regionTeams = teams.filter((team) => team.seedGroupId === group.seedGroupId).sort(bySeed);
    if (regionTeams.length !== matches.length * 2) {
      problems.push(`${where} has ${matches.length * 2} places for ${regionTeams.length} teams`);
      continue;
    }
    const open = matches.filter((match) => !regionTeams.some((team) => team.fixedAt?.matchNumber === match.matchNumber)).map((match) => match.matchNumber);
    for (let index = 0; index < matches.length; index += 1) {
      const pair = [regionTeams[index], regionTeams[regionTeams.length - 1 - index]] as const;
      const holders = pair.filter((team) => team.fixedAt !== null);
      if (holders.length === 2 && holders[0].fixedAt?.matchNumber !== holders[1].fixedAt?.matchNumber) {
        problems.push(`${where}: the teams in matches ${holders[0].fixedAt?.matchNumber} and ${holders[1].fixedAt?.matchNumber} would meet, but each already holds its place`);
        continue;
      }
      const holder = holders.at(0);
      const matchNumber = holder?.fixedAt?.matchNumber ?? open.shift();
      if (matchNumber === undefined) {
        problems.push(`${where} has no open match left for a pair`);
        continue;
      }
      const [better, worse] = pair;
      const other = holder === better ? worse : better;
      const [host, visitor] = holder === undefined ? [better, worse]
        : holder.fixedAt?.sideNumber === VISITOR_SIDE ? [other, holder] : [holder, other];
      placed.set(matchNumber, { host: host.sportEventParticipantId, visitor: visitor.sportEventParticipantId });
    }
  }
  const matchups = round.flatMap((match) => {
    const sides = placed.get(match.matchNumber);
    return sides?.host && sides.visitor
      ? [{
        matchNumber: match.matchNumber,
        sides: [
          { sideNumber: VISITOR_SIDE, sportEventParticipantId: sides.visitor },
          { sideNumber: HOST_SIDE, sportEventParticipantId: sides.host },
        ].sort((left, right) => left.sideNumber - right.sideNumber),
      }]
      : [];
  });
  return { matchups: problems.length > 0 ? [] : matchups, problems };
}

/**
 * Everything wrong with a reseeded round's matchups as the admin sets them; empty when they
 * can be saved. Every match of the round is set once and nothing else; each team entering the
 * round plays once, in its own region (or a league-wide match, as `groupInRound` places it); a team holding its place (a bye, a link's winner) keeps it.
 */
export function findRoundMatchupProblems(
  bracket: readonly SportEventRoundMatch[],
  roundNumber: number,
  matchups: readonly RoundMatchup[],
  seedOf: ReadonlyMap<string, number | null>,
  byes: readonly ReseedBye[] = [],
): string[] {
  const problems: string[] = [];
  const round = bracket.filter((match) => match.roundNumber === roundNumber);
  const byNumber = new Map(round.map((match) => [match.matchNumber, match]));
  const given = new Map<number, RoundMatchup>();
  for (const matchup of matchups) {
    if (!byNumber.has(matchup.matchNumber)) problems.push(`match ${matchup.matchNumber} is not in round ${roundNumber}`);
    else if (given.has(matchup.matchNumber)) problems.push(`match ${matchup.matchNumber} is set more than once`);
    given.set(matchup.matchNumber, matchup);
  }
  const unset = round.filter((match) => !given.has(match.matchNumber)).map((match) => match.matchNumber);
  if (unset.length > 0) problems.push(`match${unset.length === 1 ? '' : 'es'} ${unset.join(', ')} of round ${roundNumber} ${unset.length === 1 ? 'is' : 'are'} not set`);

  const teams = new Map(enteringTeams(bracket, roundNumber, seedOf, byes).map((team) => [team.sportEventParticipantId, team]));
  const seen = new Set<string>();
  for (const matchup of given.values()) {
    const match = byNumber.get(matchup.matchNumber);
    if (!match) continue;
    for (const side of SIDES) {
      const rowId = matchup.sides.find((each) => each.sideNumber === side)?.sportEventParticipantId;
      const where = `match ${matchup.matchNumber} side ${side}`;
      const team = rowId === undefined ? undefined : teams.get(rowId);
      if (rowId === undefined || !team) {
        problems.push(`${where} names a team that is not left in round ${roundNumber}`);
        continue;
      }
      if (seen.has(rowId)) problems.push(`${where} names a team already placed`);
      seen.add(rowId);
      if (team.seedGroupId !== match.seedGroupId) {
        problems.push(`${where} names a team from ${team.seedGroupName ?? 'no region'}, but the match is in ${match.seedGroupName ?? 'no region'}`);
      }
      if (team.fixedAt && (team.fixedAt.matchNumber !== matchup.matchNumber || team.fixedAt.sideNumber !== side)) {
        problems.push(`${where} moves a team that holds match ${team.fixedAt.matchNumber} side ${team.fixedAt.sideNumber}`);
      }
    }
  }
  const missing = [...teams.keys()].filter((rowId) => !seen.has(rowId)).length;
  if (missing > 0 && unset.length === 0) problems.push(`${missing} team${missing === 1 ? '' : 's'} left in round ${roundNumber} ${missing === 1 ? 'is' : 'are'} not placed`);
  return problems;
}
