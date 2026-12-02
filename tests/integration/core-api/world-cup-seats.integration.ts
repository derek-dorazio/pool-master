/**
 * The World Cup's round-of-32 seats (10h.3a), against real Postgres: migration 043800's 32
 * definition seats, the twelve groups and their provider values, the seed-line checks it relaxes,
 * a root admin seating a third with its group, and a seed load that reads the feed's group through
 * its provider mapping row. No mocks but the provider's seeds.
 */
import { expect, jest } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { bracketFromSeats, CompetitionFieldSource, ProviderPlayoffSeeds, ProviderSyncFindingKind, ProviderSyncFindingStatus, SlotKind, Sport } from '@poolmaster/shared/domain';
import { SeasonSlotBracketSeatsResponseSchema } from '@poolmaster/shared/dto';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { fakeSportDataProvider } from '../../support/fake-sport-data-provider';
import { cleanupTestData, createTestUser, getApp, getPrisma, getProviderRegistry, integrationSportEventServices, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { okBody } from '../list-route-seeds';

/** The FIFA World Cup league the baseline seeds. */
const WORLD_CUP = '1015d5a8-22d1-482d-ba6a-d41c672e32b8';

/** The league's 2026 Season, which the baseline makes. */
const season2026 = async () => (await getPrisma().sportLeagueSeason.findUniqueOrThrow({ where: { sportLeagueId_championshipYear: { sportLeagueId: WORLD_CUP, championshipYear: 2026 } }, select: { id: true } })).id;
const GROUPS = 'ABCDEFGHIJKL'.split('');

let providerSeeds: { externalId: string; seed: number; groupValue: string | null }[] = [];
const getPlayoffSeeds = jest.fn((_sport: Sport, _options: { providerLeagueCode: string; providerSeasonId: string }) => Promise.resolve(providerSeeds));

beforeAll(async () => {
  await setupIntegrationTests();
  getProviderRegistry().register(fakeSportDataProvider({ providerId: BALLDONTLIE_TEST_PROVIDER_ID, getPlayoffSeeds }));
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
  const participant = await prisma.participant.create({ data: { sportLeagueId: WORLD_CUP, name: `Team ${externalId} ${randomUUID().slice(0, 6)}`, participantType: 'TEAM' } });
  await prisma.participantProviderMapping.create({ data: { participantId: participant.id, sportLeagueId: WORLD_CUP, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'TEAM', externalId } });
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

    await seats.setSeasonSlotSeats(slot.id, [{ seatId: first.id, participantId: third, seedGroupId: groupId('GROUP_C') }], 'root-admin');
    const view = await seats.seasonSlotSeats(slot.id);
    expect(view.seats.find((seat) => seat.id === first.id)).toMatchObject({ participantId: third, seedGroupId: groupId('GROUP_C'), groupSetPerSeason: true });

    await expect(seats.setSeasonSlotSeats(slot.id, [{ seatId: second.id, participantId: other, seedGroupId: groupId('GROUP_C') }], 'root-admin'))
      .rejects.toMatchObject({ code: 'BRACKET_SEAT_GROUP_SEED_TAKEN', statusCode: 422 });

    await seats.setSeasonSlotSeats(slot.id, [{ seatId: winnerSeat.id, participantId: winner, seedGroupId: null }], 'root-admin');
    await expect(seats.setSeasonSlotSeats(slot.id, [{ seatId: second.id, participantId: winner, seedGroupId: groupId('GROUP_A') }], 'root-admin'))
      .rejects.toMatchObject({ code: 'BRACKET_SEAT_TEAM_TAKEN', statusCode: 422 });

    await seats.setSeasonSlotSeats(slot.id, [{ seatId: first.id, participantId: third, seedGroupId: groupId('GROUP_E') }], 'root-admin');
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
    await prisma.sportLeague.update({ where: { id: WORLD_CUP }, data: { selectedProviderMappingId: mapping.id } });
  });
  afterEach(() => getPrisma().sportLeague.update({ where: { id: WORLD_CUP }, data: { selectedProviderMappingId: null } }));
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
    expect(getPlayoffSeeds).toHaveBeenCalledWith(Sport.SOCCER, { providerLeagueCode: 'worldcup', providerSeasonId: '2026' });
  });
});
