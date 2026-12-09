/**
 * The league setup guide route handlers (#2705), called with a stand-in guide service: each
 * answers the guide as the service worked it out, and a refusal or any other error reaches the
 * global error handler unchanged.
 */
import { expect } from '@jest/globals';
import { LeagueSetupStep, LeagueSetupStepDoneBy } from '@poolmaster/shared/domain';
import { createLeagueSetupGuideHandlers } from '../../../packages/core-api/src/modules/leagues/setup-guide-handler';
import { LeagueSetupGuideService, type LeagueSetupGuide } from '../../../packages/core-api/src/modules/leagues/setup-guide-service';
import { authUser, callHandler, stubRequest } from '../../support/handler-call';
import { refusal } from '../../support/refusal';
import { stubInstance } from '../../support/stub-instance';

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
  return { fake, handlers: createLeagueSetupGuideHandlers(stubInstance(LeagueSetupGuideService, fake)) };
}

const request = () => stubRequest({ params: { id: 'league-1' }, authUser: authUser('commish') });

describe('league setup guide handlers', () => {
  it('answers the read, the settings confirmation and the dismissal with the guide the service worked out, for the league in the path', async () => {
    const { fake, handlers } = handlersOver(() => Promise.resolve(GUIDE));

    const read = await callHandler(handlers.getLeagueSetupGuide, request());
    const confirmed = await callHandler(handlers.confirmLeagueSetupSettings, request());
    const dismissed = await callHandler(handlers.dismissLeagueSetupGuide, request());

    for (const reply of [read, confirmed, dismissed]) {
      expect(reply.body).toEqual({ guide: GUIDE });
    }
    expect(fake.read).toHaveBeenCalledWith('league-1');
    expect(fake.confirmSettings).toHaveBeenCalledWith('league-1');
    expect(fake.dismiss).toHaveBeenCalledWith('league-1');
  });

  it('passes a refusal on to the global error handler with its own code and status', async () => {
    const refused = refusal('LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE', 400, 'read-only');
    const { handlers } = handlersOver(() => Promise.reject(refused));

    await expect(callHandler(handlers.dismissLeagueSetupGuide, request())).rejects.toBe(refused);
  });

  it('passes an error it does not own on unchanged', async () => {
    const boom = new Error('database down');
    const { handlers } = handlersOver(() => Promise.reject(boom));

    await expect(callHandler(handlers.confirmLeagueSetupSettings, request())).rejects.toBe(boom);
  });
});
