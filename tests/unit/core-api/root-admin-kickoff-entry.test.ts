import { jest } from '@jest/globals';
import { buildSportEvent } from '../../factories';
import { gameNumbered, StartPrecision, type BackgroundJobRequest, type SportEventRoundMatch } from '@poolmaster/shared/domain';
import type { SportEventRoundMatchGameSync } from '@poolmaster/shared/db';
import { RootAdminKickoffEntry } from '../../../packages/core-api/src/modules/events/root-admin-kickoff-entry';
import { SportEventError } from '../../../packages/core-api/src/modules/events/errors';
import { eightTeamBracket } from '../../support/bracket-fixtures';
import { testDomainEvents } from '../../support/domain-events';
import { expectDefined } from '../../support/expect-defined';

// A root admin's kickoff for a synced Game whose feed sent none, or its day only (#3066): written
// through the kickoff's owner, then held from the feed by the Game's waived GAME_KICKOFF_MISSING.

const EVENT_ID = 'event-bracket';
const KICKOFF = new Date('2027-01-12T01:30:00.000Z');
const MAPPINGS = [{ providerId: 'provider-1', externalId: 'g1' }];

/** The bracket with match 1 holding the kickoff given for Game 1, and a Game 2 of its own. */
function bracketWith(gameOne: { scheduledDate: Date | null; scheduledDatePrecision: StartPrecision | null }): SportEventRoundMatch[] {
  return eightTeamBracket(EVENT_ID).map((match) => {
    if (match.matchNumber !== 1 || match.roundNumber !== 1) return match;
    const first = expectDefined(gameNumbered(match, 1), 'game 1');
    return { ...match, ...gameOne, games: [...match.games, { ...first, id: 'game-2', gameNumber: 2, scheduledDate: null, scheduledDatePrecision: null }] };
  });
}

function entry({ isTest = false, gameOne = { scheduledDate: null, scheduledDatePrecision: null }, entered = false, mappings = MAPPINGS }: {
  isTest?: boolean | null;
  gameOne?: { scheduledDate: Date | null; scheduledDatePrecision: StartPrecision | null };
  entered?: boolean;
  mappings?: { providerId: string; externalId: string }[];
} = {}) {
  const bracket = bracketWith(gameOne);
  const match = expectDefined(bracket.find((each) => each.roundNumber === 1 && each.matchNumber === 1), 'match 1');
  const updateMatch = jest.fn(async () => match);
  const applySync = jest.fn(async (_sync: SportEventRoundMatchGameSync, _jobs?: readonly BackgroundJobRequest[]) => undefined);
  const holdGameKickoffForRootAdmin = jest.fn(async () => undefined);
  const enteredKickoffsOf = jest.fn(async (games: readonly { id: string }[]) => new Set(entered ? games.map((game) => game.id) : []));
  const kickoffEntry = new RootAdminKickoffEntry({
    sportEvents: { isTestEvent: async () => isTest, findById: async () => buildSportEvent({ id: EVENT_ID, sportLeagueId: 'league-1' }) },
    matches: { findBySportEvent: async () => bracket },
    bracket: { updateMatch },
    games: { findProviderIdsOfGame: async () => mappings, applySync },
    findings: { holdGameKickoffForRootAdmin, enteredKickoffsOf },
    domainEvents: testDomainEvents(),
  });
  const gameOneId = expectDefined(gameNumbered(match, 1), 'game 1').id;
  return { kickoffEntry, bracket, updateMatch, applySync, holdGameKickoffForRootAdmin, gameOneId };
}

