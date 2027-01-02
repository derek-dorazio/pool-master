/**
 * A postseason event's bracket from its Season's seats (#2182): the teams a root admin seated, by
 * hand or loaded from the provider's seeds, laid onto the event's rounds by the generic rule
 * (`bracketFromSeats`). No
 * league's bracket is code here: the shape is the seats', set by migration from the league's
 * published format.
 */

import type { BracketSeatTeam } from '@poolmaster/shared/db';
import type { EventBracketSeats } from './event-bracket-seats-reader';
import type { SeasonSeatTeam, SeasonSlotBracketSeats } from './season-slot-seats-reader';
import type { ApiErrorCode } from '@poolmaster/contract';
import { bracketFromSeats, finalRoundNumbers, HomeAway, PlayInLinkTargetKind, playInSeatsFeeding, playInSeedOf, reseededByes, type BracketSeat, type BracketShapeProblem, soleItem, BETTER_SEED_SIDE_NUMBER } from '@poolmaster/shared/domain';
import type { ReseedBye } from './bracket-reseed';
import type { BracketMatchInput } from './sport-event-bracket-service';

/** One field row as the seats read it: its team, and the seed it holds. */
export interface SeatFieldRow {
  id: string;
  participantId: string;
  seedNumber?: number | null;
}

/**
 * Whether a team may hold a seat of a group: any Season team for a league-wide group, otherwise
 * only a team whose Season conference is the group's. The one rule a provider's seeds and a root
 * admin's choices are both held to.
 */
function groupMembership(data: Pick<SeasonSlotBracketSeats, 'seedGroups' | 'teams'>): (seedGroupId: string | null, participantId: string) => boolean {
  const conferenceOf = new Map(data.teams.map((team) => [team.participantId, team.conferenceId]));
  const groupConference = new Map(data.seedGroups.map((group) => [group.id, group.conferenceId]));
  return (seedGroupId, participantId) => {
    // A seat with no seed line (a First Four seat, 10h.2f.2) takes any Season team, as a league-wide group's does.
    const conference = seedGroupId === null ? null : groupConference.get(seedGroupId) ?? null;
    // Only a Season team can hold a seat (#2053): a league-wide group takes any of them.
    if (!conferenceOf.has(participantId)) return false;
    return conference === null || conferenceOf.get(participantId) === conference;
  };
}

/** The seats a play-in link fills: each takes its team from the play-in, never from a root admin. */
function playInFedSeatIds(links: SeasonSlotBracketSeats['playInLinks']): ReadonlySet<string> {
  return new Set(links.flatMap((link) => (link.target.kind === PlayInLinkTargetKind.SEAT ? [link.target.seatId] : [])));
}

/** Why a seat takes no team from a root admin of the slot, whatever the team: it is another slot's, or a play-in fills it; null when it takes one. */
function seatRefusalOf(data: Pick<SeasonSlotBracketSeats, 'seasonSlotId'>, fedByPlayIn: ReadonlySet<string>, seat: BracketSeat | undefined): 'BRACKET_SEAT_NOT_IN_SLOT' | 'BRACKET_SEAT_FED_BY_PLAY_IN' | null {
  if (seat?.slotId !== data.seasonSlotId) return 'BRACKET_SEAT_NOT_IN_SLOT';
  return fedByPlayIn.has(seat.seatId) ? 'BRACKET_SEAT_FED_BY_PLAY_IN' : null;
}

/** Whether the slot's seats can be set: until the event playing the slot is released. */
export function slotTakesSeats(data: Pick<SeasonSlotBracketSeats, 'event'>): boolean {
  return data.event === null || data.event.isDraft;
}

/** The teams a seat can take now, and, on a seat whose group the Season sets, those of each group. */
export interface SeatChoices {
  /** Its group's teams (any Season team for a league-wide group, a seat with no seed line or a seat whose group the Season sets) that are free, and its own. */
  choices: SeasonSeatTeam[];
  /**
   * On a seat whose group the Season sets (10h.3a, #3363), one entry per group of the competition,
   * in bracket order: the free teams of that group, and its own team where it is in it, each of which
   * saves when sent with that group. None for a group whose seed this seat holds is another of the
   * slot's seats' already. Empty on every other seat.
   */
  groupChoices: { seedGroupId: string; choices: SeasonSeatTeam[] }[];
}

