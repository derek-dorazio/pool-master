/**
 * NCAA Men's Basketball's conference tournaments, which the conference tournaments migration seeds
 * (13c, #2155), against real Postgres: the ACC, Big 12, Big East, Big Ten and SEC tournaments, each
 * its conference's, its field from its seats, its rounds placed by date window, its seeds' starting
 * seats with byes and play-in links read as one bracket by the generic rule, each Season's copy, and
 * its three bracket templates. No mocks.
 */
import { expect } from '@jest/globals';
import { bracketFromSeats, PlayInLinkTargetKind, SlotKind, type PlayInLink, type SeatedBracketMatch } from '@poolmaster/shared/domain';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { kindDefinitionOf } from '../../support/slot-kind-definitions';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** NCAA Men's Basketball's reference row, which the baseline migration seeds. */
const NCAAMB = '4d18eb42-0049-425e-a8f2-2122324123fc';

/** Each tournament's code and the code of the conference it is. */
const TOURNAMENTS = [
  ['ACC_TOURNAMENT', 'ACC'],
  ['BIG_12_TOURNAMENT', 'BIG_12'],
  ['BIG_EAST_TOURNAMENT', 'BIG_EAST'],
  ['BIG_TEN_TOURNAMENT', 'BIG_TEN'],
  ['SEC_TOURNAMENT', 'SEC'],
] as const;

async function tournament(code: string) {
  return getPrisma().sportLeagueCompetition.findUniqueOrThrow({
    where: { sportLeagueId_code: { sportLeagueId: NCAAMB, code } },
    select: {
      id: true,
      name: true,
      leaguePhase: true,
      fieldSource: true,
      eventGrouping: true,
      conference: { select: { code: true } },
      seedGroups: { select: { conference: { select: { code: true } }, namedPerSeason: true } },
      slots: {
        select: {
          id: true,
          key: true,
          slotKind: true,
          pairing: true,
          awardsTrophy: true,
          squaresEligible: true,
          periodUnit: true,
          periodCount: true,
          isNeutralSite: true,
          bracketSeats: { select: { id: true, seedGroupId: true, seed: true, matchNumber: true, startingSideNumber: true } },
          playInLinks: { select: { matchNumber: true, outcome: true, toDefinitionSeatId: true, toMatchNumber: true, toSideNumber: true } },
          providerMappings: { select: { matchType: true, providerValue: true, sportLeagueProviderMapping: { select: { providerLeague: { select: { code: true } } } } } },
        },
      },
    },
  });
}

/** The tournament's bracket from its definition seats and play-in links, as the generic rule reads it. */
async function bracketOf(code: string) {
  const { slots } = await tournament(code);
  const links: PlayInLink[] = slots.flatMap((slot) => slot.playInLinks.map((link) => ({
    slotId: slot.id,
    matchNumber: link.matchNumber,
    outcome: link.outcome,
    target: link.toDefinitionSeatId === null
      ? { kind: PlayInLinkTargetKind.SIDE, matchNumber: link.toMatchNumber ?? 0, sideNumber: link.toSideNumber ?? 0 }
      : { kind: PlayInLinkTargetKind.SEAT, seatId: link.toDefinitionSeatId },
  })));
  const bracket = bracketFromSeats(
    slots.map((slot) => ({ slotId: slot.id, kindDefinition: kindDefinitionOf(slot.slotKind), pairing: slot.pairing })),
    slots.flatMap((slot) => slot.bracketSeats.map(({ id, ...seat }) => ({ ...seat, seatId: id, slotId: slot.id, participantId: null, teamSetAt: null }))),
    links,
  );
  const keyOf = new Map(slots.map((slot) => [slot.id, slot.key] as const));
  return { ...bracket, keyOf, slots, links };
}

/**
 * Each match's seeds by slot key: a side a winner fills is 'W'; a side a play-in winner fills
 * shows the seed of the seat it fills, as the generic rule seats it.
 */
function pairings(matches: readonly SeatedBracketMatch[], keyOf: ReadonlyMap<string, string>, key: string) {
  return matches
    .filter((match) => keyOf.get(match.slotId) === key)
    .sort((left, right) => left.matchNumber - right.matchNumber)
    .map((match) => match.sides.map((side) => side.seat?.seed ?? 'W'));
}

