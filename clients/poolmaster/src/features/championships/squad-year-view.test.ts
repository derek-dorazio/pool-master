import { describe, expect, it } from 'vitest';
import { describeSquadChampionship, describeSquadCup, describeSquadYearLine, parseTeamPlace } from './squad-year-view';
import { buildSquadChampionship, buildSquadCup, buildSquadYearLine } from './test/fixtures';

describe('squad year lines', () => {
  it('names the squad\'s place alone in an open year, with its gap to 1st, or that it leads or shares the lead', () => {
    const first = { position: 1, tied: false, displayPosition: '1' };
    const sharedFirst = { position: 1, tied: true, displayPosition: 'T1' };
    expect(describeSquadChampionship(buildSquadChampionship(), 'en-US')).toBe('2nd · 180 points · 6 behind 1st');
    expect(describeSquadChampionship(buildSquadChampionship({ pointsBehindLeader: 0 }, first), 'en-US')).toBe('1st · 180 points · Leads');
    expect(describeSquadChampionship(buildSquadChampionship({ pointsBehindLeader: 0 }, sharedFirst), 'en-US')).toBe('T1 · 180 points · Shares the lead');
  });

  it('names the place out of the squads a closed year saved, and that it won', () => {
    const closed = { isOver: true, squadCount: 14 };
    expect(describeSquadChampionship(buildSquadChampionship(closed, { position: 3, displayPosition: '3' }), 'en-US')).toBe('3rd of 14 · 180 points · 6 behind 1st');
    expect(describeSquadChampionship(buildSquadChampionship({ ...closed, pointsBehindLeader: 0 }, { position: 1, tied: false }), 'en-US')).toBe('1st of 14 · 180 points · Champion');
    expect(describeSquadChampionship(buildSquadChampionship({ ...closed, pointsBehindLeader: 0 }, { position: 1, tied: true }), 'en-US')).toBe('T1 of 14 · 180 points · Co-champion');
  });

  it('says nothing has counted yet rather than placing the squad in an empty year', () => {
    expect(describeSquadChampionship(buildSquadChampionship({ contestsCounted: 0 }), 'en-US')).toBe('No championship contest has counted yet');
  });

  it('names a cup place alone in an open year, and out of its squads with its trophy in a closed one', () => {
    expect(describeSquadCup(buildSquadCup({}, { position: 2, tied: true, displayPosition: 'T2' }), 'en-US')).toBe('T2 · 160 points');
    expect(describeSquadCup(buildSquadCup({ status: 'CROWNED', squadCount: 14 }, { trophy: 'RUNNER_UP', position: 2 }), 'en-US')).toBe('2nd of 14 · 160 points · Runner-up');
  });

  it('lines up a year as its championship place, then each cup place or trophy, with no count of squads while it is open', () => {
    const cups = [{ cupId: 'cup-1', name: '2026 PGA Tour Cup', place: { position: 2, tied: true }, trophy: null }];
    expect(describeSquadYearLine(buildSquadYearLine({ year: 2026, isOver: false, championship: null, cups }))).toEqual({ title: '2026 so far', detail: '2026 PGA Tour Cup T2' });
    expect(describeSquadYearLine(buildSquadYearLine({ year: 2026, isOver: false, championship: { place: { position: 3, tied: false }, squadCount: null }, cups: [] })).detail).toBe('Championship 3rd');
    expect(describeSquadYearLine(buildSquadYearLine())).toEqual({ title: '2025', detail: 'Championship 2nd of 12 · 2025 NFL Cup champion' });
  });

  it('words each cup trophy on the year line as one sentence with the cup name, never a lowercased label', () => {
    const line = (trophy: 'CHAMPION' | 'RUNNER_UP' | 'THIRD') =>
      describeSquadYearLine(buildSquadYearLine({ championship: null, cups: [{ cupId: 'cup-nfl', name: '2025 NFL Cup', place: { position: 1, tied: false }, trophy }] })).detail;
    expect(line('CHAMPION')).toBe('2025 NFL Cup champion');
    expect(line('RUNNER_UP')).toBe('2025 NFL Cup runner-up');
    expect(line('THIRD')).toBe('2025 NFL Cup 3rd place');
  });
});

describe('the place a team\'s year is narrowed to', () => {
  it('takes only a place the team\'s finish matrix row has, and none where it has no championship place', () => {
    const championship = buildSquadChampionship();
    const placeOf = (search: string) => parseTeamPlace(new URLSearchParams(search), championship);
    expect([placeOf('place=1'), placeOf('place=10'), placeOf('place=11'), placeOf('place=0'), placeOf('place=2.5'), placeOf('')]).toEqual([1, 10, null, null, null, null]);
    expect(parseTeamPlace(new URLSearchParams('place=1'), null)).toBeNull();
  });
});
