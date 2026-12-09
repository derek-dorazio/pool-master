/**
 * The league member and contest management route handlers (#1482), called with a stand-in
 * service: the status each service error is sent with, and that an error the handler does not
 * own reaches the global error handler unchanged.
 */
import { expect } from '@jest/globals';
import { ContestManagementService } from '../../../packages/core-api/src/modules/contest-management/service';
import { createContestManagementHandlers } from '../../../packages/core-api/src/modules/contest-management/handler';
import { LeaguePickerOrderReader, type LeaguePickerOrder } from '../../../packages/core-api/src/modules/contest-management/picker-order';
import { Sport } from '@poolmaster/shared/domain';
import { MemberDirectoryService } from '../../../packages/core-api/src/modules/leagues/member-directory-service';
import { createMemberHandlers } from '../../../packages/core-api/src/modules/leagues/member-handler';
import { MemberService } from '../../../packages/core-api/src/modules/leagues/member-service';
import { mapLeagueMembershipToDto } from '../../../packages/core-api/src/mappers/leagues-extra.mapper';
import { buildContestManagementDetailDto, buildContestOffering, buildMembership, buildUser } from '../../factories';
import { mockFn } from '../../support/mock-fn';
import { authUser, callHandler, stubRequest } from '../../support/handler-call';
import { refusal } from '../../support/refusal';
import { fakeUserRepo } from '../../support/repo-fakes';
import { stubInstance } from '../../support/stub-instance';

const boom = new Error('database down');
/** The picker order a reader answers for a league with these favorites, sports in this display order. */
function pickerOrderFor(favorites: { sportLeagueId: string; sport: Sport }[], displayOrder: Sport[]): Promise<LeaguePickerOrder> {
  const at = new Date('2026-12-07T09:00:00Z');
  return new LeaguePickerOrderReader({
    favorites: { findByLeague: async () => favorites },
    sports: { findAll: async () => displayOrder.map((sport, order) => ({ id: `sport-${sport}`, sport, urlSegment: sport.toLowerCase(), displayOrder: order, createdAt: at, updatedAt: at })) },
  }).read('league-1');
}

/** A league with no favorites: sports in display order. */
const noFavorites = { read: (_leagueId: string): Promise<LeaguePickerOrder> => pickerOrderFor([], [Sport.FOOTBALL, Sport.GOLF]) };

