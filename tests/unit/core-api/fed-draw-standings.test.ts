/**
 * A fed draw's standings (#3722): a Slam draw played in one TOURNAMENT slot over several rounds,
 * its games placed by the round the feed states and joined by no link, since a draw's links are
 * never known ahead. Each player is ranked by the round they went out in, the lost Game's round,
 * and the winner of the event's last round is its champion.
 */
import { expect } from '@jest/globals';
import { MatchStatus, ParticipantStandingStatus, SlotKind } from '@poolmaster/shared/domain';
import { bracketStandings } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/match-result-service';
import { expectDefined } from '../../support/expect-defined';
import { legacyMatch, MatchSide } from '../../support/match-sides';
import { roundSlot } from '../../support/round-slots';
import { slotKindDefinitions } from '../../support/slot-kind-definitions';

const AS_OF = new Date('2027-01-01T00:00:00.000Z');
const SLOT = roundSlot(SlotKind.TOURNAMENT);

/** A played game of the draw: `home` beat `away` unless `winner` says otherwise. No link to the next round. */
function played(roundNumber: number, matchNumber: number, home: string, away: string, winner: MatchSide = MatchSide.HOME) {
  return legacyMatch({
    id: `r${String(roundNumber)}-m${String(matchNumber)}`, sportEventId: 'slam', roundNumber, matchNumber, slot: SLOT,
    homeSportEventParticipantId: home, awaySportEventParticipantId: away, winnerSide: winner, homeScore: 3, awayScore: 1,
    status: MatchStatus.COMPLETED, completedAt: AS_OF, advancesToMatchId: null,
  });
}

describe('bracketStandings on a fed draw with no links', () => {
  // Four players over two rounds: P1 beats P2 and P4 beats P3, then P1 beats P4 in the final.
  const draw = [played(1, 1, 'P1', 'P2'), played(1, 2, 'P3', 'P4', MatchSide.AWAY), played(2, 1, 'P1', 'P4')];

  it('crowns the winner of the event\'s last round its champion, ranks the finalist next, and the first-round losers out in round 1', () => {
    const standings = new Map(bracketStandings(draw, AS_OF, 2, slotKindDefinitions.allDefinitions()).map((row) => [row.sportEventParticipantId, row]));
    const of = (id: string) => expectDefined(standings.get(id), id);

    expect([of('P1').status, of('P1').position]).toEqual([ParticipantStandingStatus.COMPLETE, 1]);
    expect([of('P4').status, of('P4').position]).toEqual([ParticipantStandingStatus.ELIMINATED, 2]);
    expect([of('P2'), of('P3')].map((row) => [row.status, row.position])).toEqual([[ParticipantStandingStatus.ELIMINATED, 3], [ParticipantStandingStatus.ELIMINATED, 3]]);
  });

  it('crowns no champion while the event\'s last round is still to come: round 2\'s winner of a three-round draw is still in', () => {
    const standings = new Map(bracketStandings(draw, AS_OF, 3, slotKindDefinitions.allDefinitions()).map((row) => [row.sportEventParticipantId, row]));

    expect(expectDefined(standings.get('P1'), 'P1').status).toBe(ParticipantStandingStatus.ACTIVE);
  });
});
