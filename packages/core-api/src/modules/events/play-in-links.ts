/**
 * A Season's play-in links as a root admin sets them (10h.2f.2): where each play-in match's winner
 * or loser goes, checked against the Season competition's seats and links. The rule here is the one
 * the link route holds every write to; the bracket rule (`bracketFromSeats`) lays the links onto the
 * event's matches. Nothing here names a league: the NCAA's First Four winners into round-of-64
 * seats, and the NBA's play-in games into each other (10h.2h), are both rows of the one table.
 */

import type { PlayInMatchAdvances } from '@poolmaster/shared/db';
import type { EventBracketSeats } from './event-bracket-seats-reader';
import type { SeasonSlotBracketSeats } from './season-slot-seats-reader';
import type { ApiErrorCode } from '@poolmaster/contract';
import { isMatchDecided, PlayInLinkTargetKind, PlayInOutcome, SlotKind, type PlayInLink, type SportEventRoundMatchStructure } from '@poolmaster/shared/domain';

/** One play-in link as a root admin sends it: one target, a seat or a match and side, each checked here. */
export interface PlayInLinkInput {
  matchNumber: number;
  outcome: PlayInOutcome;
  toSeatId: string | null;
  toMatchNumber: number | null;
  toSideNumber: number | null;
}

/** Why a root admin's play-in links cannot be written: its code and its words. */
export interface PlayInLinkProblem {
  code: Extract<ApiErrorCode,
    | 'PLAY_IN_LINK_SLOT_NOT_PLAY_IN' | 'PLAY_IN_LINK_TARGET_INVALID' | 'PLAY_IN_LINK_LISTED_TWICE' | 'PLAY_IN_LINK_MATCH_NOT_IN_SLOT'
    | 'PLAY_IN_LINK_SEAT_NOT_MAIN_ROUND' | 'PLAY_IN_LINK_SEAT_TAKEN' | 'PLAY_IN_LINK_SIDE_NOT_OPEN' | 'PLAY_IN_LINK_TARGET_TAKEN' | 'PLAY_IN_LINK_CYCLE'>;
  message: string;
}

/**
 * A link as the bracket reads it, or the problem with its target: exactly one of a seat or a match
 * and side, and a loser only ever to a match (PLAY_IN_LINK_TARGET_INVALID).
 */
export function playInLinkOf(seasonSlotId: string, input: PlayInLinkInput): PlayInLink | PlayInLinkProblem {
  const side = input.toMatchNumber !== null && input.toSideNumber !== null;
  const halfSide = (input.toMatchNumber === null) !== (input.toSideNumber === null);
  if (halfSide || (input.toSeatId === null) === !side || (input.toSeatId !== null && input.outcome === PlayInOutcome.LOSER)) {
    return { code: 'PLAY_IN_LINK_TARGET_INVALID', message: `Play-in match ${String(input.matchNumber)}'s ${input.outcome} link needs one target, a seat or a match and side; a loser goes only to a match.` };
  }
  const target: PlayInLink['target'] = input.toSeatId !== null
    ? { kind: PlayInLinkTargetKind.SEAT, seatId: input.toSeatId }
    : { kind: PlayInLinkTargetKind.SIDE, matchNumber: input.toMatchNumber ?? 0, sideNumber: input.toSideNumber ?? 0 };
  return { slotId: seasonSlotId, matchNumber: input.matchNumber, outcome: input.outcome, target };
}

/**
 * The first reason a PLAY_IN Season slot's new links cannot stand, or null when they can: the slot
 * is a PLAY_IN slot; each match's winner and loser are linked once; the source match is one a seat
 * of the slot starts in or a link's side target names; a seat target is a seat of the Season
 * competition on a main-round slot, starting in a match, and holding no team; a side target is a
 * side no seat starts on, in another of the slot's matches; no two links fill one place, nor a
 * seat another play-in slot of the Season competition links to; and the links never lead back to
 * a match they come from.
 */
