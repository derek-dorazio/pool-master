/**
 * The NCAA women's ice hockey tournament's first round and seats, which the women's hockey first
 * round migration seeds (#3695), against real Postgres: five national seeds, three first-round
 * play-in games of unseeded teams whose winners fill the quarterfinals' unseeded seats opposite
 * seeds 1, 3 and 2, seed 4 against seed 5, the bracket that makes, and each Season's copy. No mocks.
 */
import { expect } from '@jest/globals';
import { bracketFromSeats, PlayInLinkTargetKind, playInSeedOf, SlotKind, type PlayInLink } from '@poolmaster/shared/domain';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { kindDefinitionOf } from '../../support/slot-kind-definitions';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** The league's reference row, which the baseline migration seeds. */
const NCAA_WOMENS_HOCKEY = 'b195b4bc-9275-49fa-9442-5c2c651ca317';

async function postseason() {
  return getPrisma().sportLeagueCompetition.findUniqueOrThrow({
    where: { sportLeagueId_code: { sportLeagueId: NCAA_WOMENS_HOCKEY, code: 'POSTSEASON' } },
    select: {
      id: true,
      seedGroups: { select: { code: true } },
      slots: {
        select: {
          id: true,
          key: true,
          slotKind: true,
          pairing: true,
          bracketSeats: { select: { id: true, seedGroupId: true, seed: true, matchNumber: true, startingSideNumber: true, seedGroup: { select: { code: true } } } },
          playInLinks: { select: { matchNumber: true, outcome: true, toDefinitionSeatId: true } },
        },
      },
    },
  });
}

type Competition = Awaited<ReturnType<typeof postseason>>;

function seatsOf(competition: Competition) {
  return competition.slots.flatMap((slot) => slot.bracketSeats.map((seat) => ({ seatId: seat.id, slotId: slot.id, seedGroupId: seat.seedGroupId, seed: seat.seed, matchNumber: seat.matchNumber, startingSideNumber: seat.startingSideNumber, participantId: null, teamSetAt: null })));
}

function linksOf(competition: Competition): PlayInLink[] {
  return competition.slots.flatMap((slot) => slot.playInLinks.map((link) => ({
    slotId: slot.id,
    matchNumber: link.matchNumber,
    outcome: link.outcome,
    target: { kind: PlayInLinkTargetKind.SEAT, seatId: link.toDefinitionSeatId ?? '' },
  })));
}

/** Rows in order of their first two columns, as text. */
function byFirst(left: readonly unknown[], right: readonly unknown[]): number {
  return `${String(left[0])}/${String(left[1])}`.localeCompare(`${String(right[0])}/${String(right[1])}`);
}

function slotOf(competition: Competition, slotKind: SlotKind) {
  const slot = competition.slots.find((each) => each.slotKind === slotKind);
  if (slot === undefined) throw new Error(`No ${slotKind} slot.`);
  return slot;
}

