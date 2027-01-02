import { adminSlotStatusMoves, isMatchFinal, offeredSlotStatusMoves, slotWindowRefusalOf, isSeasonPhaseOver, SeasonCompetitionStatus, hasSlotPlayBegun, isSlotChangedAfterCompleted, isSlotPlayComplete, isSlotPlayedNotSettled, sportEventStatusStepsOfSlots, MatchStatus, ScoringFamily, SeasonSlotStatus, SportEventStatus, seasonSlotStatusOf } from '@poolmaster/shared/domain';

const facts = (matchStatuses: MatchStatus[], overrides: { current?: SeasonSlotStatus; feedFinal?: boolean } = {}) => ({
  current: overrides.current ?? SeasonSlotStatus.SCHEDULED,
  matchStatuses,
  feedFinal: overrides.feedFinal ?? false,
});

describe('hasSlotPlayBegun', () => {
  it('counts a slot under way or completed as begun, and not a scheduled one or a cancelled one, which was never played', () => {
    expect(Object.values(SeasonSlotStatus).filter(hasSlotPlayBegun).sort()).toEqual(['COMPLETED', 'IN_PROGRESS']);
  });
});

describe('seasonSlotStatusOf', () => {
  it('keeps a slot scheduled while every Match is scheduled or postponed, and one with no Match yet', () => {
    expect(seasonSlotStatusOf(ScoringFamily.HEAD_TO_HEAD, facts([MatchStatus.SCHEDULED, MatchStatus.POSTPONED]))).toBe(SeasonSlotStatus.SCHEDULED);
    expect(seasonSlotStatusOf(ScoringFamily.HEAD_TO_HEAD, facts([]))).toBe(SeasonSlotStatus.SCHEDULED);
  });

  it('puts a slot in progress once any Match has started or is decided while others are still to play', () => {
    expect(seasonSlotStatusOf(ScoringFamily.HEAD_TO_HEAD, facts([MatchStatus.IN_PROGRESS, MatchStatus.SCHEDULED]))).toBe(SeasonSlotStatus.IN_PROGRESS);
    expect(seasonSlotStatusOf(ScoringFamily.HEAD_TO_HEAD, facts([MatchStatus.COMPLETED, MatchStatus.SCHEDULED]))).toBe(SeasonSlotStatus.IN_PROGRESS);
  });

  it('completes a slot of matches, or of races, once every Match is completed or cancelled', () => {
    for (const family of [ScoringFamily.HEAD_TO_HEAD, ScoringFamily.FINISH_POSITION]) {
      expect(seasonSlotStatusOf(family, facts([MatchStatus.COMPLETED, MatchStatus.CANCELLED]))).toBe(SeasonSlotStatus.COMPLETED);
    }
  });

  it('completes a stroke-play slot only on the feed\'s final call, not when every round played so far is complete', () => {
    expect(seasonSlotStatusOf(ScoringFamily.STROKE_PLAY, facts([MatchStatus.COMPLETED, MatchStatus.COMPLETED, MatchStatus.COMPLETED]))).toBe(SeasonSlotStatus.IN_PROGRESS);
    expect(seasonSlotStatusOf(ScoringFamily.STROKE_PLAY, facts([MatchStatus.COMPLETED, MatchStatus.COMPLETED, MatchStatus.COMPLETED], { feedFinal: true }))).toBe(SeasonSlotStatus.COMPLETED);
  });

  it('cancels a slot whose every Match the feed cancelled, in every scoring family, a golf tournament called off without a final call included', () => {
    for (const family of Object.values(ScoringFamily)) {
      expect(seasonSlotStatusOf(family, facts([MatchStatus.CANCELLED, MatchStatus.CANCELLED]))).toBe(SeasonSlotStatus.CANCELLED);
    }
  });

  it('completes, not cancels, a slot with some Matches cancelled and the rest completed', () => {
    expect(seasonSlotStatusOf(ScoringFamily.HEAD_TO_HEAD, facts([MatchStatus.CANCELLED, MatchStatus.COMPLETED]))).toBe(SeasonSlotStatus.COMPLETED);
  });

  it('completes a slot the feed called off after some of it was played, in every scoring family: matches and races on their decided Matches, stroke play on the recorded call (#2384)', () => {
    for (const family of [ScoringFamily.HEAD_TO_HEAD, ScoringFamily.FINISH_POSITION]) {
      expect(seasonSlotStatusOf(family, facts([MatchStatus.COMPLETED, MatchStatus.CANCELLED, MatchStatus.CANCELLED]))).toBe(SeasonSlotStatus.COMPLETED);
    }
    expect(seasonSlotStatusOf(ScoringFamily.STROKE_PLAY, facts([MatchStatus.COMPLETED, MatchStatus.CANCELLED, MatchStatus.CANCELLED], { feedFinal: true }))).toBe(SeasonSlotStatus.COMPLETED);
  });

  it('never moves a completed or cancelled slot, whatever its Matches do afterwards', () => {
    expect(seasonSlotStatusOf(ScoringFamily.HEAD_TO_HEAD, facts([MatchStatus.IN_PROGRESS], { current: SeasonSlotStatus.COMPLETED }))).toBe(SeasonSlotStatus.COMPLETED);
    expect(seasonSlotStatusOf(ScoringFamily.HEAD_TO_HEAD, facts([MatchStatus.COMPLETED], { current: SeasonSlotStatus.CANCELLED }))).toBe(SeasonSlotStatus.CANCELLED);
  });
});

