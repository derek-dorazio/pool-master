/**
 * The World Cup's round-of-32 seats (10h.3a), against real Postgres: migration 043800's 32
 * definition seats, the twelve groups and their provider values, the seed-line checks it relaxes,
 * a root admin seating a third with its group, and a seed load that reads the feed's group through
 * its provider mapping row. No mocks but the provider's seeds.
 */
import { expect, jest } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { bracketFromSeats, CompetitionFieldSource, LeaguePhase, ProviderCode, ProviderPlayoffSeeds, ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncFindingStatus, SlotKind, Sport, type ProviderLeagueWithProvider } from '@poolmaster/shared/domain';
import { PrismaProviderSyncFindingRepository } from '../../../packages/core-api/src/adapters/prisma-provider-sync-finding-repository';
import { SeasonSlotBracketSeatsResponseSchema } from '@poolmaster/shared/dto';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { fakeSportDataProvider } from '../../support/fake-sport-data-provider';
import { asRootAdminRequest, cleanupTestData, createTestUser, getApp, getAppPrisma, getPrisma, getProviderRegistry, integrationSportEventServices, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { okBody } from '../list-route-seeds';
import { selectSyncProvider } from '../../support/league-sync';

/** The FIFA World Cup league the baseline seeds. */
const WORLD_CUP = '1015d5a8-22d1-482d-ba6a-d41c672e32b8';

/** The league's 2026 Season, which the baseline makes. */
const season2026 = async () => (await getPrisma().sportLeagueSeason.findUniqueOrThrow({ where: { sportLeagueId_championshipYear: { sportLeagueId: WORLD_CUP, championshipYear: 2026 } }, select: { id: true } })).id;
const GROUPS = 'ABCDEFGHIJKL'.split('');

/**
 * FIFA's published 2026 round of 32 (matches 73 to 88), each match by the group winner or runner-up
 * on its first side: a group winner facing a third-placed team is named by that winner alone.
 */
const FIFA_ROUND_OF_32: ReadonlyMap<string, number> = new Map([
  ['GROUP_E 1', 74], ['GROUP_I 1', 77], ['GROUP_A 2', 73], ['GROUP_F 1', 75], ['GROUP_K 2', 83], ['GROUP_H 1', 84], ['GROUP_D 1', 81], ['GROUP_G 1', 82],
  ['GROUP_C 1', 76], ['GROUP_E 2', 78], ['GROUP_A 1', 79], ['GROUP_L 1', 80], ['GROUP_J 1', 86], ['GROUP_D 2', 88], ['GROUP_B 1', 85], ['GROUP_K 1', 87],
]);

/** FIFA's published knockout schedule for 2026: each later match and the two matches whose winners meet in it. */
const FIFA_FEEDERS: ReadonlyMap<number, readonly [number, number]> = new Map([
  [89, [74, 77]], [90, [73, 75]], [91, [76, 78]], [92, [79, 80]], [93, [83, 84]], [94, [81, 82]], [95, [86, 88]], [96, [85, 87]],
  [97, [89, 90]], [98, [93, 94]], [99, [91, 92]], [100, [95, 96]],
  [101, [97, 98]], [102, [99, 100]],
  [104, [101, 102]],
]);

let providerSeeds: { externalId: string; seed: number; groupValue: string | null }[] = [];
const getPlayoffSeeds = jest.fn((_sport: Sport, _options: { providerLeague: ProviderLeagueWithProvider; providerSeasonId: string }) => Promise.resolve(providerSeeds));

beforeAll(async () => {
  await setupIntegrationTests();
  getProviderRegistry().register(fakeSportDataProvider({ providerCode: ProviderCode.BALLDONTLIE, getPlayoffSeeds }));
});
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
afterEach(async () => {
  // A third's group is the Season's, set with its team; the cleanup empties teams, so groups go with them.
  await getPrisma().sportLeagueSeasonCompetitionSlotBracketSeat.updateMany({ where: { sportLeagueId: WORLD_CUP, definitionSeat: { seedGroupId: null } }, data: { seedGroupId: null } });
  await cleanupTestData();
});

/** The World Cup's postseason: its slots with their definition seats, and its groups' codes by id. */
async function postseason() {
  const competition = await getPrisma().sportLeagueCompetition.findUniqueOrThrow({
    where: { sportLeagueId_code: { sportLeagueId: WORLD_CUP, code: 'POSTSEASON' } },
    select: {
      id: true,
      slots: { select: { id: true, slotKind: true, pairing: true, bracketSeats: { select: { id: true, seedGroupId: true, seed: true, matchNumber: true, startingSideNumber: true } } } },
      seedGroups: { select: { id: true, code: true } },
    },
  });
  const codeOf = new Map(competition.seedGroups.map((group) => [group.id, group.code]));
  const idOf = new Map(competition.seedGroups.map((group) => [group.code, group.id]));
  return { ...competition, codeOf: (id: string | null) => (id === null ? null : codeOf.get(id) ?? '?'), groupId: (code: string) => idOf.get(code) ?? '' };
}

/** The 2026 Season's round of 32: its id and its seats, each with its definition's group. */
async function roundOf32() {
  const slot = await getPrisma().sportLeagueSeasonCompetitionSlot.findFirstOrThrow({
    where: { sportLeagueId: WORLD_CUP, sportLeagueSeasonId: await season2026(), isTestData: false, definition: { slotKind: SlotKind.ROUND_OF_32 } },
    select: { id: true, bracketSeats: { select: { id: true, seedGroupId: true, seed: true, matchNumber: true, startingSideNumber: true } } },
  });
  const seats = [...slot.bracketSeats].sort((left, right) => (left.matchNumber ?? 0) - (right.matchNumber ?? 0) || (left.startingSideNumber ?? 0) - (right.startingSideNumber ?? 0));
  return { id: slot.id, seats, thirds: seats.filter((seat) => seat.seed === 3) };
}

/** A national team of the 2026 Season, known to the provider by `externalId`. */
async function team(externalId: string) {
  const prisma = getPrisma();
  const participant = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: WORLD_CUP, name: `Team ${externalId} ${randomUUID().slice(0, 6)}`, participantType: 'TEAM' } });
  await prisma.sportLeagueParticipantProviderMapping.create({ data: { participantId: participant.id, sportLeagueId: WORLD_CUP, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'TEAM', externalId } });
  await prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId: WORLD_CUP, sportLeagueSeasonId: await season2026(), participantId: participant.id } });
  return participant.id;
}

