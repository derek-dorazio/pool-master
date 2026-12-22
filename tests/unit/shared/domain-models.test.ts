import {
  ContestStatus,
  ContestFormat,
  eventPlaysField,
  eventPlaysMatches,
  eventPlaysOnlyRoundsOfGames,
  formatParticipantStatusLabel,
  isContestFormatValidForEvent,
  LEAGUE_PLAY_BY_SCORING_FAMILY,
  MatchFormat,
  ScoringFamily,
  SlotKind,
} from '@poolmaster/shared/domain';

describe('Contest validity by whether the event plays matches', () => {
  it.each([
    [true, ContestFormat.ROSTER, true],
    [true, ContestFormat.PREDICTION, true],
    [true, ContestFormat.SQUARES, true],
    [false, ContestFormat.ROSTER, true],
    [false, ContestFormat.PREDICTION, false],
    [false, ContestFormat.SQUARES, false],
  ])('an event that plays matches: %s takes a %s contest: %s', (playsMatches, contestFormat, valid) => {
    expect(isContestFormatValidForEvent(playsMatches, contestFormat)).toBe(valid);
  });
});

describe('Whether an event plays matches', () => {
  const slot = (matchFormat: MatchFormat) => ({ matchFormat });

  it('reads an event with a HEAD_TO_HEAD slot as playing matches, even beside a FIELD one', () => {
    expect(eventPlaysMatches({ slotDefinitions: [slot(MatchFormat.FIELD), slot(MatchFormat.HEAD_TO_HEAD)] })).toBe(true);
  });

  it('reads an event whose slots are all FIELD, a golf tournament or a race, as playing none', () => {
    expect(eventPlaysMatches({ slotDefinitions: [slot(MatchFormat.FIELD)] })).toBe(false);
  });

  it('reads an event that covers no slot as playing none', () => {
    expect(eventPlaysMatches({ slotDefinitions: [] })).toBe(false);
  });

  it('reads an event with a FIELD slot as playing a field, even beside a HEAD_TO_HEAD one, so its field read looks up its FIELD matches', () => {
    expect(eventPlaysField({ slotDefinitions: [slot(MatchFormat.HEAD_TO_HEAD), slot(MatchFormat.FIELD)] })).toBe(true);
  });

  it('reads an event whose slots are all HEAD_TO_HEAD, or that covers none, as playing no field, so its field read skips the FIELD match lookup', () => {
    expect([
      eventPlaysField({ slotDefinitions: [slot(MatchFormat.HEAD_TO_HEAD)] }),
      eventPlaysField({ slotDefinitions: [] }),
    ]).toEqual([false, false]);
  });
});

describe('Whether an event plays only rounds of games (#3278)', () => {
  const slot = (slotKind: SlotKind, matchFormat: MatchFormat = MatchFormat.HEAD_TO_HEAD) => ({ slotKind, matchFormat });

  it('reads a week of games, or several, as only rounds of games', () => {
    expect(eventPlaysOnlyRoundsOfGames({ slotDefinitions: [slot(SlotKind.WEEK), slot(SlotKind.WEEK)] })).toBe(true);
  });

  it('reads an event with any knockout round as not, even beside a week of games', () => {
    expect([
      eventPlaysOnlyRoundsOfGames({ slotDefinitions: [slot(SlotKind.FINAL)] }),
      eventPlaysOnlyRoundsOfGames({ slotDefinitions: [slot(SlotKind.WEEK), slot(SlotKind.ROUND_OF_16)] }),
      eventPlaysOnlyRoundsOfGames({ slotDefinitions: [slot(SlotKind.TOURNAMENT)] }),
    ]).toEqual([false, false, false]);
  });

  it('reads a slot played as a field as no round of games', () => {
    expect(eventPlaysOnlyRoundsOfGames({ slotDefinitions: [slot(SlotKind.WEEK, MatchFormat.FIELD)] })).toBe(false);
  });

  it('reads an event that covers no slot as not', () => {
    expect(eventPlaysOnlyRoundsOfGames({ slotDefinitions: [] })).toBe(false);
  });
});

describe('League play by scoring family', () => {
  it('names the match formats and participant types of every scoring family', () => {
    expect(Object.keys(LEAGUE_PLAY_BY_SCORING_FAMILY).sort()).toEqual(Object.values(ScoringFamily).sort());
  });
});

describe('ContestStatus enum', () => {
  it('has full lifecycle', () => {
    expect(ContestStatus.DRAFT).toBe('DRAFT');
    expect(ContestStatus.OPEN).toBe('OPEN');
    expect(ContestStatus.ACTIVE).toBe('ACTIVE');
    expect(ContestStatus.COMPLETED).toBe('COMPLETED');
  });
});

describe('formatParticipantStatusLabel', () => {
  it('reads ELIMINATED in the sport\'s own word (Cut for golf), the generic word with no sport, and every other status by its display-strings label', () => {
    expect(formatParticipantStatusLabel('ELIMINATED', 'GOLF')).toBe('Cut');
    expect(formatParticipantStatusLabel('ELIMINATED', null)).toBe('Eliminated');
    expect(formatParticipantStatusLabel('WITHDRAWN', 'GOLF')).toBe('Withdrawn');
    expect(formatParticipantStatusLabel('DISQUALIFIED', 'GOLF')).toBe('Disqualified');
    expect(formatParticipantStatusLabel('ACTIVE', null)).toBe('Active');
  });

  it('reads a withdrawn horse as Scratched, and ELIMINATED generically for horse racing, which has no word for it', () => {
    expect(formatParticipantStatusLabel('WITHDRAWN', 'HORSE_RACING')).toBe('Scratched');
    expect(formatParticipantStatusLabel('ELIMINATED', 'HORSE_RACING')).toBe('Eliminated');
    expect(formatParticipantStatusLabel('WITHDRAWN', null)).toBe('Withdrawn');
  });
});