describe('league member handlers', () => {
  const member = buildUser({ id: 'user-2' });
  const membership = buildMembership({ userId: 'user-2' });
  const memberDto = mapLeagueMembershipToDto(membership, member);
  const memberService = (overrides: Partial<MemberService> = {}) => {
    const defaults = {
      changeRole: jest.fn((..._args: unknown[]) => Promise.resolve(membership)),
      removeMember: jest.fn((..._args: unknown[]) => Promise.resolve()),
    } satisfies Partial<MemberService>;
    return stubInstance(MemberService, { ...defaults, ...overrides });
  };
  const directory = stubInstance(MemberDirectoryService, { listMembers: jest.fn((..._args: unknown[]) => Promise.resolve([memberDto])) });
  const users = (found: boolean) => fakeUserRepo({ findById: () => Promise.resolve(found ? member : null) });
  const roleRequest = (contextLogger?: false) => stubRequest({ params: { id: 'league-1', userId: 'user-2' }, body: { role: 'COMMISSIONER' }, contextLogger });

  it('lists a league\'s members', async () => {
    const handlers = createMemberHandlers(memberService(), directory, users(true));

    const reply = await callHandler(handlers.listMembers, stubRequest({ params: { id: 'league-1' }, contextLogger: false }));

    expect(reply.body).toEqual({ members: [memberDto] });
  });

  it('answers a role change with the membership and the member it belongs to', async () => {
    const service = memberService();
    const handlers = createMemberHandlers(service, directory, users(true));

    const reply = await callHandler(handlers.changeRole, roleRequest(false));

    expect(service.changeRole).toHaveBeenCalledWith({ leagueId: 'league-1', targetUserId: 'user-2', newRole: 'COMMISSIONER' });
    expect(reply.body).toMatchObject({ membership: { userId: 'user-2', user: { id: 'user-2' } } });
  });

  it('answers a role change whose member account is gone with 404 USER_NOT_FOUND', async () => {
    const handlers = createMemberHandlers(memberService(), directory, users(false));

    const reply = await callHandler(handlers.changeRole, roleRequest());

    expect(reply).toMatchObject({ statusCode: 404, body: { error: { code: 'USER_NOT_FOUND' } } });
  });

  describe.each([
    ['changeRole', 'changeRole', () => stubRequest({ params: { id: 'league-1', userId: 'user-2' }, body: { role: 'MEMBER' } })],
    ['leaveLeague', 'removeMember', () => stubRequest({ params: { id: 'league-1' }, authUser: authUser('user-2') })],
  ] as const)('%s', (handler, method, request) => {
    it('answers a member who is not in the league with 404 LEAGUE_MEMBER_NOT_FOUND', async () => {
      const handlers = createMemberHandlers(memberService({ [method]: () => Promise.reject(refusal('LEAGUE_MEMBER_NOT_FOUND', 404)) }), directory, users(true));

      await expect(callHandler(handlers[handler], request())).rejects.toMatchObject({ statusCode: 404, code: 'LEAGUE_MEMBER_NOT_FOUND' });
    });

    it('answers a refused change with 400 and the error\'s own code', async () => {
      const handlers = createMemberHandlers(memberService({ [method]: () => Promise.reject(refusal('LEAGUE_LAST_COMMISSIONER_REQUIRED', 400, 'Last commissioner')) }), directory, users(true));

      await expect(callHandler(handlers[handler], request())).rejects.toMatchObject({ statusCode: 400, code: 'LEAGUE_LAST_COMMISSIONER_REQUIRED' });
    });

    it('passes an unexpected failure on to the global error handler', async () => {
      const handlers = createMemberHandlers(memberService({ [method]: () => Promise.reject(boom) }), directory, users(true));

      await expect(callHandler(handlers[handler], request())).rejects.toBe(boom);
    });
  });

  it('lets a signed-in member leave, removing their own membership and answering success', async () => {
    const service = memberService();
    const handlers = createMemberHandlers(service, directory, users(true));

    const left = await callHandler(handlers.leaveLeague, stubRequest({ params: { id: 'league-1' }, authUser: authUser('user-3'), contextLogger: false }));

    expect(service.removeMember).toHaveBeenCalledWith('league-1', 'user-3');
    expect(left.body).toEqual({ success: true });
  });

  it('refuses leaving a league with no session with 401 AUTH_SESSION_REQUIRED and removes no one', async () => {
    const service = memberService();
    const handlers = createMemberHandlers(service, directory, users(true));

    const reply = await callHandler(handlers.leaveLeague, stubRequest({ params: { id: 'league-1' } }));

    expect(reply).toMatchObject({ statusCode: 401, body: { error: { code: 'AUTH_SESSION_REQUIRED' } } });
    expect(service.removeMember).not.toHaveBeenCalled();
  });
});