describe('the major conference tournaments of NCAA Men\'s Basketball (13c)', () => {
  it.each(TOURNAMENTS)('makes %s its conference\'s one-event competition of the conference postseason, its field from its seats, every round a neutral-site game in two halves placed on BALLDONTLIE by its window, with no squares and the trophy on its final', async (code, conferenceCode) => {
    const competition = await tournament(code);

    expect(competition).toMatchObject({ leaguePhase: 'POSTSEASON_CONFERENCE', fieldSource: 'SEATS', eventGrouping: 'ONE_EVENT', conference: { code: conferenceCode } });
    expect(competition.seedGroups).toEqual([{ conference: { code: conferenceCode }, namedPerSeason: false }]);
    for (const slot of competition.slots) {
      expect(slot).toMatchObject({ squaresEligible: false, periodUnit: 'HALF', periodCount: 2, isNeutralSite: true, awardsTrophy: slot.slotKind === SlotKind.FINAL });
      expect(slot.providerMappings).toEqual([{ matchType: 'DATE_WINDOW', providerValue: null, sportLeagueProviderMapping: { providerLeague: { code: 'ncaab' } } }]);
    }
  });

  it.each(TOURNAMENTS)('reads %s as one bracket with no shape problem, ending in one final', async (code) => {
    const { matches, problems, keyOf } = await bracketOf(code);

    expect(problems).toEqual([]);
    expect(matches.filter((match) => match.advancesTo === null && keyOf.get(match.slotId)?.endsWith('_FINAL'))).toHaveLength(1);
  });

  it('seats the Big East\'s 11 teams as its published bracket does: 8-9, 7-10 and 6-11 play first, each winner taking the quarterfinal seat of the better seed it played for', async () => {
    const { matches, keyOf } = await bracketOf('BIG_EAST_TOURNAMENT');

    expect(pairings(matches, keyOf, 'BIG_EAST_FIRST_ROUND')).toEqual([[8, 9], [7, 10], [6, 11]]);
    expect(pairings(matches, keyOf, 'BIG_EAST_QUARTERFINAL')).toEqual([[1, 8], [4, 5], [2, 7], [3, 6]]);
    expect(pairings(matches, keyOf, 'BIG_EAST_SEMIFINAL')).toEqual([['W', 'W'], ['W', 'W']]);
  });

  it('seats the ACC\'s 15 teams with the top four waiting for the quarterfinals and seeds 5 to 9 for the second round', async () => {
    const { matches, keyOf } = await bracketOf('ACC_TOURNAMENT');

    expect(pairings(matches, keyOf, 'ACC_FIRST_ROUND')).toEqual([[12, 13], [10, 15], [11, 14]]);
    expect(pairings(matches, keyOf, 'ACC_SECOND_ROUND')).toEqual([[8, 9], [5, 12], [7, 10], [6, 11]]);
    expect(pairings(matches, keyOf, 'ACC_QUARTERFINAL')).toEqual([[1, 'W'], [4, 'W'], [2, 'W'], [3, 'W']]);
  });

  it('seats the Big Ten\'s 18 teams with byes of three, two and one round, as its published bracket does', async () => {
    const { matches, keyOf } = await bracketOf('BIG_TEN_TOURNAMENT');

    expect(pairings(matches, keyOf, 'BIG_TEN_FIRST_ROUND')).toEqual([[16, 17], [15, 18]]);
    expect(pairings(matches, keyOf, 'BIG_TEN_SECOND_ROUND')).toEqual([[9, 16], [12, 13], [10, 15], [11, 14]]);
    expect(pairings(matches, keyOf, 'BIG_TEN_THIRD_ROUND')).toEqual([[8, 'W'], [5, 'W'], [7, 'W'], [6, 'W']]);
    expect(pairings(matches, keyOf, 'BIG_TEN_QUARTERFINAL')).toEqual([[1, 'W'], [4, 'W'], [2, 'W'], [3, 'W']]);
  });

  it.each(['BIG_12', 'SEC'])('seats the %s tournament\'s 16 teams with the top four waiting two rounds and seeds 5 to 8 one, with no play-in', async (prefix) => {
    const { matches, keyOf, links } = await bracketOf(`${prefix}_TOURNAMENT`);

    expect(links).toEqual([]);
    expect(pairings(matches, keyOf, `${prefix}_FIRST_ROUND`)).toEqual([[9, 16], [12, 13], [10, 15], [11, 14]]);
    expect(pairings(matches, keyOf, `${prefix}_SECOND_ROUND`)).toEqual([[8, 'W'], [5, 'W'], [7, 'W'], [6, 'W']]);
    expect(pairings(matches, keyOf, `${prefix}_QUARTERFINAL`)).toEqual([[1, 'W'], [4, 'W'], [2, 'W'], [3, 'W']]);
  });

  it('sends a bye seed\'s path through the earlier round\'s winner by the generic rule: the SEC\'s first-round 9-16 winner meets seed 8, whose winner meets seed 1', async () => {
    const { matches, keyOf } = await bracketOf('SEC_TOURNAMENT');
    const at = (key: string, matchNumber: number) => matches.find((match) => keyOf.get(match.slotId) === key && match.matchNumber === matchNumber);

    expect(at('SEC_FIRST_ROUND', 1)?.advancesTo).toMatchObject({ matchNumber: 1, sideNumber: 2 });
    expect(keyOf.get(at('SEC_FIRST_ROUND', 1)?.advancesTo?.slotId ?? '')).toBe('SEC_SECOND_ROUND');
    expect(keyOf.get(at('SEC_SECOND_ROUND', 1)?.advancesTo?.slotId ?? '')).toBe('SEC_QUARTERFINAL');
    expect(at('SEC_SECOND_ROUND', 1)?.advancesTo).toMatchObject({ matchNumber: 1, sideNumber: 2 });
  });

  it('gives each Season of the league a real slot of every round with a copy of its seats, no team yet, and of its play-in links, and the 2026-27 Season tentative windows a day a round that never overlap', async () => {
    const prisma = getPrisma();
    const codes = TOURNAMENTS.map(([code]) => code);
    const seasonSlots = await prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { sportLeagueId: NCAAMB, isTestData: false, seasonCompetition: { competition: { code: { in: codes } } } },
      select: {
        windowStartsAt: true,
        windowEndsAt: true,
        windowStatus: true,
        season: { select: { championshipYear: true } },
        definition: { select: { key: true, sportLeagueCompetitionId: true, _count: { select: { bracketSeats: true, playInLinks: true } } } },
        bracketSeats: { select: { seasonTeamId: true } },
        playInLinks: { select: { definitionLinkId: true } },
      },
    });
    expect(seasonSlots.length).toBeGreaterThan(0);
    for (const slot of seasonSlots) {
      expect([slot.bracketSeats.length, slot.playInLinks.length]).toEqual([slot.definition._count.bracketSeats, slot.definition._count.playInLinks]);
      expect(slot.bracketSeats.every((seat) => seat.seasonTeamId === null)).toBe(true);
    }
    const windowed = seasonSlots.filter((slot) => slot.season.championshipYear === 2027);
    expect(windowed).toHaveLength(25);
    for (const slot of windowed) expect([slot.windowStatus, (slot.windowEndsAt?.getTime() ?? 0) - (slot.windowStartsAt?.getTime() ?? 0)]).toEqual(['TENTATIVE', 24 * 60 * 60 * 1000]);
    for (const competitionId of new Set(windowed.map((slot) => slot.definition.sportLeagueCompetitionId))) {
      const starts = windowed.filter((slot) => slot.definition.sportLeagueCompetitionId === competitionId).map((slot) => slot.windowStartsAt?.getTime());
      expect(new Set(starts).size).toBe(starts.length);
    }
  });

  it.each(TOURNAMENTS)('offers %s Straight up, Escalating and Full brackets over its rounds after any play-in, none the league\'s default, which stays the NCAA Tournament\'s', async (code) => {
    const competition = await tournament(code);
    const templates = await getPrisma().contestConfigTemplate.findMany({
      where: { sportLeagueId: NCAAMB, slots: { some: { definition: { sportLeagueCompetitionId: competition.id } } } },
      select: { contestType: true, isDefault: true, coverageMode: true, slots: { select: { definition: { select: { slotKind: true } } } }, scoringConfiguration: { select: { gamePoints: { select: { roundMultiplier: true, upsetBonusPerSeed: true } } } } },
    });

    expect(templates.map((template) => [template.contestType, template.isDefault, template.coverageMode])).toEqual([
      ['BRACKET', false, 'ALL_LISTED'], ['BRACKET', false, 'ALL_LISTED'], ['BRACKET', false, 'ALL_LISTED'],
    ]);
    const scoring = templates.map(({ scoringConfiguration: { gamePoints } }) => `${String(gamePoints?.roundMultiplier)}x +${String(gamePoints?.upsetBonusPerSeed)}`);
    expect(scoring.sort((left, right) => left.localeCompare(right))).toEqual(['1x +0', '2x +0', '2x +1']);
    const rounds = competition.slots.filter((slot) => slot.slotKind !== SlotKind.PLAY_IN).length;
    for (const template of templates) {
      expect(template.slots).toHaveLength(rounds);
      expect(template.slots.some((listed) => listed.definition.slotKind === SlotKind.PLAY_IN)).toBe(false);
    }
    const defaults = await getPrisma().contestConfigTemplate.findMany({ where: { sportLeagueId: NCAAMB, contestType: 'BRACKET', isDefault: true }, select: { templateKey: true } });
    expect(defaults).toEqual([{ templateKey: 'ncaa-men-bracket-doubling-upset-bonus' }]);
  });
});
