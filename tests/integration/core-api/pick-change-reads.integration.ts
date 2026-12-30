/**
 * What saving one pick reads (#3973), through the route against real Postgres: one entry, the
 * actor's seat on its squad, the field row's one event and the event's pick sheet, never the
 * contest's every entry, every squad's members or the field's participants by name. No mocks of
 * the database.
 */
import { ContestEntryStatus, ContestStatus, ContestType } from '@poolmaster/shared/domain';
import { expectDefined } from '../../support/expect-defined';
import { authHeaders, cleanupTestData, getApp, getPrisma, setupIntegrationTests, teardownIntegrationTests, withoutJsonBodyHeaders } from '../helpers';
import { seedEventWithField, seedLeagueWithTeams, seedTiers } from '../list-route-seeds';
import { contestOnEvents, contestTemplateId, entrySlotsCreate } from '../../support/contest-rows';
import { templateScoringConfigurationId } from '../../support/scoring-configuration';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { expectSameStatementCount } from '../query-scaling';
import { expectCountsWithin, recordStatements, statementCounts } from '../statement-log';
import { holdEntryLock, waitsBehind } from '../contest-lock';
import { readsBeyondEntry } from '../one-entry-reads';
import { pickChangeOnAnotherConnection } from '../../support/unreachable-states';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** An OPEN two-tier golf contest on a field of `golfers`, with an entry for each of `teams` teams. */
async function seedContest({ golfers, teams }: { golfers: number; teams: number }) {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(teams);
  const { event, field } = await seedEventWithField(golfers);
  await seedTiers(event.id, field, 2);
  const contest = await prisma.contest.create({
    data: { leagueId: seeded.league.id, ...(await contestOnEvents(prisma, [event.id])), name: `Picks ${seeded.suffix}`, status: ContestStatus.OPEN, contestType: ContestType.TIERED },
  });
  const templateId = await contestTemplateId(prisma, contest.id);
  await prisma.contestConfiguration.create({
    data: {
      scoringConfigurationId: await templateScoringConfigurationId(prisma, templateId),
      contestId: contest.id,
      templateId,
      rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 2 }),
    },
  });
  const entries = [];
  for (const [index, squad] of seeded.squads.entries()) {
    entries.push(await prisma.contestEntry.create({
      data: { contestId: contest.id, squadId: squad.id, entryNumber: index + 1, name: squad.name, slots: await entrySlotsCreate(prisma, contest.id, { status: ContestEntryStatus.DRAFT, submittedAt: null }) },
    }));
  }
  const squad = expectDefined(seeded.squads[0]);
  const owner = await prisma.user.findUniqueOrThrow({ where: { id: squad.createdBy } });
  return { contest, entry: expectDefined(entries[0]), field, headers: authHeaders(owner.id, owner.email) };
}

/** Saves the field's `index`th golfer (the first by default) on the first team's entry. */
function savePick(seeded: Awaited<ReturnType<typeof seedContest>>, index = 0) {
  return getApp().inject({
    method: 'PUT',
    url: `/api/v1/selections/${seeded.contest.id}/entries/${seeded.entry.id}/picks/${expectDefined(seeded.field[index]).id}`,
    headers: withoutJsonBodyHeaders(seeded.headers),
  });
}

