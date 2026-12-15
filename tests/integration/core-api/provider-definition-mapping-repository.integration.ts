import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { ProviderCode, SlotProviderMatchType, Sport } from '@poolmaster/shared/domain';
import { PrismaProviderDefinitionMappingRepository } from '../../../packages/core-api/src/adapters/prisma-provider-definition-mapping-repository';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { syncLeagueTo } from '../../support/league-sync';
import { reg } from '../../support/provider-places';
import { nameSlotDefinitionFor } from '../../support/sync-slots';
import { sportRowKeys } from '../../support/sport-rows';
import { sportPlay } from '../../support/sport-play';

// The provider mapping rows of a league's definitions (#3282) against real Postgres: what the
// league's definitions read answers, and that the tables' unique keys decide what a write adds.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const repository = () => new PrismaProviderDefinitionMappingRepository(getPrisma());

async function golfLeague() {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({ where: { sport: Sport.GOLF }, create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) }, update: {} });
  return prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Mapping Tour ${randomUUID().slice(0, 8)}` },
    select: { id: true, name: true },
  });
}

/** A synced league with one definition of each kind: a slot, a position, a conference with a division, and a seed group. */
async function leagueWithDefinitions() {
  const prisma = getPrisma();
  const league = await golfLeague();
  const sportLeagueProviderMappingId = await syncLeagueTo(prisma, league.id, 'pga');
  const slotId = await nameSlotDefinitionFor(prisma, { sportLeagueId: league.id, sportLeagueProviderMappingId, pattern: `open ${randomUUID().slice(0, 8)}`, seasonIds: [], covered: false });
  const slot = await prisma.sportLeagueCompetitionSlot.findUniqueOrThrow({ where: { id: slotId }, select: { id: true, key: true, sportLeagueCompetitionId: true } });
  const position = await prisma.sportLeaguePosition.create({ data: { sportLeagueId: league.id, code: 'QB', displayOrder: 1, isFieldEligible: true }, select: { id: true, code: true } });
  const conference = await prisma.sportLeagueConference.create({
    data: { sportLeagueId: league.id, code: 'EAST', name: 'East', description: 'The eastern teams.', displayOrder: 1 },
    select: { id: true, code: true },
  });
  const division = await prisma.sportLeagueConferenceDivision.create({
    data: { sportLeagueId: league.id, conferenceId: conference.id, code: 'ATLANTIC', name: 'Atlantic', description: 'The Atlantic teams.', displayOrder: 1 },
    select: { id: true, conferenceId: true, code: true },
  });
  const seedGroup = await prisma.sportLeagueCompetitionSeedGroup.create({
    data: { sportLeagueId: league.id, sportLeagueCompetitionId: slot.sportLeagueCompetitionId, code: 'EAST', name: 'East', description: 'The eastern bracket.', orderIndex: 1, namedPerSeason: false },
    select: { id: true, sportLeagueCompetitionId: true, code: true },
  });
  return { league, sportLeagueProviderMappingId, slot, position, conference, division, seedGroup };
}

type Definitions = Awaited<ReturnType<typeof leagueWithDefinitions>>;

/** Each definition mapped by its own key or code, as the identity action maps them. */
const ownKeyRows = ({ slot, position, conference, division, seedGroup }: Definitions) => ({
  slots: [{ slotDefinitionId: slot.id, place: { matchType: SlotProviderMatchType.PROVIDER_CODE, code: slot.key } }],
  positions: [{ positionId: position.id, providerCode: position.code }],
  conferences: [{ conferenceId: conference.id, providerCode: conference.code }],
  divisions: [{ conferenceId: division.conferenceId, divisionId: division.id, providerCode: division.code }],
  seedGroups: [{ sportLeagueCompetitionId: seedGroup.sportLeagueCompetitionId, seedGroupId: seedGroup.id, providerValue: seedGroup.code }],
});

const targetOf = (made: Definitions) => ({ sportLeagueId: made.league.id, sportLeagueProviderMappingId: made.sportLeagueProviderMappingId });

describe('PrismaProviderDefinitionMappingRepository', () => {
  describe('findDefinitions', () => {
    it('[league-syncing] answers the league\'s definitions of each kind with the provider mapping it syncs from, its provider\'s name and whether it names our keys, as its row reads now', async () => {
      const made = await leagueWithDefinitions();
      const provider = await getPrisma().provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true, code: true, name: true, namesOurKeys: true } });
      const providerLeague = await getPrisma().providerLeague.findFirstOrThrow({ where: { code: 'pga', providerId: provider.id }, select: { id: true } });

      expect(await repository().findDefinitions(made.league.id)).toEqual({
        sportLeagueId: made.league.id,
        sportLeagueName: made.league.name,
        selectedProviderMapping: { id: made.sportLeagueProviderMappingId, providerLeagueId: providerLeague.id, provider },
        slots: [{ id: made.slot.id, key: made.slot.key }],
        positions: [made.position],
        conferences: [made.conference],
        divisions: [made.division],
        seedGroups: [made.seedGroup],
      });
    });

    it('[league-not-syncing] answers a null provider mapping and empty lists for a league that syncs from none and has no definitions', async () => {
      const league = await golfLeague();

      expect(await repository().findDefinitions(league.id)).toEqual({
        sportLeagueId: league.id, sportLeagueName: league.name, selectedProviderMapping: null, slots: [], positions: [], conferences: [], divisions: [], seedGroups: [],
      });
    });

    it('[league-unknown] answers null for a league that does not exist', async () => {
      expect(await repository().findDefinitions(randomUUID())).toBeNull();
    });
  });

  describe('addMissing', () => {
    it('adds one row of each kind at the league\'s provider mapping, and adds none when the same rows are written again', async () => {
      const prisma = getPrisma();
      const made = await leagueWithDefinitions();

      const first = await repository().addMissing(targetOf(made), ownKeyRows(made));
      const second = await repository().addMissing(targetOf(made), ownKeyRows(made));

      expect(first).toEqual({ slots: 1, positions: 1, conferences: 1, divisions: 1, seedGroups: 1 });
      expect(second).toEqual({ slots: 0, positions: 0, conferences: 0, divisions: 0, seedGroups: 0 });
      const at = { sportLeagueProviderMappingId: made.sportLeagueProviderMappingId };
      expect(await prisma.sportLeagueCompetitionSlotProviderMapping.findMany({ where: { ...at, matchType: 'PROVIDER_CODE' }, select: { sportLeagueCompetitionSlotId: true, providerValue: true } }))
        .toEqual([{ sportLeagueCompetitionSlotId: made.slot.id, providerValue: made.slot.key }]);
      expect(await prisma.sportLeaguePositionProviderMapping.findMany({ where: at, select: { sportLeaguePositionId: true, providerCode: true } })).toEqual([{ sportLeaguePositionId: made.position.id, providerCode: 'QB' }]);
      expect(await prisma.sportLeagueConferenceProviderMapping.findMany({ where: at, select: { conferenceId: true, providerCode: true } })).toEqual([{ conferenceId: made.conference.id, providerCode: 'EAST' }]);
      expect(await prisma.sportLeagueConferenceDivisionProviderMapping.findMany({ where: at, select: { divisionId: true, providerCode: true } })).toEqual([{ divisionId: made.division.id, providerCode: 'ATLANTIC' }]);
      expect(await prisma.sportLeagueCompetitionSeedGroupProviderMapping.findMany({ where: at, select: { seedGroupId: true, providerValue: true } })).toEqual([{ seedGroupId: made.seedGroup.id, providerValue: 'EAST' }]);
    });

    it('adds only the row of a definition made after an earlier write, leaving the earlier rows as they are', async () => {
      const prisma = getPrisma();
      const made = await leagueWithDefinitions();
      await repository().addMissing(targetOf(made), ownKeyRows(made));
      const later = await prisma.sportLeaguePosition.create({ data: { sportLeagueId: made.league.id, code: 'RB', displayOrder: 2, isFieldEligible: true }, select: { id: true, code: true } });
      const rows = ownKeyRows(made);

      const added = await repository().addMissing(targetOf(made), { ...rows, positions: [...rows.positions, { positionId: later.id, providerCode: later.code }] });

      expect(added).toEqual({ slots: 0, positions: 1, conferences: 0, divisions: 0, seedGroups: 0 });
      expect((await prisma.sportLeaguePositionProviderMapping.findMany({ where: { sportLeagueProviderMappingId: made.sportLeagueProviderMappingId }, select: { providerCode: true }, orderBy: { providerCode: 'asc' } })).map((row) => row.providerCode))
        .toEqual(['QB', 'RB']);
    });

    it('leaves a value the provider mapping already maps to another definition as it is, and does not count it', async () => {
      const prisma = getPrisma();
      const made = await leagueWithDefinitions();
      const other = await prisma.sportLeaguePosition.create({ data: { sportLeagueId: made.league.id, code: 'RB', displayOrder: 2, isFieldEligible: true }, select: { id: true } });
      await prisma.sportLeaguePositionProviderMapping.create({ data: { ...targetOf(made), sportLeaguePositionId: other.id, providerCode: 'QB' } });

      const added = await repository().addMissing(targetOf(made), { ...ownKeyRows(made), slots: [], conferences: [], divisions: [], seedGroups: [] });

      expect(added.positions).toBe(0);
      expect(await prisma.sportLeaguePositionProviderMapping.findMany({ where: { sportLeagueProviderMappingId: made.sportLeagueProviderMappingId }, select: { sportLeaguePositionId: true, providerCode: true } }))
        .toEqual([{ sportLeaguePositionId: other.id, providerCode: 'QB' }]);
    });

    it('adds a seed group\'s row in each competition whose group has the same code, each row its own competition\'s group', async () => {
      const prisma = getPrisma();
      const made = await leagueWithDefinitions();
      const own = await prisma.sportLeagueCompetition.findUniqueOrThrow({ where: { id: made.seedGroup.sportLeagueCompetitionId }, select: { sportLeaguePhaseId: true, leaguePhase: true } });
      const other = await prisma.sportLeagueCompetition.create({
        data: { sportLeagueId: made.league.id, sportLeaguePhaseId: own.sportLeaguePhaseId, leaguePhase: own.leaguePhase, eventGrouping: 'ONE_EVENT', fieldSource: 'FEED', code: 'OTHER_CUP', orderIndex: 99 },
        select: { id: true },
      });
      const otherGroup = await prisma.sportLeagueCompetitionSeedGroup.create({
        data: { sportLeagueId: made.league.id, sportLeagueCompetitionId: other.id, code: made.seedGroup.code, name: 'East', description: 'The other cup\'s eastern bracket.', orderIndex: 1, namedPerSeason: false },
        select: { id: true },
      });
      const rows = ownKeyRows(made);

      const added = await repository().addMissing(targetOf(made), { ...rows, seedGroups: [...rows.seedGroups, { sportLeagueCompetitionId: other.id, seedGroupId: otherGroup.id, providerValue: made.seedGroup.code }] });

      expect(added.seedGroups).toBe(2);
      expect(await prisma.sportLeagueCompetitionSeedGroupProviderMapping.findMany({ where: { sportLeagueProviderMappingId: made.sportLeagueProviderMappingId }, select: { sportLeagueCompetitionId: true, seedGroupId: true, providerValue: true }, orderBy: { seedGroupId: 'asc' } }))
        .toEqual([
          { sportLeagueCompetitionId: made.seedGroup.sportLeagueCompetitionId, seedGroupId: made.seedGroup.id, providerValue: 'EAST' },
          { sportLeagueCompetitionId: other.id, seedGroupId: otherGroup.id, providerValue: 'EAST' },
        ].sort((left, right) => left.seedGroupId.localeCompare(right.seedGroupId)));
    });

    it('adds a slot\'s row by the season type and place the provider puts its games in, and adds none for the same place again', async () => {
      const prisma = getPrisma();
      const made = await leagueWithDefinitions();
      const rows = { slots: [{ slotDefinitionId: made.slot.id, place: reg(3) }], positions: [], conferences: [], divisions: [], seedGroups: [] };

      const first = await repository().addMissing(targetOf(made), rows);
      const second = await repository().addMissing(targetOf(made), rows);

      expect([first.slots, second.slots]).toEqual([1, 0]);
      expect(await prisma.sportLeagueCompetitionSlotProviderMapping.findMany({
        where: { sportLeagueProviderMappingId: made.sportLeagueProviderMappingId, matchType: 'SEASON_PLACE' },
        select: { sportLeagueCompetitionSlotId: true, providerValue: true, providerSeasonType: true, providerPlace: true },
      })).toEqual([{ sportLeagueCompetitionSlotId: made.slot.id, providerValue: null, providerSeasonType: 'REGULAR_SEASON', providerPlace: 3 }]);
    });

    it('adds no row at another league\'s provider mapping', async () => {
      const prisma = getPrisma();
      const [mine, other] = [await leagueWithDefinitions(), await leagueWithDefinitions()];

      await repository().addMissing(targetOf(mine), ownKeyRows(mine));

      expect(await prisma.sportLeaguePositionProviderMapping.count({ where: { sportLeagueProviderMappingId: other.sportLeagueProviderMappingId } })).toBe(0);
      expect(await prisma.sportLeagueCompetitionSlotProviderMapping.count({ where: { sportLeagueProviderMappingId: other.sportLeagueProviderMappingId, matchType: 'PROVIDER_CODE' } })).toBe(0);
    });
  });
});
