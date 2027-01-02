/** Why a root admin's entry of a head-to-head result is refused before any value is typed (#3284): the rule the writes and the results read share. */
import { expect } from '@jest/globals';
import { AdminOverrideFact, MatchStatus, SlotKind, SportEventStatus } from '@poolmaster/shared/domain';
import { MatchFormat } from '@poolmaster/shared/domain';
import { adminResultsRefusalOf, cancelRefusalOf, sideScoreRefusalOf, takesStatusByHand } from '../../../packages/core-api/src/modules/scoring-families/head-to-head/admin-result-refusals';
import { kindDefinitionOf } from '../../support/slot-kind-definitions';
import { legacyMatch } from '../../support/match-sides';
import { expectDefined } from '../../support/expect-defined';
import { roundSlot } from '../../support/round-slots';

const { GAME_SIDE_SCORE, GAME_PERIOD_SCORES } = AdminOverrideFact;

function matchIn(status: MatchStatus, away: string | null = 'away') {
  return legacyMatch({ id: 'match-1', sportEventId: 'event-1', slot: roundSlot(SlotKind.WEEK), status, homeSportEventParticipantId: 'home', awaySportEventParticipantId: away });
}

describe('adminResultsRefusalOf', () => {
  const event = (status: SportEventStatus, slotKind: SlotKind) => ({ status, slotDefinitions: [{ matchFormat: MatchFormat.HEAD_TO_HEAD, kindDefinition: kindDefinitionOf(slotKind) }] });

  it.each([
    ['a completed event takes a result', SportEventStatus.COMPLETED, SlotKind.FINAL, null],
    ['a draft of week games takes a result, its pairings being the feed\'s', SportEventStatus.DRAFT, SlotKind.WEEK, null],
    ['a draft of a knockout round takes none until it is released', SportEventStatus.DRAFT, SlotKind.FINAL, 'SPORT_EVENT_NOT_RELEASED'],
    ['a cancelled event takes none', SportEventStatus.CANCELLED, SlotKind.WEEK, 'SPORT_EVENT_TAKES_NO_SCORES'],
  ])('%s', (_title, status, slotKind, refusal) => {
    expect(adminResultsRefusalOf(event(status, slotKind))).toBe(refusal);
  });
});

describe('sideScoreRefusalOf', () => {
  const refusals = (match: ReturnType<typeof matchIn>) => [GAME_SIDE_SCORE, GAME_PERIOD_SCORES].map((fact) => sideScoreRefusalOf({ status: SportEventStatus.IN_PROGRESS }, match, expectDefined(match.games[0]), 2, fact));

  it('takes both scores of a game under way, and only its periods before it has begun', () => {
    expect(refusals(matchIn(MatchStatus.IN_PROGRESS))).toEqual([null, null]);
    expect(refusals(matchIn(MatchStatus.SCHEDULED))).toEqual(['GAME_NOT_UNDER_WAY', null]);
  });

  it('takes neither score while a side waits for its team, nor of a cancelled game', () => {
    expect(refusals(matchIn(MatchStatus.IN_PROGRESS, null))).toEqual(['MATCH_SIDES_NOT_SET', 'MATCH_SIDES_NOT_SET']);
    expect(refusals(matchIn(MatchStatus.CANCELLED))).toEqual(['MATCH_CANCELLED', 'MATCH_CANCELLED']);
  });
});

describe('cancelRefusalOf', () => {
  it('calls off a game of a week, never one with a result nor one of a bracket', () => {
    expect(cancelRefusalOf(matchIn(MatchStatus.SCHEDULED), false)).toBeNull();
    expect(cancelRefusalOf(matchIn(MatchStatus.COMPLETED), true)).toBe('MATCH_ALREADY_PLAYED');
    expect(cancelRefusalOf(matchIn(MatchStatus.SCHEDULED), true)).toBe('MATCH_IN_BRACKET');
  });
});

describe('takesStatusByHand', () => {
  it('is a single game\'s alone: a series\' Games take their status from the scores', () => {
    expect([1, 7].map((seriesGames) => takesStatusByHand({ slot: { seriesGames } }))).toEqual([true, false]);
  });
});
