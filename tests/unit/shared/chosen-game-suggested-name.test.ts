/** The contest name suggested for a contest played on one chosen Game (`chosenGameChoicesOf`, #4681). */
import { chosenGameChoicesOf, ContestType, LeaguePhase, MatchFormat, SeriesFormat, SlotKind, TemplateCoverageMode, type SquaresGameChoice } from '@poolmaster/shared/domain';
import { expectDefined } from '../../support/expect-defined';
import { legacyMatch } from '../../support/match-sides';
import { roundSlot } from '../../support/round-slots';

const TEAM_NAMES = new Map([['bills', 'Buffalo Bills'], ['chiefs', 'Kansas City Chiefs'], ['ravens', 'Baltimore Ravens'], ['texans', 'Houston Texans']]);

function gameOf({ slotKind = SlotKind.QUARTERFINAL, away = 'bills', home = 'chiefs', isNeutralSite = false, gameNumber = 1 }: {
  slotKind?: SlotKind; away?: string | null; home?: string | null; isNeutralSite?: boolean; gameNumber?: number;
} = {}): SquaresGameChoice {
  const match = legacyMatch({ id: 'match-1', slot: roundSlot(slotKind), awaySportEventParticipantId: away, homeSportEventParticipantId: home, isNeutralSite });
  return { match, game: { ...expectDefined(match.games[0]), gameNumber } };
}

function nameOf(choice: SquaresGameChoice, { slotName = 'Wild Card', teamNames = TEAM_NAMES }: { slotName?: string; teamNames?: ReadonlyMap<string, string> } = {}) {
  const { slot } = choice.match;
  const place = { key: 'ROUND', slotKind: slot.slotKind, weekNumber: null, phase: LeaguePhase.POSTSEASON, competitionOrderIndex: 0 };
  const listed = { ...place, id: slot.slotDefinitionId, name: slotName, sportLeagueCompetitionId: 'competition-1', competitionCode: 'PLAYOFFS', matchFormat: MatchFormat.HEAD_TO_HEAD, seriesFormat: SeriesFormat.SINGLE_GAME, canEndTied: false, periods: null };
  const coverable = [{
    ...place, id: slot.seasonSlotId, slotDefinitionId: slot.slotDefinitionId, seasonCompetitionId: 'season-competition-1', sportEventId: 'event-1',
    isTestData: false, startsAt: null, name: slotName, label: null,
  }];
  const template = { id: 'template-1', contestType: ContestType.SQUARES, coverageMode: TemplateCoverageMode.ONE_SLOT, slots: [listed] };
  const { games } = chosenGameChoicesOf({ template, sportEventId: 'event-1', coverable, contests: [], games: [choice], teamNames });
  return expectDefined(games[0]).suggestedName;
}

describe('chosenGameChoicesOf: the contest name each Game suggests', () => {
  it('names two games of one round by their teams, so two contests there never get the same name', () => {
    expect([nameOf(gameOf()), nameOf(gameOf({ away: 'ravens', home: 'texans' }))])
      .toEqual(['Buffalo Bills at Kansas City Chiefs Squares', 'Baltimore Ravens at Houston Texans Squares']);
  });

  it.each([
    ['joins the teams by "vs" at a neutral site', gameOf({ isNeutralSite: true }), 'Wild Card', 'Buffalo Bills vs Kansas City Chiefs Squares'],
    ['keeps the final\'s own name though its teams are known', gameOf({ slotKind: SlotKind.FINAL, isNeutralSite: true }), 'Super Bowl', 'Super Bowl Squares'],
    ['keeps the round\'s name while one team is not known yet', gameOf({ home: null }), 'Wild Card', 'Wild Card Squares'],
    ['keeps the round\'s name for a team the field no longer names', gameOf({ home: 'gone' }), 'Wild Card', 'Wild Card Squares'],
    ['adds the number of a later game of a series', gameOf({ gameNumber: 2 }), 'Wild Card', 'Buffalo Bills at Kansas City Chiefs, Game 2 Squares'],
    ['adds the number of a later game of a final played as a series', gameOf({ slotKind: SlotKind.FINAL, gameNumber: 3 }), 'NBA Finals', 'NBA Finals, Game 3 Squares'],
  ])('%s', (_what, choice, slotName, expected) => {
    expect(nameOf(choice, { slotName })).toBe(expected);
  });

  it('falls back to the round\'s name when the teams\' names make one longer than a contest\'s may be', () => {
    const long = new Map([['bills', 'A'.repeat(60)], ['chiefs', 'B'.repeat(60)]]);

    expect(nameOf(gameOf(), { teamNames: long })).toBe('Wild Card Squares');
  });
});
