/**
 * Reseeded brackets (#722): the pure rules for a round whose teams are placed by seed rather
 * than by the links of the round before it. A league whose later rounds reseed (the NFL after Wild Card weekend) pairs them so that in each
 * conference the best seed left hosts the worst, and the other two meet.
 *
 * A round is reseeded when the slot of the round before it pairs its winners by reseeding
 * (`SlotPairing.RESEEDED`). Its teams are
 * the winners of the round before plus any team placed straight into it (a bye). Each team keeps
 * its own seed group (its region or conference, `teamGroupsOf`): the group it was seated in, which
 * a winner carries from the match it won and a bye from its seat. Where the round has matches of
 * that group (a region's), the team plays in them. Its other matches have no group of their own
 * (#2749): they take their teams' group, so each team meets a team of its own group while another
 * of its group enters the round, and a group's last team (its champion) meets the other groups'
 * champions league-wide (the final between conference champions, #2557). A side an earlier match's
 * link fills keeps that winner. A bye whose seat waits out the pairing (the NFL's 1 seeds) is named
 * on no side until the round is set: it enters from its seat (`ReseedBye`), and counts as entering
 * only while no side of its round names it, so a set round never counts it twice.
 */

import { isMatchUnplayed, reseedsNextSlot, MatchStatus, sideParticipantId, winnerParticipantId, type SportEventRoundMatchStructure, itemAt } from '@poolmaster/shared/domain';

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
function byesToCome(round: readonly Pick<SportEventRoundMatchStructure, 'id' | 'sides' | 'roundNumber'>[], roundNumber: number, byes: readonly ReseedBye[]): ReseedBye[] {
  const named = new Set(round.flatMap((match) => SIDES.map((side) => sideOf(match, side))));
  return byes.filter((bye) => bye.roundNumber === roundNumber && !named.has(bye.sportEventParticipantId));
}

/** A seed group by id, with the name it shows (only to word a problem); null id for none. */
interface SeedGroupRef {
  seedGroupId: string | null;
  seedGroupName: string | null;
}

const NO_GROUP: SeedGroupRef = { seedGroupId: null, seedGroupName: null };

/**
 * Each team's own seed group in a bracket (#2749), the one owner: the group it was seated in, read
 * off the first match with a group it plays in, else its bye seat's. That match's group is its
 * seats' group (the seated load stores it from the seats), so this is the team's seat group read
 * through its match, never a group inferred from order. The groups come in bracket order (round, then match number), which is only the
 * order a reseeded round's groupless matches are filled in, never which group a team is in.
 */
function teamGroupsOf(bracket: readonly Pick<SportEventRoundMatchStructure, 'id' | 'sides' | 'roundNumber' | 'matchNumber' | 'seedGroupId' | 'seedGroupName'>[], byes: readonly ReseedBye[]): Map<string, SeedGroupRef> {
  const groups = new Map<string, SeedGroupRef>();
  const ordered = [...bracket].sort((left, right) => left.roundNumber - right.roundNumber || left.matchNumber - right.matchNumber);
  for (const match of ordered) {
    if (match.seedGroupId === null) continue;
    for (const side of SIDES) {
      const rowId = sideOf(match, side);
      if (rowId !== null && !groups.has(rowId)) groups.set(rowId, { seedGroupId: match.seedGroupId, seedGroupName: match.seedGroupName });
    }
  }
  for (const bye of byes) {
    if (groups.has(bye.sportEventParticipantId) || bye.seedGroupId === null) continue;
    const seedGroupName = ordered.find((match) => match.seedGroupId === bye.seedGroupId)?.seedGroupName ?? null;
    groups.set(bye.sportEventParticipantId, { seedGroupId: bye.seedGroupId, seedGroupName });
  }
  return groups;
}