export function playInLinkProblem(data: SeasonSlotBracketSeats, links: readonly PlayInLink[]): PlayInLinkProblem | null {
  if (data.slotKind !== SlotKind.PLAY_IN) return { code: 'PLAY_IN_LINK_SLOT_NOT_PLAY_IN', message: `Season slot ${data.seasonSlotId} is not a play-in slot.` };
  const slotSeats = data.seats.filter((seat) => seat.slotId === data.seasonSlotId);
  const sideTargets = links.flatMap((link) => (link.target.kind === PlayInLinkTargetKind.SIDE ? [link.target] : []));
  const sources = new Set([...slotSeats.flatMap((seat) => (seat.matchNumber === null ? [] : [seat.matchNumber])), ...sideTargets.map((target) => target.matchNumber)]);
  for (const [index, link] of links.entries()) {
    const name = `Play-in match ${String(link.matchNumber)}'s ${link.outcome} link`;
    if (links.findIndex((each) => each.matchNumber === link.matchNumber && each.outcome === link.outcome) !== index) {
      return { code: 'PLAY_IN_LINK_LISTED_TWICE', message: `${name} is listed twice.` };
    }
    if (!sources.has(link.matchNumber)) return { code: 'PLAY_IN_LINK_MATCH_NOT_IN_SLOT', message: `${name}: the slot has no match ${String(link.matchNumber)}.` };
    const problem = targetProblem(data, slotSeats, link, name);
    if (problem !== null) return problem;
    if (links.findIndex((each) => sameTarget(each.target, link.target)) !== index) return { code: 'PLAY_IN_LINK_TARGET_TAKEN', message: `${name} fills a place another link fills.` };
    // A seat is filled by one link of the whole Season competition, whichever play-in slot it comes from.
    if (link.target.kind === PlayInLinkTargetKind.SEAT && data.playInLinks.some((other) => other.slotId !== data.seasonSlotId && sameTarget(other.target, link.target))) {
      return { code: 'PLAY_IN_LINK_TARGET_TAKEN', message: `${name}: another play-in slot's link already fills seat ${link.target.seatId}.` };
    }
  }
  return leadsBack(links) ? { code: 'PLAY_IN_LINK_CYCLE', message: `Season slot ${data.seasonSlotId}'s links lead back to a match they come from.` } : null;
}

function targetProblem(data: SeasonSlotBracketSeats, slotSeats: SeasonSlotBracketSeats['seats'], link: PlayInLink, name: string): PlayInLinkProblem | null {
  const { target } = link;
  if (target.kind === PlayInLinkTargetKind.SIDE) {
    const seated = slotSeats.some((seat) => seat.matchNumber === target.matchNumber && seat.startingSideNumber === target.sideNumber);
    return seated || target.matchNumber === link.matchNumber
      ? { code: 'PLAY_IN_LINK_SIDE_NOT_OPEN', message: `${name}: side ${String(target.sideNumber)} of match ${String(target.matchNumber)} has a seat, or is its own match's.` }
      : null;
  }
  const seat = data.seats.find((each) => each.seatId === target.seatId);
  const kind = seat === undefined ? undefined : data.competitionSlots.find((slot) => slot.slotId === seat.slotId)?.kindDefinition.code;
  if (seat === undefined || kind === undefined || kind === SlotKind.PLAY_IN || seat.matchNumber === null || seat.startingSideNumber === null) {
    return { code: 'PLAY_IN_LINK_SEAT_NOT_MAIN_ROUND', message: `${name}: seat ${target.seatId} is no main-round seat of the Season competition that starts in a match.` };
  }
  return seat.participantId === null ? null : { code: 'PLAY_IN_LINK_SEAT_TAKEN', message: `${name}: seat ${target.seatId} holds a team.` };
}

function sameTarget(left: PlayInLink['target'], right: PlayInLink['target']): boolean {
  if (left.kind === PlayInLinkTargetKind.SEAT) return right.kind === PlayInLinkTargetKind.SEAT && right.seatId === left.seatId;
  return right.kind === PlayInLinkTargetKind.SIDE && right.matchNumber === left.matchNumber && right.sideNumber === left.sideNumber;
}

/** Whether following the links from match to match ever comes back to a match already passed: one walk from each match, over a few rows. */
function leadsBack(links: readonly PlayInLink[]): boolean {
  const next = (matchNumber: number) => links.flatMap((link) => (link.matchNumber === matchNumber && link.target.kind === PlayInLinkTargetKind.SIDE ? [link.target.matchNumber] : []));
  const visit = (matchNumber: number, path: ReadonlySet<number>): boolean => next(matchNumber).some((to) => path.has(to) || visit(to, new Set([...path, to])));
  return [...new Set(links.map((link) => link.matchNumber))].some((start) => visit(start, new Set([start])));
}