/**
 * The teams each of a Season slot's seats can take now (#3295), by seat id, in the Season teams'
 * order: those of the seat's group (any Season team for a league-wide group, a seat with no seed
 * line or a seat whose group the Season sets) that hold none of the competition's other seats this
 * Season, and the team the seat holds itself. A seat a play-in link fills takes none (its team
 * arrives by the link). The same rule `seasonSeatChangeProblem` holds a write to, so every choice
 * offered can be saved. A seat whose group the Season sets is written with its group, which the
 * write checks the team against, so it also answers its choices per group (#3363): each by the same
 * `groupMembership`, and none in a group whose seed it holds is already another seat's.
 */
export function seatChoicesOf(data: SeasonSlotBracketSeats): Map<string, SeatChoices> {
  const inGroup = groupMembership(data);
  const fed = playInFedSeatIds(data.playInLinks);
  const held = new Set(data.seats.flatMap((seat) => (seat.participantId === null ? [] : [seat.participantId])));
  const slotSeats = data.seats.filter((seat) => seat.slotId === data.seasonSlotId);
  const free = (seat: BracketSeat, group: string | null) => data.teams.filter((team) => inGroup(group, team.participantId)
    && (team.participantId === seat.participantId || !held.has(team.participantId)));
  return new Map(slotSeats.map((seat) => {
    if (fed.has(seat.seatId)) return [seat.seatId, { choices: [], groupChoices: [] }];
    if (!data.seasonGroupSeatIds.has(seat.seatId)) return [seat.seatId, { choices: free(seat, seat.seedGroupId), groupChoices: [] }];
    return [seat.seatId, {
      choices: free(seat, null),
      groupChoices: data.seedGroups.map((group) => ({ seedGroupId: group.id, choices: groupSeedHeldElsewhere(data.seats, data.seasonSlotId, { ...seat, seedGroupId: group.id }) ? [] : free(seat, group.id) })),
    }];
  }));
}

/** One side of a game of a Season competition's bracket (#3407): the seat that starts on it, with its team or the teams its play-in may send. */
export interface SeasonBracketSide {
  sideNumber: number;
  /** Null on a side an earlier game's winner or loser fills. */
  seatId: string | null;
  /** The seat, while a root admin can set it from the slot that was asked for; else null. */
  choosableSeatId: string | null;
  /** The seed its team plays with: the seat's, or a First Four team's (`playInSeedOf`). */
  seed: number | null;
  team: Pick<SeasonSeatTeam, 'participantId' | 'name'> | null;
  /** The teams that may come through the play-in that fills the seat; empty on every other side. */
  playInTeams: Pick<SeasonSeatTeam, 'participantId' | 'name'>[];
}

/** One game of a Season competition's bracket, before or after an event plays it. */
export interface SeasonBracketGame {
  slot: SeasonSlotBracketSeats['competitionSlots'][number];
  /** The slot's place in the competition's play order: how an event in these slots numbers its rounds (`roundsInSlots`). */
  roundNumber: number;
  matchNumber: number;
  isFinal: boolean;
  /** The one seed group whose seats reach the game; null where groups meet. */
  seedGroup: SeasonSlotBracketSeats['seedGroups'][number] | null;
  sides: SeasonBracketSide[];
}

/** The bracket a Season competition's seats make. */
export interface SeasonBracket {
  games: SeasonBracketGame[];
  /** The slot whose seats could not be read, so `games` may stop before it; null when the bracket is whole, and for a competition with no seats. */
  unreadableSlot: SeasonSlotBracketSeats['competitionSlots'][number] | null;
}

/**
 * The games the seats of a slot's competition make this Season (#3407), in round then match order:
 * which seats meet, and in which round, by the rule the event's own bracket is loaded with
 * (`bracketFromSeats`). A shape the rule cannot read answers the games before the problem, as that
 * rule does, and names the slot it stopped at; the bracket load raises its finding. A seat can be
 * chosen where the slot's seats can be set (`editable`) and the seat's write takes a team (`seatRefusalOf`).
 */