describe('RootAdminKickoffEntry', () => {
  it('writes Game 1\'s kickoff on its match as a time of day, then holds it from the feed at each Provider mapping it, in the admin\'s name', async () => {
    const { kickoffEntry, bracket, updateMatch, applySync, holdGameKickoffForRootAdmin, gameOneId } = entry();

    await expect(kickoffEntry.enter(EVENT_ID, gameOneId, KICKOFF, 'admin-1')).resolves.toBe(bracket);

    expect(updateMatch).toHaveBeenCalledWith(EVENT_ID, { roundNumber: 1, matchNumber: 1 }, { scheduledDate: KICKOFF, scheduledDatePrecision: StartPrecision.DATE_TIME });
    expect(applySync).not.toHaveBeenCalled();
    expect(holdGameKickoffForRootAdmin).toHaveBeenCalledWith({ sportLeagueId: 'league-1', sportEventId: EVENT_ID, mappings: MAPPINGS, userId: 'admin-1' });
  });

  it('writes a later Game\'s kickoff on the Game itself with the job that dates its slot again', async () => {
    const { kickoffEntry, updateMatch, applySync } = entry();

    await kickoffEntry.enter(EVENT_ID, 'game-2', KICKOFF, 'admin-1');

    expect(updateMatch).not.toHaveBeenCalled();
    const [sync, jobs] = expectDefined(applySync.mock.calls[0], 'the Game write');
    expect(sync.rescheduled).toEqual([{ id: 'game-2', scheduledDate: KICKOFF, scheduledDatePrecision: StartPrecision.DATE_TIME }]);
    expect((jobs ?? []).map((job) => job.type)).toContain('REFRESH_SEASON_SLOT_DATES');
  });

  it('takes a kickoff over a fed day only, and corrects one an admin entered, but refuses one the feed sent with its time with 409 GAME_KICKOFF_FED', async () => {
    const dayOnly = { scheduledDate: new Date('2027-01-12T00:00:00.000Z'), scheduledDatePrecision: StartPrecision.DATE };
    const timed = { scheduledDate: KICKOFF, scheduledDatePrecision: StartPrecision.DATE_TIME };
    const overDay = entry({ gameOne: dayOnly });
    const correcting = entry({ gameOne: timed, entered: true });
    const fed = entry({ gameOne: timed });

    await overDay.kickoffEntry.enter(EVENT_ID, overDay.gameOneId, KICKOFF, 'admin-1');
    await correcting.kickoffEntry.enter(EVENT_ID, correcting.gameOneId, new Date('2027-01-12T02:00:00.000Z'), 'admin-1');
    await expect(fed.kickoffEntry.enter(EVENT_ID, fed.gameOneId, KICKOFF, 'admin-1')).rejects.toMatchObject({ code: 'GAME_KICKOFF_FED', statusCode: 409 });

    expect([overDay.updateMatch, correcting.updateMatch, fed.updateMatch].map((fn) => fn.mock.calls.length)).toEqual([1, 1, 0]);
    expect(fed.holdGameKickoffForRootAdmin).not.toHaveBeenCalled();
  });

  it('writes the kickoff but holds nothing for a Game the feed has not linked yet', async () => {
    const { kickoffEntry, updateMatch, holdGameKickoffForRootAdmin, gameOneId } = entry({ mappings: [] });

    await kickoffEntry.enter(EVENT_ID, gameOneId, KICKOFF, 'admin-1');

    expect(updateMatch).toHaveBeenCalled();
    expect(holdGameKickoffForRootAdmin).not.toHaveBeenCalled();
  });

  it('refuses a test event with 409 GAME_KICKOFF_TEST_EVENT, no such event with 404 EVENT_NOT_FOUND, and a Game not in the event with 404, writing nothing', async () => {
    const test = entry({ isTest: true });
    const missing = entry({ isTest: null });
    const synced = entry();

    await expect(test.kickoffEntry.enter(EVENT_ID, test.gameOneId, KICKOFF, 'admin-1')).rejects.toMatchObject({ code: 'GAME_KICKOFF_TEST_EVENT', statusCode: 409 });
    await expect(missing.kickoffEntry.enter(EVENT_ID, missing.gameOneId, KICKOFF, 'admin-1')).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND', statusCode: 404 });
    await expect(synced.kickoffEntry.enter(EVENT_ID, 'no-such-game', KICKOFF, 'admin-1')).rejects.toBeInstanceOf(SportEventError);
    await expect(synced.kickoffEntry.enter(EVENT_ID, 'no-such-game', KICKOFF, 'admin-1')).rejects.toMatchObject({ code: 'GAME_KICKOFF_GAME_NOT_FOUND', statusCode: 404 });

    expect([test, missing, synced].flatMap(({ updateMatch, applySync }) => [updateMatch.mock.calls.length, applySync.mock.calls.length])).toEqual([0, 0, 0, 0, 0, 0]);
  });
});
