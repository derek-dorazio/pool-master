import { StartPrecision } from '@poolmaster/shared/domain';
/**
 * The bracket model migration 034500 seeds (#2182) against real Postgres: each league's seed groups
 * in order, each linked to the conference whose teams it seeds; each postseason's seats
 * by its published format; every Season slot's copy; and a new Season slot copying its seats. No
 * mocks.
 */
import { expect } from '@jest/globals';
import { bracketFromSeats, PlayInLinkTargetKind, SlotKind, type PlayInLink } from '@poolmaster/shared/domain';
import { PrismaSportLeagueSeasonRepository } from '../../../packages/core-api/src/adapters/prisma-sport-league-season-repository';
import { cleanupTestData, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** The reference rows the baseline migration seeds. */
const LEAGUES = {
  nfl: 'f91f2566-1978-4171-a706-ae417c4d601a',
  nba: '09f45f12-11be-43ac-bfa6-70a53f6e0169',
  nhl: 'c024b44e-bb26-42f7-954f-ecdd01a1991d',
  mlb: 'e4d6bcae-cfca-40f3-b9a9-317fed090296',
  wnba: '15d608a9-d556-4a65-9cd9-1093f1a40b61',
  ncaaf: '37b259d2-b681-4ca5-94d4-894d5e9bcc10',
} as const;

/** Each group of a league as `competition/group conference`, in the groups' order. */
async function groupsOf(sportLeagueId: string): Promise<string[]> {
  const groups = await getPrisma().sportLeagueCompetitionSeedGroup.findMany({
    where: { sportLeagueId },
    orderBy: [{ competition: { code: 'asc' } }, { orderIndex: 'asc' }],
    select: { code: true, competition: { select: { code: true } }, conference: { select: { code: true } } },
  });
  return groups.map((group) => `${group.competition.code}/${group.code} ${group.conference?.code ?? '-'}`);
}

describe('postseason seed groups (migration 034500)', () => {
  it('seeds each league\'s postseason groups in order, each linked to the conference it seeds, or none for a league-wide field', async () => {
    expect(await groupsOf(LEAGUES.nfl)).toEqual(['POSTSEASON/AFC AFC', 'POSTSEASON/NFC NFC']);
    expect(await groupsOf(LEAGUES.nba)).toEqual(['POSTSEASON/EAST EAST', 'POSTSEASON/WEST WEST']);
    expect(await groupsOf(LEAGUES.nhl)).toEqual(['POSTSEASON/EAST EAST', 'POSTSEASON/WEST WEST']);
    expect(await groupsOf(LEAGUES.mlb)).toEqual(['POSTSEASON/AL AL', 'POSTSEASON/NL NL']);
    expect(await groupsOf(LEAGUES.wnba)).toEqual(['POSTSEASON/LEAGUE -']);
    expect(await groupsOf(LEAGUES.ncaaf)).toEqual(['CFP/NATIONAL -']);
  });

  it('refuses a second group with a code or an order its competition already has', async () => {
    const prisma = getPrisma();
    const postseason = await prisma.sportLeagueCompetition.findUniqueOrThrow({ where: { sportLeagueId_code: { sportLeagueId: LEAGUES.nfl, code: 'POSTSEASON' } }, select: { id: true } });
    const base = { sportLeagueId: LEAGUES.nfl, sportLeagueCompetitionId: postseason.id, name: 'Test group', description: 'A group this test makes.', namedPerSeason: false };

    await expect(prisma.sportLeagueCompetitionSeedGroup.create({ data: { ...base, code: 'AFC', orderIndex: 99 } })).rejects.toThrow(/Unique constraint/);
    await expect(prisma.sportLeagueCompetitionSeedGroup.create({ data: { ...base, code: 'OTHER', orderIndex: 1 } })).rejects.toThrow(/Unique constraint/);
  });
});

/** Each seat of a league's postseason as `slot group seed @match/side`, or `-` with no match, sorted. */
async function seatsOf(sportLeagueId: string): Promise<string[]> {
  const seats = await getPrisma().sportLeagueCompetitionSlotBracketSeat.findMany({
    where: { slot: { sportLeagueId } },
    select: { seed: true, matchNumber: true, startingSideNumber: true, slot: { select: { key: true } }, seedGroup: { select: { code: true } } },
  });
  return seats
    .map((seat) => `${seat.slot.key} ${seat.seedGroup?.code ?? '-'} ${String(seat.seed)} ${seat.matchNumber === null ? '-' : `@${String(seat.matchNumber)}/${String(seat.startingSideNumber)}`}`)
    .sort((left, right) => left.localeCompare(right));
}

describe('postseason bracket seats (migration 034500)', () => {
  it('seats the NFL\'s wild-card round by seed and leaves each conference\'s 1 seed waiting out the reseeded round with no match', async () => {
    const seats = await seatsOf(LEAGUES.nfl);
    expect(seats).toHaveLength(14);
    expect(seats).toEqual(expect.arrayContaining(['QUARTERFINAL AFC 1 -', 'QUARTERFINAL NFC 1 -', 'ROUND_OF_16 AFC 2 @1/1', 'ROUND_OF_16 AFC 7 @1/2', 'ROUND_OF_16 NFC 5 @6/2']));
  });

  it('seats MLB\'s Wild Card Series 4 v 5 and 3 v 6 in each league, and its 1 and 2 seeds as Division Series byes on the side no winner fills', async () => {
    expect(await seatsOf(LEAGUES.mlb)).toEqual([
      'QUARTERFINAL AL 1 @1/1', 'QUARTERFINAL AL 2 @2/1', 'QUARTERFINAL NL 1 @3/1', 'QUARTERFINAL NL 2 @4/1',
      'ROUND_OF_16 AL 3 @2/1', 'ROUND_OF_16 AL 4 @1/1', 'ROUND_OF_16 AL 5 @1/2', 'ROUND_OF_16 AL 6 @2/2',
      'ROUND_OF_16 NL 3 @4/1', 'ROUND_OF_16 NL 4 @3/1', 'ROUND_OF_16 NL 5 @3/2', 'ROUND_OF_16 NL 6 @4/2',
    ]);
  });

  it('seats each NHL conference\'s first round by bracket position 1 v 8, 4 v 5, 3 v 6, 2 v 7, every seat on a match', async () => {
    const seats = await seatsOf(LEAGUES.nhl);
    expect(seats).toHaveLength(16);
    expect(seats.filter((seat) => seat.endsWith(' -'))).toEqual([]);
    expect(seats.filter((seat) => seat.includes(' EAST '))).toEqual([
      'ROUND_OF_16 EAST 1 @1/1', 'ROUND_OF_16 EAST 2 @4/1', 'ROUND_OF_16 EAST 3 @3/1', 'ROUND_OF_16 EAST 4 @2/1',
      'ROUND_OF_16 EAST 5 @2/2', 'ROUND_OF_16 EAST 6 @3/2', 'ROUND_OF_16 EAST 7 @4/2', 'ROUND_OF_16 EAST 8 @1/2',
    ]);
  });

  it('seats the NBA\'s, the WNBA\'s and the CFP\'s first rounds in bracket order, the CFP\'s top four as quarterfinal byes', async () => {
    // The play-in's eight seats are the play-in links migration's (10h.2h).
    expect((await seatsOf(LEAGUES.nba)).filter((seat) => !seat.startsWith('PLAY_IN '))).toHaveLength(16);
    expect((await seatsOf(LEAGUES.wnba)).filter((seat) => seat.includes('@1/') || seat.includes('@2/'))).toEqual([
      'QUARTERFINAL LEAGUE 1 @1/1', 'QUARTERFINAL LEAGUE 4 @2/1', 'QUARTERFINAL LEAGUE 5 @2/2', 'QUARTERFINAL LEAGUE 8 @1/2',
    ]);
    expect((await seatsOf(LEAGUES.ncaaf)).filter((seat) => seat.startsWith('QUARTERFINAL'))).toEqual([
      'QUARTERFINAL NATIONAL 1 @1/1', 'QUARTERFINAL NATIONAL 2 @4/1', 'QUARTERFINAL NATIONAL 3 @3/1', 'QUARTERFINAL NATIONAL 4 @2/1',
    ]);
  });

  it('gives every Season slot of a seated definition a copy of each of its seats, with no team yet', async () => {
    const prisma = getPrisma();
    const seasonSlots = await prisma.sportLeagueSeasonCompetitionSlot.findMany({
      where: { isTestData: false, definition: { bracketSeats: { some: {} } } },
      select: { _count: { select: { bracketSeats: true } }, definition: { select: { _count: { select: { bracketSeats: true } } } } },
    });
    expect(seasonSlots.length).toBeGreaterThan(0);
    expect(seasonSlots.filter((slot) => slot._count.bracketSeats !== slot.definition._count.bracketSeats)).toEqual([]);
    expect(await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.count({ where: { seasonTeamId: { not: null } } })).toBe(0);
  });

  it('copies a definition\'s seats onto a Season slot made for it, as they stand on the definition', async () => {
    const prisma = getPrisma();
    const definition = await prisma.sportLeagueCompetitionSlot.findUniqueOrThrow({ where: { sportLeagueId_key: { sportLeagueId: LEAGUES.mlb, key: 'QUARTERFINAL' } }, select: { id: true } });
    const season = await prisma.sportLeagueSeasonCompetitionSlot.findFirstOrThrow({ where: { sportLeagueCompetitionSlotId: definition.id }, select: { sportLeagueSeasonId: true } });
    const created = await new PrismaSportLeagueSeasonRepository(getAppPrisma()).createTestSlot({
      sportLeagueId: LEAGUES.mlb, sportLeagueSeasonId: season.sportLeagueSeasonId, slotDefinitionId: definition.id, label: 'Bracket seats', start: { at: new Date('2026-10-01T00:00:00.000Z'), precision: StartPrecision.DATE_TIME }, end: null,
    });
    if (created.outcome !== 'CREATED') throw new Error(`Expected CREATED, got ${created.outcome}`);
    try {
      const copies = await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findMany({
        where: { sportLeagueSeasonCompetitionSlotId: created.slot.id },
        select: { seed: true, matchNumber: true, startingSideNumber: true, seasonTeamId: true, seedGroup: { select: { code: true } } },
        orderBy: { matchNumber: 'asc' },
      });
      expect(copies).toEqual([
        { seed: 1, matchNumber: 1, startingSideNumber: 1, seasonTeamId: null, seedGroup: { code: 'AL' } },
        { seed: 2, matchNumber: 2, startingSideNumber: 1, seasonTeamId: null, seedGroup: { code: 'AL' } },
        { seed: 1, matchNumber: 3, startingSideNumber: 1, seasonTeamId: null, seedGroup: { code: 'NL' } },
        { seed: 2, matchNumber: 4, startingSideNumber: 1, seasonTeamId: null, seedGroup: { code: 'NL' } },
      ]);
    } finally {
      await prisma.sportLeagueSeasonCompetitionSlot.delete({ where: { id: created.slot.id } });
    }
  });

  it('refuses a seat that names its match without a side', async () => {
    const prisma = getPrisma();
    const seat = await prisma.sportLeagueCompetitionSlotBracketSeat.findFirstOrThrow({ where: { slot: { sportLeagueId: LEAGUES.wnba } }, select: { id: true } });
    await expect(prisma.sportLeagueCompetitionSlotBracketSeat.update({ where: { id: seat.id }, data: { startingSideNumber: null } }))
      .rejects.toThrow(/sport_league_competition_slot_bracket_seats_match_and_side/);
  });
});


describe('every seeded postseason reads as a bracket (#2182)', () => {
  it('builds each league\'s bracket from its seats with no shape problem, the final going nowhere', async () => {
    const prisma = getPrisma();
    const competitions = await prisma.sportLeagueCompetition.findMany({
      // A competition whose bracket is seated: one with seed groups but no seats (a draw's quarters) has none to read.
      where: { slots: { some: { bracketSeats: { some: {} } } } },
      select: {
        code: true,
        sportLeagueId: true,
        slots: {
          select: {
            id: true, slotKind: true, pairing: true,
            bracketSeats: { select: { id: true, seedGroupId: true, seed: true, matchNumber: true, startingSideNumber: true } },
            playInLinks: { select: { matchNumber: true, outcome: true, toDefinitionSeatId: true, toMatchNumber: true, toSideNumber: true } },
          },
        },
      },
    });
    // The six of 034500, the NCAA men's and women's tournaments (042600), the World Cup (043800) and
    // the five men's conference tournaments (#2155), whose opening rounds feed seats by play-in links,
    // the MLS Cup playoffs (#3693), whose Wild Cards feed Round One by play-in links, and the NCAA
    // men's and women's soccer tournaments (#3695), whose first rounds hold unseeded seats, and the
    // NCAA women's hockey tournament (#3695), whose first round feeds unseeded quarterfinal seats,
    // and the NWSL playoffs, the NCAA men's hockey tournament, the Euro and the Copa América
    // (#3693 part 2), the Euro's third-placed seats taking their group each Season.
    expect(competitions).toHaveLength(22);
    for (const competition of competitions) {
      const slots = competition.slots.map((each) => ({ slotId: each.id, slotKind: each.slotKind, pairing: each.pairing }));
      const seats = competition.slots.flatMap((each) => each.bracketSeats.map(({ id, ...seat }) => ({ ...seat, seatId: id, slotId: each.id, participantId: null, teamSetAt: null })));
      const links: PlayInLink[] = competition.slots.flatMap((each) => each.playInLinks.map((link) => ({
        slotId: each.id,
        matchNumber: link.matchNumber,
        outcome: link.outcome,
        target: link.toDefinitionSeatId === null
          ? { kind: PlayInLinkTargetKind.SIDE, matchNumber: link.toMatchNumber ?? 0, sideNumber: link.toSideNumber ?? 0 }
          : { kind: PlayInLinkTargetKind.SEAT, seatId: link.toDefinitionSeatId },
      })));
      const { matches, problems } = bracketFromSeats(slots, seats, links);
      expect({ league: competition.sportLeagueId, problems }).toEqual({ league: competition.sportLeagueId, problems: [] });
      expect({ league: competition.sportLeagueId, finals: matches.filter((match) => match.slotId === slots.find((each) => each.slotKind === SlotKind.FINAL)?.slotId).length }).toEqual({ league: competition.sportLeagueId, finals: 1 });
    }
  });
});