export function seasonBracketOf(data: Pick<SeasonSlotBracketSeats, 'seasonSlotId' | 'competitionSlots' | 'seats' | 'playInLinks' | 'seedGroups' | 'teams'>, editable: boolean): SeasonBracket {
  const { matches, problems } = bracketFromSeats(data.competitionSlots, data.seats, data.playInLinks);
  const teams = new Map(data.teams.map(({ participantId, name }) => [participantId, { participantId, name }]));
  const groups = new Map(data.seedGroups.map((group) => [group.id, group]));
  const fed = playInFedSeatIds(data.playInLinks);
  const teamOf = (seat: BracketSeat) => (seat.participantId === null ? null : teams.get(seat.participantId) ?? null);
  const sideOf = ({ sideNumber, seat }: (typeof matches)[number]['sides'][number]): SeasonBracketSide => (seat === null
    ? { sideNumber, seatId: null, choosableSeatId: null, seed: null, team: null, playInTeams: [] }
    : {
      sideNumber,
      seatId: seat.seatId,
      choosableSeatId: editable && seatRefusalOf(data, fed, seat) === null ? seat.seatId : null,
      seed: seat.seed ?? playInSeedOf(seat, data.seats, data.playInLinks),
      team: teamOf(seat),
      playInTeams: (playInSeatsFeeding(seat.seatId, data.seats, data.playInLinks)?.seats ?? []).flatMap((each) => teamOf(each) ?? []),
    });
  const games = data.competitionSlots.flatMap((slot, index) => matches
    .filter((match) => match.slotId === slot.slotId)
    .map((match) => ({ match, slot, roundNumber: index + 1 }))
    .sort((left, right) => left.match.matchNumber - right.match.matchNumber));
  const finals = finalRoundNumbers(games.map(({ match, slot, roundNumber }) => ({ roundNumber, slot: { seasonSlotId: slot.slotId, slotKind: slot.kindDefinition.code }, advances: match.advancesTo !== null })), null);
  const problemSlotIds = new Set(data.seats.length === 0 ? [] : problems.map((problem) => problem.slotId));
  return {
    unreadableSlot: data.competitionSlots.find((slot) => problemSlotIds.has(slot.slotId)) ?? null,
    games: games.map(({ match, slot, roundNumber }) => ({
      slot,
      roundNumber,
      matchNumber: match.matchNumber,
      isFinal: finals.has(roundNumber),
      seedGroup: groups.get(soleItem(match.seedGroupIds) ?? '') ?? null,
      sides: match.sides.map(sideOf),
    })),
  };
}

/** Why a root admin's seat changes cannot be written: its code and its words. */
export interface SeatChangeProblem {
  code: Extract<ApiErrorCode,
    | 'BRACKET_SEAT_NOT_IN_SLOT' | 'BRACKET_SEAT_FED_BY_PLAY_IN' | 'BRACKET_SEAT_TEAM_NOT_IN_GROUP' | 'BRACKET_SEAT_TEAM_NOT_IN_SEASON' | 'BRACKET_SEAT_TEAM_TAKEN'
    | 'BRACKET_SEAT_GROUP_FIXED' | 'BRACKET_SEAT_GROUP_REQUIRED' | 'BRACKET_SEAT_GROUP_SEED_TAKEN' | 'BRACKET_SEED_GROUP_UNKNOWN'>;
  message: string;
}

/**
 * A root admin's change to one Season seat: the Season team that takes it, or null to empty it,
 * and, on a seat whose group the Season sets (10h.3a, a World Cup third's), the group it takes with
 * the team; null on every other seat, and when the seat is emptied.
 */
export interface SeasonSeatChange {
  seatId: string;
  participantId: string | null;
  seedGroupId: string | null;
}

/** The first reason one change's group cannot stand (10h.3a), or null. */
function seatGroupProblem(data: SeasonSlotBracketSeats, change: SeasonSeatChange): SeatChangeProblem | null {
  if (!data.seasonGroupSeatIds.has(change.seatId)) {
    return change.seedGroupId === null ? null : { code: 'BRACKET_SEAT_GROUP_FIXED', message: `Seat ${change.seatId}'s group is its definition's, so it takes no group of its own.` };
  }
  if ((change.participantId === null) !== (change.seedGroupId === null)) {
    return { code: 'BRACKET_SEAT_GROUP_REQUIRED', message: `Seat ${change.seatId} takes its group with its team: both, or neither to empty it.` };
  }
  if (change.seedGroupId !== null && !data.seedGroups.some((group) => group.id === change.seedGroupId)) {
    return { code: 'BRACKET_SEED_GROUP_UNKNOWN', message: `Seed group ${change.seedGroupId} is not one of the Season slot's competition's.` };
  }
  return null;
}

