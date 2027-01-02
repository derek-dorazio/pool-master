/**
 * The league member and contest management route handlers (#1482), called with a stand-in
 * service: the status each service error is sent with, and that an error the handler does not
 * own reaches the global error handler unchanged.
 */
import { expect } from '@jest/globals';
import { ContestManagementService } from '../../../packages/core-api/src/modules/contest-management/service';
import { CreateContestMenuReader } from '../../../packages/core-api/src/modules/contest-management/create-contest-menu';
import { createContestManagementHandlers } from '../../../packages/core-api/src/modules/contest-management/handler';
import { ContestEventGroup, ContestType, LeagueOfferRefusal, ScoringDefinition, Sport, SportEventStatus } from '@poolmaster/shared/domain';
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

/** A menu reader no case here reads. */
const NO_MENU = stubInstance(CreateContestMenuReader, {});
/** The manual entry reminder, which only its own case sends. */
const NO_SENDS = { send: () => Promise.reject(new Error('No case here sends a reminder')) };
/** When a Create contest read was answered and when to read it again, as the service gives them (#4401). */
const CREATE_TIMES = { answeredAt: new Date('2027-01-01T00:00:00.000Z'), checkAgainAt: new Date('2027-01-02T00:00:00.000Z') };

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
  const roleRequest = () => stubRequest({ params: { id: 'league-1', userId: 'user-2' }, body: { role: 'COMMISSIONER' } });

  it('lists a league\'s members', async () => {
    const handlers = createMemberHandlers(memberService(), directory, users(true));

    const reply = await callHandler(handlers.listMembers, stubRequest({ params: { id: 'league-1' } }));

    expect(reply.body).toEqual({ members: [memberDto] });
  });

  it('answers a role change with the membership and the member it belongs to', async () => {
    const service = memberService();
    const handlers = createMemberHandlers(service, directory, users(true));

    const reply = await callHandler(handlers.changeRole, roleRequest());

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

    const left = await callHandler(handlers.leaveLeague, stubRequest({ params: { id: 'league-1' }, authUser: authUser('user-3') }));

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
  /** A tiered contest's rules change scoring 5, 3 and 1 for the first three places. */
  const tieredEdit = {
    contestType: ContestType.TIERED,
    picksPerTier: 1,
    countedScores: 4,
    maxEntriesPerSquad: null,
    scoring: { scoringDefinition: ScoringDefinition.FINISH_POSITION_POINTS, settings: { places: [{ place: 1, points: 5 }, { place: 2, points: 3 }, { place: 3, points: 1 }], didNotFinishPoints: 0 } },
  } as const;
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
    updateContestConfiguration: () => stubRequest({ params: { id: 'league-1', contestId: 'c1' }, body: tieredEdit }),
    openContest: () => stubRequest({ params: { id: 'league-1', contestId: 'c1' } }),
    setContestCoverage: () => stubRequest({ params: { id: 'league-1', contestId: 'c1' }, body: { sportEventIds: ['e1'], startingSlotId: 's1' } }),
  };
  const names = Object.keys(requests) as Array<keyof typeof requests>;

  it('answers each read and change with the contest, passing the path and body through', async () => {
    const fake = service();
    const handlers = createContestManagementHandlers(stubInstance(ContestManagementService, fake), NO_MENU, NO_SENDS);

    for (const name of names) {
      expect((await callHandler(handlers[name], requests[name]())).body).toEqual({ contest });
    }
    expect(fake.getContest).toHaveBeenCalledWith('league-1', 'c1');
    expect(fake.updateContestConfiguration).toHaveBeenCalledWith('league-1', 'c1', tieredEdit);
    expect(fake.openContest).toHaveBeenCalledWith('league-1', 'c1');
    expect(fake.setContestCoverage).toHaveBeenCalledWith('league-1', 'c1', { sportEventIds: ['e1'], startingSlotId: 's1' });
  });

  it('sends the contest\'s entry reminder as the signed-in commissioner and answers how many people it was for', async () => {
    const send = jest.fn((..._args: unknown[]) => Promise.resolve({ id: 'send-1', peopleCount: 22 }));
    const handlers = createContestManagementHandlers(stubInstance(ContestManagementService, service()), NO_MENU, { send });

    const reply = await callHandler(handlers.sendContestEntryReminder, stubRequest({ params: { id: 'league-1', contestId: 'c1' }, authUser: authUser('commissioner-1') }));

    expect(reply.body).toEqual({ id: 'send-1', consequence: { peopleCount: 22 } });
    expect(send).toHaveBeenCalledWith('league-1', 'c1', 'commissioner-1');
  });

  it('refuses a rules change whose place points rise with 400 FST_ERR_VALIDATION, naming the places, and changes nothing', async () => {
    const fake = service();
    const handlers = createContestManagementHandlers(stubInstance(ContestManagementService, fake), NO_MENU, NO_SENDS);
    const rising = { ...tieredEdit, scoring: { ...tieredEdit.scoring, settings: { ...tieredEdit.scoring.settings, places: [{ place: 1, points: 3 }, { place: 2, points: 5 }] } } };

    const reply = await callHandler(handlers.updateContestConfiguration, stubRequest({ params: { id: 'league-1', contestId: 'c1' }, body: rising }));

    expect(reply).toMatchObject({
      statusCode: 400,
      body: { error: { code: 'FST_ERR_VALIDATION', details: [{ path: ['scoring', 'settings', 'places'], message: 'A better finishing place cannot score fewer points than a worse one.' }] } },
    });
    expect(fake.updateContestConfiguration).not.toHaveBeenCalled();
  });

  it.each(names)('%s answers a refused change with the error\'s own status and code', async (name) => {
    const handlers = createContestManagementHandlers(stubInstance(ContestManagementService, service(refusal('CONTEST_CONFIGURATION_LOCKED', 409, 'Picks are open'))), NO_MENU, NO_SENDS);

    await expect(callHandler(handlers[name], requests[name]())).rejects.toMatchObject({ statusCode: 409, code: 'CONTEST_CONFIGURATION_LOCKED' });
  });

  it.each(names)('%s passes an unexpected failure on to the global error handler', async (name) => {
    const handlers = createContestManagementHandlers(stubInstance(ContestManagementService, service(boom)), NO_MENU, NO_SENDS);

    await expect(callHandler(handlers[name], requests[name]())).rejects.toBe(boom);
  });

  it('answers what can be set up on the asked event: each contest type with its presets and their starts, dates as ISO strings, and the event', async () => {
    const event = { sportEventId: 'event-1', name: 'NFL Playoffs', weekName: null, sport: Sport.FOOTBALL, startDate: new Date('2027-01-09T18:00:00.000Z'), championshipYear: 2026, hasStarted: false, nextSlotName: 'Divisional round' };
    const start = buildContestOffering({ templateId: 't1', seasonSlotIds: ['slot-1'], participantCount: 12, startsAt: new Date('2027-04-08T12:00:00.000Z'), endsAt: null });
    const preset = { templateId: 't1', templateKey: 'nfl-tiered', name: 'Tiered', description: 'Pick by tier.', isDefault: true };
    const type = { contestType: ContestType.TIERED, setUpRefusal: null, existingContestId: 'contest-running', needsGame: false, previewRefusal: null };
    const createContestSetUpOn = mockFn<ContestManagementService['createContestSetUpOn']>(() => Promise.resolve({ contestTypes: [{ ...type, presets: [{ ...preset, starts: [start] }] }], event, times: CREATE_TIMES }));
    const handlers = createContestManagementHandlers(stubInstance(ContestManagementService, { createContestSetUpOn }), NO_MENU, NO_SENDS);

    const reply = await callHandler(handlers.getCreateContestSetUp, stubRequest({ params: { id: 'league-1' }, query: { sportEventId: 'event-1' } }));

    expect(createContestSetUpOn).toHaveBeenCalledWith('league-1', 'event-1');
    expect(reply.body).toEqual({
      contestTypes: [{
        ...type,
        presets: [{
          ...preset,
          // What the type and preset already say, and what only the API uses, is not repeated on a start.
          starts: [{ startingSlotId: start.startingSlotId, seasonSlotIds: ['slot-1'], label: start.label, suggestedName: start.suggestedName, startsAt: '2027-04-08T12:00:00.000Z', endsAt: null, games: start.games, participantCount: 12, tierSet: start.tierSet, sameFormatRunning: [] }],
        }],
      }],
      event: { ...event, startDate: '2027-01-09T18:00:00.000Z' }, answeredAt: '2027-01-01T00:00:00.000Z', checkAgainAt: '2027-01-02T00:00:00.000Z',
    });
  });

  it('lists who a contest of the asked offering covers, in the order the service gives them', async () => {
    const participants = [{ participantId: 'team-buf', name: 'Buffalo Bills' }, { participantId: 'team-kc', name: 'Kansas City Chiefs' }];
    const listOfferingParticipants = mockFn<ContestManagementService['listOfferingParticipants']>(() => Promise.resolve(participants));
    const handlers = createContestManagementHandlers(stubInstance(ContestManagementService, { listOfferingParticipants }), NO_MENU, NO_SENDS);

    const reply = await callHandler(handlers.listOfferingParticipants, stubRequest({ params: { id: 'league-1' }, query: { sportEventId: 'event-1', seasonSlotIds: ['slot-1', 'slot-2'] } }));

    expect(listOfferingParticipants).toHaveBeenCalledWith('league-1', { sportEventId: 'event-1', seasonSlotIds: ['slot-1', 'slot-2'] });
    expect(reply.body).toEqual({ participants });
  });

  it('lists a sport league\'s events in their groups, Ready first, each start date as an ISO string, and tells the browser to ask again before reusing it', async () => {
    const event = (id: string, days: number) => ({ id, name: `Event ${id}`, weekName: null, status: SportEventStatus.SCHEDULED, startDate: new Date(Date.UTC(2027, 0, days)), participantCount: 8, playsMatches: true });
    const listContestEvents = mockFn<ContestManagementService['listContestEvents']>(() => Promise.resolve({
      listings: [
        { group: ContestEventGroup.COMING_SOON, event: event('e-soon', 9), contestTypes: [{ contestType: ContestType.BRACKET, runningContestIds: [] }] },
        { group: ContestEventGroup.READY, event: event('e-ready', 2), contestTypes: [{ contestType: ContestType.TIERED, runningContestIds: ['c1'] }] },
      ],
      comingSoonWithinWeeks: 4,
      nextLaterStartDate: new Date(Date.UTC(2027, 1, 14)),
      times: CREATE_TIMES,
    }));
    const handlers = createContestManagementHandlers(stubInstance(ContestManagementService, { listContestEvents }), NO_MENU, NO_SENDS);

    const reply = await callHandler(handlers.listContestEvents, stubRequest({ params: { id: 'league-1', sportLeagueId: 'nfl' } }));

    expect(listContestEvents).toHaveBeenCalledWith('league-1', 'nfl');
    expect(reply.headers['cache-control']).toBe('private, no-cache');
    expect(reply.body).toEqual({ groups: [
      { group: ContestEventGroup.READY, events: [{ sportEventId: 'e-ready', name: 'Event e-ready', weekName: null, startDate: '2027-01-02T00:00:00.000Z', contestTypes: [{ contestType: ContestType.TIERED, runningContestIds: ['c1'] }] }] },
      { group: ContestEventGroup.COMING_SOON, events: [{ sportEventId: 'e-soon', name: 'Event e-soon', weekName: null, startDate: '2027-01-09T00:00:00.000Z', contestTypes: [{ contestType: ContestType.BRACKET, runningContestIds: [] }] }] },
    ], comingSoonWithinWeeks: 4, nextLaterStartDate: '2027-02-14T00:00:00.000Z', answeredAt: '2027-01-01T00:00:00.000Z', checkAgainAt: '2027-01-02T00:00:00.000Z' });
  });

  it('answers with what the league already runs on a template\'s offering on a slot and why it cannot set it up, and nothing when it runs none', async () => {
    const offeringAtSlot = mockFn<ContestManagementService['offeringAtSlot']>(() => Promise.resolve({
      offering: buildContestOffering({ templateId: 't1', seasonSlotIds: ['slot-1'], participantCount: 12, startsAt: new Date('2027-02-07T23:30:00.000Z'), endsAt: null }),
      existingContestId: 'c1',
      sameFormatRunning: [{ contestId: 'c2', templateId: 't2' }],
      setUpRefusal: LeagueOfferRefusal.ALREADY_RUNNING,
    }));
    const handlers = createContestManagementHandlers(stubInstance(ContestManagementService, { offeringAtSlot }), NO_MENU, NO_SENDS);

    const reply = await callHandler(handlers.getOfferingAtSlot, stubRequest({ params: { id: 'league-1' }, query: { templateId: 't1', seasonSlotId: 'slot-1' } }));

    expect(offeringAtSlot).toHaveBeenCalledWith({ leagueId: 'league-1', templateId: 't1', seasonSlotId: 'slot-1' });
    expect(reply.body).toEqual({ existingContestId: 'c1', sameFormatRunning: [{ contestId: 'c2', templateId: 't2' }], setUpRefusal: LeagueOfferRefusal.ALREADY_RUNNING });

    offeringAtSlot.mockResolvedValueOnce({ offering: null, existingContestId: null, sameFormatRunning: [], setUpRefusal: null });
    const none = await callHandler(handlers.getOfferingAtSlot, stubRequest({ params: { id: 'league-1' }, query: { templateId: 't1', seasonSlotId: 'slot-9' } }));
    expect(none.body).toEqual({ existingContestId: null, sameFormatRunning: [], setUpRefusal: null });
  });

  it('asks for the games of the path\'s league, the event and the preset, and answers them with the default and why none can be chosen', async () => {
    const chosenGameChoices = mockFn<ContestManagementService['chosenGameChoices']>(() => Promise.resolve({ games: [], usedGames: [], defaultGameId: null, setUpRefusal: LeagueOfferRefusal.ALREADY_RUNNING }));
    const handlers = createContestManagementHandlers(stubInstance(ContestManagementService, { chosenGameChoices }), NO_MENU, NO_SENDS);

    const reply = await callHandler(handlers.getChosenGameChoices, stubRequest({ params: { id: 'league-1' }, query: { sportEventId: 'event-1', templateId: 't1' } }));

    expect(chosenGameChoices).toHaveBeenCalledWith({ leagueId: 'league-1', sportEventId: 'event-1', templateId: 't1' });
    expect(reply.body).toEqual({ games: [], usedGames: [], defaultSportEventRoundMatchGameId: null, setUpRefusal: LeagueOfferRefusal.ALREADY_RUNNING });
  });

  it('answers Create contest\'s menu as the reader gives it for the path\'s league, and tells the browser to ask again before reusing it', async () => {
    const league = { sportLeagueId: 'nfl', name: 'NFL', urlSegment: 'nfl', sportUrlSegment: 'football', isUsed: true };
    const menuOf = mockFn<CreateContestMenuReader['menuOf']>(() => Promise.resolve({
      yourLeagues: [league],
      sports: [{ sport: Sport.FOOTBALL, urlSegment: 'football', isUsed: true, openingSportLeagueId: 'nfl', leagues: [league] }],
      openingSportLeagueId: 'nfl',
      years: [{ championshipYear: 2026, sportLeagueIds: ['nfl'] }],
    }));
    const handlers = createContestManagementHandlers(stubInstance(ContestManagementService, {}), stubInstance(CreateContestMenuReader, { menuOf }), NO_SENDS);

    const reply = await callHandler(handlers.getCreateContestMenu, stubRequest({ params: { id: 'league-1' } }));

    expect(menuOf).toHaveBeenCalledWith('league-1');
    expect(reply.headers['cache-control']).toBe('private, no-cache');
    expect(reply.body).toEqual({
      yourLeagues: [league],
      sports: [{ sport: Sport.FOOTBALL, name: 'Football', urlSegment: 'football', isUsed: true, openingSportLeagueId: 'nfl', leagues: [league] }],
      openingSportLeagueId: 'nfl',
      years: [{ championshipYear: 2026, sportLeagueIds: ['nfl'] }],
    });
  });
});