/** The links of one Season slot whose winner or loser target differs between two sets, by source match. */
export function changedPlayInMatches(seasonSlotId: string, before: readonly PlayInLink[], after: readonly PlayInLink[]): Set<number> {
  const of = (links: readonly PlayInLink[], matchNumber: number, outcome: PlayInOutcome) => links.find((link) => link.slotId === seasonSlotId && link.matchNumber === matchNumber && link.outcome === outcome);
  const numbers = new Set([...before, ...after].filter((link) => link.slotId === seasonSlotId).map((link) => link.matchNumber));
  return new Set([...numbers].filter((matchNumber) => [PlayInOutcome.WINNER, PlayInOutcome.LOSER].some((outcome) => {
    const was = of(before, matchNumber, outcome);
    const now = of(after, matchNumber, outcome);
    return was === undefined || now === undefined ? was !== now : !sameTarget(was.target, now.target);
  })));
}

/**
 * The Season slots whose matches `playInAdvancesOf` reads: the play-in slot itself, whose matches
 * send teams on, and the slot of each seat the links send one to.
 */
export function playInLinkSlotIds(seasonSlotId: string, seats: Pick<EventBracketSeats, 'seats'>, links: readonly PlayInLink[]): string[] {
  const targets = links.flatMap((link) => {
    const { target } = link;
    return target.kind === PlayInLinkTargetKind.SEAT ? seats.seats.filter((seat) => seat.seatId === target.seatId).map((seat) => seat.slotId) : [];
  });
  return [...new Set([seasonSlotId, ...targets])];
}

/** Why the new links cannot be laid onto the event's stored bracket: a decided play-in match, or a released bracket missing a target. */
export type PlayInApplyRefusal = { kind: 'DECIDED'; matchNumber: number } | { kind: 'TARGET_NOT_STORED'; matchNumber: number };

/**
 * The play-in slot's stored matches' new advance columns under the new links (10h.2f.2), each one
 * whose columns change: a WINNER link to a seat onto the stored match and side the seat starts on, a
 * link to a side onto that side of the slot's other stored match, a match with no link onto nothing.
 * Refused for a changed match that is decided, and on a released event for a target with no stored
 * match (its bracket shape is locked); a draft's missing target waits for its next field sync, which
 * loads the whole bracket from the seats and links.
 */
export function playInAdvancesOf(
  seasonSlotId: string,
  event: { isDraft: boolean; seats: EventBracketSeats },
  stored: readonly SportEventRoundMatchStructure[],
  changed: ReadonlySet<number>,
  links: readonly PlayInLink[],
): PlayInMatchAdvances[] | PlayInApplyRefusal {
  const roundOf = new Map(event.seats.rounds.map((round) => [round.seasonSlotId, round.roundNumber]));
  const playInRound = roundOf.get(seasonSlotId);
  if (playInRound === undefined) return [];
  const storedAt = (roundNumber: number | undefined, matchNumber: number) => stored.find((match) => match.roundNumber === roundNumber && match.matchNumber === matchNumber);
  const advances: PlayInMatchAdvances[] = [];
  for (const match of stored.filter((each) => each.roundNumber === playInRound)) {
    if (!changed.has(match.matchNumber)) continue;
    if (isMatchDecided(match.status)) return { kind: 'DECIDED', matchNumber: match.matchNumber };
    const placeOf = (outcome: PlayInOutcome): { matchId: string; sideNumber: number } | null | 'MISSING' => {
      const link = links.find((each) => each.matchNumber === match.matchNumber && each.outcome === outcome);
      if (link === undefined) return null;
      const { target } = link;
      if (target.kind === PlayInLinkTargetKind.SIDE) {
        const to = storedAt(playInRound, target.matchNumber);
        return to === undefined ? 'MISSING' : { matchId: to.id, sideNumber: target.sideNumber };
      }
      const seat = event.seats.seats.find((each) => each.seatId === target.seatId);
      const to = seat?.matchNumber === null || seat === undefined ? undefined : storedAt(roundOf.get(seat.slotId), seat.matchNumber);
      return to === undefined || seat?.startingSideNumber === null || seat === undefined ? 'MISSING' : { matchId: to.id, sideNumber: seat.startingSideNumber };
    };
    const winner = placeOf(PlayInOutcome.WINNER);
    const loser = placeOf(PlayInOutcome.LOSER);
    if (winner === 'MISSING' || loser === 'MISSING') {
      if (event.isDraft) continue;
      return { kind: 'TARGET_NOT_STORED', matchNumber: match.matchNumber };
    }
    advances.push({
      sportEventRoundMatchId: match.id,
      advancesToMatchId: winner?.matchId ?? null,
      advancesToSideNumber: winner?.sideNumber ?? null,
      loserAdvancesToMatchId: loser?.matchId ?? null,
      loserAdvancesToSideNumber: loser?.sideNumber ?? null,
    });
  }
  return advances;
}
