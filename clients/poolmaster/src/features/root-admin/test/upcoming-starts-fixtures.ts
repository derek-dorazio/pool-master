import type { UpcomingStartGame, UpcomingStartSlot } from '../upcoming-starts-rows';

/** A Starting soon slot line as the API answers it: an NFL week starting in two hours, covered, with nothing to do. */
export function upcomingSlot(overrides: Partial<UpcomingStartSlot> = {}): UpcomingStartSlot {
  return {
    seasonSlotId: 'slot-1',
    sportLeague: { id: 'nfl', name: 'NFL', sport: 'FOOTBALL', sportUrlSegment: 'football', timeZone: 'America/New_York' },
    name: null,
    slotKind: 'WEEK',
    weekNumber: 15,
    startsAt: '2026-12-11T00:00:00.000Z',
    locksAt: '2026-12-10T23:55:00.000Z',
    lockSource: 'START_TIME',
    status: 'SCHEDULED',
    event: { id: 'event-1', name: 'Regular season', weekName: null, status: 'SCHEDULED' },
    covered: true,
    watchState: 'UPCOMING',
    minutesToStart: 120,
    actions: ['OPEN_EVENT'],
    openFindings: [],
    games: [],
    ...overrides,
  };
}

/** A Game line under a slot: Falcons v Buccaneers, starting with its slot, timed, fed. */
export function upcomingGame(overrides: Partial<UpcomingStartGame> = {}): UpcomingStartGame {
  return {
    id: 'game-1',
    matchNumber: 1,
    gameNumber: 1,
    kickoff: '2026-12-11T00:00:00.000Z',
    kickoffPrecision: 'DATE_TIME',
    kickoffOverrideId: null,
    locksAt: '2026-12-10T23:55:00.000Z',
    lockSource: 'START_TIME',
    status: 'SCHEDULED',
    isNeutralSite: true,
    sides: [{ sideNumber: 1, participantName: 'Falcons' }, { sideNumber: 2, participantName: 'Buccaneers' }],
    watchState: 'UPCOMING',
    minutesToStart: 120,
    actions: [],
    openFindings: [],
    ...overrides,
  };
}