describe('the World Cup\'s round-of-32 seats (migration 043800)', () => {
  it('seats each group\'s winner and runner-up by group, and eight thirds with seed 3 and no group, on the round of 32 alone', async () => {
    const { slots, codeOf } = await postseason();
    const seated = slots.filter((slot) => slot.bracketSeats.length > 0);
    expect(seated.map((slot) => slot.slotKind)).toEqual([SlotKind.ROUND_OF_32]);
    const seats = seated[0].bracketSeats;
    expect(seats).toHaveLength(32);
    const byPlace = new Set(seats.flatMap((seat) => (seat.seed === 3 ? [] : [`${String(codeOf(seat.seedGroupId))} ${String(seat.seed)}`])));
    expect(byPlace).toEqual(new Set(GROUPS.flatMap((group) => [`GROUP_${group} 1`, `GROUP_${group} 2`])));
    expect(seats.filter((seat) => seat.seed === 3).map((seat) => seat.seedGroupId)).toEqual(Array.from({ length: 8 }, () => null));
  });

  it('reads as a bracket from the round of 32 to the final with no shape problem', async () => {
    const { slots } = await postseason();
    const { matches, problems } = bracketFromSeats(
      slots.map((slot) => ({ slotId: slot.id, slotKind: slot.slotKind, pairing: slot.pairing })),
      slots.flatMap((slot) => slot.bracketSeats.map(({ id, ...seat }) => ({ ...seat, seatId: id, slotId: slot.id, participantId: null, teamSetAt: null }))),
    );
    expect(problems).toEqual([]);
    const kindOf = new Map(slots.map((slot) => [slot.id, slot.slotKind]));
    expect([SlotKind.ROUND_OF_32, SlotKind.ROUND_OF_16, SlotKind.QUARTERFINAL, SlotKind.SEMIFINAL, SlotKind.FINAL].map((kind) => matches.filter((match) => kindOf.get(match.slotId) === kind).length))
      .toEqual([16, 8, 4, 2, 1]);
  });

  it('gives FIFA\'s published pairings from the round of 16 to the final under the generic rule', async () => {
    const { slots, codeOf } = await postseason();
    const { matches } = bracketFromSeats(
      slots.map((slot) => ({ slotId: slot.id, slotKind: slot.slotKind, pairing: slot.pairing })),
      slots.flatMap((slot) => slot.bracketSeats.map(({ id, ...seat }) => ({ ...seat, seatId: id, slotId: slot.id, participantId: null, teamSetAt: null }))),
    );
    const roundOf32Slot = slots.find((slot) => slot.slotKind === SlotKind.ROUND_OF_32);
    const fifaOf = new Map<string, number>();
    for (const seat of roundOf32Slot?.bracketSeats.filter((each) => each.startingSideNumber === 1) ?? []) {
      fifaOf.set(`${roundOf32Slot?.id ?? ''}#${String(seat.matchNumber)}`, FIFA_ROUND_OF_32.get(`${String(codeOf(seat.seedGroupId))} ${String(seat.seed)}`) ?? 0);
    }
    expect(new Set(fifaOf.values())).toEqual(new Set(FIFA_ROUND_OF_32.values()));

    // Each later match as FIFA numbers it: the FIFA match its two feeders' winners meet in.
    for (const kind of [SlotKind.ROUND_OF_16, SlotKind.QUARTERFINAL, SlotKind.SEMIFINAL, SlotKind.FINAL]) {
      const slot = slots.find((each) => each.slotKind === kind);
      for (const match of matches.filter((each) => each.slotId === slot?.id)) {
        const feeders = matches.filter((each) => each.advancesTo?.slotId === match.slotId && each.advancesTo.matchNumber === match.matchNumber)
          .sort((left, right) => (left.advancesTo?.sideNumber ?? 0) - (right.advancesTo?.sideNumber ?? 0))
          .map((each) => fifaOf.get(`${each.slotId}#${String(each.matchNumber)}`));
        const fifa = [...FIFA_FEEDERS].find(([, pair]) => pair[0] === feeders[0] && pair[1] === feeders[1]);
        expect(fifa).toBeDefined();
        fifaOf.set(`${match.slotId}#${String(match.matchNumber)}`, fifa?.[0] ?? 0);
      }
    }
    const final = slots.find((slot) => slot.slotKind === SlotKind.FINAL);
    expect(fifaOf.get(`${final?.id ?? ''}#1`)).toBe(104);
  });

  it('gives every Season\'s round of 32 a copy of each seat, its group as the definition\'s, with no team yet', async () => {
    const seasonSlots = await getPrisma().sportLeagueSeasonCompetitionSlot.findMany({
      where: { sportLeagueId: WORLD_CUP, definition: { slotKind: SlotKind.ROUND_OF_32 } },
      select: { bracketSeats: { select: { seedGroupId: true, seasonTeamId: true, definitionSeat: { select: { seedGroupId: true } } } } },
    });
    expect(seasonSlots.length).toBeGreaterThan(0);
    for (const slot of seasonSlots) {
      expect(slot.bracketSeats).toHaveLength(32);
      expect(slot.bracketSeats.every((seat) => seat.seasonTeamId === null && seat.seedGroupId === seat.definitionSeat.seedGroupId)).toBe(true);
    }
  });

  it('gives each group its provider value at the World Cup\'s provider league, and says that league sends seeds', async () => {
    const prisma = getPrisma();
    const { codeOf } = await postseason();
    const values = await prisma.sportLeagueCompetitionSeedGroupProviderMapping.findMany({ where: { sportLeagueId: WORLD_CUP }, select: { providerValue: true, seedGroupId: true } });
    expect(new Map(values.map((value) => [value.providerValue, codeOf(value.seedGroupId)]))).toEqual(new Map(GROUPS.map((group) => [group, `GROUP_${group}`])));
    const providerLeague = await prisma.providerLeague.findFirstOrThrow({ where: { providerId: BALLDONTLIE_TEST_PROVIDER_ID, code: 'worldcup' }, select: { playoffSeeds: true } });
    expect(providerLeague.playoffSeeds).toBe(ProviderPlayoffSeeds.SENT);
  });

  it('keeps the World Cup\'s field the feed\'s, since its competition holds the group matchdays that read the whole field', async () => {
    const competition = await getPrisma().sportLeagueCompetition.findUniqueOrThrow({ where: { sportLeagueId_code: { sportLeagueId: WORLD_CUP, code: 'POSTSEASON' } }, select: { fieldSource: true } });
    expect(competition.fieldSource).toBe(CompetitionFieldSource.FEED);
  });

  it('accepts a seat with a seed and no group, and refuses a seat with a group and no seed', async () => {
    const prisma = getPrisma();
    const { id: competitionId, slots, groupId } = await postseason();
    const final = slots.find((slot) => slot.slotKind === SlotKind.FINAL);
    if (final === undefined) throw new Error('fixture: no final');
    const base = { sportLeagueCompetitionId: competitionId, sportLeagueCompetitionSlotId: final.id, startingSideNumber: 1 };

    const thirdLike = await prisma.sportLeagueCompetitionSlotBracketSeat.create({ data: { ...base, seedGroupId: null, seed: 3, matchNumber: 90 } });
    await expect(prisma.sportLeagueCompetitionSlotBracketSeat.create({ data: { ...base, seedGroupId: groupId('GROUP_A'), seed: null, matchNumber: 91 } })).rejects.toThrow(/seed_line/);

    await prisma.sportLeagueCompetitionSlotBracketSeat.delete({ where: { id: thirdLike.id } });
  });
});

