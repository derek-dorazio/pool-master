import {
  ContestEventChangeKind,
  CupTrophy,
  DigestEventState,
  ContestResultsKind,
  EmailChangedBy,
  EntryReceiptKind,
  EntryReminderKind,
  EventNoticeStage,
  MemberJoinedTiming,
  StandingsMomentKind,
} from '@poolmaster/shared/domain';
import {
  type SystemEmailTemplateDataByKey,
  type SystemEmailTemplateKey,
} from '../../packages/core-api/src/modules/email';

/**
 * Links and pictures point at QA, where every merge to main deploys, so a preview sent to a real
 * inbox shows its pictures and every link opens; localhost means nothing to a mail client.
 */
const QA_HOST = 'https://qa.primetimecommissioner.com';
const GOLF_IMAGE_URL = `${QA_HOST}/email/sports/golf.jpg`;
const MASTERS_PAGE_URL = `${QA_HOST}/play/golf/the-masters`;
const MASTERS_HEADER = {
  sportLeagueName: 'PGA Tour',
  eventName: 'The Masters',
  startsAt: new Date('2027-04-08T12:00:00.000Z'),
  imageUrl: GOLF_IMAGE_URL,
};
/** The Masters a contest is on, in the member contest emails. */
const MASTERS_CONTEST_EVENT = { ...MASTERS_HEADER, startsAt: new Date('2026-04-09T11:40:00.000Z') };
const TIERED_FORMAT = { name: 'Tiered', imageUrl: `${QA_HOST}/email/formats/tiered.png` };
const MASTERS_RULES = 'Pick 1 golfer from each of 6 tiers. The best 4 scores count.';
const MASTERS_SETUPS = [
  {
    formatName: 'Tiered',
    name: 'Tiered: 1 golfer per tier, best 4 count',
    description: 'Pick one golfer from each of 6 tiers. Your best 4 scores count.',
    imageUrl: `${QA_HOST}/email/formats/tiered.png`,
    url: `${QA_HOST}/league/OFFICE24/admin/contests/new/event-1?template=template-1`,
  },
  {
    formatName: 'Survivor',
    name: 'Survivor: pick a golfer to make the cut',
    description: 'Pick one golfer each round. If yours misses the cut, you are out.',
    imageUrl: `${QA_HOST}/email/formats/survivor.png`,
    url: `${QA_HOST}/league/OFFICE24/admin/contests/new/event-1?template=template-2`,
  },
];

/** The reminder's example, whichever way it is sent. */
const ENTRY_REMINDER: SystemEmailTemplateDataByKey['CONTEST_ENTRY_REMINDER'] = {
  userName: 'Morgan Member',
  leagueName: 'Office League',
  contestName: 'Masters Pick 6',
  event: MASTERS_CONTEST_EVENT,
  format: TIERED_FORMAT,
  rules: MASTERS_RULES,
  closingTimeGivenWithinHours: 24,
  entryCount: 14,
  closesAt: new Date('2026-04-09T11:40:00.000Z'),
  hoursBefore: 3,
  openedSlotName: null,
  sentByCommissioner: false,
  standing: { kind: EntryReminderKind.DRAFT, drafts: 1, progress: { made: 4, of: 6 } },
  contestUrl: `${QA_HOST}/league/OFFICE24/contests/contest-1`,
};

/**
 * One filled-in example of every system email, for `npm run email:preview` and the template
 * tests. A template key without an example here doesn't compile.
 */
/** The event notice at its first stage: the Masters is coming up, and not released yet. */
export const COMING_UP_NOTICE = {
  stage: EventNoticeStage.COMING_UP,
  userName: 'Casey Commissioner',
  leagueName: 'Office League',
  event: MASTERS_HEADER,
  released: false,
  setups: MASTERS_SETUPS.map((setup) => ({ ...setup, url: MASTERS_PAGE_URL })),
  lastYear: [{ contestName: 'Masters Pick 6', winners: ['Green Jackets'] }],
  contestsUrl: `${QA_HOST}/league/OFFICE24/admin/contests`,
} satisfies SystemEmailTemplateDataByKey['EVENT_NOTICE'];

/** The event notice at its second stage: the Masters is ready for contests. */
export const READY_NOTICE = {
  stage: EventNoticeStage.READY,
  userName: 'Casey Commissioner',
  leagueName: 'Office League',
  event: MASTERS_HEADER,
  field: '89 golfers',
  setups: MASTERS_SETUPS,
  lastYear: [{ contestName: 'Masters Pick 6', winners: ['Green Jackets'] }],
  eventPageUrl: MASTERS_PAGE_URL,
  contestTypesUrl: `${QA_HOST}/league/OFFICE24/admin/contest-types`,
} satisfies SystemEmailTemplateDataByKey['EVENT_NOTICE'];

