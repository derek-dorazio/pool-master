import { jest } from '@jest/globals';
import { buildSportEvent } from '../../factories';
import { gameNumbered } from '@poolmaster/shared/domain';
import { RootAdminPeriodEntry } from '../../../packages/core-api/src/modules/events/root-admin-period-entry';
import { SportEventError } from '../../../packages/core-api/src/modules/events/errors';
import { eightTeamBracket } from '../../support/bracket-fixtures';
import { expectDefined } from '../../support/expect-defined';

// A root admin's score at the end of a period (#2476): on a test event the admin's own result path;
// on a synced event the same write, after which the Game's periods are held from the feed.

const EVENT_ID = 'event-bracket';
const PLACE = { roundNumber: 1, matchNumber: 1 };
const SIDES = [{ sideNumber: 1, score: 3 }, { sideNumber: 2, score: 7 }];

function entry(isTest: boolean | null, mappings: { providerId: string; externalId: string }[] = [{ providerId: 'provider-1', externalId: 'g1' }]) {
  const bracket = eightTeamBracket(EVENT_ID);
  const recordPeriodScore = jest.fn(async () => bracket);
  const findProviderIdsOfGame = jest.fn(async () => mappings);
  const holdGamePeriodsForRootAdmin = jest.fn(async () => undefined);
  const periodEntry = new RootAdminPeriodEntry({
    sportEvents: { isTestEvent: async () => isTest, findById: async () => buildSportEvent({ id: EVENT_ID, sportLeagueId: 'league-1' }) },
    results: { recordPeriodScore },
    games: { findProviderIdsOfGame },
    findings: { holdGamePeriodsForRootAdmin },
  });
  const gameId = expectDefined(gameNumbered(expectDefined(bracket.find((match) => match.matchNumber === 1), 'match 1'), 1), 'game 1').id;
  return { periodEntry, bracket, recordPeriodScore, findProviderIdsOfGame, holdGamePeriodsForRootAdmin, gameId };
}

describe('RootAdminPeriodEntry', () => {
  it('saves a test event\'s period score as the admin\'s own result path, holding nothing from a feed', async () => {
    const { periodEntry, bracket, recordPeriodScore, holdGamePeriodsForRootAdmin } = entry(true);

    await expect(periodEntry.record(EVENT_ID, PLACE, 1, SIDES, 'admin-1')).resolves.toBe(bracket);

    expect(recordPeriodScore).toHaveBeenCalledWith(EVENT_ID, PLACE, 1, SIDES);
    expect(holdGamePeriodsForRootAdmin).not.toHaveBeenCalled();
  });

  it('saves a synced event\'s period score, then holds its Game 1\'s periods from the feed at each Provider mapping it, in the admin\'s name', async () => {
    const { periodEntry, recordPeriodScore, findProviderIdsOfGame, holdGamePeriodsForRootAdmin, gameId } = entry(false);

    await periodEntry.record(EVENT_ID, PLACE, 1, SIDES, 'admin-1');

    expect(findProviderIdsOfGame).toHaveBeenCalledWith(gameId);
    expect(holdGamePeriodsForRootAdmin).toHaveBeenCalledWith({ sportLeagueId: 'league-1', sportEventId: EVENT_ID, mappings: [{ providerId: 'provider-1', externalId: 'g1' }], userId: 'admin-1' });
    expect(recordPeriodScore.mock.invocationCallOrder[0]).toBeLessThan(holdGamePeriodsForRootAdmin.mock.invocationCallOrder[0]);
  });

  it('holds nothing for a synced Game the feed has not linked yet', async () => {
    const { periodEntry, holdGamePeriodsForRootAdmin } = entry(false, []);

    await periodEntry.record(EVENT_ID, PLACE, 1, SIDES, 'admin-1');

    expect(holdGamePeriodsForRootAdmin).not.toHaveBeenCalled();
  });

  it('refuses an event that does not exist with 404 EVENT_NOT_FOUND, saving nothing', async () => {
    const { periodEntry, recordPeriodScore } = entry(null);

    await expect(periodEntry.record(EVENT_ID, PLACE, 1, SIDES, 'admin-1')).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', statusCode: 404 });
    await expect(periodEntry.record(EVENT_ID, PLACE, 1, SIDES, 'admin-1')).rejects.toBeInstanceOf(SportEventError);
    expect(recordPeriodScore).not.toHaveBeenCalled();
  });
});