describe('adminSlotStatusMoves', () => {
  it('lets a root admin start, complete or cancel a scheduled slot, complete or cancel one in progress, and move a completed or cancelled one nowhere', () => {
    expect(adminSlotStatusMoves(SeasonSlotStatus.SCHEDULED, { playedByEvent: true })).toEqual([SeasonSlotStatus.IN_PROGRESS, SeasonSlotStatus.COMPLETED, SeasonSlotStatus.CANCELLED]);
    expect(adminSlotStatusMoves(SeasonSlotStatus.IN_PROGRESS, { playedByEvent: true })).toEqual([SeasonSlotStatus.COMPLETED, SeasonSlotStatus.CANCELLED]);
    expect(adminSlotStatusMoves(SeasonSlotStatus.COMPLETED, { playedByEvent: true })).toEqual([]);
    expect(adminSlotStatusMoves(SeasonSlotStatus.CANCELLED, { playedByEvent: true })).toEqual([]);
  });

  it('never offers a start for a slot no event plays (#2644), since nothing can start it: a scheduled one may be completed or cancelled, a finished one moved nowhere', () => {
    expect(adminSlotStatusMoves(SeasonSlotStatus.SCHEDULED, { playedByEvent: false })).toEqual([SeasonSlotStatus.COMPLETED, SeasonSlotStatus.CANCELLED]);
    expect(adminSlotStatusMoves(SeasonSlotStatus.COMPLETED, { playedByEvent: false })).toEqual([]);
    expect(adminSlotStatusMoves(SeasonSlotStatus.CANCELLED, { playedByEvent: false })).toEqual([]);
  });
});

describe('isSlotChangedAfterCompleted', () => {
  const completed = { current: SeasonSlotStatus.COMPLETED };

  it('flags a completed slot whose Matches no longer complete it, as when a late result moves one back in progress', () => {
    expect(isSlotChangedAfterCompleted(ScoringFamily.HEAD_TO_HEAD, facts([MatchStatus.COMPLETED, MatchStatus.IN_PROGRESS], completed))).toBe(true);
    expect(isSlotChangedAfterCompleted(ScoringFamily.FINISH_POSITION, facts([MatchStatus.SCHEDULED], completed))).toBe(true);
  });

  it('flags a completed stroke-play slot once the feed takes back its final call', () => {
    expect(isSlotChangedAfterCompleted(ScoringFamily.STROKE_PLAY, facts([MatchStatus.COMPLETED], completed))).toBe(true);
    expect(isSlotChangedAfterCompleted(ScoringFamily.STROKE_PLAY, facts([MatchStatus.COMPLETED], { ...completed, feedFinal: true }))).toBe(false);
  });

  it('never flags a completed slot its Matches still complete, a completed slot with no Matches, or a slot not yet completed', () => {
    expect(isSlotChangedAfterCompleted(ScoringFamily.HEAD_TO_HEAD, facts([MatchStatus.COMPLETED, MatchStatus.CANCELLED], completed))).toBe(false);
    expect(isSlotChangedAfterCompleted(ScoringFamily.HEAD_TO_HEAD, facts([], completed))).toBe(false);
    expect(isSlotChangedAfterCompleted(ScoringFamily.HEAD_TO_HEAD, facts([MatchStatus.IN_PROGRESS], { current: SeasonSlotStatus.IN_PROGRESS }))).toBe(false);
    expect(isSlotChangedAfterCompleted(ScoringFamily.HEAD_TO_HEAD, facts([MatchStatus.IN_PROGRESS], { current: SeasonSlotStatus.CANCELLED }))).toBe(false);
  });
});