/**
 * The first reason a root admin's changes to a Season slot's seats cannot stand, or null when they
 * can (#2053): every seat is the slot's, every team one of the Season's in the seat's group, no team
 * on a seat a play-in link fills (its team arrives by the link, 10h.2f.2), a group only on a seat
 * whose group the Season sets and always with its team there (10h.3a), and after the changes no
 * team holds two of the competition's seats this Season (its real seats, or a test slot's own) and
 * no two of the slot's seats hold one (group, seed).
 */
export function seasonSeatChangeProblem(data: SeasonSlotBracketSeats, changes: readonly SeasonSeatChange[]): SeatChangeProblem | null {
  const seatOf = new Map(data.seats.map((seat) => [seat.seatId, seat]));
  const fed = playInFedSeatIds(data.playInLinks);
  const seasonTeams = new Set(data.teams.map((team) => team.participantId));
  const inGroup = groupMembership(data);
  for (const change of changes) {
    const seat = seatOf.get(change.seatId);
    const refusal = seatRefusalOf(data, fed, seat);
    if (seat === undefined || refusal === 'BRACKET_SEAT_NOT_IN_SLOT') return { code: 'BRACKET_SEAT_NOT_IN_SLOT', message: `Seat ${change.seatId} is not on Season slot ${data.seasonSlotId}.` };
    const groupProblem = seatGroupProblem(data, change);
    if (groupProblem !== null) return groupProblem;
    if (change.participantId === null) continue;
    if (refusal !== null) return { code: 'BRACKET_SEAT_FED_BY_PLAY_IN', message: `Seat ${change.seatId} takes its play-in match's winner, so it holds no team of its own.` };
    if (!seasonTeams.has(change.participantId)) {
      return { code: 'BRACKET_SEAT_TEAM_NOT_IN_SEASON', message: `Participant ${change.participantId} is not one of the Season's teams.` };
    }
    if (!inGroup(change.seedGroupId ?? seat.seedGroupId, change.participantId)) {
      return { code: 'BRACKET_SEAT_TEAM_NOT_IN_GROUP', message: `Participant ${change.participantId} is not in the conference seat ${seat.seatId} seeds.` };
    }
  }
  const after = withSeatGroups(withSeatTeams(data.seats, changes), data.seasonGroupSeatIds, changes);
  const held = after.flatMap((seat) => (seat.participantId === null ? [] : [seat.participantId]));
  const taken = held.find((participantId, index) => held.indexOf(participantId) !== index);
  if (taken !== undefined) return { code: 'BRACKET_SEAT_TEAM_TAKEN', message: `Participant ${taken} would hold two of the competition's seats.` };
  // The database's unique (group, seed) cannot see a Season-set group's twin (a definition's null group is distinct), so the rule holds it.
  const twin = after.find((seat) => groupSeedHeldElsewhere(after, data.seasonSlotId, seat));
  if (twin !== undefined) {
    return { code: 'BRACKET_SEAT_GROUP_SEED_TAKEN', message: `Two of Season slot ${data.seasonSlotId}'s seats would hold seed ${String(twin.seed)} of group ${String(twin.seedGroupId)}.` };
  }
  return null;
}

/**
 * Whether another of the Season slot's seats holds the seat's (group, seed) (10h.3a): what a write
 * that leaves two seats on one (group, seed) is refused for (BRACKET_SEAT_GROUP_SEED_TAKEN), and so
 * what a seat whose group the Season sets is offered no team of a group for (#3363). False for a seat
 * of another slot, or with no group or seed.
 */
function groupSeedHeldElsewhere(seats: readonly BracketSeat[], seasonSlotId: string, seat: BracketSeat): boolean {
  if (seat.slotId !== seasonSlotId || seat.seedGroupId === null || seat.seed === null) return false;
  return seats.some((other) => other.seatId !== seat.seatId && other.slotId === seasonSlotId && other.seedGroupId === seat.seedGroupId && other.seed === seat.seed);
}