describe('PUT /selections/:contestId/entries/:entryId/picks/:sportEventParticipantId reads', () => {
  it('saving a pick reads one entry and no participant names: no read of the contest\'s entries, one field row statement for the sheet', async () => {
    const seeded = await seedContest({ golfers: 6, teams: 3 });

    const { result: answer, statements } = await recordStatements(() => savePick(seeded));

    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject({ entryId: seeded.entry.id, picks: [expect.objectContaining({ participantId: expectDefined(seeded.field[0]).id })] });
    // Every statement the save sends, each at most this often; one no ceiling names fails.
    expectCountsWithin(statementCounts(statements), [
      ['INSERT contest_entry_picks', 1],
      ['SELECT contest_config_template_slots', 1],
      ['SELECT contest_configurations', 1],
      // The route's league scope, the one entry by id, and the pick write's lock on it: never the contest's entries.
      ['SELECT contest_entries', 3],
      ['SELECT contest_entry_picks', 2],
      ['SELECT contest_entry_season_team_picks', 1],
      ['SELECT contest_entry_slots', 2],
      // The route's league scope reads the contest's own row; the pick reads it with its
      // league's status, coverage, draw and squares Game, in one joined statement (#3986).
      ['SELECT contests', 2],
      ['SELECT league_memberships', 1],
      ['SELECT leagues', 1],
      // The picked row's event, the picked row by id, the picked and held rows by id under the
      // entry's lock, and the answer's picks' rows: never the sheet's every row.
      ['SELECT sport_event_participants', 4],
      ['SELECT sport_event_slot_tiers', 1],
      ['SELECT sport_event_slots', 1],
      ['SELECT sport_events', 2],
      ['SELECT sport_league_competition_slots', 1],
      ['SELECT sport_league_competitions', 1],
      // The answer's picks read alone names the participants; the field is never read by name.
      ['SELECT sport_league_participants', 1],
      ['SELECT sport_league_phases', 1],
      ['SELECT sport_league_season_competition_slots', 1],
      // The actor's seat on the entry's squad alone, never every entered squad's members.
      ['SELECT squad_memberships', 1],
      ['SELECT users', 1],
    ]);
  });

  it('saving a pick sends the same statements for a field of 2 golfers and of 20', async () => {
    await expectSameStatementCount({
      route: 'PUT /api/v1/selections/{contestId}/entries/{entryId}/picks/{sportEventParticipantId}',
      seed: (golfers) => seedContest({ golfers, teams: 2 }),
      call: async (seeded) => {
        const answer = await savePick(seeded);
        expect(answer.statusCode).toBe(200);
        return seeded.field;
      },
      rowsShown: (field) => field.length,
    });
  });

  it('saving a pick sends the same statements with 2 entries in the contest and with 20', async () => {
    await expectSameStatementCount({
      route: 'PUT /api/v1/selections/{contestId}/entries/{entryId}/picks/{sportEventParticipantId}',
      seed: async (teams) => ({ teams, seeded: await seedContest({ golfers: 4, teams }) }),
      call: async ({ teams, seeded }) => {
        const answer = await savePick(seeded);
        expect(answer.statusCode).toBe(200);
        return teams;
      },
      rowsShown: (teams) => teams,
    });
  });

  it('reads the entry\'s held picks\' tiers under its lock: a pick another writer adds to a full tier while the save waits is replaced, never kept beside the new one', async () => {
    const prisma = getPrisma();
    const seeded = await seedContest({ golfers: 6, teams: 2 });
    // Golfers 0 and 2 share tier 1, which takes one pick.
    const held = expectDefined(seeded.field[2]).id;
    const holder = holdEntryLock(prisma, seeded.entry.id, async (tx) => {
      await pickChangeOnAnotherConnection(tx, { entryId: seeded.entry.id, sportEventParticipantId: held, lineupSlot: 1 });
    });

    const answer = await waitsBehind(prisma, holder, () => savePick(seeded, 0));

    expect(answer.statusCode).toBe(200);
    const rows = await prisma.contestEntryPick.findMany({ where: { entryId: seeded.entry.id } });
    expect(rows.map((row) => row.sportEventParticipantId)).toEqual([expectDefined(seeded.field[0]).id]);
  });
});

describe('renaming or withdrawing one of a team\'s entries reads (#4195)', () => {
  /** The first team with a second entry beside its own, so a read of the team's entries shows. */
  async function seedTwoEntriesOfOneTeam() {
    const prisma = getPrisma();
    const seeded = await seedContest({ golfers: 2, teams: 2 });
    const second = await prisma.contestEntry.create({
      data: {
        contestId: seeded.contest.id, squadId: seeded.entry.squadId, entryNumber: 3, name: 'Second entry',
        slots: await entrySlotsCreate(prisma, seeded.contest.id, { status: ContestEntryStatus.DRAFT, submittedAt: null }),
      },
    });
    return { ...seeded, second, url: `/api/v1/contests/${seeded.contest.id}/entries/${seeded.entry.id}` };
  }

  it('renaming an entry reads no other entry\'s rows', async () => {
    const seeded = await seedTwoEntriesOfOneTeam();

    const { result: answer, statements } = await recordStatements(() => getApp().inject({ method: 'PATCH', url: seeded.url, headers: seeded.headers, payload: { name: 'Renamed' } }));

    expect(answer.statusCode).toBe(200);
    const { reads, beyond } = await readsBeyondEntry(statements, seeded.entry.id);
    expect(reads).toBeGreaterThan(0);
    // The route's league scope names the entry, as every read here must.
    expect(beyond.map(({ sql }) => sql)).toEqual([]);
  });

  it('withdrawing an entry reads no slot row, and the other entry stays', async () => {
    const seeded = await seedTwoEntriesOfOneTeam();

    const { result: answer, statements } = await recordStatements(() => getApp().inject({ method: 'DELETE', url: seeded.url, headers: withoutJsonBodyHeaders(seeded.headers) }));

    expect(answer.statusCode).toBeLessThan(300);
    expect(statementCounts(statements).filter(([target]) => target === 'SELECT contest_entry_slots')).toEqual([]);
    await expect(getPrisma().contestEntry.findMany({ where: { squadId: seeded.entry.squadId }, select: { id: true } })).resolves.toEqual([{ id: seeded.second.id }]);
  });
});
