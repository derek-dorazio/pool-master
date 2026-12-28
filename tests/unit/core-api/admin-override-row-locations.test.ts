import { ADMIN_OVERRIDE_FACT_SUBJECTS, AdminOverrideFact, AdminOverrideKind, AdminOverrideStatus, AdminOverrideSubject, adminOverrideSubjectKeyOf, SportStat } from '@poolmaster/shared/domain';
import { PrismaAdminOverrideRepository } from '../../../packages/core-api/src/adapters/prisma-admin-override-repository';
import { PrismaScopeLocks } from '../../../packages/core-api/src/adapters/prisma-scope-locks';
import { asAppClient, asOwnerClient } from '../../support/prisma-double';
import { rowLocksOver } from '../../support/lock-code';

const ENTERED_AT = new Date('2026-12-20T12:00:00.000Z');

/** Each subject's key column and the relations its location is read through, as a stored row carries them. */
const SUBJECT_ROWS: { readonly [Subject in AdminOverrideSubject]: Record<string, unknown> } = {
  [AdminOverrideSubject.GAME]: { sportEventRoundMatchGameId: 'game-1', game: { sportEventId: 'event-1' } },
  [AdminOverrideSubject.GAME_SIDE]: { sportEventRoundMatchGameSideResultId: 'side-result-1', sideResult: { sportEventRoundMatchGameId: 'game-1', game: { sportEventId: 'event-1' }, side: { sideNumber: 2 } } },
  [AdminOverrideSubject.GAME_PLAYER_STAT]: { sportEventRoundMatchGamePlayerStatId: 'stat-row-1', playerStat: { sportEventRoundMatchGameId: 'game-1', participantId: 'participant-1', stat: SportStat.POINTS, game: { sportEventId: 'event-1' } } },
  [AdminOverrideSubject.FIELD_ROW]: { sportEventParticipantId: 'row-1', fieldRow: { sportEventId: 'event-1' } },
  [AdminOverrideSubject.SEASON]: { sportLeagueSeasonId: 'season-1', sportLeagueSeason: { sportLeagueId: 'league-1' } },
  [AdminOverrideSubject.SEASON_SLOT]: { seasonSlotId: 'slot-1', seasonSlot: { sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1' } },
  [AdminOverrideSubject.PARTICIPANT]: { participantId: 'participant-1', participant: { sportLeagueId: 'league-1' } },
  [AdminOverrideSubject.SLOT_VALUATION]: { sportEventSlotParticipantValuationId: 'valuation-1', valuation: { sportEventId: 'event-1', sportEventParticipantId: 'row-1', slot: { sportLeagueSeasonCompetitionSlotId: 'slot-1' } } },
  [AdminOverrideSubject.EVENT]: { sportEventId: 'event-1', sportEvent: { sportLeagueId: 'league-1' } },
};

/** Where each subject's override reads back, from the rows above. */
const SUBJECT_WHERES = {
  [AdminOverrideSubject.GAME]: { subject: AdminOverrideSubject.GAME, sportEventId: 'event-1', gameId: 'game-1' },
  [AdminOverrideSubject.GAME_SIDE]: { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: 'event-1', gameId: 'game-1', sideNumber: 2 },
  [AdminOverrideSubject.GAME_PLAYER_STAT]: { subject: AdminOverrideSubject.GAME_PLAYER_STAT, sportEventId: 'event-1', gameId: 'game-1', participantId: 'participant-1', stat: SportStat.POINTS },
  [AdminOverrideSubject.FIELD_ROW]: { subject: AdminOverrideSubject.FIELD_ROW, sportEventId: 'event-1', sportEventParticipantId: 'row-1' },
  [AdminOverrideSubject.SEASON]: { subject: AdminOverrideSubject.SEASON, sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1' },
  [AdminOverrideSubject.SEASON_SLOT]: { subject: AdminOverrideSubject.SEASON_SLOT, sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1', seasonSlotId: 'slot-1' },
  [AdminOverrideSubject.PARTICIPANT]: { subject: AdminOverrideSubject.PARTICIPANT, sportLeagueId: 'league-1', participantId: 'participant-1' },
  [AdminOverrideSubject.SLOT_VALUATION]: { subject: AdminOverrideSubject.SLOT_VALUATION, sportEventId: 'event-1', sportEventParticipantId: 'row-1', seasonSlotId: 'slot-1', valuationId: 'valuation-1' },
  [AdminOverrideSubject.EVENT]: { subject: AdminOverrideSubject.EVENT, sportEventId: 'event-1', sportLeagueId: 'league-1' },
} as const;

const NO_SUBJECT = Object.fromEntries(Object.values(SUBJECT_ROWS).flatMap((fields) => Object.keys(fields).map((key) => [key, null])));

/** A standing override row of the fact, keyed by its own subject only. */
function rowOf(fact: AdminOverrideFact, subjectFields: Record<string, unknown> = SUBJECT_ROWS[ADMIN_OVERRIDE_FACT_SUBJECTS[fact]]) {
  return {
    ...NO_SUBJECT, ...subjectFields,
    id: `override-${fact}`, fact, kind: AdminOverrideKind.CORRECTION, status: AdminOverrideStatus.OPEN,
    enteredByUserId: 'admin-1', enteredAt: ENTERED_AT, note: 'Checked against the league.', keptAgainstFeedValue: null, heldFeedValue: null, heldFeedValueAt: null,
  };
}

function repositoryReading(rows: readonly unknown[]) {
  const findMany = jest.fn(async () => rows);
  const prisma = asAppClient({ $queryRaw: jest.fn(), $executeRaw: jest.fn() });
  return { overrides: new PrismaAdminOverrideRepository(asOwnerClient<'adminOverrides'>({ adminOverride: { findMany } }), new PrismaScopeLocks(rowLocksOver(prisma))), findMany };
}

describe('PrismaAdminOverrideRepository — a stored override read back at its own subject', () => {
  it('reads every fact\'s standing override at the location of the subject its fact names, by that subject\'s key, from one read', async () => {
    const facts = Object.values(AdminOverrideFact);
    const { overrides, findMany } = repositoryReading(facts.map((fact) => rowOf(fact)));

    const read = await overrides.standingOverridesOf(facts.map((fact) => ({ fact, subjectId: 'any' })));

    expect(findMany).toHaveBeenCalledTimes(1);
    expect(read.map(({ fact, subjectId, where }) => [fact, subjectId, where])).toEqual(facts.map((fact) => {
      const subject = ADMIN_OVERRIDE_FACT_SUBJECTS[fact];
      return [fact, SUBJECT_ROWS[subject][adminOverrideSubjectKeyOf(fact)], SUBJECT_WHERES[subject]];
    }));
  });

  it('reads nothing for no subjects', async () => {
    const { overrides, findMany } = repositoryReading([]);

    await expect(overrides.standingOverridesOf([])).resolves.toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('refuses a row whose fact\'s subject key is empty as a broken row, never skipping it, for every subject', async () => {
    for (const fact of Object.values(AdminOverrideFact)) {
      const { overrides } = repositoryReading([rowOf(fact, {})]);

      await expect(overrides.standingOverridesOf([{ fact, subjectId: 'any' }])).rejects.toThrow(`Override override-${fact} of ${fact} has no ${ADMIN_OVERRIDE_FACT_SUBJECTS[fact]} key.`);
    }
  });
});
