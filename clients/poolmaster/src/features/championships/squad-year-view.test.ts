import { describe, expect, it } from 'vitest';
import { describeSquadChampionship, describeSquadCup, describeSquadTrophy, describeSquadYearLine, squadYearsPlaced } from './squad-year-view';
import { buildSquadChampionship, buildSquadCup, buildSquadHistory, buildSquadYear } from './test/fixtures';

describe('squad year lines', () => {
  it('names the squad\'s place of N with its gap to 1st, or that it leads, shares the lead, or won', () => {
    const first = { position: 1, tied: false, displayPosition: '1' };
    const sharedFirst = { position: 1, tied: true, displayPosition: 'T1' };
    expect(describeSquadChampionship(buildSquadChampionship(), 'en-US')).toBe('2nd of 3 · 180 points · 6 behind 1st');
    expect(describeSquadChampionship(buildSquadChampionship({ pointsBehindLeader: 0 }, first), 'en-US')).toBe('1st of 3 · 180 points · Leads');
    expect(describeSquadChampionship(buildSquadChampionship({ pointsBehindLeader: 0 }, sharedFirst), 'en-US')).toBe('T1 of 3 · 180 points · Shares the lead');
    expect(describeSquadChampionship(buildSquadChampionship({ isOver: true, pointsBehindLeader: 0 }, first), 'en-US')).toBe('1st of 3 · 180 points · Champion');
    expect(describeSquadChampionship(buildSquadChampionship({ isOver: true, pointsBehindLeader: 0 }, sharedFirst), 'en-US')).toBe('T1 of 3 · 180 points · Co-champion');
  });

  it('says nothing has counted yet rather than placing the squad in an empty year', () => {
    expect(describeSquadChampionship(buildSquadChampionship({ contestsCounted: 0 }), 'en-US')).toBe('No championship contest has counted yet');
  });

  it('names a cup place, with its trophy once crowned', () => {
    expect(describeSquadCup(buildSquadCup({}, { position: 2, tied: true, displayPosition: 'T2' }), 'en-US')).toBe('T2 of 3 · 160 points');
    expect(describeSquadCup(buildSquadCup({ status: 'CROWNED' }, { trophy: 'RUNNER_UP' }), 'en-US')).toBe('1st of 3 · 160 points · Runner-up');
  });

  it('names a trophy by what it was won in and its place', () => {
    expect(buildSquadHistory().trophies.map(describeSquadTrophy)).toEqual(['2025 Derek\'s Pool Cup · Runner-up', '2025 NFL Cup · Champion']);
  });

  it('lists only the years the squad placed in or has a cup on show in, each with its championship place and cup finishes', () => {
    const empty = buildSquadYear({ year: 2027, championship: buildSquadChampionship({}, { played: 0 }), cups: [buildSquadCup({ contestsCounted: 1 })] });
    const cupOnly = buildSquadYear({ year: 2026, championship: null, cups: [buildSquadCup({}, { position: 2, tied: true, displayPosition: 'T2' })] });
    const past = buildSquadYear({
      year: 2025,
      isOver: true,
      championship: buildSquadChampionship({ isOver: true, squadCount: 12 }),
      cups: [buildSquadCup({ name: '2025 NFL Cup', status: 'CROWNED' }, { trophy: 'CHAMPION' })],
    });
    expect(squadYearsPlaced([empty, cupOnly, past]).map((row) => row.year)).toEqual([2026, 2025]);
    expect(describeSquadYearLine(cupOnly)).toEqual({ title: '2026 so far', detail: '2026 PGA Tour Cup T2' });
    expect(describeSquadYearLine(past)).toEqual({ title: '2025', detail: 'Championship 2nd of 12 · 2025 NFL Cup champion' });
  });

  it('words each cup trophy on the year line as one sentence with the cup name, never a lowercased label', () => {
    const line = (trophy: 'CHAMPION' | 'RUNNER_UP' | 'THIRD') =>
      describeSquadYearLine(buildSquadYear({ year: 2025, isOver: true, championship: null, cups: [buildSquadCup({ name: '2025 NFL Cup', status: 'CROWNED' }, { trophy })] })).detail;
    expect(line('CHAMPION')).toBe('2025 NFL Cup champion');
    expect(line('RUNNER_UP')).toBe('2025 NFL Cup runner-up');
    expect(line('THIRD')).toBe('2025 NFL Cup 3rd place');
  });

  it('leaves out a year and a cup in which the squad has a 0-point row it never placed in', () => {
    const unplaced = { contestsCounted: 0, points: 0, position: 3, tied: true, displayPosition: 'T3' };
    const noResults = buildSquadYear({ year: 2026, championship: buildSquadChampionship({}, { played: 0 }), cups: [buildSquadCup({ name: '2026 NFL Cup' }, unplaced)] });
    const championshipOnly = buildSquadYear({
      year: 2025,
      isOver: true,
      championship: buildSquadChampionship({ isOver: true, squadCount: 12 }),
      cups: [buildSquadCup({ name: '2025 NFL Cup', status: 'CROWNED' }, unplaced)],
    });
    expect(squadYearsPlaced([noResults, championshipOnly]).map((row) => row.year)).toEqual([2025]);
    expect(describeSquadYearLine(championshipOnly)).toEqual({ title: '2025', detail: 'Championship 2nd of 12' });
  });
});
