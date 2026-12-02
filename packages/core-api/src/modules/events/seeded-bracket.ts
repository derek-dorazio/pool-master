/**
 * A postseason event's bracket from its Season's seats (#2182): the teams a root admin seated, by
 * hand or loaded from the provider's seeds, laid onto the event's rounds by the generic rule
 * (`bracketFromSeats`). No
 * league's bracket is code here: the shape is the seats', set by migration from the league's
 * published format.
 */

import type { BracketSeatTeam, EventBracketSeats, SeasonSlotBracketSeats } from '@poolmaster/shared/db';
import type { ApiErrorCode } from '@poolmaster/shared/dto';
import { bracketFromSeats, HomeAway, PlayInLinkTargetKind, type BracketSeat, type BracketShapeProblem } from '@poolmaster/shared/domain';
import type { BracketMatchInput } from './sport-event-bracket-service';

/** The side a seeded match's better seed starts on, as the seats are set (#2182). */
const BETTER_SEED_SIDE = 1;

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

/** Why a root admin's seat changes cannot be written: its code and its words. */
export interface SeatChangeProblem {
  code: Extract<ApiErrorCode, 'BRACKET_SEAT_NOT_IN_SLOT' | 'BRACKET_SEAT_FED_BY_PLAY_IN' | 'BRACKET_SEAT_TEAM_NOT_IN_GROUP' | 'BRACKET_SEAT_TEAM_NOT_IN_SEASON' | 'BRACKET_SEAT_TEAM_TAKEN'>;
  message: string;
}

/** A root admin's change to one Season seat: the Season team that takes it, or null to empty it. */
export interface SeasonSeatChange {
  seatId: string;
  participantId: string | null;
}

/**
 * The first reason a root admin's changes to a Season slot's seats cannot stand, or null when they
 * can (#2053): every seat is the slot's, every team one of the Season's in the seat's group, no team
 * on a seat a play-in link fills (its team arrives by the link, 10h.2f.2), and after the changes no
 * team holds two of the competition's seats this Season (its real seats, or a test slot's own).
 */
export function seasonSeatChangeProblem(data: SeasonSlotBracketSeats, changes: readonly SeasonSeatChange[]): SeatChangeProblem | null {
  const seatOf = new Map(data.seats.map((seat) => [seat.seatId, seat]));
  const fed = new Set(data.playInLinks.flatMap((link) => (link.target.kind === PlayInLinkTargetKind.SEAT ? [link.target.seatId] : [])));
  const seasonTeams = new Set(data.teams.map((team) => team.participantId));
  const inGroup = groupMembership(data);
  for (const change of changes) {
    const seat = seatOf.get(change.seatId);
    if (seat?.slotId !== data.seasonSlotId) return { code: 'BRACKET_SEAT_NOT_IN_SLOT', message: `Seat ${change.seatId} is not on Season slot ${data.seasonSlotId}.` };
    if (change.participantId === null) continue;
    if (fed.has(change.seatId)) return { code: 'BRACKET_SEAT_FED_BY_PLAY_IN', message: `Seat ${change.seatId} takes its play-in match's winner, so it holds no team of its own.` };
    if (!seasonTeams.has(change.participantId)) {
      return { code: 'BRACKET_SEAT_TEAM_NOT_IN_SEASON', message: `Participant ${change.participantId} is not one of the Season's teams.` };
    }
    if (!inGroup(seat.seedGroupId, change.participantId)) {
      return { code: 'BRACKET_SEAT_TEAM_NOT_IN_GROUP', message: `Participant ${change.participantId} is not in the conference seat ${seat.seatId} seeds.` };
    }
  }
  const held = withSeatTeams(data.seats, changes).flatMap((seat) => (seat.participantId === null ? [] : [seat.participantId]));
  const taken = held.find((participantId, index) => held.indexOf(participantId) !== index);
  return taken === undefined ? null : { code: 'BRACKET_SEAT_TEAM_TAKEN', message: `Participant ${taken} would hold two of the competition's seats.` };
}

/** One team's seed as the league's provider sends it, by the team's feed id at that provider. */
export interface ProviderSeed {
  externalId: string;
  seed: number;
}

/**
 * The changes a provider's seeds make to a Season slot's seats (#2182, 10h.2c.4), which a root
 * admin loads with one press and then reviews: each seeded team takes the slot's seat with its seed
 * in its group, by the same group rule as a root admin's choice (`seasonSeatChangeProblem`). A seat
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
    const fits = slotSeats.filter((seat) => seat.seed === seed.seed && inGroup(seat.seedGroupId, participantId));
    return fits.length === 1 ? [{ seatId: fits[0].seatId, participantId }] : [];
  });
  const namings = new Map<string, number>();
  for (const { seatId } of placed) namings.set(seatId, (namings.get(seatId) ?? 0) + 1);
  const taken = placed.filter(({ seatId }) => namings.get(seatId) === 1);
  const seatOfTeam = new Map(taken.map((change) => [change.participantId, change.seatId]));
  const takenSeats = new Set(taken.map((change) => change.seatId));
  // A team the seeds move leaves the seat it held, unless the seeds fill that seat too.
  const vacated = slotSeats.flatMap((seat) => {
    const moved = seat.participantId !== null && seatOfTeam.has(seat.participantId) && seatOfTeam.get(seat.participantId) !== seat.seatId;
    return moved && !takenSeats.has(seat.seatId) ? [{ seatId: seat.seatId, participantId: null }] : [];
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
  const slots = data.rounds.map((round) => ({ slotId: round.seasonSlotId, slotKind: round.slotKind, pairing: round.pairing }));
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
            homeAway: neutral ? HomeAway.NONE : side.sideNumber === BETTER_SEED_SIDE ? HomeAway.HOME : HomeAway.AWAY,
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
