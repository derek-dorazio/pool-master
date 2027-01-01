/**
 * The NBA's play-in seats and links, which the play-in links migration seeds (10h.2h, #2369), against
 * real Postgres: each conference's 7 v 8 and 9 v 10 games, the seventh-place game's winner to the
 * conference's seed-7 seat and its loser to the third game, the nine-ten winner to the third game,
 * and the third game's winner to the seed-8 seat; the bracket they make with the main rounds; the
 * play-in code the feed's play-in games are placed by; and every Season slot's copy. No mocks.
 */
import { expect } from '@jest/globals';
import { bracketFromSeats, PlayInLinkTargetKind, PlayInOutcome, SlotKind, StartPrecision, type PlayInLink } from '@poolmaster/shared/domain';
import { fixtureSeasonId } from '../../support/event-edition';
import { createEventOnSlots } from '../../support/slotted-events';
import { testDomainEvents } from '../../support/domain-events';
import { integrationAdapters, asJobUnit, cleanupTestData, getAppPrisma, getPrisma, integrationSeasonSlotDates, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { kindDefinitionOf } from '../../support/slot-kind-definitions';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** The NBA's reference row, which the baseline migration seeds. */
const NBA = '09f45f12-11be-43ac-bfa6-70a53f6e0169';

async function postseason() {
  return getPrisma().sportLeagueCompetition.findUniqueOrThrow({
    where: { sportLeagueId_code: { sportLeagueId: NBA, code: 'POSTSEASON' } },
    select: {
      slots: {
        select: {
          id: true,
          slotKind: true,
          pairing: true,
          bracketSeats: { select: { id: true, seedGroupId: true, seed: true, matchNumber: true, startingSideNumber: true, seedGroup: { select: { code: true } } } },
          playInLinks: { select: { matchNumber: true, outcome: true, toDefinitionSeatId: true, toMatchNumber: true, toSideNumber: true } },
          providerMappings: { select: { matchType: true, providerValue: true, providerSeasonType: true, providerPlace: true } },
        },
      },
    },
  });
}

describe('the NBA\'s play-in seats and links (10h.2h)', () => {
  it('seats seeds 7 v 8 and 9 v 10 of each conference on the play-in, the better seed on side 1, and sends each game\'s winner and loser where the play-in tournament does', async () => {
    const { slots } = await postseason();
    const playIn = slots.find((slot) => slot.slotKind === SlotKind.PLAY_IN);
    if (playIn === undefined) throw new Error('The NBA has no PLAY_IN slot.');
    const seats = playIn.bracketSeats
      .map((seat) => [seat.matchNumber, seat.startingSideNumber, seat.seedGroup?.code, seat.seed] as const)
      .sort(([leftMatch, leftSide], [rightMatch, rightSide]) => (leftMatch ?? 0) - (rightMatch ?? 0) || (leftSide ?? 0) - (rightSide ?? 0));
    expect(seats.map(([match, side, , seed]) => [match, side, seed])).toEqual([[1, 1, 7], [1, 2, 8], [2, 1, 9], [2, 2, 10], [4, 1, 7], [4, 2, 8], [5, 1, 9], [5, 2, 10]]);
    expect(new Set(seats.filter(([match]) => (match ?? 0) <= 2).map(([, , group]) => group)).size).toBe(1);
    expect(new Set(seats.filter(([match]) => (match ?? 0) >= 4).map(([, , group]) => group)).size).toBe(1);

    const seedOf = new Map(slots.flatMap((slot) => slot.bracketSeats.map((seat) => [seat.id, seat.seed] as const)));
    const links = playIn.playInLinks
      .map((link) => [link.matchNumber, link.outcome, link.toDefinitionSeatId === null ? null : seedOf.get(link.toDefinitionSeatId), link.toMatchNumber, link.toSideNumber] as const)
      .sort(([left, leftOutcome], [right, rightOutcome]) => left - right || leftOutcome.localeCompare(rightOutcome));
    expect(links).toEqual([
      [1, PlayInOutcome.LOSER, null, 3, 1],
      [1, PlayInOutcome.WINNER, 7, null, null],
      [2, PlayInOutcome.WINNER, null, 3, 2],
      [3, PlayInOutcome.WINNER, 8, null, null],
      [4, PlayInOutcome.LOSER, null, 6, 1],
      [4, PlayInOutcome.WINNER, 7, null, null],
      [5, PlayInOutcome.WINNER, null, 6, 2],
      [6, PlayInOutcome.WINNER, 8, null, null],
    ]);
    expect(playIn.providerMappings).toEqual([{ matchType: 'SEASON_PLACE', providerValue: null, providerSeasonType: 'PLAY_IN', providerPlace: null }]);
  });

  it('reads as one bracket with the main rounds and no shape problem, each conference\'s third play-in game fed by the seventh-place loser and the nine-ten winner', async () => {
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
    const playInId = slots.find((slot) => slot.slotKind === SlotKind.PLAY_IN)?.id;
    const playIn = matches.filter((match) => match.slotId === playInId).sort((left, right) => left.matchNumber - right.matchNumber);
    expect(playIn.map((match) => [match.matchNumber, match.sides.map((side) => side.seat?.seed ?? null)])).toEqual([
      [1, [7, 8]], [2, [9, 10]], [3, [null, null]], [4, [7, 8]], [5, [9, 10]], [6, [null, null]],
    ]);
    expect(playIn.map((match) => match.loserAdvancesTo?.matchNumber ?? null)).toEqual([3, null, null, 6, null, null]);
  });

  it('gives every Season play-in slot a copy of its seats with no team, and of its links, each seat target the same Season\'s copy of the seat', async () => {
    const seasonSlots = await getPrisma().sportLeagueSeasonCompetitionSlot.findMany({
      where: { sportLeagueId: NBA, definition: { slotKind: SlotKind.PLAY_IN } },
      select: {
        sportLeagueSeasonCompetitionId: true,
        bracketSeats: { select: { seasonTeamId: true } },
        playInLinks: { select: { definitionLinkId: true, toSeat: { select: { sportLeagueSeasonCompetitionId: true, seed: true } } } },
      },
    });
    expect(seasonSlots.length).toBeGreaterThan(0);
    for (const slot of seasonSlots) {
      expect([slot.bracketSeats.length, slot.bracketSeats.filter((seat) => seat.seasonTeamId !== null).length]).toEqual([8, 0]);
      expect(slot.playInLinks).toHaveLength(8);
      expect(slot.playInLinks.every((link) => link.definitionLinkId !== null)).toBe(true);
      const targets = slot.playInLinks.flatMap((link) => (link.toSeat === null ? [] : [link.toSeat]));
      expect(targets.every((seat) => seat.sportLeagueSeasonCompetitionId === slot.sportLeagueSeasonCompetitionId)).toBe(true);
      expect(targets.map((seat) => seat.seed ?? 0).sort((left, right) => left - right)).toEqual([7, 7, 8, 8]);
    }
  });
});

/** A new NBA Season with every phase and competition and no slot yet, as a sync finds one; removed after. */
async function freshSeason(championshipYear: number): Promise<string> {
  const prisma = getPrisma();
  const sportLeagueSeasonId = await fixtureSeasonId(prisma, NBA, championshipYear);
  const phases = await prisma.sportLeaguePhase.findMany({ where: { sportLeagueId: NBA }, select: { id: true } });
  await prisma.sportLeagueSeasonPhase.createMany({ data: phases.map((phase) => ({ sportLeagueId: NBA, sportLeagueSeasonId, sportLeaguePhaseId: phase.id })), skipDuplicates: true });
  const competitions = await prisma.sportLeagueCompetition.findMany({ where: { sportLeagueId: NBA }, select: { id: true, sportLeaguePhaseId: true } });
  await prisma.sportLeagueSeasonCompetition.createMany({
    data: competitions.map((competition) => ({ sportLeagueId: NBA, sportLeagueSeasonId, sportLeaguePhaseId: competition.sportLeaguePhaseId, sportLeagueCompetitionId: competition.id })),
    skipDuplicates: true,
  });
  return sportLeagueSeasonId;
}

describe('a new NBA Season slot copies the play-in links (10h.2h)', () => {
  /** Makes the Season's slots of `keys`, in one sync write each, as the name-matched sync does. */
  async function makeSlots(sportLeagueSeasonId: string, ...batches: string[][]) {
    const prisma = getPrisma();
    // The provider mapping the NBA's slot codes are read for.
    const { sportLeagueProviderMappingId } = await prisma.sportLeagueCompetitionSlotProviderMapping.findFirstOrThrow({ where: { sportLeagueId: NBA, matchType: 'SEASON_PLACE', providerSeasonType: 'PLAY_IN' }, select: { sportLeagueProviderMappingId: true } });
    const definitions = await prisma.sportLeagueCompetitionSlot.findMany({ where: { sportLeagueId: NBA }, select: { id: true, key: true } });
    const repository = integrationAdapters(getAppPrisma()).sportLeagueSeasons;
    for (const keys of batches) {
      await repository.linkNameMatchedSlots({
        sportLeagueId: NBA,
        sportLeagueSeasonId,
        sportLeagueProviderMappingId,
        links: [],
        creates: definitions.filter((definition) => keys.includes(definition.key)).map((definition) => ({ slotDefinitionId: definition.id, code: `TEST:${sportLeagueSeasonId}:${definition.key}` })),
      });
    }
  }

  /** The Season's play-in links: each as match, outcome, the seed of its target seat (a seat of this Season) or its target side. */
  async function linksOf(sportLeagueSeasonId: string) {
    const links = await getPrisma().sportLeagueSeasonCompetitionPlayInLink.findMany({
      where: { seasonSlot: { sportLeagueSeasonId } },
      select: { matchNumber: true, outcome: true, toMatchNumber: true, toSideNumber: true, definitionLinkId: true, toSeat: { select: { seed: true, sportLeagueSeasonId: true } } },
    });
    expect(links.every((link) => link.definitionLinkId !== null && (link.toSeat === null || link.toSeat.sportLeagueSeasonId === sportLeagueSeasonId))).toBe(true);
    return links
      .map((link) => [link.matchNumber, link.outcome, link.toSeat?.seed ?? null, link.toMatchNumber, link.toSideNumber] as const)
      .sort(([left, leftOutcome], [right, rightOutcome]) => left - right || leftOutcome.localeCompare(rightOutcome));
  }

  const EVERY_LINK = [
    [1, PlayInOutcome.LOSER, null, 3, 1], [1, PlayInOutcome.WINNER, 7, null, null], [2, PlayInOutcome.WINNER, null, 3, 2], [3, PlayInOutcome.WINNER, 8, null, null],
    [4, PlayInOutcome.LOSER, null, 6, 1], [4, PlayInOutcome.WINNER, 7, null, null], [5, PlayInOutcome.WINNER, null, 6, 2], [6, PlayInOutcome.WINNER, 8, null, null],
  ];

  it.each([
    ['in one write', 2091, [['PLAY_IN', 'ROUND_OF_16']]],
    ['the play-in first, its links to seats waiting for the main round', 2092, [['PLAY_IN'], ['ROUND_OF_16']]],
    ['the main round first', 2093, [['ROUND_OF_16'], ['PLAY_IN']]],
  ])('copies every definition link onto the Season\'s play-in slot, each seat target the same Season\'s seat, when its slots are made %s', async (_label, championshipYear, batches) => {
    const sportLeagueSeasonId = await freshSeason(championshipYear);
    try {
      const [first, ...rest] = batches;
      await makeSlots(sportLeagueSeasonId, first);
      // With the play-in alone, only its side links: a seat link waits for its main-round seat.
      if (!first.includes('ROUND_OF_16')) expect(await linksOf(sportLeagueSeasonId)).toEqual(EVERY_LINK.filter(([, , seed]) => seed === null));
      await makeSlots(sportLeagueSeasonId, ...rest);
      expect(await linksOf(sportLeagueSeasonId)).toEqual(EVERY_LINK);
    } finally {
      await getPrisma().sportLeagueSeason.delete({ where: { id: sportLeagueSeasonId } });
    }
  });
});

describe('a test event\'s play-in slot links its own main-round seats (#3693)', () => {
  it('links each test event\'s play-in winners to its own main-round seats, never to another test event\'s seats under the same label or to a real slot\'s, and leaves the real play-in links on real seats', async () => {
    const prisma = getPrisma();
    const sportLeagueSeasonId = await freshSeason(2094);
    try {
      const definitions = await prisma.sportLeagueCompetitionSlot.findMany({ where: { sportLeagueId: NBA, key: { in: ['PLAY_IN', 'ROUND_OF_16'] } }, select: { id: true, key: true } });
      const definitionOf = (key: string) => definitions.find((definition) => definition.key === key)?.id ?? '';
      const { sportLeagueProviderMappingId } = await prisma.sportLeagueCompetitionSlotProviderMapping.findFirstOrThrow({ where: { sportLeagueId: NBA, matchType: 'SEASON_PLACE', providerSeasonType: 'PLAY_IN' }, select: { sportLeagueProviderMappingId: true } });
      const repository = integrationAdapters(getAppPrisma()).sportLeagueSeasons;
      await repository.linkNameMatchedSlots({
        sportLeagueId: NBA,
        sportLeagueSeasonId,
        sportLeagueProviderMappingId,
        links: [],
        creates: ['PLAY_IN', 'ROUND_OF_16'].map((key) => ({ slotDefinitionId: definitionOf(key), code: `TEST:${sportLeagueSeasonId}:${key}` })),
      });
      const startsAt = new Date('2094-04-14T23:00:00.000Z');
      const testSlot = async (key: string, label: string) => {
        const made = await repository.createTestSlot({ sportLeagueId: NBA, sportLeagueSeasonId, slotDefinitionId: definitionOf(key), label, start: { at: startsAt, precision: StartPrecision.DATE_TIME }, end: null });
        if (made.outcome !== 'CREATED') throw new Error(`Test slot ${key} ${label}: ${made.outcome}`);
        return made.slot.id;
      };
      // Two test events whose labels cross: event A's play-in shares its label with event B's main round.
      const aPlayIn = await testSlot('PLAY_IN', 'test-a');
      const aMain = await testSlot('ROUND_OF_16', 'test-b');
      const bPlayIn = await testSlot('PLAY_IN', 'test-b');
      const bMain = await testSlot('ROUND_OF_16', 'test-a');
      // Before any event holds them, the test slots have no links.
      expect(await prisma.sportLeagueSeasonCompetitionPlayInLink.count({ where: { seasonSlot: { sportLeagueSeasonId, isTestData: true } } })).toBe(0);
      // Event A is made with both its slots; event B with its play-in, and takes its main round later.
      await createEventOnSlots(prisma, { sportLeagueId: NBA, sportLeagueSeasonId, name: 'Test A', seasonSlotIds: [aPlayIn, aMain] });
      const eventB = await createEventOnSlots(prisma, { sportLeagueId: NBA, sportLeagueSeasonId, name: 'Test B', seasonSlotIds: [bPlayIn] });
      expect(await prisma.sportLeagueSeasonCompetitionPlayInLink.count({ where: { seasonSlotId: bPlayIn, toSeasonSeatId: { not: null } } })).toBe(0);
      await asJobUnit(() => integrationSeasonSlotDates(getAppPrisma(), testDomainEvents()).record({ eventSlots: [{ sportEventId: eventB.id, sportLeagueSeasonId, seasonSlotId: bMain }], slotDates: [], confirmedWindows: [], startFills: { effects: [], at: startsAt } }));
      const links = await prisma.sportLeagueSeasonCompetitionPlayInLink.findMany({
        where: { seasonSlot: { sportLeagueSeasonId }, toSeasonSeatId: { not: null } },
        select: { seasonSlotId: true, seasonSlot: { select: { isTestData: true } }, toSeat: { select: { sportLeagueSeasonCompetitionSlotId: true, isTestData: true } } },
      });
      const targetsOf = (seasonSlotId: string) => [...new Set(links.filter((link) => link.seasonSlotId === seasonSlotId).map((link) => link.toSeat?.sportLeagueSeasonCompetitionSlotId))];
      expect(links.filter((link) => link.seasonSlotId === aPlayIn)).toHaveLength(4);
      expect(targetsOf(aPlayIn)).toEqual([aMain]);
      expect(links.filter((link) => link.seasonSlotId === bPlayIn)).toHaveLength(4);
      expect(targetsOf(bPlayIn)).toEqual([bMain]);
      const real = links.filter((link) => !link.seasonSlot.isTestData);
      expect(real).toHaveLength(4);
      expect(real.every((link) => link.toSeat?.isTestData === false)).toBe(true);
    } finally {
      await prisma.sportEvent.deleteMany({ where: { sportLeagueSeasonId } });
      await prisma.sportLeagueSeason.delete({ where: { id: sportLeagueSeasonId } });
    }
  });
});
