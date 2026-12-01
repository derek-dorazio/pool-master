/**
 * A postseason event's bracket from its Season's seats (#2182): the seats' teams from the feed's
 * seeds on the field, then the generic rule (`bracketFromSeats`) laid onto the event's rounds. No
 * league's bracket is code here: the shape is the seats', set by migration from the league's
 * published format.
 */

import type { BracketSeatTeam, EventBracketSeats } from '@poolmaster/shared/db';
import type { ApiErrorCode } from '@poolmaster/shared/dto';
import { bracketFromSeats, HomeAway, SportEventParticipantStatus, type BracketSeat, type BracketShapeProblem } from '@poolmaster/shared/domain';
import type { BracketMatchInput } from './sport-event-bracket-service';

/** The side a seeded match's better seed starts on, as the seats are set (#2182). */
const BETTER_SEED_SIDE = 1;

/** One field row as the seats read it: its team, and the seed the feed gave it. */
export interface SeatFieldRow {
  id: string;
  participantId: string;
  seedNumber?: number | null;
}

/** A field row as a root admin's seat choice reads it: its team, and whether it still competes. */
export interface SeatChoiceRow extends SeatFieldRow {
  status: SportEventParticipantStatus;
}

/**
 * Whether a team may hold a seat of a group: any team for a league-wide group, otherwise only a
 * team whose Season conference is the group's. The one rule the feed's seeds and a root admin's
 * choices are both held to.
 */
function groupMembership(data: EventBracketSeats): (seedGroupId: string, participantId: string) => boolean {
  const conferenceOf = new Map(data.teamConferences.map((team) => [team.participantId, team.conferenceId]));
  const groupConference = new Map(data.seedGroups.map((group) => [group.id, group.conferenceId]));
  return (seedGroupId, participantId) => {
    const conference = groupConference.get(seedGroupId) ?? null;
    return conference === null || conferenceOf.get(participantId) === conference;
  };
}

/**
 * The seat teams the field's seeds call for, each a change from what the seat holds: a seat takes
 * the field team with its seed in its group's conference (any team, for a league-wide group). A
 * seat whose seed no field team holds, or more than one does, names no one from the feed: it keeps
 * its team while the feed gives that team no seed (a seed set by hand stands), and lets it go once
 * the feed seeds the team elsewhere, so a team never holds two seats.
 */
export function seatTeamsFromField(data: EventBracketSeats, field: readonly SeatFieldRow[]): BracketSeatTeam[] {
  const inGroup = groupMembership(data);
  const feedSeedOf = new Map(field.flatMap((row) => (row.seedNumber === undefined || row.seedNumber === null ? [] : [[row.participantId, row.seedNumber] as const])));
  return data.seats.flatMap((seat): BracketSeatTeam[] => {
    const fits = (participantId: string, seed: number | undefined) => seed === seat.seed && inGroup(seat.seedGroupId, participantId);
    const holders = field.filter((row) => fits(row.participantId, row.seedNumber ?? undefined));
    if (holders.length === 1) return holders[0].participantId === seat.participantId ? [] : [{ seatId: seat.seatId, participantId: holders[0].participantId }];
    const held = seat.participantId;
    if (held === null || !feedSeedOf.has(held) || fits(held, feedSeedOf.get(held))) return [];
    return [{ seatId: seat.seatId, participantId: null }];
  });
}

/** Each seed group of the event's competition with the active field rows its seats can take, in field order. */
export function seatGroupChoices(data: EventBracketSeats, field: readonly SeatChoiceRow[]): { id: string; name: string; choices: string[] }[] {
  const inGroup = groupMembership(data);
  const active = field.filter((row) => row.status === SportEventParticipantStatus.ACTIVE);
  return data.seedGroups.map((group) => ({ id: group.id, name: group.name, choices: active.filter((row) => inGroup(group.id, row.participantId)).map((row) => row.id) }));
}