describe('a root admin seating a World Cup third (10h.3a)', () => {
  it('refuses a third without its group, seats it with one, refuses a second third of the same group, refuses a team already seated, and corrects the third\'s group', async () => {
    const { seats } = integrationSportEventServices();
    const { groupId } = await postseason();
    const slot = await roundOf32();
    const [first, second] = slot.thirds;
    const winnerSeat = slot.seats.find((seat) => seat.seed === 1 && seat.seedGroupId === groupId('GROUP_A'));
    if (winnerSeat === undefined) throw new Error('fixture: no Group A winner seat');
    const [third, other, winner] = [await team('wc-3c'), await team('wc-3e'), await team('wc-1a')];

    await expect(seats.setSeasonSlotSeats(slot.id, [{ seatId: first.id, participantId: third, seedGroupId: null }], 'root-admin'))
      .rejects.toMatchObject({ code: 'BRACKET_SEAT_GROUP_REQUIRED', statusCode: 422 });

    await asRootAdminRequest(() => seats.setSeasonSlotSeats(slot.id, [{ seatId: first.id, participantId: third, seedGroupId: groupId('GROUP_C') }], 'root-admin'));
    const view = await seats.seasonSlotSeats(slot.id);
    expect(view.seats.find((seat) => seat.id === first.id)).toMatchObject({ participantId: third, seedGroupId: groupId('GROUP_C'), groupSetPerSeason: true });

    await expect(seats.setSeasonSlotSeats(slot.id, [{ seatId: second.id, participantId: other, seedGroupId: groupId('GROUP_C') }], 'root-admin'))
      .rejects.toMatchObject({ code: 'BRACKET_SEAT_GROUP_SEED_TAKEN', statusCode: 422 });

    await asRootAdminRequest(() => seats.setSeasonSlotSeats(slot.id, [{ seatId: winnerSeat.id, participantId: winner, seedGroupId: null }], 'root-admin'));
    await expect(seats.setSeasonSlotSeats(slot.id, [{ seatId: second.id, participantId: winner, seedGroupId: groupId('GROUP_A') }], 'root-admin'))
      .rejects.toMatchObject({ code: 'BRACKET_SEAT_TEAM_TAKEN', statusCode: 422 });

    await asRootAdminRequest(() => seats.setSeasonSlotSeats(slot.id, [{ seatId: first.id, participantId: third, seedGroupId: groupId('GROUP_E') }], 'root-admin'));
    const stored = await getPrisma().sportLeagueSeasonCompetitionSlotBracketSeat.findUniqueOrThrow({ where: { id: first.id }, select: { seedGroupId: true, seed: true } });
    expect(stored).toEqual({ seedGroupId: groupId('GROUP_E'), seed: 3 });
  });

  it('refuses a group on a seat whose group is its definition\'s', async () => {
    const { seats } = integrationSportEventServices();
    const { groupId } = await postseason();
    const slot = await roundOf32();
    const winnerSeat = slot.seats.find((seat) => seat.seed === 1 && seat.seedGroupId === groupId('GROUP_B'));
    if (winnerSeat === undefined) throw new Error('fixture: no Group B winner seat');

    await expect(seats.setSeasonSlotSeats(slot.id, [{ seatId: winnerSeat.id, participantId: await team('wc-1b'), seedGroupId: groupId('GROUP_B') }], 'root-admin'))
      .rejects.toMatchObject({ code: 'BRACKET_SEAT_GROUP_FIXED', statusCode: 422 });
  });
});