describe('contest management handlers', () => {
  const contest = buildContestManagementDetailDto({ id: 'c1' });
  const service = (fail?: Error) => {
    const answer = (..._args: unknown[]) => (fail === undefined ? Promise.resolve(contest) : Promise.reject(fail));
    return {
      getContest: jest.fn(answer),
      updateContestConfiguration: jest.fn(answer),
      openContest: jest.fn(answer),
      setContestCoverage: jest.fn(answer),
    } satisfies Partial<ContestManagementService>;
  };
  const requests = {
    getContest: () => stubRequest({ params: { id: 'league-1', contestId: 'c1' } }),
    updateContestConfiguration: () => stubRequest({ params: { id: 'league-1', contestId: 'c1' }, body: { rosterSize: 4 } }),
    openContest: () => stubRequest({ params: { id: 'league-1', contestId: 'c1' } }),
    setContestCoverage: () => stubRequest({ params: { id: 'league-1', contestId: 'c1' }, body: { sportEventIds: ['e1'], startingSlotId: 's1' } }),
  };
  const names = Object.keys(requests) as Array<keyof typeof requests>;

  it('answers each read and change with the contest, passing the path and body through', async () => {
    const fake = service();
    const handlers = createContestManagementHandlers(stubInstance(ContestManagementService, fake), noFavorites);

    for (const name of names) {
      expect((await callHandler(handlers[name], requests[name]())).body).toEqual({ contest });
    }
    expect(fake.getContest).toHaveBeenCalledWith('league-1', 'c1');
    expect(fake.updateContestConfiguration).toHaveBeenCalledWith('league-1', 'c1', { rosterSize: 4 });
    expect(fake.openContest).toHaveBeenCalledWith('league-1', 'c1');
    expect(fake.setContestCoverage).toHaveBeenCalledWith('league-1', 'c1', { sportEventIds: ['e1'], startingSlotId: 's1' });
  });

  it.each(names)('%s answers a refused change with the error\'s own status and code', async (name) => {
    const handlers = createContestManagementHandlers(stubInstance(ContestManagementService, service(refusal('CONTEST_CONFIGURATION_LOCKED', 409, 'Picks are open'))), noFavorites);

    await expect(callHandler(handlers[name], requests[name]())).rejects.toMatchObject({ statusCode: 409, code: 'CONTEST_CONFIGURATION_LOCKED' });
  });

  it.each(names)('%s passes an unexpected failure on to the global error handler', async (name) => {
    const handlers = createContestManagementHandlers(stubInstance(ContestManagementService, service(boom)), noFavorites);

    await expect(callHandler(handlers[name], requests[name]())).rejects.toBe(boom);
  });

  it('lists the offerings for the sport league asked for, with their dates as ISO strings, and the events they draw on', async () => {
    const events = [{ sportEventId: 'event-1', nextSlotName: null }];
    const offering = buildContestOffering({ templateId: 't1', seasonSlotIds: ['slot-1'], teams: [], startsAt: new Date('2027-04-08T12:00:00.000Z'), endsAt: null });
    const listOfferings = jest.fn((..._args: unknown[]) => Promise.resolve({ offerings: [offering], events }));
    const handlers = createContestManagementHandlers(stubInstance(ContestManagementService, { listOfferings }), noFavorites);

    const reply = await callHandler(handlers.listOfferings, stubRequest({ params: { id: 'league-1' }, query: { sportLeagueId: 'golf' } }));

    expect(listOfferings).toHaveBeenCalledWith({ sportLeagueId: 'golf' });
    expect(reply.body).toEqual({ offerings: [{ ...offering, startsAt: '2027-04-08T12:00:00.000Z', endsAt: null }], events, sports: [Sport.FOOTBALL, Sport.GOLF] });
  });

  it('lists the league\'s favorite sport leagues\' events first and its sports in picker order, reading the order for the league asked about (#2722)', async () => {
    const listOfferings = jest.fn((..._args: unknown[]) => Promise.resolve({
      offerings: [
        buildContestOffering({ templateId: 'nfl-t', sportLeagueId: 'nfl', sportEventId: 'nfl-e', seasonSlotIds: ['s1'], teams: [], startsAt: null, endsAt: null }),
        buildContestOffering({ templateId: 'pga-t', sportLeagueId: 'pga', sportEventId: 'pga-e', seasonSlotIds: ['s2'], teams: [], startsAt: null, endsAt: null }),
      ],
      events: [{ sportEventId: 'nfl-e', nextSlotName: null }, { sportEventId: 'pga-e', nextSlotName: null }],
    }));
    const read = jest.fn((_leagueId: string): Promise<LeaguePickerOrder> => pickerOrderFor([{ sportLeagueId: 'pga', sport: Sport.GOLF }], [Sport.FOOTBALL, Sport.GOLF]));
    const handlers = createContestManagementHandlers(stubInstance(ContestManagementService, { listOfferings }), { read });

    const reply = await callHandler(handlers.listOfferings, stubRequest({ params: { id: 'league-1' }, query: {} }));

    expect(read).toHaveBeenCalledWith('league-1');
    expect(reply.body).toMatchObject({ events: [{ sportEventId: 'pga-e' }, { sportEventId: 'nfl-e' }], sports: [Sport.GOLF, Sport.FOOTBALL] });
  });

  it('answers with only the league\'s contest already on a template\'s offering on a slot, and null when there is none', async () => {
    const offeringAtSlot = mockFn<ContestManagementService['offeringAtSlot']>(() => Promise.resolve({
      offering: buildContestOffering({ templateId: 't1', seasonSlotIds: ['slot-1'], teams: [], startsAt: new Date('2027-02-07T23:30:00.000Z'), endsAt: null }),
      existingContestId: 'c1',
    }));
    const handlers = createContestManagementHandlers(stubInstance(ContestManagementService, { offeringAtSlot }), noFavorites);

    const reply = await callHandler(handlers.getOfferingAtSlot, stubRequest({ params: { id: 'league-1' }, query: { templateId: 't1', seasonSlotId: 'slot-1' } }));

    expect(offeringAtSlot).toHaveBeenCalledWith({ leagueId: 'league-1', templateId: 't1', seasonSlotId: 'slot-1' });
    expect(reply.body).toEqual({ existingContestId: 'c1' });

    offeringAtSlot.mockResolvedValueOnce({ offering: null, existingContestId: null });
    const none = await callHandler(handlers.getOfferingAtSlot, stubRequest({ params: { id: 'league-1' }, query: { templateId: 't1', seasonSlotId: 'slot-9' } }));
    expect(none.body).toEqual({ existingContestId: null });
  });
});