/** The seats with the changes' Season-set groups applied (10h.3a): only a seat whose group the Season sets takes one. */
export function withSeatGroups(seats: readonly BracketSeat[], seasonGroupSeatIds: ReadonlySet<string>, changes: ReadonlyArray<Pick<SeasonSeatChange, 'seatId' | 'seedGroupId'>>): BracketSeat[] {
  const groupOf = new Map(changes.flatMap((change) => (seasonGroupSeatIds.has(change.seatId) ? [[change.seatId, change.seedGroupId] as const] : [])));
  return seats.map((seat) => {
    const seedGroupId = groupOf.get(seat.seatId);
    return seedGroupId === undefined ? seat : { ...seat, seedGroupId };
  });
}

/**
 * One team's seed as the league's provider sends it, by the team's feed id at that provider, and
 * the seed group it is in, read through the group's provider mapping row (10h.3a); null for a
 * league whose seeds have no groups.
 */
export interface ProviderSeed {
  externalId: string;
  seed: number;
  seedGroupId: string | null;
}

/**
 * The changes a provider's seeds make to a Season slot's seats (#2182, 10h.2c.4), which a root
 * admin loads with one press and then reviews: each seeded team takes the slot's seat with its seed
 * in its group, by the same group rule as a root admin's choice (`seasonSeatChangeProblem`); a seed
 * the feed sends in a group takes only that group's seat with its seed (a World Cup group's winner,
 * 10h.3a), never a seat whose group the Season sets. A seat
 * no seed names keeps its team, unless the provider seeds that team into another of the slot's
 * seats, which takes it. Left out, so the admin sees them empty or keyed: a seed whose team is not
 * one of the Season's, a seed that fits no seat or more than one, a seat more than one seed names,
 * and a team that holds a seat of another slot.
 */
export function providerSeedChanges(data: SeasonSlotBracketSeats, seeds: readonly ProviderSeed[]): SeasonSeatChange[] {
  const participantOf = new Map(data.teams.flatMap((team) => (team.feedId === null ? [] : [[team.feedId, team.participantId] as const])));
  const inGroup = groupMembership(data);
  const slotSeats = data.seats.filter((seat) => seat.slotId === data.seasonSlotId);
  const heldElsewhere = new Set(data.seats.flatMap((seat) => (seat.slotId === data.seasonSlotId || seat.participantId === null ? [] : [seat.participantId])));
  const placed = seeds.flatMap((seed) => {
    const participantId = participantOf.get(seed.externalId);
    if (participantId === undefined || heldElsewhere.has(participantId)) return [];
    const fits = slotSeats.filter((seat) => seat.seed === seed.seed && (seed.seedGroupId === null ? inGroup(seat.seedGroupId, participantId) : seat.seedGroupId === seed.seedGroupId && !data.seasonGroupSeatIds.has(seat.seatId)));
    const seat = soleItem(fits);
    return seat === undefined ? [] : [{ seatId: seat.seatId, participantId, seedGroupId: null }];
  });
  const namings = new Map<string, number>();
  for (const { seatId } of placed) namings.set(seatId, (namings.get(seatId) ?? 0) + 1);
  const taken = placed.filter(({ seatId }) => namings.get(seatId) === 1);
  const seatOfTeam = new Map(taken.map((change) => [change.participantId, change.seatId]));
  const takenSeats = new Set(taken.map((change) => change.seatId));
  // A team the seeds move leaves the seat it held, unless the seeds fill that seat too.
  const vacated = slotSeats.flatMap((seat) => {
    const moved = seat.participantId !== null && seatOfTeam.has(seat.participantId) && seatOfTeam.get(seat.participantId) !== seat.seatId;
    return moved && !takenSeats.has(seat.seatId) ? [{ seatId: seat.seatId, participantId: null, seedGroupId: null }] : [];
  });
  const current = new Map(slotSeats.map((seat) => [seat.seatId, seat.participantId]));
  return [...taken, ...vacated].filter((change) => current.get(change.seatId) !== change.participantId);
}

/** The seats with the given team changes applied. */
export function withSeatTeams(seats: readonly BracketSeat[], teams: ReadonlyArray<Pick<BracketSeatTeam, 'seatId' | 'participantId'> & Partial<Pick<BracketSeatTeam, 'teamSetAt'>>>): BracketSeat[] {
  const teamOf = new Map(teams.map((team) => [team.seatId, team]));
  return seats.map((seat) => {
    const team = teamOf.get(seat.seatId);
    return team === undefined ? seat : { ...seat, participantId: team.participantId, teamSetAt: team.teamSetAt === undefined ? seat.teamSetAt : team.teamSetAt };
  });
}