/** Why a root admin's seat changes cannot be written: its code and its words. */
export interface SeatChangeProblem {
  code: Extract<ApiErrorCode, 'BRACKET_SEAT_NOT_IN_SLOT' | 'BRACKET_SEAT_TEAM_NOT_IN_FIELD' | 'BRACKET_SEAT_TEAM_NOT_IN_GROUP' | 'BRACKET_SEAT_TEAM_TAKEN'>;
  message: string;
}

/**
 * The first reason a root admin's changes to one slot's seats cannot stand, or null when they can:
 * every seat is the slot's, every team an active team of the field in the seat's group, and after
 * the changes no team holds two of the event's seats.
 */
export function seatChangeProblem(
  data: EventBracketSeats,
  field: readonly SeatChoiceRow[],
  seasonSlotId: string,
  changes: readonly { seatId: string; sportEventParticipantId: string | null }[],
): SeatChangeProblem | null {
  const seatOf = new Map(data.seats.map((seat) => [seat.seatId, seat]));
  const rowOf = new Map(field.map((row) => [row.id, row]));
  const inGroup = groupMembership(data);
  const teams: BracketSeatTeam[] = [];
  for (const change of changes) {
    const seat = seatOf.get(change.seatId);
    if (seat?.slotId !== seasonSlotId) return { code: 'BRACKET_SEAT_NOT_IN_SLOT', message: `Seat ${change.seatId} is not on Season slot ${seasonSlotId}.` };
    if (change.sportEventParticipantId === null) {
      teams.push({ seatId: seat.seatId, participantId: null });
      continue;
    }
    const row = rowOf.get(change.sportEventParticipantId);
    if (row?.status !== SportEventParticipantStatus.ACTIVE) {
      return { code: 'BRACKET_SEAT_TEAM_NOT_IN_FIELD', message: `Field row ${change.sportEventParticipantId} is not an active team of the event's field.` };
    }
    if (!inGroup(seat.seedGroupId, row.participantId)) {
      return { code: 'BRACKET_SEAT_TEAM_NOT_IN_GROUP', message: `Field row ${row.id}'s team is not in the conference seat ${seat.seatId} seeds.` };
    }
    teams.push({ seatId: seat.seatId, participantId: row.participantId });
  }
  const held = withSeatTeams(data.seats, teams).flatMap((seat) => (seat.participantId === null ? [] : [seat.participantId]));
  const taken = held.find((participantId, index) => held.indexOf(participantId) !== index);
  return taken === undefined ? null : { code: 'BRACKET_SEAT_TEAM_TAKEN', message: `Participant ${taken} would hold two of the event's seats.` };
}

/** The seats with the given team changes applied. */
export function withSeatTeams(seats: readonly BracketSeat[], teams: readonly BracketSeatTeam[]): BracketSeat[] {
  const teamOf = new Map(teams.map((team) => [team.seatId, team.participantId]));
  return seats.map((seat) => (teamOf.has(seat.seatId) ? { ...seat, participantId: teamOf.get(seat.seatId) ?? null } : seat));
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
  const { matches, problems } = bracketFromSeats(slots, seats);
  if (problems.length > 0) return { problems };
  const roundOf = new Map(data.rounds.map((round) => [round.seasonSlotId, round.roundNumber]));
  const rowOf = new Map(field.map((row) => [row.participantId, row.id]));
  const groupName = new Map(data.seedGroups.map((group) => [group.id, group.name]));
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
        sides: match.sides.map((side) => ({
          sideNumber: side.sideNumber,
          sportEventParticipantId: fieldRowOf(side.seat?.participantId ?? null),
          homeAway: neutral ? HomeAway.NONE : side.sideNumber === BETTER_SEED_SIDE ? HomeAway.HOME : HomeAway.AWAY,
        })),
        isNeutralSite: neutral,
        scheduledDate: null,
        advancesTo: match.advancesTo === null ? null : { roundNumber: round(match.advancesTo.slotId), matchNumber: match.advancesTo.matchNumber, sideNumber: match.advancesTo.sideNumber },
        regionLabel: match.seedGroupIds.length === 1 ? groupName.get(match.seedGroupIds[0]) ?? null : null,
      };
    }),
  };
}
