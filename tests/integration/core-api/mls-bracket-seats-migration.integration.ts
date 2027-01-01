/**
 * The MLS Cup playoffs' seats and play-in links, which the MLS bracket seats migration seeds (#3693),
 * against real Postgres: each conference's Wild Card, 8 v 9, whose winner fills Round One's seat for
 * the 8 place opposite the 1 seed; Round One's 1 v 8, 4 v 5, 3 v 6 and 2 v 7; the bracket they make
 * with the later rounds, each conference's half kept apart until MLS Cup. No mocks.
 */
import { expect } from '@jest/globals';
import { bracketFromSeats, PlayInLinkTargetKind, PlayInOutcome, SlotKind, type PlayInLink } from '@poolmaster/shared/domain';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { kindDefinitionOf } from '../../support/slot-kind-definitions';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** MLS's reference row, which the baseline migration seeds. */
const MLS = '1d4245e7-27e5-4386-bb2f-fad87ef7b8e5';

async function postseason() {
  return getPrisma().sportLeagueCompetition.findUniqueOrThrow({
    where: { sportLeagueId_code: { sportLeagueId: MLS, code: 'POSTSEASON' } },
    select: {
      slots: {
        select: {
          id: true,
          key: true,
          slotKind: true,
          pairing: true,
          bracketSeats: { select: { id: true, seedGroupId: true, seed: true, matchNumber: true, startingSideNumber: true, seedGroup: { select: { code: true } } } },
          playInLinks: { select: { matchNumber: true, outcome: true, toDefinitionSeatId: true, toMatchNumber: true, toSideNumber: true } },
        },
      },
    },
  });
}

type Slots = Awaited<ReturnType<typeof postseason>>['slots'];

/** A slot's seats as match, side, conference and seed, in bracket order. */
function seatsOf(slots: Slots, slotKind: SlotKind) {
  const slot = slots.find((each) => each.slotKind === slotKind);
  if (slot === undefined) throw new Error(`MLS has no ${slotKind} slot.`);
  return slot.bracketSeats
    .map((seat) => [seat.matchNumber, seat.startingSideNumber, seat.seedGroup?.code ?? null, seat.seed] as const)
    .sort(([leftMatch, leftSide], [rightMatch, rightSide]) => (leftMatch ?? 0) - (rightMatch ?? 0) || (leftSide ?? 0) - (rightSide ?? 0));
}