/**
 * The event's bracket from its seats, every match by its round, each seated side its team's field
 * row (null until a team holds the seat, or while the team is not in the field). A seated side
 * starts as the host of Game 1 until the games say otherwise; a neutral-site round's are NONE.
 * The problems of a shape the rule cannot read come back instead, and nothing is loaded.
 */
export function seededBracketOf(
  data: EventBracketSeats,
  seats: readonly BracketSeat[],
  field: readonly SeatFieldRow[],
  neutralRounds: ReadonlySet<number>,
): { bracket: BracketMatchInput[] } | { problems: BracketShapeProblem[] } {
  const slots = data.rounds.map((round) => ({ slotId: round.seasonSlotId, kindDefinition: round.kindDefinition, pairing: round.pairing }));
  const { matches, problems } = bracketFromSeats(slots, seats, data.playInLinks);
  if (problems.length > 0) return { problems };
  const roundOf = new Map(data.rounds.map((round) => [round.seasonSlotId, round.roundNumber]));
  const rowOf = new Map(field.map((row) => [row.participantId, row.id]));
  const fieldRowOf = (participantId: string | null): string | null => (participantId === null ? null : rowOf.get(participantId) ?? null);
  const round = (seasonSlotId: string): number => {
    const roundNumber = roundOf.get(seasonSlotId);
    if (roundNumber === undefined) throw new Error(`Season slot ${seasonSlotId} is none of the event's rounds.`);
    return roundNumber;
  };
  return {
    bracket: matches.map((match) => {
      const roundNumber = round(match.slotId);
      const neutral = neutralRounds.has(roundNumber);
      return {
        roundNumber,
        matchNumber: match.matchNumber,
        sides: match.sides.map((side) => {
          const sportEventParticipantId = fieldRowOf(side.seat?.participantId ?? null);
          return {
            sideNumber: side.sideNumber,
            sportEventParticipantId,
            homeAway: neutral ? HomeAway.NONE : side.sideNumber === BETTER_SEED_SIDE_NUMBER ? HomeAway.HOME : HomeAway.AWAY,
            // The side's team was set when its seat's was (10h.2d), never when the bracket loads.
            teamSetAt: sportEventParticipantId === null ? null : side.seat?.teamSetAt ?? null,
          };
        }),
        isNeutralSite: neutral,
        scheduledDate: null,
        advancesTo: match.advancesTo === null ? null : { roundNumber: round(match.advancesTo.slotId), matchNumber: match.advancesTo.matchNumber, sideNumber: match.advancesTo.sideNumber },
        loserAdvancesTo: match.loserAdvancesTo === null ? null : { roundNumber: round(match.loserAdvancesTo.slotId), matchNumber: match.loserAdvancesTo.matchNumber, sideNumber: match.loserAdvancesTo.sideNumber },
        seedGroupId: match.seedGroupIds.length === 1 ? match.seedGroupIds[0] : null,
      };
    }),
  };
}

/**
 * The event's teams entering a reseeded round on a bye (#2749): each seated team whose seat waits
 * out its slot's pairing (`reseededByes`), on the round that plays the slot, as its field row. A team
 * not in the field yet enters nothing; the bracket's field check names it. An event without seats has none.
 */
export function reseedByesOf(data: Pick<EventBracketSeats, 'rounds' | 'seats'> | null, field: readonly Pick<SeatFieldRow, 'id' | 'participantId'>[]): ReseedBye[] {
  if (data === null) return [];
  const slots = data.rounds.map((round) => ({ slotId: round.seasonSlotId, kindDefinition: round.kindDefinition, pairing: round.pairing }));
  const roundOf = new Map(data.rounds.map((round) => [round.seasonSlotId, round.roundNumber]));
  const rowOf = new Map(field.map((row) => [row.participantId, row.id]));
  return reseededByes(slots, data.seats).flatMap((bye) => {
    const roundNumber = roundOf.get(bye.slotId);
    const sportEventParticipantId = rowOf.get(bye.participantId);
    return roundNumber === undefined || sportEventParticipantId === undefined ? [] : [{ roundNumber, sportEventParticipantId, seedGroupId: bye.seedGroupId }];
  });
}
