/**
 * A league's delete (#3004, #3997): each owner deletes its own rows, in the one order that takes
 * every lock before any row goes and the saved history before the squads it names.
 */
import { LeagueDelete } from '../../../packages/core-api/src/modules/leagues/league-delete';

/** A delete whose every owner's part is recorded, with whether the league is still INACTIVE behind its lock. */
function recordedDelete(held: boolean) {
  const steps: string[] = [];
  const part = (name: string) => async (leagueId: string) => { steps.push(`${name} ${leagueId}`); };
  const leagueDelete = new LeagueDelete({
    leagues: { holdForDelete: async (leagueId) => { await part('hold')(leagueId); return held; }, deleteHeld: part('delete league') },
    squads: { lockAllOfLeagueForDelete: part('lock squads of'), deleteAllOfLeague: part('delete squads of') },
    contests: { lockAllOfLeague: part('lock contests of'), deleteAllOfLeague: part('delete contests of') },
    closedYears: { deleteAllOfLeague: part('delete closed years of') },
    cups: { deleteAllOfLeague: part('delete cups of') },
  });
  return { leagueDelete, steps };
}

describe('LeagueDelete.deleteInactive', () => {
  it('locks the league, its squads and its contests before any row goes, and deletes the saved history before the squads it names', async () => {
    const { leagueDelete, steps } = recordedDelete(true);

    await expect(leagueDelete.deleteInactive('league-1')).resolves.toBe(true);

    expect(steps).toEqual([
      'hold league-1',
      'lock squads of league-1',
      'lock contests of league-1',
      'delete contests of league-1',
      'delete closed years of league-1',
      'delete cups of league-1',
      'delete squads of league-1',
      'delete league league-1',
    ]);
  });

  it('locks and deletes nothing more when the league is not INACTIVE behind its row lock', async () => {
    const { leagueDelete, steps } = recordedDelete(false);

    await expect(leagueDelete.deleteInactive('league-1')).resolves.toBe(false);

    expect(steps).toEqual(['hold league-1']);
  });
});