describe('the MLS Cup playoffs\' seats and Wild Card links (#3693)', () => {
  it('seats each conference\'s 8 and 9 seeds in its Wild Card, the 8 seed on side 1, the East\'s first', async () => {
    expect(seatsOf((await postseason()).slots, SlotKind.PLAY_IN)).toEqual([
      [1, 1, 'EAST', 8], [1, 2, 'EAST', 9],
      [2, 1, 'WEST', 8], [2, 2, 'WEST', 9],
    ]);
  });

  it('seats Round One 1 v 8, 4 v 5, 3 v 6 and 2 v 7 in each conference, the better seed on side 1, the East\'s four matches first', async () => {
    const pairs = [[1, 8], [4, 5], [3, 6], [2, 7]];
    const expected = ['EAST', 'WEST'].flatMap((group, half) => pairs.flatMap(([high, low], index) => [
      [half * 4 + index + 1, 1, group, high],
      [half * 4 + index + 1, 2, group, low],
    ]));
    expect(seatsOf((await postseason()).slots, SlotKind.ROUND_OF_16)).toEqual(expected);
  });

  it('sends each Wild Card\'s winner to its own conference\'s Round One seat for the 8 place, and nothing else from it', async () => {
    const { slots } = await postseason();
    const seatOf = new Map(slots.flatMap((slot) => slot.bracketSeats.map((seat) => [seat.id, [slot.slotKind, seat.seedGroup?.code ?? null, seat.seed]] as const)));
    const playIn = slots.find((slot) => slot.slotKind === SlotKind.PLAY_IN);
    const links = (playIn?.playInLinks ?? [])
      .map((link) => [link.matchNumber, link.outcome, link.toDefinitionSeatId === null ? null : seatOf.get(link.toDefinitionSeatId), link.toMatchNumber, link.toSideNumber] as const)
      .sort(([left], [right]) => left - right);
    expect(links).toEqual([
      [1, PlayInOutcome.WINNER, [SlotKind.ROUND_OF_16, 'EAST', 8], null, null],
      [2, PlayInOutcome.WINNER, [SlotKind.ROUND_OF_16, 'WEST', 8], null, null],
    ]);
  });

  it('reads as one bracket with no shape problem: the 1 seed meets the Wild Card\'s winner, and the conferences meet only in MLS Cup', async () => {
    const { slots } = await postseason();
    const links: PlayInLink[] = slots.flatMap((slot) => slot.playInLinks.map((link) => ({
      slotId: slot.id,
      matchNumber: link.matchNumber,
      outcome: link.outcome,
      target: link.toDefinitionSeatId === null
        ? { kind: PlayInLinkTargetKind.SIDE, matchNumber: link.toMatchNumber ?? 0, sideNumber: link.toSideNumber ?? 0 }
        : { kind: PlayInLinkTargetKind.SEAT, seatId: link.toDefinitionSeatId },
    })));
    const { matches, problems } = bracketFromSeats(
      slots.map((slot) => ({ slotId: slot.id, kindDefinition: kindDefinitionOf(slot.slotKind), pairing: slot.pairing })),
      slots.flatMap((slot) => slot.bracketSeats.map(({ id, seedGroup: _group, ...seat }) => ({ ...seat, seatId: id, slotId: slot.id, participantId: null, teamSetAt: null }))),
      links,
    );
    expect(problems).toEqual([]);
    const groupOf = new Map(slots.flatMap((slot) => slot.bracketSeats.map((seat) => [seat.id, seat.seedGroup?.code ?? null] as const)));
    const slotIdOf = (slotKind: SlotKind) => slots.find((slot) => slot.slotKind === slotKind)?.id;
    const roundOne = matches.filter((match) => match.slotId === slotIdOf(SlotKind.ROUND_OF_16)).sort((left, right) => left.matchNumber - right.matchNumber);
    expect(roundOne.map((match) => [match.matchNumber, match.sides.map((side) => side.seat?.seed ?? null)])).toEqual([
      [1, [1, 8]], [2, [4, 5]], [3, [3, 6]], [4, [2, 7]],
      [5, [1, 8]], [6, [4, 5]], [7, [3, 6]], [8, [2, 7]],
    ]);
    // Each conference's four Round One matches feed its own Conference Semifinals and Final.
    expect(roundOne.map((match) => new Set(match.sides.map((side) => (side.seat === null ? null : groupOf.get(side.seat.seatId)))))).toEqual([
      ...Array.from({ length: 4 }, () => new Set(['EAST'])),
      ...Array.from({ length: 4 }, () => new Set(['WEST'])),
    ]);
    expect(matches.filter((match) => match.slotId === slotIdOf(SlotKind.FINAL))).toHaveLength(1);
  });

  it('gives every Season\'s Wild Card and Round One slot a copy of its seats with no team, and each Wild Card a link to its own Season\'s Round One seat for the 8 place', async () => {
    const seasonSlots = await getPrisma().sportLeagueSeasonCompetitionSlot.findMany({
      where: { sportLeagueId: MLS, isTestData: false, definition: { key: { in: ['PLAY_IN', 'ROUND_OF_16'] } } },
      select: {
        sportLeagueSeasonCompetitionId: true,
        definition: { select: { slotKind: true } },
        bracketSeats: { select: { seasonTeamId: true } },
        playInLinks: { select: { definitionLinkId: true, toSeat: { select: { sportLeagueSeasonCompetitionId: true, seed: true, isTestData: true } } } },
      },
    });
    expect(seasonSlots.length).toBeGreaterThan(0);
    for (const slot of seasonSlots) {
      const playIn = slot.definition.slotKind === SlotKind.PLAY_IN;
      expect([slot.bracketSeats.length, slot.bracketSeats.filter((seat) => seat.seasonTeamId !== null).length]).toEqual([playIn ? 4 : 16, 0]);
      if (!playIn) continue;
      expect(slot.playInLinks.map((link) => [link.definitionLinkId !== null, link.toSeat?.seed, link.toSeat?.isTestData, link.toSeat?.sportLeagueSeasonCompetitionId === slot.sportLeagueSeasonCompetitionId])).toEqual([
        [true, 8, false, true], [true, 8, false, true],
      ]);
    }
  });
});