export const EMAIL_TEMPLATE_FIXTURES: { [Key in SystemEmailTemplateKey]: SystemEmailTemplateDataByKey[Key] } = {
  LEAGUE_MEMBER_INVITE: {
    recipientEmail: 'morgan@example.com',
    inviterName: 'Casey Commissioner',
    leagueName: 'Office League',
    leagueCode: 'OFFICE24',
    inviteUrl: `${QA_HOST}/invite/abc123def456`,
    message: 'Join us for the Masters pool this year.',
    expiresAt: '2026-04-04T18:30:00.000Z',
  },
  LEAGUE_JOIN_SUCCESS: {
    userName: 'Morgan Member',
    leagueName: 'Office League',
    leagueCode: 'OFFICE24',
    leagueHomeUrl: `${QA_HOST}/league/OFFICE24`,
    teamName: 'Morgan\'s Squad',
    openContests: [{ name: 'Masters Pick 6', url: `${QA_HOST}/league/OFFICE24/contests/contest-1` }],
  },
  SQUAD_OWNER_INVITE: {
    recipientEmail: 'jordan@example.com',
    inviterName: 'Morgan Member',
    squadName: 'Morgan\'s Squad',
    leagueName: 'Office League',
    leagueCode: 'OFFICE24',
    inviteUrl: `${QA_HOST}/team-invite/abc123def456`,
    expiresAt: '2026-04-04T18:30:00.000Z',
    soleOwner: false,
  },
  SQUAD_OWNER_ADDED: {
    userName: 'Jordan Player',
    inviterName: 'Morgan Member',
    squadName: 'Morgan\'s Squad',
    leagueName: 'Office League',
    leagueCode: 'OFFICE24',
    leagueHomeUrl: `${QA_HOST}/league/OFFICE24`,
    soleOwner: false,
  },
  CONTEST_ENTRY_COMPLETED: {
    userName: 'Morgan Member',
    leagueName: 'Office League',
    event: MASTERS_CONTEST_EVENT,
    contestName: 'Masters Pick 6',
    teamName: 'Morgan\'s Squad',
    entryName: 'Entry 1',
    entryUrl: `${QA_HOST}/league/OFFICE24/contests/contest-1/entries/entry-1`,
    submittedAt: '2026-04-08T15:30:00.000Z',
    tiebreaker: '-12',
    receipt: {
      kind: EntryReceiptKind.LINEUP,
      tiers: [
        { tierName: 'Tier A', participantNames: ['Rory McIlroy', 'Ludvig Aberg'] },
        { tierName: 'Tier B', participantNames: ['Tommy Fleetwood', 'Robert MacIntyre'] },
        { tierName: 'Tier C', participantNames: ['Min Woo Lee', 'Sepp Straka'] },
      ],
      changeUntil: new Date('2026-04-09T11:40:00.000Z'),
    },
  },
  CONTEST_STARTED_SUMMARY: {
    userName: 'Morgan Member',
    leagueName: 'Office League',
    contestName: 'Masters Pick 6',
    event: MASTERS_CONTEST_EVENT,
    format: TIERED_FORMAT,
    eventFormat: '4 rounds',
    rules: MASTERS_RULES,
    entryCount: 12,
    hasEntry: false,
    leaderboardUrl: `${QA_HOST}/league/OFFICE24/contests/contest-1`,
  },
  CONTEST_ENTRY_REMINDER: ENTRY_REMINDER,
  CONTEST_ENTRY_REMINDER_SEND: { ...ENTRY_REMINDER, sentByCommissioner: true },
  CONTEST_OPENED: {
    userName: 'Morgan Member',
    leagueName: 'Office League',
    contestName: 'Masters Pick 6',
    event: MASTERS_CONTEST_EVENT,
    events: [{ name: 'The Masters', startsAt: new Date('2026-04-09T11:40:00.000Z') }],
    format: TIERED_FORMAT,
    rules: MASTERS_RULES,
    entriesPerMember: '1 entry per member',
    closesAt: new Date('2026-04-09T11:40:00.000Z'),
    contestUrl: `${QA_HOST}/league/OFFICE24/contests/contest-1`,
  },
  CONTEST_STANDINGS: {
    userName: 'Morgan Member',
    leagueName: 'Office League',
    contestName: 'Masters Pick 6',
    event: MASTERS_CONTEST_EVENT,
    moment: { kind: StandingsMomentKind.ROUND, eventName: 'The Masters', roundNumber: 2 },
    top: [
      { place: '1', entryName: 'Amen Corner', score: '-12', movement: 2, isYours: false },
      { place: 'T2', entryName: 'Green Jackets', score: '-9', movement: 0, isYours: true, entryUrl: `${QA_HOST}/league/OFFICE24/contests/contest-1/entries/entry-green` },
      { place: 'T2', entryName: 'Azalea', score: '-9', movement: -1, isYours: false },
    ],
    yours: [
      { place: '14', entryName: 'Long Shots', score: '+3', movement: -4, isYours: true, entryUrl: `${QA_HOST}/league/OFFICE24/contests/contest-1/entries/entry-long` },
    ],
    entryCount: 18,
    cut: [{ entryName: 'Long Shots', entryUrl: `${QA_HOST}/league/OFFICE24/contests/contest-1/entries/entry-long`, names: ['Danny Willett', 'Mike Weir'] }],
    out: [],
    champions: [],
    leaderboardUrl: `${QA_HOST}/league/OFFICE24/contests/contest-1`,
  },
  CONTEST_RESULTS: {
    userName: 'Morgan Member',
    leagueName: 'Office League',
    contestName: 'Masters Pick 6',
    outcome: {
      kind: ContestResultsKind.SCORED,
      winners: [{ entryName: 'Green Jackets', squadName: 'Morgan Member' }],
      top: [
        { place: '1', entryName: 'Green Jackets', score: '-14', movement: null, isYours: true, entryUrl: `${QA_HOST}/league/OFFICE24/contests/contest-1/entries/entry-green` },
        { place: '2', entryName: 'Amen Corner', score: '-12', movement: null, isYours: false },
        { place: '3', entryName: 'Azalea', score: '-9', movement: null, isYours: false },
      ],
      yours: [
        { place: '14', entryName: 'Long Shots', score: '+3', movement: null, isYours: true, entryUrl: `${QA_HOST}/league/OFFICE24/contests/contest-1/entries/entry-long` },
      ],
      entryCount: 18,
      yourWins: [{ entryName: 'Green Jackets', squadName: 'Morgan Member', entryUrl: `${QA_HOST}/league/OFFICE24/contests/contest-1/entries/entry-green` }],
    },
    leaderboardUrl: `${QA_HOST}/league/OFFICE24/contests/contest-1`,
  },
  CONTEST_EVENT_CHANGED: {
    userName: 'Morgan Member',
    leagueName: 'Office League',
    contestName: 'Masters Pick 6',
    event: { ...MASTERS_HEADER, startsAt: new Date('2027-04-15T12:00:00.000Z') },
    change: {
      kind: ContestEventChangeKind.RESCHEDULED,
      newStart: new Date('2027-04-15T12:00:00.000Z'),
    },
    contestUrl: `${QA_HOST}/league/OFFICE24/contests/contest-1`,
  },

  CONTEST_RESULTS_CORRECTED: {
    userName: 'Casey Commissioner',
    leagueName: 'Office League',
    contestName: 'Sunday Pick\'em',
    slotName: 'Week 12',
    leaderboardUrl: `${QA_HOST}/league/OFFICE24/contests/contest-1`,
  },
  EVENT_NOTICE: READY_NOTICE,
  EVENT_WEEKLY_DIGEST: {
    userName: 'Casey Commissioner',
    leagueName: 'Office League',
    thisWeek: [
      { eventName: 'The Masters', sportLeagueName: 'PGA Tour', startsAt: new Date('2027-04-08T12:00:00.000Z'), imageUrl: GOLF_IMAGE_URL, eventPageUrl: MASTERS_PAGE_URL, state: DigestEventState.READY, createContestUrl: `${QA_HOST}/league/OFFICE24/admin/contests/new/event-1` },
      { eventName: 'Kentucky Derby', sportLeagueName: 'Triple Crown', startsAt: new Date('2027-04-10T22:00:00.000Z'), imageUrl: `${QA_HOST}/email/sports/horse-racing.jpg`, eventPageUrl: null, state: DigestEventState.CONTEST_SET_UP },
    ],
    nextWeek: [
      { eventName: 'RBC Heritage', sportLeagueName: 'PGA Tour', startsAt: new Date('2027-04-15T12:00:00.000Z'), imageUrl: GOLF_IMAGE_URL, eventPageUrl: null, state: DigestEventState.NOT_READY },
    ],
    contestsUrl: `${QA_HOST}/league/OFFICE24/admin/contests`,
  },
  CONTEST_NOT_OPEN: {
    userName: 'Casey Commissioner',
    leagueName: 'Office League',
    contestName: 'Masters Pick 6',
    closesAt: new Date('2027-04-08T12:00:00.000Z'),
    contestAdminUrl: `${QA_HOST}/league/OFFICE24/admin/contests/contest-1`,
  },
  EVENT_STILL_DRAFT: {
    firstName: 'Riley',
    eventName: 'The Masters',
    startsAt: new Date('2027-04-08T12:00:00.000Z'),
    daysLeft: 6,
    stillNeeded: ['its prices have not been assigned'],
    eventAdminUrl: `${QA_HOST}/manage/sports/golf/events/event-1`,
  },
  SLOT_RESETTLED_AUTOMATICALLY: {
    firstName: 'Riley',
    eventName: 'NFL Regular Season',
    slotName: 'Week 12',
    outcome: 'RESETTLED',
    contests: [
      { contestName: 'Sunday Pick\'em', leagueName: 'Office League', state: 'RESETTLED' },
      { contestName: 'Survivor', leagueName: 'Family League', state: 'NOT_RESETTLED' },
    ],
    eventAdminUrl: `${QA_HOST}/manage/sports/football/events/event-1`,
  },
  PASSWORD_RESET: {
    firstName: 'Morgan',
    username: 'morgan',
    resetUrl: `${QA_HOST}/reset-password#token=example-token`,
    expiresInMinutes: 10,
  },
  PASSWORD_CHANGED: {
    firstName: 'Morgan',
    username: 'morgan',
    changedAt: new Date('2026-10-22T14:05:00.000Z'),
    forgotPasswordUrl: `${QA_HOST}/forgot-password`,
  },
  EMAIL_CHANGED: {
    firstName: 'Morgan',
    username: 'morgan',
    newEmail: 'morgan.new@example.com',
    changedAt: new Date('2026-10-22T14:05:00.000Z'),
    changedBy: EmailChangedBy.ACCOUNT_OWNER,
    undoUrl: `${QA_HOST}/undo-email-change#token=example-token`,
    undoDays: 7,
  },
  EMAIL_TEST: {
    environment: 'qa',
    requestedBy: 'poolmaster-admin',
    requestedAt: new Date('2026-10-23T16:20:00.000Z'),
  },
  YEAR_IN_REVIEW: {
    userName: 'Casey Commissioner',
    leagueName: 'Office League',
    squadName: 'Casey Crushers',
    year: 2026,
    championship: {
      place: { name: '2026 Office League Cup', place: '2nd', squadCount: 12, points: '612.5', trophy: CupTrophy.RUNNER_UP },
      medals: { firsts: 4, seconds: 2, thirds: 1, topTens: 11, played: 18 },
    },
    cups: [
      { name: '2026 NFL Cup', place: '1st', squadCount: 12, points: '240', trophy: CupTrophy.CHAMPION },
      { name: '2026 PGA Tour Cup', place: 'T5', squadCount: 12, points: '180', trophy: null },
    ],
    squadYearUrl: `${QA_HOST}/league/OFFICE24/championships/2026/teams/team-casey`,
  },
  LEAGUE_MEMBER_JOINED: {
    userName: 'Casey Commissioner',
    leagueName: 'Office League',
    timing: MemberJoinedTiming.AT_ONCE,
    joined: [{ name: 'Morgan Member', squadName: 'Morgan\'s Squad' }],
    memberCount: 9,
    membersUrl: `${QA_HOST}/league/OFFICE24/admin/teams`,
  },
  CONTEST_EXPANDED: {
    userName: 'Casey Commissioner',
    leagueName: 'Office League',
    contestName: 'Masters Pool',
    entriesPerContest: 50,
    expandedBy: 'Sam Commissioner',
    contestUrl: `${QA_HOST}/league/OFFICE24/admin/contests/contest-1`,
  },
  LEAGUE_PLAN_PREVIEW_ENDING: {
    userName: 'Casey Commissioner',
    leagueName: 'Office League',
    daysLeft: 7,
    endsAt: new Date('2027-04-24T18:30:00.000Z'),
    freeEntriesPerContest: 20,
    freeSportsLeaguesPerYear: 5,
    planUrl: `${QA_HOST}/league/OFFICE24/admin/plan`,
  },
};
