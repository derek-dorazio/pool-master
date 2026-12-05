/**
 * Perpetual trophies (#874, #2024): one per contest setup a league runs again Season after
 * Season, keyed by its template (and, for a one-slot setup, the slot definitions it covers), with
 * a plate per Season naming its winners.
 */
import { ContestType, TemplateCoverageMode, type SettledContestSquadFinish } from '@poolmaster/shared/domain';
import { buildPerpetualTrophies, trophyKeyOf } from '../../../packages/core-api/src/modules/history/perpetual-trophies';
import { buildTrophyContest as contest } from '../../support/in-memory-championship';

function win(contestId: string, squadId: string, place = 1): SettledContestSquadFinish {
  return {
    leagueId: 'league',
    championshipYear: 2025,
    squadId,
    contestId,
    place,
    tiedCount: 1,
    rankedEntryCount: 8,
    settledAt: new Date('2025-04-14T00:00:00.000Z'),
  };
}

/** A trophy as `[name, [seasonName, contestIds, winners][]]`. */
function shape(trophies: ReturnType<typeof buildPerpetualTrophies>) {
  return trophies.map((trophy) => [trophy.name, trophy.plates.map((plate) => [plate.seasonName, plate.contestIds, plate.winnerSquadIds])]);
}

const memorial = { slotDefinitions: [{ id: 'memorial', name: 'Memorial', awardsTrophy: true }] };
const week = { slotDefinitions: [{ id: 'week-1', name: 'Week 1', awardsTrophy: false }] };

describe('perpetual trophy key', () => {
  it('keys a one-slot contest by its template and the sorted slot definitions it covers', () => {
    expect(trophyKeyOf(contest('a', 2025, { slotDefinitions: [
      { id: 'open', name: null, awardsTrophy: true },
      { id: 'masters', name: null, awardsTrophy: true },
    ] }))).toEqual({ templateId: 'masters-tiered', slotDefinitionIds: ['masters', 'open'] });
  });

  it('keys a bracket and a season-long pool by their template alone', () => {
    expect(trophyKeyOf(contest('a', 2025, { templateId: 'bracket', coverageMode: TemplateCoverageMode.ALL_LISTED, slotDefinitions: [] })))
      .toEqual({ templateId: 'bracket', slotDefinitionIds: [] });
    expect(trophyKeyOf(contest('b', 2025, { templateId: 'season', coverageMode: TemplateCoverageMode.FROM_SLOT, ...week })))
      .toEqual({ templateId: 'season', slotDefinitionIds: [] });
  });

  it('gives no trophy to a one-slot contest on a week, or one covering no slot', () => {
    expect(trophyKeyOf(contest('a', 2025, week))).toBeNull();
    expect(trophyKeyOf(contest('b', 2025, { slotDefinitions: [] }))).toBeNull();
  });
});

describe('perpetual trophies', () => {
  it('names a plate per Season newest first, with every 1st place squad on a tie', () => {
    const trophies = buildPerpetualTrophies(
      [contest('masters-2024', 2024), contest('masters-2025', 2025)],
      [win('masters-2024', 'eagles'), win('masters-2024', 'birdies'), win('masters-2025', 'bogeys'), win('masters-2025', 'eagles', 2)],
    );

    expect(shape(trophies)).toEqual([
      ['Masters Tiered', [['2025', ['masters-2025'], ['bogeys']], ['2024', ['masters-2024'], ['eagles', 'birdies']]]],
    ]);
  });

  it('shows a trophy from its first Season', () => {
    expect(shape(buildPerpetualTrophies([contest('masters-2025', 2025)], []))).toEqual([['Masters Tiered', [['2025', ['masters-2025'], []]]]]);
  });

  it('keeps two majors on the same template as two trophies', () => {
    const trophies = buildPerpetualTrophies([contest('masters', 2025), contest('memorial', 2025, memorial)], []);

    expect(trophies.map((trophy) => [trophy.name, trophy.slotDefinitionIds])).toEqual([
      ['Masters Tiered', ['masters']],
      ['Memorial Tiered', ['memorial']],
    ]);
  });

  it('puts two runs of a setup in one Season on one plate, the one completed last first, with both winners', () => {
    const trophies = buildPerpetualTrophies([
      contest('early', 2025, { completedAt: new Date('2025-04-10T00:00:00.000Z') }),
      contest('late', 2025, { completedAt: new Date('2025-04-20T00:00:00.000Z') }),
    ], [win('early', 'eagles'), win('late', 'birdies'), win('late', 'eagles')]);

    expect(shape(trophies)).toEqual([['Masters Tiered', [['2025', ['late', 'early'], ['birdies', 'eagles']]]]]);
  });

  it('names a bracket by its event and a season-long pool by its sports league', () => {
    const trophies = buildPerpetualTrophies([
      contest('bracket', 2025, { templateId: 'bracket', coverageMode: TemplateCoverageMode.ALL_LISTED, contestType: ContestType.BRACKET, templateName: 'Bracket', slotDefinitions: [], event: { name: 'NFL Playoffs', weekName: null }, sportLeagueName: 'NFL' }),
      contest('season', 2025, { templateId: 'season', coverageMode: TemplateCoverageMode.FROM_SLOT, contestType: ContestType.SURVIVOR, templateName: 'Survivor', slotDefinitions: [], event: null, sportLeagueName: 'NFL' }),
    ], []);

    expect(trophies.map((trophy) => trophy.name)).toEqual(['NFL Playoffs Bracket', 'NFL Survivor']);
  });

  it('gives a squares contest no trophy, as it names no winner in History', () => {
    expect(trophyKeyOf(contest('squares', 2025, { contestType: ContestType.SQUARES }))).toBeNull();
    expect(buildPerpetualTrophies([contest('squares', 2025, { contestType: ContestType.SQUARES })], [win('squares', 'birdies')])).toEqual([]);
  });

  it('names two setups on the same slot by their own setup names, so they never share a name', () => {
    const trophies = buildPerpetualTrophies([
      contest('best-four', 2025, { templateId: 'best-four', templateName: 'Tiered: best 4 count' }),
      contest('top-ten', 2025, { templateId: 'top-ten', templateName: 'Tiered: top 10' }),
    ], []);

    expect(trophies.map((trophy) => trophy.name)).toEqual(['Masters Tiered: best 4 count', 'Masters Tiered: top 10']);
  });

  it('leaves out a contest whose slot awards no trophy', () => {
    expect(buildPerpetualTrophies([contest('week', 2025, week)], [])).toEqual([]);
  });

  it('carries the Season before each plate from the model, so a skipped Season is not assumed', () => {
    const trophies = buildPerpetualTrophies([
      contest('masters-2021', 2021, { previousSeasonId: 'season-2019' }),
      contest('masters-2019', 2019),
    ], []);

    expect(trophies[0]?.plates.map((plate) => [plate.seasonId, plate.previousSeasonId])).toEqual([
      ['season-2021', 'season-2019'],
      ['season-2019', 'season-2018'],
    ]);
  });
});
