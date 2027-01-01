import { viaJobHandler } from '../../support/in-memory-background-jobs';
import { ContestType, SportEventParticipantStatus } from '@poolmaster/shared/domain';
import type { FieldRowLink, PlayerRowsWrite } from '@poolmaster/shared/db';
import { writePlayerFieldRows as writeRows, type PlayerFieldRowPorts } from '../../../packages/core-api/src/modules/ingestion/persistence/player-field-rows';
import { testDomainEvents } from '../../support/domain-events';
import { typeDefinitionOf } from '../../support/contest-type-definitions';

const EVENT = { sportEventId: 'event-1', sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1' };
const { ACTIVE, WITHDRAWN } = SportEventParticipantStatus;

/** The field sync's ports for one event: its rows, the Season's roster, and whether the league offers a Clutch Card. */
function fieldPorts(options: { offersClutchCard?: boolean; rows: FieldRowLink[]; roster: { participantId: string; teamId: string }[]; notInSeason?: string[] }) {
  return {
    contestSetups: {
      findContestTypesOfSetups: jest.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, options.offersClutchCard === false ? [typeDefinitionOf(ContestType.BRACKET)] : [typeDefinitionOf(ContestType.CLUTCH_CARD)]]))),
    },
    sportEventParticipants: {
      findRowLinks: jest.fn(async (_sportEventId: string) => options.rows),
      writePlayerRows: jest.fn(async (_write: PlayerRowsWrite, _jobs: readonly unknown[]) => undefined),
    },
    sportLeagueRosters: {
      findFieldPlayersOfSeasonTeams: jest.fn(async (_sportLeagueSeasonId: string, seasonTeamIds: readonly string[]) => options.roster
        .filter((row) => seasonTeamIds.includes(`season-${row.teamId}`))
        .map((row) => ({ playerParticipantId: row.participantId, seasonTeamId: `season-${row.teamId}` }))),
    },
    // The Season lists every team but those left out of it.
    bracketSeats: {
      findSeasonTeamIdsOf: jest.fn(async (_sportLeagueSeasonId: string, participantIds: readonly string[]) => new Map(participantIds.filter((id) => !(options.notInSeason ?? []).includes(id)).map((id) => [id, `season-${id}`]))),
    },
  } satisfies PlayerFieldRowPorts;
}

const team = (participantId: string, status: SportEventParticipantStatus = ACTIVE): FieldRowLink => ({ id: `row-${participantId}`, participantId, status, teamSportEventParticipantId: null });
const player = (participantId: string, teamRowId: string, status: SportEventParticipantStatus = ACTIVE): FieldRowLink => ({ id: `row-${participantId}`, participantId, status, teamSportEventParticipantId: teamRowId });

/** The feed's field sync job writes the player rows (#3414). */
const writePlayerFieldRows = (...args: Parameters<typeof writeRows>) => viaJobHandler(() => writeRows(...args));

describe('writing a draft event\'s player field rows', () => {
  it('reads no rows and writes nothing in a league that offers no contest picking players', async () => {
    const ports = fieldPorts({ offersClutchCard: false, rows: [team('chiefs')], roster: [{ participantId: 'mahomes', teamId: 'chiefs' }] });

    await expect(writePlayerFieldRows(ports, EVENT, testDomainEvents())).resolves.toEqual({ created: 0, moved: 0, withdrawn: 0 });
    expect(ports.sportEventParticipants.findRowLinks).not.toHaveBeenCalled();
  });

  it('asks the roster for no team when no team is still in the field, and withdraws every player row left', async () => {
    const ports = fieldPorts({ rows: [team('chiefs', WITHDRAWN), player('mahomes', 'row-chiefs')], roster: [] });

    await expect(writePlayerFieldRows(ports, EVENT, testDomainEvents())).resolves.toEqual({ created: 0, moved: 0, withdrawn: 1 });
    expect(ports.sportLeagueRosters.findFieldPlayersOfSeasonTeams).toHaveBeenCalledWith('season-1', []);
    expect(ports.sportEventParticipants.writePlayerRows).toHaveBeenCalledWith({ sportEventId: 'event-1', created: [], moved: [], withdrawn: ['row-mahomes'] }, expect.anything());
  });

  it('creates a rostered player\'s row, moves a traded player, brings back a withdrawn one and withdraws a dropped one, with a re-rating of the league, in one write', async () => {
    const ports = fieldPorts({
      rows: [team('chiefs'), team('bills'), player('kelce', 'row-chiefs'), player('diggs', 'row-bills'), player('hopkins', 'row-chiefs', WITHDRAWN), player('dropped', 'row-bills'), player('gone', 'row-bills', WITHDRAWN)],
      roster: [
        { participantId: 'mahomes', teamId: 'chiefs' },
        { participantId: 'kelce', teamId: 'chiefs' },
        { participantId: 'diggs', teamId: 'chiefs' },
        { participantId: 'hopkins', teamId: 'chiefs' },
      ],
    });

    await expect(writePlayerFieldRows(ports, EVENT, testDomainEvents())).resolves.toEqual({ created: 1, moved: 2, withdrawn: 1 });
    expect(ports.sportEventParticipants.writePlayerRows).toHaveBeenCalledTimes(1);
    expect(ports.sportEventParticipants.writePlayerRows).toHaveBeenCalledWith({
      sportEventId: 'event-1',
      created: [{ participantId: 'mahomes', teamSportEventParticipantId: 'row-chiefs' }],
      moved: [{ teamSportEventParticipantId: 'row-chiefs', ids: ['row-diggs', 'row-hopkins'] }],
      withdrawn: ['row-dropped'],
    }, [expect.objectContaining({ type: 'RATE_LEAGUE_PLAYERS', payload: { sportLeagueId: 'league-1' } })]);
  });

  it('gives no player row to a field team the Season\'s team list does not hold, and still writes the other teams\' players', async () => {
    const ports = fieldPorts({ rows: [team('chiefs'), team('bills')], roster: [{ participantId: 'mahomes', teamId: 'chiefs' }, { participantId: 'allen', teamId: 'bills' }], notInSeason: ['bills'] });

    await expect(writePlayerFieldRows(ports, EVENT, testDomainEvents())).resolves.toEqual({ created: 1, moved: 0, withdrawn: 0 });
    expect(ports.sportEventParticipants.writePlayerRows).toHaveBeenCalledWith(expect.objectContaining({ created: [{ participantId: 'mahomes', teamSportEventParticipantId: 'row-chiefs' }] }), expect.anything());
  });

  it('writes nothing when every rostered player already has an active row on their team', async () => {
    const ports = fieldPorts({ rows: [team('chiefs'), player('kelce', 'row-chiefs')], roster: [{ participantId: 'kelce', teamId: 'chiefs' }] });

    await expect(writePlayerFieldRows(ports, EVENT, testDomainEvents())).resolves.toEqual({ created: 0, moved: 0, withdrawn: 0 });
    expect(ports.sportEventParticipants.writePlayerRows).not.toHaveBeenCalled();
  });
});
