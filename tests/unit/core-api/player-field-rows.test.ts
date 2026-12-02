import { SportEventParticipantStatus } from '@prisma/client';
import { writePlayerFieldRows } from '../../../packages/core-api/src/modules/ingestion/persistence/player-field-rows';
import { asPrismaClient } from '../../support/prisma-double';
import { testDomainEvents } from '../../support/domain-events';

const EVENT = { sportEventId: 'event-1', sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1' };
const { ACTIVE, WITHDRAWN } = SportEventParticipantStatus;

interface Row { id: string; participantId: string; status: SportEventParticipantStatus; teamSportEventParticipantId: string | null }

/** The field sync's Prisma for one event: its rows, the Season's roster rows, and whether the league offers a Clutch Card. */
function fieldPrisma(options: { offersClutchCard?: boolean; rows: Row[]; roster: { participantId: string; teamId: string }[] }) {
  return {
    contestConfigTemplate: { findFirst: jest.fn().mockResolvedValue(options.offersClutchCard === false ? null : { id: 'template-1' }) },
    sportEventParticipant: {
      findMany: jest.fn().mockResolvedValue(options.rows),
      createMany: jest.fn((input: unknown) => ({ createMany: input })),
      updateMany: jest.fn((input: unknown) => ({ updateMany: input })),
    },
    sportLeagueSeasonParticipantTeam: { findMany: jest.fn().mockResolvedValue(options.roster.map((row) => ({ participantId: row.participantId, seasonTeam: { participantId: row.teamId } }))) },
    backgroundJob: { createMany: jest.fn((input: unknown) => ({ jobs: input })) },
    $transaction: jest.fn(async (operations: unknown[]) => operations),
  };
}

const team = (participantId: string, status: SportEventParticipantStatus = ACTIVE): Row => ({ id: `row-${participantId}`, participantId, status, teamSportEventParticipantId: null });
const player = (participantId: string, teamRowId: string, status: SportEventParticipantStatus = ACTIVE): Row => ({ id: `row-${participantId}`, participantId, status, teamSportEventParticipantId: teamRowId });

describe('writing a draft event\'s player field rows', () => {
  it('reads no rows and writes nothing in a league that offers no Clutch Card', async () => {
    const prisma = fieldPrisma({ offersClutchCard: false, rows: [team('chiefs')], roster: [{ participantId: 'mahomes', teamId: 'chiefs' }] });

    await expect(writePlayerFieldRows(asPrismaClient(prisma), EVENT, testDomainEvents())).resolves.toEqual({ created: 0, moved: 0, withdrawn: 0 });
    expect(prisma.sportEventParticipant.findMany).not.toHaveBeenCalled();
  });

  it('reads no roster for a field with no team still in it, and withdraws every player row left', async () => {
    const prisma = fieldPrisma({ rows: [team('chiefs', WITHDRAWN), player('mahomes', 'row-chiefs')], roster: [] });

    await expect(writePlayerFieldRows(asPrismaClient(prisma), EVENT, testDomainEvents())).resolves.toEqual({ created: 0, moved: 0, withdrawn: 1 });
    expect(prisma.sportLeagueSeasonParticipantTeam.findMany).not.toHaveBeenCalled();
    expect(prisma.sportEventParticipant.updateMany).toHaveBeenCalledWith({ where: { id: { in: ['row-mahomes'] } }, data: { status: WITHDRAWN } });
  });

  it('creates a rostered player\'s row, moves a traded player, brings back a withdrawn one and withdraws a dropped one, with a re-rating of the league, in one transaction', async () => {
    const prisma = fieldPrisma({
      rows: [team('chiefs'), team('bills'), player('kelce', 'row-chiefs'), player('diggs', 'row-bills'), player('hopkins', 'row-chiefs', WITHDRAWN), player('dropped', 'row-bills'), player('gone', 'row-bills', WITHDRAWN)],
      roster: [
        { participantId: 'mahomes', teamId: 'chiefs' },
        { participantId: 'kelce', teamId: 'chiefs' },
        { participantId: 'diggs', teamId: 'chiefs' },
        { participantId: 'hopkins', teamId: 'chiefs' },
      ],
    });

    await expect(writePlayerFieldRows(asPrismaClient(prisma), EVENT, testDomainEvents())).resolves.toEqual({ created: 1, moved: 2, withdrawn: 1 });
    expect(prisma.sportEventParticipant.createMany).toHaveBeenCalledWith({ data: [{ sportEventId: 'event-1', participantId: 'mahomes', teamSportEventParticipantId: 'row-chiefs' }] });
    expect(prisma.sportEventParticipant.updateMany.mock.calls).toEqual([
      [{ where: { id: { in: ['row-diggs', 'row-hopkins'] } }, data: { teamSportEventParticipantId: 'row-chiefs', status: ACTIVE } }],
      [{ where: { id: { in: ['row-dropped'] } }, data: { status: WITHDRAWN } }],
    ]);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.backgroundJob.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: [expect.objectContaining({ type: 'RATE_LEAGUE_PLAYERS', payload: { sportLeagueId: 'league-1' } })],
    }));
  });

  it('writes nothing when every rostered player already has an active row on their team', async () => {
    const prisma = fieldPrisma({ rows: [team('chiefs'), player('kelce', 'row-chiefs')], roster: [{ participantId: 'kelce', teamId: 'chiefs' }] });

    await expect(writePlayerFieldRows(asPrismaClient(prisma), EVENT, testDomainEvents())).resolves.toEqual({ created: 0, moved: 0, withdrawn: 0 });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.backgroundJob.createMany).not.toHaveBeenCalled();
  });
});