describe('the NCAA women\'s hockey tournament\'s first round and seats (#3695)', () => {
  it('has a first-round play-in slot of three matches, each with two unseeded places, beside one national seed group', async () => {
    const competition = await postseason();
    expect(competition.seedGroups.map((group) => group.code)).toEqual(['NATIONAL']);
    expect(competition.slots.map((slot) => slot.slotKind).sort((left, right) => left.localeCompare(right))).toEqual([SlotKind.FINAL, SlotKind.PLAY_IN, SlotKind.QUARTERFINAL, SlotKind.SEMIFINAL]);
    const firstRound = slotOf(competition, SlotKind.PLAY_IN);
    expect(firstRound.key).toBe('PLAY_IN');
    expect(firstRound.bracketSeats.map((seat) => [seat.matchNumber, seat.startingSideNumber, seat.seedGroupId, seat.seed]).sort(byFirst)).toEqual(
      [1, 2, 3].flatMap((match) => [[match, 1, null, null], [match, 2, null, null]]),
    );
  });

  it('seats seeds 1 to 4 on side 1 of the quarterfinals and seed 5 against seed 4, and sends first-round winners 1, 2 and 3 to the unseeded seats opposite seeds 1, 3 and 2', async () => {
    const competition = await postseason();
    const quarterfinal = slotOf(competition, SlotKind.QUARTERFINAL);
    const place = (seat: { matchNumber: number | null; startingSideNumber: number | null }) => `${String(seat.matchNumber)}/${String(seat.startingSideNumber)}`;
    expect(quarterfinal.bracketSeats.map((seat) => [place(seat), seat.seedGroup?.code ?? null, seat.seed]).sort(byFirst)).toEqual([
      ['1/1', 'NATIONAL', 1], ['1/2', null, null], ['2/1', 'NATIONAL', 4], ['2/2', 'NATIONAL', 5],
      ['3/1', 'NATIONAL', 3], ['3/2', null, null], ['4/1', 'NATIONAL', 2], ['4/2', null, null],
    ]);
    const targetOf = new Map(quarterfinal.bracketSeats.map((seat) => [seat.id, place(seat)]));
    expect(slotOf(competition, SlotKind.PLAY_IN).playInLinks.map((link) => [link.matchNumber, link.outcome, targetOf.get(link.toDefinitionSeatId ?? '')]).sort(byFirst)).toEqual([
      [1, 'WINNER', '1/2'], [2, 'WINNER', '3/2'], [3, 'WINNER', '4/2'],
    ]);
  });

  it('reads as one bracket with no shape problem, the 1 and 4 v 5 quarterfinals meeting in one semifinal and the 3 and 2 in the other, and a first-round team plays it with no seed', async () => {
    const competition = await postseason();
    const seats = seatsOf(competition);
    const links = linksOf(competition);
    const { matches, problems } = bracketFromSeats(competition.slots.map((slot) => ({ slotId: slot.id, kindDefinition: kindDefinitionOf(slot.slotKind), pairing: slot.pairing })), seats, links);
    expect(problems).toEqual([]);
    const kindOf = new Map(competition.slots.map((slot) => [slot.id, slot.slotKind]));
    expect(matches.map((match) => kindOf.get(match.slotId))).toEqual([
      SlotKind.QUARTERFINAL, SlotKind.QUARTERFINAL, SlotKind.QUARTERFINAL, SlotKind.QUARTERFINAL,
      SlotKind.SEMIFINAL, SlotKind.SEMIFINAL, SlotKind.FINAL,
      SlotKind.PLAY_IN, SlotKind.PLAY_IN, SlotKind.PLAY_IN,
    ]);
    const quarterfinalId = slotOf(competition, SlotKind.QUARTERFINAL).id;
    expect(matches.filter((match) => kindOf.get(match.slotId) === SlotKind.PLAY_IN).map((match) => [match.matchNumber, match.advancesTo])).toEqual([
      [1, { slotId: quarterfinalId, matchNumber: 1, sideNumber: 2 }], [2, { slotId: quarterfinalId, matchNumber: 3, sideNumber: 2 }], [3, { slotId: quarterfinalId, matchNumber: 4, sideNumber: 2 }],
    ]);
    const semifinalId = slotOf(competition, SlotKind.SEMIFINAL).id;
    expect(matches.filter((match) => kindOf.get(match.slotId) === SlotKind.QUARTERFINAL).map((match) => [match.matchNumber, match.advancesTo])).toEqual([
      [1, { slotId: semifinalId, matchNumber: 1, sideNumber: 1 }], [2, { slotId: semifinalId, matchNumber: 1, sideNumber: 2 }],
      [3, { slotId: semifinalId, matchNumber: 2, sideNumber: 1 }], [4, { slotId: semifinalId, matchNumber: 2, sideNumber: 2 }],
    ]);
    const firstRound = seats.filter((seat) => seat.slotId === slotOf(competition, SlotKind.PLAY_IN).id);
    expect(firstRound.map((seat) => playInSeedOf(seat, seats, links))).toEqual(firstRound.map(() => null));
  });
});

describe('each Season\'s copy of the NCAA women\'s hockey first round (#3695)', () => {
  it('gives every real Season a first-round slot and copies its 14 seats, with no team, and its three links to the same Season\'s quarterfinal seats', async () => {
    const prisma = getPrisma();
    const seasons = await prisma.sportLeagueSeason.findMany({ where: { sportLeagueId: NCAA_WOMENS_HOCKEY }, select: { id: true } });
    expect(seasons.length).toBeGreaterThan(0);
    for (const { id: sportLeagueSeasonId } of seasons) {
      const slots = await prisma.sportLeagueSeasonCompetitionSlot.findMany({ where: { sportLeagueSeasonId, isTestData: false, definition: { slotKind: SlotKind.PLAY_IN } }, select: { id: true, status: true } });
      expect(slots.map((slot) => slot.status)).toEqual(['SCHEDULED']);
      const seats = await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findMany({ where: { sportLeagueSeasonId, isTestData: false }, select: { id: true, seed: true, seasonTeamId: true } });
      expect([seats.length, seats.filter((seat) => seat.seed === null).length, seats.filter((seat) => seat.seasonTeamId !== null).length]).toEqual([14, 9, 0]);
      const links = await prisma.sportLeagueSeasonCompetitionPlayInLink.findMany({ where: { seasonSlotId: slots[0]?.id }, select: { toSeasonSeatId: true } });
      const seatIds = new Set(seats.map((seat) => seat.id));
      expect(links.map((link) => seatIds.has(link.toSeasonSeatId ?? ''))).toEqual([true, true, true]);
    }
  });
});
