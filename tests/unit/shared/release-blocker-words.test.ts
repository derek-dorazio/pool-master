import { releaseBlockerWords, BracketBlockerKind, CompetitionFormat, ReleaseCheckKey, SlotKind, Sport, type ReleaseCheckFacts } from '@poolmaster/contract';

describe('releaseBlockerWords (#1823, #4630)', () => {
  const words = (check: ReleaseCheckFacts) => releaseBlockerWords(check, Sport.GOLF);
  const slot = (name: string | null) => ({ name, slotKind: SlotKind.SEMIFINAL, weekNumber: null });

  it('words every failed check the way the draft email and the event page say it', () => {
    expect(words({ key: ReleaseCheckKey.ROUNDS_SCHEDULED, value: 0 })).toEqual(['its rounds are not scheduled']);
    expect(words({ key: ReleaseCheckKey.FIELD_LOADED, value: 0 })).toEqual(['its field is not loaded']);
    expect(words({ key: ReleaseCheckKey.TIERS_ASSIGNED, value: 3 })).toEqual(['3 active participant(s) have no tier']);
    expect(words({ key: ReleaseCheckKey.TIERS_FILLED, value: [5, 6] })).toEqual(['Tier 5 has no golfers', 'Tier 6 has no golfers']);
    expect(words({ key: ReleaseCheckKey.PRICES_ASSIGNED, value: null })).toEqual(['its prices have not been assigned']);
    expect(words({ key: ReleaseCheckKey.PRICES_ASSIGNED, value: 4 })).toEqual(['4 active participant(s) have no price']);
    expect(words({ key: ReleaseCheckKey.SEATS_FILLED, value: { emptySeats: 3, unnamedSeedGroups: [] } })).toEqual(['3 bracket seat(s) have no team']);
    expect(words({ key: ReleaseCheckKey.SEATS_FILLED, value: { emptySeats: 0, unnamedSeedGroups: ['Region 2'] } })).toEqual(['Region 2 has no name this season']);
    expect(words({ key: ReleaseCheckKey.CONTEST_SETUPS_ON, value: 0 })).toEqual(['its sport league has no active contest setup']);
    expect(words({ key: ReleaseCheckKey.FORMAT_SCORED, value: CompetitionFormat.TEAM_SCORE })).toEqual(['its provider does not score team stroke play']);
  });

  it('words every bracket blocker in the sport\'s own nouns', () => {
    const round = { roundNumber: 2, slot: slot('Divisional') };
    const previousRound = { roundNumber: 1, slot: slot('Wild Card') };

    expect(releaseBlockerWords({
      key: ReleaseCheckKey.BRACKET_COMPLETE,
      value: [
        { kind: BracketBlockerKind.NOT_LOADED },
        { kind: BracketBlockerKind.EMPTY_PLACES, count: 2 },
        { kind: BracketBlockerKind.RESEED_OPEN_PLACES, round, previousRound, seedGroupName: 'AFC', openPlaces: 3, winnersToCome: 2 },
        { kind: BracketBlockerKind.RESEED_UNEVEN_GROUP, round, seedGroupName: 'AFC', teamsToCome: 3 },
        { kind: BracketBlockerKind.TEAMS_NOT_PLACED, count: 1 },
        { kind: BracketBlockerKind.WITHDRAWN_TEAMS_PLACED, count: 1 },
      ],
    }, Sport.FOOTBALL)).toEqual([
      'its bracket is not loaded',
      '2 bracket place(s) have no team and no earlier match to fill them',
      'Divisional in AFC has 3 open place(s) for 2 Wild Card winner(s) still to come',
      'Divisional has 3 AFC team(s) to come, but a group\'s teams meet in pairs until one is left',
      '1 active teams are not in the bracket',
      '1 withdrawn teams are still in the bracket',
    ]);
  });

  it('names a round with no slot by its number, and a round with no seed group without one', () => {
    const round = { roundNumber: 2, slot: null };

    expect(words({
      key: ReleaseCheckKey.BRACKET_COMPLETE,
      value: [
        { kind: BracketBlockerKind.RESEED_OPEN_PLACES, round, previousRound: { roundNumber: 1, slot: null }, seedGroupName: null, openPlaces: 1, winnersToCome: 2 },
        { kind: BracketBlockerKind.RESEED_UNEVEN_GROUP, round, seedGroupName: null, teamsToCome: 3 },
      ],
    })).toEqual([
      'Round 2 has 1 open place(s) for 2 Round 1 winner(s) still to come',
      'Round 2 has 3 group team(s) to come, but a group\'s teams meet in pairs until one is left',
    ]);
  });
});