describe('a root admin\'s load of the World Cup\'s seeds (10h.3a)', () => {
  // The baseline maps the World Cup to its provider league without selecting it; the load reads the selected one.
  beforeEach(async () => {
    const prisma = getPrisma();
    const mapping = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: WORLD_CUP, providerLeague: { code: 'worldcup' } }, select: { id: true } });
    await selectSyncProvider(prisma, WORLD_CUP, mapping.id);
  });
  afterEach(() => selectSyncProvider(getPrisma(), WORLD_CUP, null));
  const load = (seasonSlotId: string, viewer: { headers: Record<string, string> }) => getApp().inject({
    method: 'POST', url: `/api/v1/events/season-slots/${seasonSlotId}/bracket-seats/provider-seeds`, headers: viewer.headers, payload: {},
  });

  it('seats a group\'s winner and runner-up on that group\'s seats through its provider value, seats no third, and seats nothing for a group with no provider value but raises one unmapped finding for it, which the next load without that value resolves', async () => {
    const prisma = getPrisma();
    const { groupId } = await postseason();
    const slot = await roundOf32();
    const [winnerA, runnerUpA, thirdA, stray] = [await team('wc-a1'), await team('wc-a2'), await team('wc-a3'), await team('wc-z1')];
    providerSeeds = [
      { externalId: 'wc-a1', seed: 1, groupValue: 'A' },
      { externalId: 'wc-a2', seed: 2, groupValue: 'A' },
      { externalId: 'wc-a3', seed: 3, groupValue: 'A' },
      { externalId: 'wc-z1', seed: 1, groupValue: 'Z' },
      { externalId: 'wc-z1', seed: 1, groupValue: 'Z' },
    ];

    const response = await load(slot.id, await createTestUser({ isRootAdmin: true }));

    const seated = okBody(response, SeasonSlotBracketSeatsResponseSchema).slot.seats.filter((seat) => seat.participantId !== null);
    expect(new Set(seated.map((seat) => [seat.seedGroupId, seat.seed, seat.participantId].join(' ')))).toEqual(new Set([
      [groupId('GROUP_A'), 1, winnerA].join(' '),
      [groupId('GROUP_A'), 2, runnerUpA].join(' '),
    ]));
    expect(seated.map((seat) => seat.participantId)).not.toContain(thirdA);
    expect(seated.map((seat) => seat.participantId)).not.toContain(stray);
    const findings = await prisma.providerSyncFinding.findMany({ where: { sportLeagueId: WORLD_CUP, kind: ProviderSyncFindingKind.SEED_GROUP_UNMAPPED, status: ProviderSyncFindingStatus.OPEN }, select: { providerValue: true } });
    expect(findings).toEqual([{ providerValue: 'Z' }]);

    // Once the feed sends no unmapped group (a migration mapped it, or the feed corrected it), the next load resolves the finding.
    providerSeeds = providerSeeds.filter((seed) => seed.groupValue === 'A');
    await load(slot.id, await createTestUser({ isRootAdmin: true }));
    expect(await prisma.providerSyncFinding.count({ where: { sportLeagueId: WORLD_CUP, kind: ProviderSyncFindingKind.SEED_GROUP_UNMAPPED, status: ProviderSyncFindingStatus.OPEN } })).toBe(0);
    expect(getPlayoffSeeds).toHaveBeenCalledWith(Sport.SOCCER, { providerLeague: expect.objectContaining({ league: expect.objectContaining({ code: 'worldcup', isEnabled: true }), provider: expect.objectContaining({ code: 'BALLDONTLIE', isEnabled: true }) }), providerSeasonId: '2026' });
  });

  it('files an unmapped group value under the loading competition: raises none for a value another competition of the league maps, resolves its own finding for that value, and leaves another competition\'s finding open', async () => {
    const prisma = getPrisma();
    const { id: worldCupCompetitionId } = await postseason();
    const slot = await roundOf32();
    const [winnerA] = [await team('wc-a1'), await team('wc-q1')];
    const mapping = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: WORLD_CUP, providerLeague: { code: 'worldcup' } }, select: { id: true, providerLeague: { select: { providerId: true } } } });
    const phase = await prisma.sportLeaguePhase.findFirstOrThrow({ where: { sportLeagueId: WORLD_CUP, phase: LeaguePhase.POSTSEASON }, select: { id: true, phase: true } });
    const other = await prisma.sportLeagueCompetition.create({
      data: { sportLeagueId: WORLD_CUP, sportLeaguePhaseId: phase.id, leaguePhase: phase.phase, eventGrouping: 'ONE_EVENT', fieldSource: 'FEED', code: 'OTHER_CUP', orderIndex: 900 },
      select: { id: true },
    });
    try {
      const group = await prisma.sportLeagueCompetitionSeedGroup.create({ data: { sportLeagueId: WORLD_CUP, sportLeagueCompetitionId: other.id, code: 'GROUP_Q', name: 'Group Q', description: 'The other competition\'s group.', orderIndex: 1, namedPerSeason: false }, select: { id: true } });
      await prisma.sportLeagueCompetitionSeedGroupProviderMapping.create({ data: { sportLeagueId: WORLD_CUP, sportLeagueCompetitionId: other.id, seedGroupId: group.id, sportLeagueProviderMappingId: mapping.id, providerValue: 'Q' } });
      const raise = (sportLeagueCompetitionId: string, providerValue: string) => new PrismaProviderSyncFindingRepository(getAppPrisma()).raise([{
        kind: ProviderSyncFindingKind.SEED_GROUP_UNMAPPED, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: WORLD_CUP, sportEventId: null, providerId: mapping.providerLeague.providerId,
        providerValue, providerValueName: null, sportLeagueCompetitionId,
      }], new Date('2026-06-01T00:00:00.000Z'));
      // The World Cup's own finding for Q, raised before the other competition mapped it; the other competition's finding for R, which its own loads raised.
      await raise(worldCupCompetitionId, 'Q');
      await raise(other.id, 'R');
      providerSeeds = [
        { externalId: 'wc-a1', seed: 1, groupValue: 'A' },
        { externalId: 'wc-q1', seed: 1, groupValue: 'Q' },
      ];

      const response = await load(slot.id, await createTestUser({ isRootAdmin: true }));

      const seated = okBody(response, SeasonSlotBracketSeatsResponseSchema).slot.seats.filter((seat) => seat.participantId !== null);
      expect(seated.map((seat) => seat.participantId)).toEqual([winnerA]);
      const findings = await prisma.providerSyncFinding.findMany({ where: { sportLeagueId: WORLD_CUP, kind: ProviderSyncFindingKind.SEED_GROUP_UNMAPPED }, select: { sportLeagueCompetitionId: true, providerValue: true, status: true } });
      expect(new Set(findings.map((row) => [row.sportLeagueCompetitionId === other.id ? 'other' : 'world cup', row.providerValue, row.status].join(' ')))).toEqual(new Set([
        `world cup Q ${ProviderSyncFindingStatus.RESOLVED}`,
        `other R ${ProviderSyncFindingStatus.OPEN}`,
      ]));
    } finally {
      await prisma.sportLeagueCompetition.delete({ where: { id: other.id } });
    }
  });
});
