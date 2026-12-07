/**
 * The league setup guide route handlers (#2705), called with a stand-in guide service: each
 * answers the guide as the service worked it out, a missing league is 404, a refused change keeps
 * its own status and code, and an error the handler does not own reaches the global handler.
 */
import { expect } from '@jest/globals';
import { LeagueSetupStep, LeagueSetupStepDoneBy } from '@poolmaster/shared/domain';
import { createLeagueSetupGuideHandlers } from '../../../packages/core-api/src/modules/leagues/setup-guide-handler';
import type { LeagueSetupGuide, LeagueSetupGuideService } from '../../../packages/core-api/src/modules/leagues/setup-guide-service';
import { LeagueNotFoundError, LeagueOperationError } from '../../../packages/core-api/src/modules/leagues/service';
import { authUser, callHandler, stubRequest } from '../../support/handler-call';

const GUIDE: LeagueSetupGuide = {
  isShown: true,
  steps: [
    { step: LeagueSetupStep.INVITE_MEMBERS, isDone: true, doneBy: LeagueSetupStepDoneBy.MEMBERS_JOINED, count: 2 },
    { step: LeagueSetupStep.REVIEW_SETTINGS, isDone: false, doneBy: null, count: null },
    { step: LeagueSetupStep.CREATE_CONTEST, isDone: false, doneBy: null, count: null },
  ],
};

function handlersOver(answer: () => Promise<LeagueSetupGuide>) {
  const work = () => jest.fn((_leagueId: string) => answer());
  const fake = { read: work(), confirmSettings: work(), dismiss: work() };
  return { fake, handlers: createLeagueSetupGuideHandlers(fake as unknown as LeagueSetupGuideService) };
}

const request = (contextLogger?: false) => stubRequest({ params: { id: 'league-1' }, authUser: authUser('commish'), ...(contextLogger === false ? { contextLogger } : {}) });

describe('league setup guide handlers', () => {
  it('answers the read, the settings confirmation and the dismissal with the guide the service worked out, for the league in the path', async () => {
    const { fake, handlers } = handlersOver(() => Promise.resolve(GUIDE));

    const read = await callHandler(handlers.getLeagueSetupGuide, request());
    const confirmed = await callHandler(handlers.confirmLeagueSetupSettings, request(false));
    const dismissed = await callHandler(handlers.dismissLeagueSetupGuide, request());

    for (const reply of [read, confirmed, dismissed]) {
      expect(reply.body).toEqual({ guide: GUIDE });
    }
    expect(fake.read).toHaveBeenCalledWith('league-1');
    expect(fake.confirmSettings).toHaveBeenCalledWith('league-1');
    expect(fake.dismiss).toHaveBeenCalledWith('league-1');
  });

  it('answers a missing league with 404 LEAGUE_NOT_FOUND', async () => {
    const { handlers } = handlersOver(() => Promise.reject(new LeagueNotFoundError('league-1')));

    const reply = await callHandler(handlers.getLeagueSetupGuide, request());

    expect(reply).toMatchObject({ statusCode: 404, body: { error: { code: 'LEAGUE_NOT_FOUND' } } });
  });

  it('answers a refused change on an inactive league with its 400 and code', async () => {
    const { handlers } = handlersOver(() => Promise.reject(new LeagueOperationError('read-only', 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE')));

    const reply = await callHandler(handlers.dismissLeagueSetupGuide, request(false));

    expect(reply).toMatchObject({ statusCode: 400, body: { error: { code: 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE' } } });
  });

  it('passes an error it does not own on unchanged', async () => {
    const boom = new Error('database down');
    const { handlers } = handlersOver(() => Promise.reject(boom));

    await expect(callHandler(handlers.confirmLeagueSetupSettings, request())).rejects.toBe(boom);
  });
});