/** One team entering a reseeded round: its field row, its seed, the seed group it plays in, and its own. */
interface EnteringTeam {
  sportEventParticipantId: string;
  seedNumber: number | null;
  /**
   * The round's matches it plays in, by their seed group: its own group's where the round has
   * matches of that group, else the round's groupless ones (null). Its name only words a problem.
   */
  seedGroupId: string | null;
  seedGroupName: string | null;
  /** Its own seed group (`teamGroupsOf`): in the round's groupless matches it meets its own group first. */
  ownGroup: SeedGroupRef;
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

function sideOf(match: Pick<SportEventRoundMatchStructure, 'id' | 'sides'>, sideNumber: number): string | null {
  return sideParticipantId(match, sideNumber);
}

function winnerOf(match: SportEventRoundMatchStructure): string | null {
  return match.status === MatchStatus.COMPLETED ? winnerParticipantId(match) : null;
}

/** Each side a link fills, as the match it fills and that side. */
function linkedSides(matches: readonly SportEventRoundMatchStructure[]): { matchId: string; sideNumber: number }[] {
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
export function reseededRounds(bracket: readonly Pick<SportEventRoundMatchStructure, 'roundNumber' | 'slot'>[]): Set<number> {
  const reseedingRounds = new Set(bracket.filter((match) => reseedsNextSlot(match.slot)).map((match) => match.roundNumber));
  return new Set(bracket.filter((match) => reseedingRounds.has(match.roundNumber - 1)).map((match) => match.roundNumber));
}

/**
 * Whether a result that changes a match's winner leaves the event a match its field sync can now
 * place (#3724, #3734), the one rule for both bracket shapes. Placing stays the field sync's: a
 * feed game is a match's only when its two teams are the match's two sides, so nothing here matches
 * a game. Either
 * - the result completes the match's round, and the round after is reseeded with an open side
 *   (`reseededRounds`): the field sync places it once the round before is final; or
 * - its side fills set the last open side of a match none of whose Games holds an id at the field's
 *   provider (`unlinked` answers which of the matches asked about hold none): the field sync links
 *   it to the provider's game between those two teams; or
 * - a fill replaces a team already on a match (a corrected result, not a first fill), whatever its
 *   Games hold: a feed may re-issue the game between the corrected teams under a new id, and the
 *   field sync moves the link to it (#3770).
 * `unlinked` is asked only when a fill completes a match and replaces no team, so a result that
 * fills one side reads nothing.
 */
export async function matchesPlaceableAfter(
  bracket: readonly SportEventRoundMatchStructure[],
  match: SportEventRoundMatchStructure,
  fills: readonly { id: string; sideNumber: number; sportEventParticipantId: string | null }[],
  unlinked: (matchIds: readonly string[]) => Promise<ReadonlySet<string>>,
): Promise<boolean> {
  const roundNumber = match.roundNumber + 1;
  const roundComplete = !bracket.some((each) => each.roundNumber === match.roundNumber && each.id !== match.id && each.status !== MatchStatus.COMPLETED);
  if (roundComplete && reseededRounds(bracket).has(roundNumber)
    && bracket.some((each) => each.roundNumber === roundNumber && each.sides.some((side) => side.sportEventParticipantId === null))) return true;
  const replacesTeam = fills.some((fill) => {
    const side = bracket.find((candidate) => candidate.id === fill.id)?.sides.find((each) => each.sideNumber === fill.sideNumber);
    return side !== undefined && side.sportEventParticipantId !== null && fill.sportEventParticipantId !== null && side.sportEventParticipantId !== fill.sportEventParticipantId;
  });
  if (replacesTeam) return true;
  const completed = bracket.filter((candidate) => {
    const filled = fills.filter((fill) => fill.id === candidate.id);
    return filled.length > 0 && candidate.sides.every((side) => (filled.find((fill) => fill.sideNumber === side.sideNumber)?.sportEventParticipantId ?? side.sportEventParticipantId) !== null);
  }).map((candidate) => candidate.id);
  if (completed.length === 0) return false;
  return (await unlinked(completed)).size > 0;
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
export function findReseededPlaceGaps(bracket: readonly SportEventRoundMatchStructure[], byes: readonly ReseedBye[] = []): ReseededPlaceGap[] {
  const fedSides = linkedSides(bracket);
  const owners = teamGroupsOf(bracket, byes);
  const gaps: ReseededPlaceGap[] = [];
  for (const roundNumber of [...reseededRounds(bracket)].sort((left, right) => left - right)) {
    const round = bracket.filter((match) => match.roundNumber === roundNumber);
    const unlinkedBefore = bracket.filter((match) => match.roundNumber === roundNumber - 1 && match.advancesToMatchId === null)
      .map((match) => ({ ...match, ...groupInRound(round, match) }));
    const comingByes = byesToCome(round, roundNumber, byes).map((bye) => groupInRound(round, owners.get(bye.sportEventParticipantId) ?? NO_GROUP));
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

/** One seed group entering a reseeded round's groupless matches with an odd number of teams, more than one. */
export interface UnevenReseedGroup {
  roundNumber: number;
  seedGroupId: string;
  seedGroupName: string | null;
  /** Its teams in the round: winners to come of its matches of the round before, its byes, and its teams already named there. */
  teamsToCome: number;
}

/**
 * Every seed group, before release, that would enter a reseeded round's groupless matches with an
 * odd number of teams other than one (#2749): its teams meet each other while two are left, and
 * only its last one (its champion) meets another group's, so one would be left with no match of
 * its own group. Counted where the teams' group is known before play: a grouped match's winners
 * and a bye's seat; the winners of a groupless match take their group from the teams placed there.
 */
export function findUnevenReseedGroups(bracket: readonly SportEventRoundMatchStructure[], byes: readonly ReseedBye[]): UnevenReseedGroup[] {
  const owners = teamGroupsOf(bracket, byes);
  const uneven: UnevenReseedGroup[] = [];
  for (const roundNumber of [...reseededRounds(bracket)].sort((left, right) => left - right)) {
    const round = bracket.filter((match) => match.roundNumber === roundNumber);
    // A team already named on a groupless match of the round that did not play the round before
    // (a bye placed there) counts with them; a placed winner is counted by its match already.
    const previous = bracket.filter((match) => match.roundNumber === roundNumber - 1);
    const playedBefore = new Set(previous.flatMap((match) => SIDES.map((side) => sideOf(match, side))));
    const named = round.filter((match) => match.seedGroupId === null)
      .flatMap((match) => SIDES.map((side) => sideOf(match, side)))
      .flatMap((rowId) => (rowId === null || playedBefore.has(rowId) ? [] : [owners.get(rowId) ?? NO_GROUP]));
    const toCome = [
      ...bracket.filter((match) => match.roundNumber === roundNumber - 1 && match.advancesToMatchId === null),
      ...byesToCome(round, roundNumber, byes).map((bye) => owners.get(bye.sportEventParticipantId) ?? NO_GROUP),
      ...named,
    ].filter((group) => groupInRound(round, group).seedGroupId === null);
    // A team whose group nothing gives (a bracket loaded without seats) leaves the round unjudged.
    if (toCome.some((group) => group.seedGroupId === null)) continue;
    for (const group of seedGroupsOf(toCome)) {
      const teamsToCome = toCome.filter((each) => each.seedGroupId === group.seedGroupId).length;
      if (group.seedGroupId !== null && teamsToCome > 1 && teamsToCome % 2 === 1) uneven.push({ roundNumber, seedGroupId: group.seedGroupId, seedGroupName: group.seedGroupName, teamsToCome });
    }
  }
  return uneven;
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
function groupInRound(round: readonly Pick<SportEventRoundMatchStructure, 'seedGroupId'>[], from: Pick<SportEventRoundMatchStructure, 'seedGroupId' | 'seedGroupName'>): { seedGroupId: string | null; seedGroupName: string | null } {
  const leagueWide = !round.some((match) => match.seedGroupId === from.seedGroupId) && round.some((match) => match.seedGroupId === null);
  return leagueWide ? { seedGroupId: null, seedGroupName: null } : { seedGroupId: from.seedGroupId, seedGroupName: from.seedGroupName };
}

/** The seed groups of some matches, each once by id in first-match order, with the name it shows. */
function seedGroupsOf(matches: readonly Pick<SportEventRoundMatchStructure, 'seedGroupId' | 'seedGroupName'>[]): { seedGroupId: string | null; seedGroupName: string | null }[] {
  const groups = new Map<string | null, string | null>();
  for (const match of matches) if (!groups.has(match.seedGroupId)) groups.set(match.seedGroupId, match.seedGroupName);
  return [...groups].map(([seedGroupId, seedGroupName]) => ({ seedGroupId, seedGroupName }));
}

/**
 * Why a groupless match's two teams may not meet, or null (#2749): teams of two own groups meet
 * only as their groups' last teams (champions), so each group that has another team in the round's
 * groupless matches must meet it instead.
 */
function crossGroupProblem(matchup: RoundMatchup, teams: ReadonlyMap<string, EnteringTeam>, poolCounts: ReadonlyMap<string | null, number>): string | null {
  const [left, right] = matchup.sides.map((side) => teams.get(side.sportEventParticipantId));
  if (left === undefined || right === undefined) return null;
  const [leftGroup, rightGroup] = [left.ownGroup, right.ownGroup];
  if (leftGroup.seedGroupId === rightGroup.seedGroupId) return null;
  const withOthers = [leftGroup, rightGroup].filter((group) => group.seedGroupId !== null && (poolCounts.get(group.seedGroupId) ?? 0) > 1);
  return withOthers.length === 0
    ? null
    : `pairs a team of ${leftGroup.seedGroupName ?? 'no region'} with a team of ${rightGroup.seedGroupName ?? 'no region'}, but ${withOthers.map((group) => group.seedGroupName ?? 'its region').join(' and ')} ${withOthers.length === 1 ? 'has another team of its own' : 'each have another team of their own'} left to meet`;
}

/** Teams paired best seed with worst, then second best with second worst. */
function pairsBySeed(teams: readonly EnteringTeam[]): (readonly [EnteringTeam, EnteringTeam])[] {
  const sorted = [...teams].sort(bySeed);
  return sorted.slice(0, Math.floor(sorted.length / 2)).map((team, index) => [team, itemAt(sorted, sorted.length - 1 - index, 'team')] as const);
}

/**
 * A reseeded round's groupless matches (#2749): each own group's teams paired best with worst among
 * themselves while two are left; the groups' last teams (champions) then paired the same way
 * league-wide (#2557). Groups in bracket order (`teamGroupsOf`), which orders only the matches they
 * fill. Every team is paired: the round's places are even (checked first) and each group pairs its
 * own teams but at most one, so the champions left are even too.
 */
function pairsByOwnGroup(teams: readonly EnteringTeam[], groupOrder: readonly (string | null)[]): (readonly [EnteringTeam, EnteringTeam])[] {
  const pairs: (readonly [EnteringTeam, EnteringTeam])[] = [];
  const champions: EnteringTeam[] = [];
  const rank = (group: SeedGroupRef) => (groupOrder.includes(group.seedGroupId) ? groupOrder.indexOf(group.seedGroupId) : groupOrder.length);
  for (const group of seedGroupsOf(teams.map((team) => team.ownGroup)).sort((left, right) => rank(left) - rank(right))) {
    const members = [...teams.filter((team) => team.ownGroup.seedGroupId === group.seedGroupId)].sort(bySeed);
    if (group.seedGroupId === null || members.length === 1) {
      champions.push(...members);
      continue;
    }
    pairs.push(...pairsBySeed(members));
    if (members.length % 2 === 1) champions.push(itemAt(members, Math.floor(members.length / 2), 'team'));
  }
  return [...pairs, ...pairsBySeed(champions)];
}

/** "The best seed first": a team with no seed sorts after every seeded one. */
function bySeed(left: EnteringTeam, right: EnteringTeam): number {
  return (left.seedNumber ?? Number.MAX_SAFE_INTEGER) - (right.seedNumber ?? Number.MAX_SAFE_INTEGER);
}

/** The matches of the round before that have no result yet, which a reseeded round waits for. */
function unfinishedBefore(bracket: readonly SportEventRoundMatchStructure[], roundNumber: number): SportEventRoundMatchStructure[] {
  return bracket.filter((match) => match.roundNumber === roundNumber - 1 && match.status !== MatchStatus.COMPLETED);
}

/**
 * Whether the matches' statuses let a reseeded round be placed: every match of the round before is
 * final and none of the round's own is under way. Called by the feed's placement, to ask for a
 * round's pairing (`SportEventBracketService.proposeOpenRound`) only when there may be one.
 *
 * Don't use for: whether the round may be placed (use `roundPlacementBlocker`, which also sees a
 * quarter score on a game whose status still reads SCHEDULED).
 */
export function roundLooksPlaceable(bracket: readonly SportEventRoundMatchStructure[], roundNumber: number): boolean {
  return unfinishedBefore(bracket, roundNumber).length === 0
    && bracket.every((match) => match.roundNumber !== roundNumber || isMatchUnplayed(match.status));
}

/**
 * Why a reseeded round cannot be placed yet, or null: the round before has a match without a
 * result, or the round has started. A game with a period score (#772) has started, though its status
 * may still read SCHEDULED: `holdsPeriodScore` is whether any of the round's games holds one. The one
 * rule for it, called by the bracket service before it proposes or sets a round.
 */
export function roundPlacementBlocker(bracket: readonly SportEventRoundMatchStructure[], roundNumber: number, holdsPeriodScore: boolean): { code: 'BRACKET_ROUND_NOT_FINISHED' | 'BRACKET_ROUND_ALREADY_PLAYED'; reason: string } | null {
  const unfinished = unfinishedBefore(bracket, roundNumber);
  if (unfinished.length > 0) {
    return {
      code: 'BRACKET_ROUND_NOT_FINISHED',
      reason: `match${unfinished.length === 1 ? '' : 'es'} ${unfinished.map((match) => match.matchNumber).join(', ')} of round ${roundNumber - 1} ${unfinished.length === 1 ? 'has' : 'have'} no result yet`,
    };
  }
  const started = bracket.filter((match) => match.roundNumber === roundNumber && !isMatchUnplayed(match.status));
  if (started.length > 0) {
    return {
      code: 'BRACKET_ROUND_ALREADY_PLAYED',
      reason: `match${started.length === 1 ? '' : 'es'} ${started.map((match) => match.matchNumber).join(', ')} of round ${roundNumber} ${started.length === 1 ? 'has' : 'have'} started`,
    };
  }
  if (holdsPeriodScore) return { code: 'BRACKET_ROUND_ALREADY_PLAYED', reason: `a match of round ${roundNumber} already has a period score` };
  return null;
}

/**
 * Every team entering a reseeded round. The winners of the round before play in that match's
 * region; a team named in the round that did not play the round before is a bye, and a side a
 * link fills keeps its winner. Both hold their place.
 */
function enteringTeams(bracket: readonly SportEventRoundMatchStructure[], roundNumber: number, seedOf: ReadonlyMap<string, number | null>, byes: readonly ReseedBye[]): EnteringTeam[] {
  // In match-number order: the order the round's groupless matches are filled in, and which of two equal seeds hosts.
  const byMatchNumber = (left: SportEventRoundMatchStructure, right: SportEventRoundMatchStructure) => left.matchNumber - right.matchNumber;
  const previous = bracket.filter((match) => match.roundNumber === roundNumber - 1).sort(byMatchNumber);
  const round = bracket.filter((match) => match.roundNumber === roundNumber).sort(byMatchNumber);
  const playedBefore = new Set(previous.flatMap((match) => SIDES.map((side) => sideOf(match, side))).filter((id): id is string => id !== null));
  const fedSides = linkedSides(previous);
  const owners = teamGroupsOf(bracket, byes);
  const ownGroupOf = (rowId: string, fallback: SeedGroupRef): SeedGroupRef => owners.get(rowId) ?? fallback;
  const fixed = new Map<string, EnteringTeam>();
  for (const match of round) {
    for (const side of SIDES) {
      const rowId = sideOf(match, side);
      if (rowId === null) continue;
      if (isLinked(fedSides, match.id, side) || !playedBefore.has(rowId)) {
        fixed.set(rowId, { sportEventParticipantId: rowId, seedNumber: seedOf.get(rowId) ?? null, seedGroupId: match.seedGroupId, seedGroupName: match.seedGroupName, ownGroup: ownGroupOf(rowId, match), fixedAt: { matchNumber: match.matchNumber, sideNumber: side } });
      }
    }
  }
  const winners = previous
    .filter((match) => match.advancesToMatchId === null)
    .flatMap((match) => {
      const rowId = winnerOf(match);
      if (rowId === null || fixed.has(rowId)) return [];
      const ownGroup = ownGroupOf(rowId, match);
      return [{ sportEventParticipantId: rowId, seedNumber: seedOf.get(rowId) ?? null, ...groupInRound(round, ownGroup), ownGroup, fixedAt: null }];
    });
  const seated = byesToCome(round, roundNumber, byes).map((bye) => {
    const ownGroup = ownGroupOf(bye.sportEventParticipantId, NO_GROUP);
    return { sportEventParticipantId: bye.sportEventParticipantId, seedNumber: seedOf.get(bye.sportEventParticipantId) ?? null, ...groupInRound(round, ownGroup), ownGroup, fixedAt: null };
  });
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
  bracket: readonly SportEventRoundMatchStructure[],
  roundNumber: number,
  seedOf: ReadonlyMap<string, number | null>,
  byes: readonly ReseedBye[] = [],
): { matchups: RoundMatchup[]; problems: string[] } {
  const round = bracket.filter((match) => match.roundNumber === roundNumber).sort((left, right) => left.matchNumber - right.matchNumber);
  const teams = enteringTeams(bracket, roundNumber, seedOf, byes);
  const groupOrder = [...new Set([...teamGroupsOf(bracket, byes).values()].map((group) => group.seedGroupId))];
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
    const pairs = group.seedGroupId === null ? pairsByOwnGroup(regionTeams, groupOrder) : pairsBySeed(regionTeams);
    for (const pair of pairs) {
      const holders = pair.filter((team) => team.fixedAt !== null);
      const [firstHolder, secondHolder] = holders;
      if (firstHolder !== undefined && secondHolder !== undefined && firstHolder.fixedAt?.matchNumber !== secondHolder.fixedAt?.matchNumber) {
        problems.push(`${where}: the teams in matches ${firstHolder.fixedAt?.matchNumber} and ${secondHolder.fixedAt?.matchNumber} would meet, but each already holds its place`);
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
      const [host, visitor] = holder === undefined ? [better, worse] as const
        : holder.fixedAt?.sideNumber === VISITOR_SIDE ? [other, holder] as const : [holder, other] as const;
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
  bracket: readonly SportEventRoundMatchStructure[],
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
  // How many of each own group play the round's groupless matches: a group meets itself while two are left.
  const poolCounts = new Map<string | null, number>();
  for (const team of teams.values()) {
    if (team.seedGroupId === null) poolCounts.set(team.ownGroup.seedGroupId, (poolCounts.get(team.ownGroup.seedGroupId) ?? 0) + 1);
  }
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
      } else if (match.seedGroupId === null && side === HOST_SIDE) {
        const problem = crossGroupProblem(matchup, teams, poolCounts);
        if (problem !== null) problems.push(`match ${matchup.matchNumber} ${problem}`);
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