describe('sportEventStatusStepsOfSlots, the status an event\'s slots give it', () => {
  const { SCHEDULED, IN_PROGRESS, COMPLETED, CANCELLED } = SeasonSlotStatus;

  it('leaves an event with no slots, and one whose slots are all scheduled, where it is', () => {
    expect(sportEventStatusStepsOfSlots(SportEventStatus.SCHEDULED, [])).toEqual([]);
    expect(sportEventStatusStepsOfSlots(SportEventStatus.SCHEDULED, [SCHEDULED, SCHEDULED])).toEqual([]);
  });

  it('puts an event in progress once any slot has started or completed while another is still to play', () => {
    expect(sportEventStatusStepsOfSlots(SportEventStatus.SCHEDULED, [COMPLETED, SCHEDULED])).toEqual([SportEventStatus.IN_PROGRESS]);
  });

  it('keeps an event scheduled when a slot is cancelled before any other has started, since a cancelled slot was never played', () => {
    expect(sportEventStatusStepsOfSlots(SportEventStatus.SCHEDULED, [CANCELLED, SCHEDULED])).toEqual([]);
    expect(sportEventStatusStepsOfSlots(SportEventStatus.SCHEDULED, [CANCELLED, IN_PROGRESS])).toEqual([SportEventStatus.IN_PROGRESS]);
  });

  it('completes an event once every slot is completed or cancelled, and cancels it only when every slot is cancelled', () => {
    expect(sportEventStatusStepsOfSlots(SportEventStatus.IN_PROGRESS, [COMPLETED, CANCELLED])).toEqual([SportEventStatus.COMPLETED]);
    expect(sportEventStatusStepsOfSlots(SportEventStatus.IN_PROGRESS, [CANCELLED, CANCELLED])).toEqual([SportEventStatus.CANCELLED]);
  });
});

describe('isSlotPlayComplete', () => {
  it('is true for matches once every Match is decided, whatever status the slot is in, and for stroke play only on the feed\'s word', () => {
    const facts = (matchStatuses: MatchStatus[], feedFinal = false) => ({ current: SeasonSlotStatus.IN_PROGRESS, matchStatuses, feedFinal });
    expect(isSlotPlayComplete(ScoringFamily.HEAD_TO_HEAD, facts([MatchStatus.COMPLETED, MatchStatus.CANCELLED]))).toBe(true);
    expect(isSlotPlayComplete(ScoringFamily.HEAD_TO_HEAD, facts([MatchStatus.COMPLETED, MatchStatus.POSTPONED]))).toBe(false);
    expect(isSlotPlayComplete(ScoringFamily.HEAD_TO_HEAD, facts([]))).toBe(false);
    expect(isSlotPlayComplete(ScoringFamily.STROKE_PLAY, facts([MatchStatus.COMPLETED]))).toBe(false);
    expect(isSlotPlayComplete(ScoringFamily.STROKE_PLAY, facts([MatchStatus.IN_PROGRESS], true))).toBe(true);
  });
});

describe('sportEventStatusStepsOfSlots', () => {
  const { SCHEDULED, IN_PROGRESS, COMPLETED, CANCELLED } = SeasonSlotStatus;

  it('takes the event straight to the status its slots give it when its moves declare it', () => {
    expect(sportEventStatusStepsOfSlots(SportEventStatus.SCHEDULED, [IN_PROGRESS, SCHEDULED])).toEqual([SportEventStatus.IN_PROGRESS]);
    expect(sportEventStatusStepsOfSlots(SportEventStatus.IN_PROGRESS, [COMPLETED, CANCELLED])).toEqual([SportEventStatus.COMPLETED]);
    expect(sportEventStatusStepsOfSlots(SportEventStatus.SCHEDULED, [CANCELLED])).toEqual([SportEventStatus.CANCELLED]);
  });

  it('passes an event its slots finish before it started through in progress', () => {
    expect(sportEventStatusStepsOfSlots(SportEventStatus.SCHEDULED, [COMPLETED])).toEqual([SportEventStatus.IN_PROGRESS, SportEventStatus.COMPLETED]);
  });

  it('moves nothing for a draft, an event with no slots, one already there, and a status its moves do not reach', () => {
    expect(sportEventStatusStepsOfSlots(SportEventStatus.DRAFT, [IN_PROGRESS])).toEqual([]);
    expect(sportEventStatusStepsOfSlots(SportEventStatus.SCHEDULED, [])).toEqual([]);
    expect(sportEventStatusStepsOfSlots(SportEventStatus.IN_PROGRESS, [IN_PROGRESS])).toEqual([]);
    expect(sportEventStatusStepsOfSlots(SportEventStatus.IN_PROGRESS, [SCHEDULED])).toEqual([]);
    expect(sportEventStatusStepsOfSlots(SportEventStatus.COMPLETED, [IN_PROGRESS])).toEqual([]);
  });
});

