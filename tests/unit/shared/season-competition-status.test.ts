import {
  MatchSideOutcome,
  SeasonCompetitionStatus,
  SeasonSlotStatus,
  seasonChampionOf,
  seasonCompetitionStatusOf,
  seasonPhaseStatusOf,
  type FinalSlot,
} from '@poolmaster/shared/domain';

const { SCHEDULED, IN_PROGRESS, COMPLETED, CANCELLED } = SeasonSlotStatus;

describe('seasonCompetitionStatusOf', () => {
  it('keeps a competition scheduled while no real slot has started, and one with no real slot at all', () => {
    expect(seasonCompetitionStatusOf([SCHEDULED, SCHEDULED])).toBe(SeasonCompetitionStatus.SCHEDULED);
    expect(seasonCompetitionStatusOf([])).toBe(SeasonCompetitionStatus.SCHEDULED);
  });

  it('puts a competition in progress once a slot has started or finished while another is still to play', () => {
    expect(seasonCompetitionStatusOf([IN_PROGRESS, SCHEDULED])).toBe(SeasonCompetitionStatus.IN_PROGRESS);
    expect(seasonCompetitionStatusOf([COMPLETED, SCHEDULED])).toBe(SeasonCompetitionStatus.IN_PROGRESS);
    expect(seasonCompetitionStatusOf([COMPLETED, IN_PROGRESS])).toBe(SeasonCompetitionStatus.IN_PROGRESS);
  });

  it('starts nothing with a cancelled slot, as it was never played: a cancelled slot beside scheduled ones leaves it scheduled', () => {
    expect(seasonCompetitionStatusOf([CANCELLED, SCHEDULED])).toBe(SeasonCompetitionStatus.SCHEDULED);
  });

  it('completes a competition once every real slot is completed or cancelled, every slot cancelled included', () => {
    expect(seasonCompetitionStatusOf([COMPLETED, COMPLETED])).toBe(SeasonCompetitionStatus.COMPLETED);
    expect(seasonCompetitionStatusOf([COMPLETED, CANCELLED])).toBe(SeasonCompetitionStatus.COMPLETED);
    expect(seasonCompetitionStatusOf([CANCELLED, CANCELLED])).toBe(SeasonCompetitionStatus.COMPLETED);
  });

  it('takes a completed competition back to in progress when one of its slots reopens', () => {
    expect(seasonCompetitionStatusOf([COMPLETED, IN_PROGRESS])).toBe(SeasonCompetitionStatus.IN_PROGRESS);
  });
});

describe('seasonPhaseStatusOf', () => {
  it('keeps a phase scheduled while every played competition is, and one with no played competition', () => {
    expect(seasonPhaseStatusOf([SeasonCompetitionStatus.SCHEDULED, SeasonCompetitionStatus.SCHEDULED])).toBe(SeasonCompetitionStatus.SCHEDULED);
    expect(seasonPhaseStatusOf([])).toBe(SeasonCompetitionStatus.SCHEDULED);
  });

  it('puts a phase in progress while some competitions have started or finished and others have not', () => {
    expect(seasonPhaseStatusOf([SeasonCompetitionStatus.COMPLETED, SeasonCompetitionStatus.SCHEDULED])).toBe(SeasonCompetitionStatus.IN_PROGRESS);
    expect(seasonPhaseStatusOf([SeasonCompetitionStatus.IN_PROGRESS, SeasonCompetitionStatus.SCHEDULED])).toBe(SeasonCompetitionStatus.IN_PROGRESS);
  });

  it('completes a phase only once every played competition has completed, and takes it back when one reopens', () => {
    expect(seasonPhaseStatusOf([SeasonCompetitionStatus.COMPLETED, SeasonCompetitionStatus.COMPLETED])).toBe(SeasonCompetitionStatus.COMPLETED);
    expect(seasonPhaseStatusOf([SeasonCompetitionStatus.COMPLETED, SeasonCompetitionStatus.IN_PROGRESS])).toBe(SeasonCompetitionStatus.IN_PROGRESS);
  });
});

const sides = (first: MatchSideOutcome, second: MatchSideOutcome, firstId: string | null = 'team-a', secondId: string | null = 'team-b') => ({
  sides: [{ outcome: first, participantId: firstId }, { outcome: second, participantId: secondId }],
});
const final = (seasonSlotId: string, matches: FinalSlot['matches']): FinalSlot => ({ seasonSlotId, matches });

describe('seasonChampionOf', () => {
  it('names no champion for a competition with no FINAL slot, such as a golf season', () => {
    expect(seasonChampionOf([])).toEqual({ kind: 'NONE' });
  });

  it('names the participant on the one WON side of the FINAL\'s one Match, with the slot it came from', () => {
    expect(seasonChampionOf([final('final', [sides(MatchSideOutcome.LOST, MatchSideOutcome.WON)])]))
      .toEqual({ kind: 'CHAMPION', participantId: 'team-b', seasonSlotId: 'final' });
  });

  it('leaves the champion undetermined, naming the slot, for a FINAL with no result, no Match, more than one Match or a won side with no participant', () => {
    const undetermined = { kind: 'UNDETERMINED', seasonSlotIds: ['final'] };
    expect(seasonChampionOf([final('final', [sides(MatchSideOutcome.PENDING, MatchSideOutcome.PENDING)])])).toEqual(undetermined);
    expect(seasonChampionOf([final('final', [])])).toEqual(undetermined);
    expect(seasonChampionOf([final('final', [sides(MatchSideOutcome.WON, MatchSideOutcome.LOST), sides(MatchSideOutcome.WON, MatchSideOutcome.LOST)])])).toEqual(undetermined);
    expect(seasonChampionOf([final('final', [sides(MatchSideOutcome.WON, MatchSideOutcome.LOST, null)])])).toEqual(undetermined);
  });

  it('leaves the champion undetermined for two FINAL slots, a data error, naming both', () => {
    expect(seasonChampionOf([final('final-1', [sides(MatchSideOutcome.WON, MatchSideOutcome.LOST)]), final('final-2', [sides(MatchSideOutcome.WON, MatchSideOutcome.LOST)])]))
      .toEqual({ kind: 'UNDETERMINED', seasonSlotIds: ['final-1', 'final-2'] });
  });
});