describe('isSlotPlayedNotSettled (#3301)', () => {
  it('holds for a slot still in progress or scheduled whose every Match is decided, or the feed cancelled every one', () => {
    expect(isSlotPlayedNotSettled(ScoringFamily.HEAD_TO_HEAD, facts([MatchStatus.COMPLETED, MatchStatus.CANCELLED], { current: SeasonSlotStatus.IN_PROGRESS }))).toBe(true);
    expect(isSlotPlayedNotSettled(ScoringFamily.FINISH_POSITION, facts([MatchStatus.COMPLETED]))).toBe(true);
    expect(isSlotPlayedNotSettled(ScoringFamily.HEAD_TO_HEAD, facts([MatchStatus.CANCELLED, MatchStatus.CANCELLED], { current: SeasonSlotStatus.IN_PROGRESS }))).toBe(true);
  });

  it('does not hold while a Match is still to play or in play, or for a slot with no Match', () => {
    expect(isSlotPlayedNotSettled(ScoringFamily.HEAD_TO_HEAD, facts([MatchStatus.COMPLETED, MatchStatus.IN_PROGRESS], { current: SeasonSlotStatus.IN_PROGRESS }))).toBe(false);
    expect(isSlotPlayedNotSettled(ScoringFamily.HEAD_TO_HEAD, facts([MatchStatus.COMPLETED, MatchStatus.POSTPONED], { current: SeasonSlotStatus.IN_PROGRESS }))).toBe(false);
    expect(isSlotPlayedNotSettled(ScoringFamily.HEAD_TO_HEAD, facts([]))).toBe(false);
  });

  it('does not hold for a slot already COMPLETED or CANCELLED', () => {
    expect(isSlotPlayedNotSettled(ScoringFamily.HEAD_TO_HEAD, facts([MatchStatus.COMPLETED], { current: SeasonSlotStatus.COMPLETED }))).toBe(false);
    expect(isSlotPlayedNotSettled(ScoringFamily.HEAD_TO_HEAD, facts([MatchStatus.CANCELLED], { current: SeasonSlotStatus.CANCELLED }))).toBe(false);
  });

  it('holds for a stroke-play slot only on the feed\'s final, whatever its rounds say', () => {
    expect(isSlotPlayedNotSettled(ScoringFamily.STROKE_PLAY, facts([MatchStatus.COMPLETED], { current: SeasonSlotStatus.IN_PROGRESS }))).toBe(false);
    expect(isSlotPlayedNotSettled(ScoringFamily.STROKE_PLAY, facts([MatchStatus.COMPLETED], { current: SeasonSlotStatus.IN_PROGRESS, feedFinal: true }))).toBe(true);
  });
});

describe('offeredSlotStatusMoves', () => {
  it('offers the moves of a slot an event plays while its championship year takes changes', () => {
    const offered = offeredSlotStatusMoves(SeasonSlotStatus.SCHEDULED, { playedByEvent: true, yearClosed: false });
    expect(offered.length).toBeGreaterThan(0);
    expect(offered).toEqual(adminSlotStatusMoves(SeasonSlotStatus.SCHEDULED, { playedByEvent: true }));
  });

  it('offers no move once the championship year takes no change', () => {
    expect(offeredSlotStatusMoves(SeasonSlotStatus.SCHEDULED, { playedByEvent: true, yearClosed: true })).toEqual([]);
  });

  it('offers no move on a slot no event plays, since each is made through the slot\'s event', () => {
    expect(offeredSlotStatusMoves(SeasonSlotStatus.SCHEDULED, { playedByEvent: false, yearClosed: false })).toEqual([]);
  });
});

describe('slotWindowRefusalOf', () => {
  const open = { placedByWindow: true, status: SeasonSlotStatus.SCHEDULED, yearClosed: false };

  it('takes a window on a slot placed by date window until it has completed', () => {
    expect([SeasonSlotStatus.SCHEDULED, SeasonSlotStatus.IN_PROGRESS, SeasonSlotStatus.CANCELLED].map((status) => slotWindowRefusalOf({ ...open, status }))).toEqual([null, null, null]);
    expect(slotWindowRefusalOf({ ...open, status: SeasonSlotStatus.COMPLETED })).toBe('SEASON_SLOT_WINDOW_LOCKED');
  });

  it('says the closed championship year first, then that the slot takes no window', () => {
    expect(slotWindowRefusalOf({ placedByWindow: false, status: SeasonSlotStatus.COMPLETED, yearClosed: true })).toBe('CHAMPIONSHIP_YEAR_CLOSED');
    expect(slotWindowRefusalOf({ placedByWindow: false, status: SeasonSlotStatus.COMPLETED, yearClosed: false })).toBe('SEASON_SLOT_TAKES_NO_WINDOW');
  });
});

describe('isSeasonPhaseOver', () => {
  it('is over only once the phase is completed', () => {
    expect(Object.values(SeasonCompetitionStatus).filter(isSeasonPhaseOver)).toEqual([SeasonCompetitionStatus.COMPLETED]);
  });
});

describe('isMatchFinal', () => {
  it('is final only once the result is in, so a cancelled Match is not final', () => {
    expect(Object.values(MatchStatus).filter(isMatchFinal)).toEqual([MatchStatus.COMPLETED]);
  });
});
