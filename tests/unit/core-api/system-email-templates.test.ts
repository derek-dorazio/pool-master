import {
  BRAND_COLORS,
  EmailTemplateKey,
  PRODUCT_NAME,
  ContestResultsKind,
  EntryReceiptKind,
  EntryReminderKind,
  MemberJoinedTiming,
  StandingsMomentKind,
} from '@poolmaster/shared/domain';
import {
  renderSystemEmailTemplate,
} from '../../../packages/core-api/src/modules/email';
import { displayString, enumLabel } from '@poolmaster/shared/display-strings';
import { ContestEventChangeKind,
  PickWindowScope, CupTrophy, DigestEventState } from '@poolmaster/shared/domain';
import { COMING_UP_NOTICE, EMAIL_TEMPLATE_FIXTURES, READY_NOTICE } from '../../support/email-template-fixtures';

const UTC = { timeZone: 'UTC' };

describe('pool-master-98i system email templates', () => {
  it('renders the league member invite with Primetime Commissioner theme and fallback text', () => {
    const message = renderSystemEmailTemplate('LEAGUE_MEMBER_INVITE', {
      recipientEmail: 'member@example.com',
      inviterName: 'Commissioner One',
      leagueName: 'Mathworks',
      leagueCode: 'MATHWORKS',
      inviteUrl: 'https://app.primetimecommissioner.com/invite/abc123',
      expiresAt: '2026-05-04T18:30:00.000Z',
    }, UTC);

    expect(message.templateKey).toBe('LEAGUE_MEMBER_INVITE');
    expect(message.subject).toBe('Commissioner One invited you to Mathworks');
    expect(message.text).toContain('Primetime Commissioner');
    expect(message.text).toContain('The ultimate game-day contest manager');
    expect(message.text).toContain('Join league: https://app.primetimecommissioner.com/invite/abc123');
    expect(message.html).toContain('Primetime Commissioner');
    expect(message.html).toContain('The ultimate game-day contest manager');
    expect(message.html).toContain('background:#0b1e3f');
    expect(message.html).toContain('background:#f5b800');
  });

  it('calls the co-owned squad a "team" in both owner emails, never a "squad", whether shared or sole-owned', () => {
    for (const soleOwner of [false, true]) {
      const invite = renderSystemEmailTemplate('SQUAD_OWNER_INVITE', {
        ...EMAIL_TEMPLATE_FIXTURES.SQUAD_OWNER_INVITE,
        squadName: 'Birdie Hunters',
        soleOwner,
      }, UTC);
      const added = renderSystemEmailTemplate('SQUAD_OWNER_ADDED', {
        ...EMAIL_TEMPLATE_FIXTURES.SQUAD_OWNER_ADDED,
        squadName: 'Birdie Hunters',
        soleOwner,
      }, UTC);

      for (const message of [invite, added]) {
        expect(message.text).not.toMatch(/squad/i);
        expect(message.html).not.toMatch(/squad/i);
      }
      if (soleOwner) {
        expect(invite.html).toContain('Team invitation');
        expect(added.html).toContain('You own a team');
      } else {
        expect(invite.text).toContain('Co-owners share the team: its entries, picks and results.');
        expect(added.text).toContain('You share the team with its other owners: its entries, picks and results.');
      }
    }
  });

  it('renders the registration and league join success email', () => {
    const message = renderSystemEmailTemplate('LEAGUE_JOIN_SUCCESS', {
      userName: 'Derek Dorazio',
      leagueName: 'Mathworks',
      leagueCode: 'MATHWORKS',
      leagueHomeUrl: 'https://app.primetimecommissioner.com/leagues/league-1',
      openContests: [],
    }, UTC);

    expect(message.templateKey).toBe('LEAGUE_JOIN_SUCCESS');
    expect(message.subject).toBe('Welcome to Mathworks');
    expect(message.text).toContain('your account is registered and you joined Mathworks');
    expect(message.html).toContain('You are in');
    expect(message.html).toContain('Open league');
  });

  const MASTERS_EVENT = EMAIL_TEMPLATE_FIXTURES.CONTEST_OPENED.event;
  const TIERED = EMAIL_TEMPLATE_FIXTURES.CONTEST_OPENED.format;
  const REMINDER_CARD = { format: TIERED, rules: 'Pick 1 golfer from each of 6 tiers. The best 4 scores count.', entryCount: 14 };
  const ENTRY = {
    userName: 'Derek Dorazio',
    leagueName: 'Mathworks',
    teamName: 'Derek Dorazio',
    entryName: 'Entry 1',
    entryUrl: 'https://app.primetimecommissioner.com/entries/entry-1',
    submittedAt: '2026-04-04T15:30:00.000Z',
    event: EMAIL_TEMPLATE_FIXTURES.CONTEST_ENTRY_COMPLETED.event,
  };

  it('renders a lineup receipt with each tier\'s selections, the tiebreaker and when picks close', () => {
    const message = renderSystemEmailTemplate('CONTEST_ENTRY_COMPLETED', {
      ...ENTRY,
      contestName: 'Masters Pick 6',
      tiebreaker: '-12',
      receipt: {
        kind: EntryReceiptKind.LINEUP,
        tiers: [
          { tierName: 'Tier A', participantNames: ['Rory McIlroy', 'Ludvig Aberg'] },
          { tierName: 'Tier B', participantNames: ['Tommy Fleetwood', 'Robert MacIntyre'] },
        ],
        changeUntil: new Date('2026-04-09T11:40:00.000Z'),
      },
    }, UTC);

    expect(message.templateKey).toBe('CONTEST_ENTRY_COMPLETED');
    expect(message.text).toContain('You can change your picks until Thu, Apr 9, 2026.');
    expect(message.subject).toBe('Entry submitted: Masters Pick 6');
    expect(message.text).toContain('- Tier A: Rory McIlroy, Ludvig Aberg');
    expect(message.text).toContain('Tiebreaker: -12');
    expect(message.text).not.toContain('Salary');
    expect(message.html).toContain('Entry completed');
    expect(message.html).toContain('Review entry');
    expect(message.html).toContain('Tommy Fleetwood, Robert MacIntyre');
  });

  it('adds what a budget lineup spent against the salary cap to its receipt', () => {
    const message = renderSystemEmailTemplate('CONTEST_ENTRY_COMPLETED', {
      ...ENTRY,
      contestName: 'Masters Budget',
      receipt: {
        kind: EntryReceiptKind.LINEUP,
        tiers: [{ tierName: 'Golfers', participantNames: ['Scottie Scheffler', 'Min Woo Lee'] }],
        budget: { spent: 48_500, salaryCap: 50_000 },
        changeUntil: new Date('2026-04-09T11:40:00.000Z'),
      },
    }, UTC);

    expect(message.text).toContain('- Salary: $48,500 of $50,000');
  });

  it('renders a pick\'em receipt with each game\'s pick, its spread and its confidence, and says each pick changes until its game starts', () => {
    const message = renderSystemEmailTemplate('CONTEST_ENTRY_COMPLETED', {
      ...ENTRY,
      contestName: 'NFL Pick\'em',
      tiebreaker: '45 total points (Bills at Chiefs)',
      receipt: {
        kind: EntryReceiptKind.GAME_PICKS,
        eventName: 'Week 1',
        games: [
          { matchup: 'Bills at Chiefs', pick: 'Chiefs -3.5', confidence: 2 },
          { matchup: 'Bears at Lions', pick: 'Bears +7', confidence: 1 },
        ],
      },
    }, UTC);

    expect(message.text).toContain('Week 1 picks:');
    expect(message.text).toContain('- Bills at Chiefs: Chiefs -3.5 (2)');
    expect(message.text).toContain('- Bears at Lions: Bears +7 (1)');
    expect(message.text).toContain('Tiebreaker: 45 total points (Bills at Chiefs)');
    expect(message.text).toContain('You can change each pick until it locks, just before its game starts.');
  });

  it('renders a bracket receipt round by round, the final first, with when the bracket locks', () => {
    const message = renderSystemEmailTemplate('CONTEST_ENTRY_COMPLETED', {
      ...ENTRY,
      contestName: 'March Madness',
      receipt: {
        kind: EntryReceiptKind.BRACKET,
        eventName: 'NCAA Tournament',
        rounds: [
          { name: 'Championship', picks: ['Duke'] },
          { name: 'Final Four', picks: ['Duke', 'Houston'] },
        ],
        changeUntil: new Date('2026-03-19T16:15:00.000Z'),
      },
    }, UTC);

    expect(message.text).toContain('NCAA Tournament bracket:');
    expect(message.text).toContain('- Championship: Duke');
    expect(message.text).toContain('- Final Four: Duke, Houston');
    expect(message.text).toContain('You can change your bracket until Thu, Mar 19, 2026.');
  });

  it('renders a survivor receipt with the team, its game and when the pick locks', () => {
    const message = renderSystemEmailTemplate('CONTEST_ENTRY_COMPLETED', {
      ...ENTRY,
      contestName: 'NFL Survivor',
      receipt: {
        kind: EntryReceiptKind.SURVIVOR,
        eventName: 'Week 3',
        picks: [{ team: 'Lions', matchup: 'Bears at Lions', kickoff: new Date('2026-09-20T17:00:00.000Z') }],
      },
    }, UTC);

    expect(message.text).toContain('Week 3 pick:');
    expect(message.text).toContain('- Lions: Bears at Lions, Sun, Sep 20, 2026');
    expect(message.text).toContain('You can change your pick until Sun, Sep 20, 2026.');
  });

  it('renders a sweepstakes receipt with the dealt picks, saying the draw made them and leaving out a submit time', () => {
    const message = renderSystemEmailTemplate('CONTEST_ENTRY_COMPLETED', {
      ...ENTRY,
      submittedAt: undefined,
      contestName: 'Masters Sweepstakes',
      receipt: { kind: EntryReceiptKind.QUICK_PICK, picks: ['Scottie Scheffler', 'Min Woo Lee'] },
    }, UTC);

    expect(message.subject).toBe('Your sweepstakes picks: Masters Sweepstakes');
    expect(message.text).toContain('Derek Dorazio, your Entry 1 entry got its picks in the sweepstakes draw for Masters Sweepstakes.');
    expect(message.text).toContain('- Pick 1: Scottie Scheffler');
    expect(message.text).toContain('- Pick 2: Min Woo Lee');
    expect(message.text).toContain('The sweepstakes draw made these picks for you, so there\'s nothing to change.');
    expect(message.text).not.toContain('Submitted:');
  });

  it('renders a squares receipt with each box\'s row and column numbers by team', () => {
    const message = renderSystemEmailTemplate('CONTEST_ENTRY_COMPLETED', {
      ...ENTRY,
      submittedAt: undefined,
      contestName: 'Super Bowl Squares',
      receipt: {
        kind: EntryReceiptKind.SQUARES,
        rowTeam: 'Eagles',
        columnTeam: 'Chiefs',
        boxes: [{ rowNumber: 0, columnNumber: 7 }, { rowNumber: 3, columnNumber: 3 }],
      },
    }, UTC);

    expect(message.subject).toBe('Your numbers: Super Bowl Squares');
    expect(message.text).toContain('your Entry 1 entry has its numbers drawn for Super Bowl Squares.');
    expect(message.text).toContain('Your boxes:');
    expect(message.text).toContain('- Box 1: Eagles 0, Chiefs 7');
    expect(message.text).toContain('- Box 2: Eagles 3, Chiefs 3');
    expect(message.text).toContain('A box wins when the last digit of each team\'s score matches its numbers.');
  });

  it('renders the contest is live email with the event\'s picture, good luck, the entries, format and event as stats, the rules and a Watch the leaderboard button, and no entry list', () => {
    const message = renderSystemEmailTemplate('CONTEST_STARTED_SUMMARY', {
      userName: 'Derek Dorazio',
      leagueName: 'Mathworks',
      contestName: 'Masters Pick 6',
      event: MASTERS_EVENT,
      format: TIERED,
      eventFormat: '4 rounds',
      rules: 'Pick 1 golfer from each of 6 tiers. The best 4 scores count.',
      entryCount: 2,
      hasEntry: true,
      leaderboardUrl: 'https://app.primetimecommissioner.com/league/MATHWORKS/contests/contest-1/leaderboard',
    }, UTC);

    expect(message.subject).toBe('Masters Pick 6 is live');
    expect(message.text).toContain('The Masters (PGA Tour), Thu, Apr 9, 2026');
    expect(message.text).toContain('Good luck, everyone. Masters Pick 6 is live with 2 entries.');
    expect(message.text).toContain('Entries: 2\nFormat: Tiered\nEvent: 4 rounds\nPick 1 golfer from each of 6 tiers. The best 4 scores count.');
    expect(message.text).toContain('Watch the leaderboard: https://app.primetimecommissioner.com/league/MATHWORKS/contests/contest-1/leaderboard');
    expect(message.text).not.toContain('Augusta National');
    expect(message.text).not.toContain('You didn\'t enter this one');
    expect(message.html).toContain(`src="${MASTERS_EVENT.imageUrl}"`);
    expect(message.html).toContain('PGA Tour · Contest is live');
  });

  it('tells a member with no entry in a live contest that they can still follow it on the leaderboard', () => {
    const message = renderSystemEmailTemplate('CONTEST_STARTED_SUMMARY', {
      userName: 'Morgan Member',
      leagueName: 'Mathworks',
      contestName: 'NFL Week 1 Pick\'em',
      event: { ...MASTERS_EVENT, sportLeagueName: 'NFL', eventName: 'NFL Week 1', startsAt: new Date('2026-09-10T00:20:00.000Z') },
      format: { name: 'Pick\'em', imageUrl: 'https://app.example.test/email/formats/pick-em.png' },
      rules: 'Pick the winner of every game.',
      entryCount: 1,
      hasEntry: false,
      leaderboardUrl: 'https://app.primetimecommissioner.com/league/MATHWORKS/contests/contest-2/leaderboard',
    }, UTC);

    expect(message.text).toContain('You didn\'t enter this one, but you can follow every entry on the leaderboard.');
    expect(message.text).not.toContain('Venue:');
    expect(message.text).not.toContain('Event:');
    expect(message.html).toContain('is live with 1 entry.');
  });

  it('renders the new contest email with the event\'s picture, the contest card with its format, rules and entry limit, when picks close and an Enter contest button', () => {
    const message = renderSystemEmailTemplate('CONTEST_OPENED', {
      userName: 'Morgan Member',
      leagueName: 'Mathworks',
      contestName: 'Masters Pick 6',
      event: MASTERS_EVENT,
      events: [{ name: 'The Masters', startsAt: new Date('2026-04-09T11:40:00.000Z') }],
      format: TIERED,
      rules: 'Pick 1 golfer from each of 6 tiers. The best 4 scores count.',
      entriesPerMember: '1 entry per member',
      closesAt: new Date('2026-04-09T11:40:00.000Z'),
      contestUrl: 'https://app.primetimecommissioner.com/league/MATHWORKS/contests/contest-1',
    }, UTC);

    expect(message.templateKey).toBe('CONTEST_OPENED');
    expect(message.subject).toBe('New contest: Masters Pick 6');
    expect(message.text).toContain('New contest open\nThe Masters (PGA Tour), Thu, Apr 9, 2026');
    expect(message.text).toContain('Masters Pick 6 is open in Mathworks.');
    expect(message.text).toContain('Masters Pick 6 (Tiered)\nPick 1 golfer from each of 6 tiers. The best 4 scores count.\n1 entry per member');
    expect(message.text).toContain('Picks close: Apr 9, 2026, 11:40 AM UTC');
    expect(message.text).not.toContain('Then:');
    expect(message.text).toContain('Enter contest: https://app.primetimecommissioner.com/league/MATHWORKS/contests/contest-1');
    expect(message.html).toContain(`src="${TIERED.imageUrl}"`);
    expect(message.html).toContain('Not affiliated with PGA Tour or any sports league.');
  });

  it('says picks close just before the first game, once its time is set, in the new contest email for a round with no lock yet (#2013)', () => {
    const message = renderSystemEmailTemplate('CONTEST_OPENED', {
      userName: 'Morgan Member',
      leagueName: 'Mathworks',
      contestName: 'Conference Finals Clutch Card',
      event: MASTERS_EVENT,
      events: [{ name: 'The Masters', startsAt: new Date('2026-04-09T11:40:00.000Z') }],
      format: TIERED,
      rules: 'Pick 1 golfer from each of 6 tiers. The best 4 scores count.',
      entriesPerMember: '1 entry per member',
      closesAt: null,
      contestUrl: 'https://app.primetimecommissioner.com/league/MATHWORKS/contests/contest-1',
    }, UTC);

    expect(message.text).toContain('Picks close: Just before the first game, once its time is set');
    expect(message.html).toContain('Just before the first game, once its time is set');
    expect(message.text).not.toContain('When the first game starts');
  });

  it('says a lineup or bracket can change until the first game starts on a receipt for a round not scheduled yet (#2013)', () => {
    const lineup = renderSystemEmailTemplate('CONTEST_ENTRY_COMPLETED', {
      ...ENTRY,
      contestName: 'Conference Finals Clutch Card',
      receipt: { kind: EntryReceiptKind.LINEUP, tiers: [{ tierName: 'Tier A', participantNames: ['Celtics'] }], changeUntil: null },
    }, UTC);
    const bracket = renderSystemEmailTemplate('CONTEST_ENTRY_COMPLETED', {
      ...ENTRY,
      contestName: 'March Madness',
      receipt: { kind: EntryReceiptKind.BRACKET, eventName: 'NCAA Tournament', rounds: [{ name: 'Championship', picks: ['Duke'] }], changeUntil: null },
    }, UTC);

    expect(lineup.text).toContain('You can change your picks until entries close, just before the first game starts.');
    expect(bracket.text).toContain('You can change your bracket until entries close, just before the first game starts.');
  });

  it('lists a multi-event contest\'s events after the first in the new contest email, and says when the first picks close', () => {
    const message = renderSystemEmailTemplate('CONTEST_OPENED', {
      userName: 'Morgan Member',
      leagueName: 'Mathworks',
      contestName: 'Majors Pool',
      event: MASTERS_EVENT,
      format: TIERED,
      events: [
        { name: 'The Masters', startsAt: new Date('2026-04-09T11:40:00.000Z') },
        { name: 'PGA Championship', startsAt: new Date('2026-05-14T11:40:00.000Z') },
      ],
      rules: 'Pick 1 golfer from each of 6 tiers. The best 4 scores count.',
      entriesPerMember: 'No limit on entries per member',
      closesAt: new Date('2026-04-09T11:40:00.000Z'),
      contestUrl: 'https://app.primetimecommissioner.com/league/MATHWORKS/contests/contest-3',
    }, UTC);

    expect(message.text).toContain('Then:\nPGA Championship, Thu, May 14, 2026');
    expect(message.text).toContain('First picks close: Apr 9, 2026, 11:40 AM UTC');
  });

  it('renders the 3-hour entry reminder with the time picks close, in the reader\'s time zone, and a Make your picks button', () => {
    const message = renderSystemEmailTemplate('CONTEST_ENTRY_REMINDER', {
      userName: 'Morgan Member',
      leagueName: 'Office League',
      contestName: 'Masters Pick 6',
      event: MASTERS_EVENT,
      ...REMINDER_CARD,
      closesAt: new Date('2026-04-09T11:40:00.000Z'),
      hoursBefore: 3,
      closingTimeGivenWithinHours: 24,
      openedSlotName: null,
      sentByCommissioner: false,
      standing: { kind: EntryReminderKind.NOT_ENTERED },
      contestUrl: 'https://app.primetimecommissioner.com/league/OFFICE24/contests/contest-1',
    }, { timeZone: 'America/New_York' });

    expect(message.subject).toBe('Picks close soon: Masters Pick 6');
    expect(message.text).toContain('You haven\'t entered Masters Pick 6 for The Masters yet.');
    expect(message.text).toContain('Picks close in 3 hours: Apr 9, 2026, 7:40 AM EDT');
    expect(message.text).toContain('Masters Pick 6 (Tiered)\nPick 1 golfer from each of 6 tiers. The best 4 scores count.\n14 entries so far');
    expect(message.text).toContain('Make your picks: https://app.primetimecommissioner.com/league/OFFICE24/contests/contest-1');
    expect(message.html).toContain('Make your picks');
  });

  it('tells a reader a week\'s picks are open when its window opens, naming the week and when its picks close to the minute, days ahead', () => {
    const message = renderSystemEmailTemplate('CONTEST_ENTRY_REMINDER', {
      userName: 'Morgan Member',
      leagueName: 'Office League',
      contestName: 'NFL Pick\'em',
      event: MASTERS_EVENT,
      ...REMINDER_CARD,
      closesAt: new Date('2026-12-13T18:00:00.000Z'),
      hoursBefore: 80,
      closingTimeGivenWithinHours: 24,
      openedSlotName: 'Week 15',
      sentByCommissioner: false,
      standing: { kind: EntryReminderKind.DRAFT, drafts: 1 },
      contestUrl: 'https://app.primetimecommissioner.com/league/OFFICE24/contests/contest-1',
    }, { timeZone: 'America/New_York' });

    expect(message.subject).toBe('Week 15 picks are open: NFL Pick\'em');
    expect(message.text).toContain('Week 15\'s games are set. Make your NFL Pick\'em picks for it before they close.');
    expect(message.text).toContain('Picks close in 3 days: Dec 13, 2026, 1:00 PM EST');
    expect(message.text).toContain('Make your picks: https://app.primetimecommissioner.com/league/OFFICE24/contests/contest-1');
  });

  it('writes the 3-hour reminder\'s closing time in the reader\'s locale and 24-hour clock', () => {
    const message = renderSystemEmailTemplate('CONTEST_ENTRY_REMINDER', {
      userName: 'Morgan Member',
      leagueName: 'Office League',
      contestName: 'Masters Pick 6',
      event: MASTERS_EVENT,
      ...REMINDER_CARD,
      closesAt: new Date('2026-04-09T11:40:00.000Z'),
      hoursBefore: 3,
      closingTimeGivenWithinHours: 24,
      openedSlotName: null,
      sentByCommissioner: false,
      standing: { kind: EntryReminderKind.NOT_ENTERED },
      contestUrl: 'https://app.primetimecommissioner.com/league/OFFICE24/contests/contest-1',
    }, { timeZone: 'Europe/London', locale: 'en-GB', hour12: false });

    expect(message.text).toContain('Picks close in 3 hours: 9 Apr 2026, 12:40 BST');
  });

  it('gives an entry reminder sent a day or more ahead the date picks close, without a time', () => {
    const message = renderSystemEmailTemplate('CONTEST_ENTRY_REMINDER', {
      userName: 'Morgan Member',
      leagueName: 'Office League',
      contestName: 'Masters Pick 6',
      event: MASTERS_EVENT,
      ...REMINDER_CARD,
      closesAt: new Date('2026-04-09T11:40:00.000Z'),
      hoursBefore: 24,
      closingTimeGivenWithinHours: 24,
      openedSlotName: null,
      sentByCommissioner: false,
      standing: { kind: EntryReminderKind.NOT_ENTERED },
      contestUrl: 'https://app.primetimecommissioner.com/league/OFFICE24/contests/contest-1',
    }, { timeZone: 'America/New_York' });

    expect(message.text).toContain('Picks close in 1 day: Thu, Apr 9, 2026\n');
    expect(message.text).not.toContain('7:40 AM');
  });

  it('tells only the start a moved event is rescheduled to, with its time, never the start it left (#3039)', () => {
    const moved = EMAIL_TEMPLATE_FIXTURES.CONTEST_EVENT_CHANGED;
    const text = renderSystemEmailTemplate('CONTEST_EVENT_CHANGED', moved, { timeZone: 'America/New_York' }).text;

    expect(text).toContain('The Masters has been rescheduled to Apr 15, 2027, 8:00 AM EDT.');
    expect(text).not.toContain('moved from');
    // When entries close is the lock-moved email's to tell (#3440): a moved event never says picks stay open.
    expect(text).not.toContain('stay open');
  });

  it('tells a contest\'s members when its entries now close, with the time and its zone, the event\'s day on the strip and the contest button (#3440)', () => {
    const message = renderSystemEmailTemplate('CONTEST_EVENT_CHANGED', {
      ...EMAIL_TEMPLATE_FIXTURES.CONTEST_EVENT_CHANGED,
      change: { kind: ContestEventChangeKind.LOCK_MOVED, entriesCloseAt: new Date('2027-04-14T04:00:00.000Z'), window: { scope: PickWindowScope.CONTEST } },
    }, { timeZone: 'America/New_York' });

    expect(message.subject).toBe('New entry deadline: Masters Pick 6');
    expect(message.text).toContain('Entries close at a new time\nThe Masters (PGA Tour), Thu, Apr 15, 2027\n');
    expect(message.text).toContain('Entries for Masters Pick 6 now close Apr 14, 2027, 12:00 AM EDT.');
    expect(message.text).toContain('You can enter or change an entry until then.');
    expect(message.text).toContain(`View contest: ${EMAIL_TEMPLATE_FIXTURES.CONTEST_EVENT_CHANGED.contestUrl}`);
  });

  it('names the week whose entries now close for a contest picked week by week (#3440)', () => {
    const message = renderSystemEmailTemplate('CONTEST_EVENT_CHANGED', {
      ...EMAIL_TEMPLATE_FIXTURES.CONTEST_EVENT_CHANGED,
      contestName: 'Office Pick\'em',
      change: { kind: ContestEventChangeKind.LOCK_MOVED, entriesCloseAt: new Date('2027-10-08T00:10:00.000Z'), window: { scope: PickWindowScope.SLOT, contestSeasonSlotId: 'week-5', slotName: 'Week 5' } },
    }, UTC);

    expect(message.subject).toBe('New Week 5 deadline: Office Pick\'em');
    expect(message.text).toContain('Week 5 entries for Office Pick\'em now close Oct 8, 2027, 12:10 AM UTC.');
  });

  it('tells a reader with a draft entry that it won\'t count until submitted', () => {
    const message = renderSystemEmailTemplate('CONTEST_ENTRY_REMINDER', {
      userName: 'Morgan Member',
      leagueName: 'Office League',
      contestName: 'NFL Pick\'em',
      event: { ...MASTERS_EVENT, sportLeagueName: 'NFL', eventName: 'Week 7' },
      ...REMINDER_CARD,
      closesAt: new Date('2026-10-22T00:15:00.000Z'),
      hoursBefore: 3,
      closingTimeGivenWithinHours: 24,
      openedSlotName: null,
      sentByCommissioner: false,
      standing: { kind: EntryReminderKind.DRAFT, drafts: 1 },
      contestUrl: 'https://app.primetimecommissioner.com/league/OFFICE24/contests/contest-2',
    }, UTC);

    expect(message.text).toContain('Your Week 7 entry is saved as a draft. It won\'t count until you submit it.');
    expect(message.text).not.toContain('haven\'t entered');
  });

  describe('live standings', () => {
    const standings = EMAIL_TEMPLATE_FIXTURES.CONTEST_STANDINGS;

    it('names the round in the subject and lists the leaders with each one\'s score and movement since the last email', () => {
      const message = renderSystemEmailTemplate('CONTEST_STANDINGS', standings, UTC);

      expect(message.subject).toBe('After round 2: Masters Pick 6');
      expect(message.text).toContain('Round 2 standings');
      expect(message.text).toContain('Here\'s where Masters Pick 6 stands after round 2 of The Masters.');
      expect(message.text).toContain('Top 3 of 18:');
      expect(message.text).toContain('1. Amen Corner, -12, up 2');
      expect(message.text).toContain('T2. Green Jackets, yours, -9, no change');
      expect(message.text).toContain('T2. Azalea, -9, down 1');
      expect(message.html).toContain('▲2');
      expect(message.html).toContain('▼1');
      expect(message.text).toContain('Full leaderboard: https://qa.primetimecommissioner.com/league/OFFICE24/contests/contest-1');
    });

    it('links each of the reader\'s entries it names, in the standings and in their own news, to that entry opened on the contest page', () => {
      const message = renderSystemEmailTemplate('CONTEST_STANDINGS', standings, UTC);
      const green = 'https://qa.primetimecommissioner.com/league/OFFICE24/contests/contest-1/entries/entry-green';
      const long = 'https://qa.primetimecommissioner.com/league/OFFICE24/contests/contest-1/entries/entry-long';

      expect(message.html).toContain(`<a href="${green}"`);
      expect(message.html.split(`<a href="${long}"`)).toHaveLength(3);
      expect(message.html).not.toContain('/entries/entry-amen');
      expect(message.text).toContain(`T2. Green Jackets, yours, -9, no change <${green}>`);
      expect(message.text).toContain(`Missed the cut from Long Shots: Danny Willett, Mike Weir. <${long}>`);
    });

    it('links a bracket entry\'s champion news and a survivor entry\'s elimination to that entry on the contest page', () => {
      const url = (id: string) => `https://app.example.test/league/OFFICE24/contests/contest-1/entries/${id}`;
      const message = renderSystemEmailTemplate('CONTEST_STANDINGS', {
        ...standings,
        cut: [],
        champions: [{ entryName: 'Blue Devils', entryUrl: url('entry-blue'), team: 'Duke', alive: true, maxPossiblePoints: 280 }],
        out: [{ entryName: 'Bears Believer', entryUrl: url('entry-bears'), team: 'Chicago', weekName: 'Week 5' }],
      }, UTC);

      expect(message.html).toContain(`<a href="${url('entry-blue')}"`);
      expect(message.html).toContain(`<a href="${url('entry-bears')}"`);
      expect(message.text).toContain(`Blue Devils: your champion, Duke, is still alive, with 280 points possible. <${url('entry-blue')}>`);
    });

    it('lists the reader\'s entries placed below the leaders, and their golfers who missed the cut', () => {
      const message = renderSystemEmailTemplate('CONTEST_STANDINGS', standings, UTC);

      expect(message.text).toContain('Your entry:\n14. Long Shots, yours, +3, down 4');
      expect(message.text).toContain('Missed the cut from Long Shots: Danny Willett, Mike Weir.');
    });

    it('shows no movement for an entry with no earlier standings email, and a dash for an entry with nothing scored', () => {
      const message = renderSystemEmailTemplate('CONTEST_STANDINGS', {
        ...standings,
        top: [{ place: null, entryName: 'Late Entry', score: null, movement: null, isYours: false }],
        yours: [],
        entryCount: 1,
        cut: [],
      }, UTC);

      expect(message.text).toContain('Standings:\n-. Late Entry, no score yet\n');
      expect(message.text).not.toContain('Your entr');
      expect(message.text).not.toContain('Missed the cut');
    });

    it('reports a finished event of a season contest with each entry\'s result in it and when the next event\'s picks close', () => {
      const message = renderSystemEmailTemplate('CONTEST_STANDINGS', {
        ...standings,
        moment: {
          kind: StandingsMomentKind.EVENT,
          eventNames: ['The Masters'],
          nextEvent: { name: 'PGA Championship', startsAt: new Date('2026-05-14T11:00:00.000Z'), picksCloseAt: new Date('2026-05-14T11:00:00.000Z') },
        },
        top: [{ place: '1', entryName: 'Amen Corner', score: '-20', movement: null, isYours: false, eventResult: { place: 'T2', score: '-9' } }],
        yours: [],
        entryCount: 1,
        cut: [],
      }, { timeZone: 'America/New_York' });

      expect(message.subject).toBe('After The Masters: Masters Pick 6');
      expect(message.text).toContain('The Masters results');
      expect(message.text).toContain('The Masters is done. Here\'s where Masters Pick 6 stands.');
      expect(message.text).toContain('1. Amen Corner, -20, this event T2, -9');
      expect(message.text).toContain('Next event: PGA Championship, Thu, May 14, 2026');
      expect(message.text).toContain('Picks close: Thu, May 14, 2026');
    });

    it('names every event one season contest email covers when several settled since the last, and says they are done', () => {
      const message = renderSystemEmailTemplate('CONTEST_STANDINGS', {
        ...standings,
        moment: {
          kind: StandingsMomentKind.EVENT,
          eventNames: ['The Masters', 'PGA Championship'],
          nextEvent: { name: 'U.S. Open', startsAt: new Date('2026-06-18T11:00:00.000Z') },
        },
        cut: [],
      }, UTC);

      expect(message.subject).toBe('After The Masters and PGA Championship: Masters Pick 6');
      expect(message.text).toContain('The Masters and PGA Championship are done. Here\'s where Masters Pick 6 stands.');
    });

    it('reports a settled pick\'em week with its winners, its leaders by the week\'s points, the season by points, next week\'s first kickoff and a picks button', () => {
      const message = renderSystemEmailTemplate('CONTEST_STANDINGS', {
        ...standings,
        contestName: 'NFL Pick\'em',
        moment: {
          kind: StandingsMomentKind.PICK_EM_WEEK,
          weeks: [{
            name: 'Week 3',
            winners: [{ entryName: 'Upset City', squadName: 'Casey & Co' }, { entryName: 'Chalk', squadName: 'Pat' }],
            weekLeaders: [
              { place: 'T1', entryName: 'Upset City', score: '13', movement: null, isYours: false },
              { place: 'T1', entryName: 'Chalk', score: '13', movement: null, isYours: false },
            ],
            weekEntryCount: 9,
          }],
          nextWeek: { name: 'Week 4', firstKickoffAt: new Date('2026-09-25T00:15:00.000Z') },
        },
        top: [{ place: '1', entryName: 'Chalk', score: '38', movement: 1, isYours: false }],
        yours: [],
        entryCount: 9,
        cut: [],
        picksUrl: 'https://qa.primetimecommissioner.com/league/OFFICE24/contests/contest-1',
      }, { timeZone: 'America/New_York' });

      expect(message.subject).toBe('After Week 3: NFL Pick\'em');
      expect(message.text).toContain('Week 3 is done. Upset City and Chalk tied for Week 3. Here\'s where NFL Pick\'em stands.');
      expect(message.text).toContain('Week 3, top 2 of 9:\nT1. Upset City, 13\nT1. Chalk, 13');
      expect(message.text).toContain('Season top 1 of 9, by points:\n1. Chalk, 38, up 1');
      expect(message.text).toContain('Next week: Week 4, first kickoff Thu, Sep 24, 2026');
      expect(message.text).toContain('Make picks for next week: https://qa.primetimecommissioner.com/league/OFFICE24/contests/contest-1');
      expect(message.html).toContain('Make picks for next week');
    });

    it('names a pick\'em week\'s single winner as having won it', () => {
      const message = renderSystemEmailTemplate('CONTEST_STANDINGS', {
        ...standings,
        moment: { kind: StandingsMomentKind.PICK_EM_WEEK, weeks: [{ name: 'Week 3', winners: [{ entryName: 'Chalk', squadName: 'Pat' }], weekLeaders: [], weekEntryCount: 1 }] },
        cut: [],
      }, UTC);

      expect(message.text).toContain('Week 3 is done. Chalk won Week 3.');
      expect(message.text).not.toContain('Make picks for next week');
    });

    it('carries each pick\'em week\'s winners and leaders, oldest first, when one email covers several weeks', () => {
      const leader = (entryName: string, score: string) => ({ place: '1', entryName, score, movement: null, isYours: false });
      const message = renderSystemEmailTemplate('CONTEST_STANDINGS', {
        ...standings,
        contestName: 'NFL Pick\'em',
        moment: {
          kind: StandingsMomentKind.PICK_EM_WEEK,
          weeks: [
            { name: 'Week 1', winners: [{ entryName: 'Chalk', squadName: 'Pat' }], weekLeaders: [leader('Chalk', '12')], weekEntryCount: 1 },
            { name: 'Week 2', winners: [{ entryName: 'Upset City', squadName: 'Casey & Co' }], weekLeaders: [leader('Upset City', '11')], weekEntryCount: 1 },
            { name: 'Week 3', winners: [], weekLeaders: [], weekEntryCount: 0 },
          ],
        },
        cut: [],
      }, UTC);

      expect(message.subject).toBe('After Week 1, Week 2, and Week 3: NFL Pick\'em');
      expect(message.text).toContain('Week 1, Week 2, and Week 3 are done. Chalk won Week 1. Upset City won Week 2. Here\'s where NFL Pick\'em stands.');
      expect(message.text).toContain('Week 1, everyone:\n1. Chalk, 12\n\nWeek 2, everyone:\n1. Upset City, 11');
    });

    it('reports a settled survivor week with how many are still in, which entries are out, and the reader\'s entries that went out and why', () => {
      const message = renderSystemEmailTemplate('CONTEST_STANDINGS', {
        ...standings,
        contestName: 'Last One Standing',
        moment: { kind: StandingsMomentKind.SURVIVOR_WEEK, weekNames: ['Week 5'], stillIn: 1, nextWeek: { name: 'Week 6', firstKickoffAt: new Date('2026-10-09T00:15:00.000Z') } },
        top: [
          { place: '1', entryName: 'Iron Man', score: '5', movement: 0, isYours: false },
          { place: 'T2', entryName: 'Bears Believer', score: '4', movement: null, isYours: true, isOut: true },
          { place: 'T2', entryName: 'Sleepy', score: '4', movement: null, isYours: true, isOut: true },
        ],
        yours: [],
        entryCount: 3,
        cut: [],
        out: [
          { entryName: 'Bears Believer', entryUrl: 'https://app.example.test/league/OFFICE24/contests/contest-1/entries/bears-believer', team: 'Chicago Bears', weekName: 'Week 5' },
          { entryName: 'Sleepy', entryUrl: 'https://app.example.test/league/OFFICE24/contests/contest-1/entries/sleepy', team: null, weekName: 'Week 5' },
        ],
      }, UTC);

      expect(message.subject).toBe('After Week 5: Last One Standing');
      expect(message.text).toContain('Week 5 is done. 1 of 3 entries is still in Last One Standing.');
      expect(message.text).toContain('Bears Believer is out: Chicago Bears didn\'t win in Week 5.');
      expect(message.text).toContain('Sleepy is out: it had no pick in Week 5.');
      expect(message.text).toContain('Standings, by weeks survived:\n1. Iron Man, 5, no change\nT2. Bears Believer, yours, 4, out');
      expect(message.text).toContain('Next week: Week 6, first kickoff');
      expect(message.text).not.toContain('Make picks for next week');
    });

    it('reports a finished bracket round with the leaders by points, the reader\'s champion picks and what each entry can still reach, and the next round\'s start', () => {
      const message = renderSystemEmailTemplate('CONTEST_STANDINGS', {
        ...standings,
        contestName: 'March Madness',
        moment: { kind: StandingsMomentKind.BRACKET_ROUND, eventName: 'NCAA Tournament', roundName: 'Sweet 16', nextRound: { name: 'Elite Eight', startsAt: new Date('2026-03-28T22:09:00.000Z') } },
        top: [{ place: '1', entryName: 'Chalk', score: '120', movement: 2, isYours: false }],
        yours: [],
        entryCount: 1,
        cut: [],
        champions: [
          { entryName: 'Blue Devils', entryUrl: 'https://app.example.test/league/OFFICE24/contests/contest-1/entries/blue-devils', team: 'Duke', alive: true, maxPossiblePoints: 280 },
          { entryName: 'Long Shot', entryUrl: 'https://app.example.test/league/OFFICE24/contests/contest-1/entries/long-shot', team: 'Saint Peter\'s', alive: false, maxPossiblePoints: 90 },
        ],
      }, { timeZone: 'America/New_York' });

      expect(message.subject).toBe('After Sweet 16: March Madness');
      expect(message.text).toContain('Sweet 16 results');
      expect(message.text).toContain('Sweet 16 of NCAA Tournament is done. Here\'s where March Madness stands.');
      expect(message.text).toContain('Blue Devils: your champion, Duke, is still alive, with 280 points possible.');
      expect(message.text).toContain('Long Shot: your champion, Saint Peter\'s, is out, with 90 points possible.');
      expect(message.text).toContain('Standings, by points:\n1. Chalk, 120, up 2');
      expect(message.text).toContain('Next round: Elite Eight, Sat, Mar 28, 2026');
    });

    it('names the week or playoff round each survivor entry went out in when one email covers several', () => {
      const entryUrl = 'https://app.example.test/league/OFFICE24/contests/contest-1/entries/bears-believer';
      const message = renderSystemEmailTemplate('CONTEST_STANDINGS', {
        ...standings,
        moment: { kind: StandingsMomentKind.SURVIVOR_WEEK, weekNames: ['Week 18', 'Wild Card Round', 'Divisional Round'], stillIn: 4 },
        cut: [],
        out: [
          { entryName: 'Bears Believer', entryUrl, team: 'Chicago Bears', weekName: 'Divisional Round' },
          { entryName: 'Lions Fan', entryUrl, team: 'Detroit Lions', weekName: 'Week 18' },
        ],
      }, UTC);

      expect(message.subject).toContain('After Week 18, Wild Card Round, and Divisional Round');
      expect(message.text).toContain('Week 18, Wild Card Round, and Divisional Round are done. 4 of');
      expect(message.text).toContain('Bears Believer is out: Chicago Bears didn\'t win in Divisional Round.');
      expect(message.text).toContain('Lions Fan is out: Detroit Lions didn\'t win in Week 18.');
    });
  });

  describe('entry reminder wording by why it goes to the reader', () => {
    const base = {
      userName: 'Morgan Member',
      leagueName: 'Office League',
      contestName: 'Office Pool',
      event: MASTERS_EVENT,
      ...REMINDER_CARD,
      closesAt: new Date('2026-04-09T11:40:00.000Z'),
      hoursBefore: 3,
      closingTimeGivenWithinHours: 24,
      openedSlotName: null,
      sentByCommissioner: false,
      contestUrl: 'https://app.example.test/league/OFFICE24/contests/contest-1',
    };

    it('says how far along a single draft is, as picks made of picks needed', () => {
      const message = renderSystemEmailTemplate('CONTEST_ENTRY_REMINDER', {
        ...base,
        standing: { kind: EntryReminderKind.DRAFT, drafts: 1, progress: { made: 4, of: 6 } },
      }, UTC);

      expect(message.text).toContain('Your The Masters entry is a draft with 4 of 6 picked. It won\'t count until you submit it.');
    });

    it('counts a reader\'s drafts rather than one draft\'s progress when they have several', () => {
      const message = renderSystemEmailTemplate('CONTEST_ENTRY_REMINDER', {
        ...base,
        standing: { kind: EntryReminderKind.DRAFT, drafts: 2 },
      }, UTC);

      expect(message.text).toContain('You have 2 draft entries for The Masters. They won\'t count until you submit them.');
    });

    it('says the league\'s commissioner sent a reminder they sent by hand, in its text and its HTML, and an automatic one says nothing of it', () => {
      const line = 'commissioner sent you this reminder.';
      const data = { ...base, standing: { kind: EntryReminderKind.NOT_ENTERED } } as const;

      const manual = renderSystemEmailTemplate('CONTEST_ENTRY_REMINDER_SEND', { ...data, sentByCommissioner: true }, UTC);
      expect(manual.templateKey).toBe('CONTEST_ENTRY_REMINDER_SEND');
      expect(manual.text).toContain(line);
      expect(manual.html).toContain(line);

      const automatic = renderSystemEmailTemplate('CONTEST_ENTRY_REMINDER', data, UTC);
      expect(automatic.templateKey).toBe('CONTEST_ENTRY_REMINDER');
      expect(automatic.text).not.toContain(line);
      // The same email but for that one line: nothing else is written twice.
      expect(manual.subject).toBe(automatic.subject);
      expect(automatic.html).not.toContain(line);
    });

    it('asks a member not in a random draw to join it, since the draw deals the picks', () => {
      const message = renderSystemEmailTemplate('CONTEST_ENTRY_REMINDER', {
        ...base,
        standing: { kind: EntryReminderKind.NOT_JOINED },
      }, UTC);

      expect(message.subject).toBe('Entries close soon: Office Pool');
      expect(message.text).toContain('Just join Office Pool before entries close. It\'s a sweepstakes, so your picks are made for you.');
      expect(message.text).toContain('Entries close in 3 hours: Apr 9, 2026');
      expect(message.text).toContain(`Join the contest: ${base.contestUrl}`);
      expect(message.text).not.toContain('Make your picks');
    });

    it('asks a squares member without a box to claim one before the game starts or the numbers are drawn', () => {
      const message = renderSystemEmailTemplate('CONTEST_ENTRY_REMINDER', {
        ...base,
        standing: { kind: EntryReminderKind.NO_BOX },
      }, UTC);

      expect(message.subject).toBe('Boxes close soon: Office Pool');
      expect(message.text).toContain('You haven\'t claimed a box on the Office Pool grid yet. Boxes close just before the game starts, or sooner if the numbers are drawn first.');
      expect(message.text).toContain('Game starts in 3 hours: Apr 9, 2026');
      expect(message.text).toContain(`Claim your boxes: ${base.contestUrl}`);
    });
  });

  it('ends an email with a "Stop these emails" link in both bodies when it is given one, and with none otherwise', () => {
    const data = {
      userName: 'Derek Dorazio',
      leagueName: 'Mathworks',
      contestName: 'Masters Pick 6',
      event: MASTERS_EVENT,
      format: TIERED,
      rules: 'Pick 1 golfer from each of 6 tiers. The best 4 scores count.',
      entryCount: 0,
      hasEntry: false,
      leaderboardUrl: 'https://app.example.test/contests/contest-1/leaderboard',
    };
    const unsubscribeUrl = 'https://app.example.test/email/unsubscribe?token=a&b';

    const linked = renderSystemEmailTemplate('CONTEST_STARTED_SUMMARY', data, { ...UTC, unsubscribeUrl });
    const plain = renderSystemEmailTemplate('CONTEST_STARTED_SUMMARY', data, UTC);

    expect(linked.text).toContain(`Stop these emails: ${unsubscribeUrl}`);
    expect(linked.html).toContain('href="https://app.example.test/email/unsubscribe?token=a&amp;b"');
    expect(linked.html).toContain('Stop these emails');
    expect(plain.text).not.toContain('Stop these emails');
    expect(plain.html).not.toContain('Stop these emails');
  });

  it('escapes untrusted HTML in themed message bodies', () => {
    const message = renderSystemEmailTemplate('LEAGUE_JOIN_SUCCESS', {
      userName: '<script>alert("x")</script>',
      leagueName: '<League & Co>',
      leagueCode: 'LEAGUE',
      leagueHomeUrl: 'https://app.primetimecommissioner.com/leagues/league-1?x=<bad>',
      openContests: [{ name: '<Pool & Co>', url: 'https://app.primetimecommissioner.com/contests/c?x="bad"' }],
    }, UTC);

    expect(message.html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(message.html).toContain('&lt;Pool &amp; Co&gt;</a>');
    expect(message.html).not.toContain('x="bad"');
    expect(message.html).toContain('&lt;League &amp; Co&gt;');
    expect(message.html).not.toContain('<script>alert');
    expect(message.html).not.toContain('href="https://app.primetimecommissioner.com/leagues/league-1?x=<bad>"');
  });
});

describe('the test email', () => {
  it('names the environment and the root admin who sent it, and says email from the site is working', () => {
    const message = renderSystemEmailTemplate('EMAIL_TEST', EMAIL_TEMPLATE_FIXTURES.EMAIL_TEST, UTC);

    expect(message.subject).toBe('Primetime Commissioner test email (qa)');
    expect(message.text).toContain('poolmaster-admin sent this test from the qa Email settings on');
    expect(message.text).toContain('It reached you, so email from this site is working.');
    expect(message.html).toContain('It reached you, so email from this site is working.');
  });
});

describe('the year in review', () => {
  it('lists the squad\'s championship place with its trophy, its contest medals and each cup it placed in, and links to its Team history page of the year', () => {
    const message = renderSystemEmailTemplate('YEAR_IN_REVIEW', EMAIL_TEMPLATE_FIXTURES.YEAR_IN_REVIEW, UTC);

    expect(message.subject).toBe('Casey Crushers\' 2026 in Office League');
    expect(message.text).toContain('Here\'s how Casey Crushers did in Office League in 2026.');
    expect(message.text).toContain('2026 Office League Cup: 2nd of 12, 612.5 points · Runner-up');
    expect(message.text).toContain('1sts: 4\n2nds: 2\n3rds: 1\nTop 10s: 11\nContests played: 18');
    expect(message.text).toContain('2026 NFL Cup: 1st of 12, 240 points · Champion');
    expect(message.text).toContain('2026 PGA Tour Cup: T5 of 12, 180 points');
    expect(message.html).toContain('href="https://qa.primetimecommissioner.com/league/OFFICE24/championships/2026/teams/team-casey"');
  });

  it('says no championship contest counted for a squad that placed only in a cup, leaves out the Cups section for one in none, and gives a name not ending in s the usual possessive', () => {
    const cupOnly = renderSystemEmailTemplate('YEAR_IN_REVIEW', { ...EMAIL_TEMPLATE_FIXTURES.YEAR_IN_REVIEW, championship: { place: null, medals: { firsts: 0, seconds: 0, thirds: 0, topTens: 0, played: 0 } } }, UTC);
    const noCups = renderSystemEmailTemplate('YEAR_IN_REVIEW', { ...EMAIL_TEMPLATE_FIXTURES.YEAR_IN_REVIEW, cups: [] }, UTC);

    expect(cupOnly.text).toContain('No championship contest counted for Casey Crushers in 2026.');
    expect(noCups.text).not.toContain('Cups:');
    expect(renderSystemEmailTemplate('YEAR_IN_REVIEW', { ...EMAIL_TEMPLATE_FIXTURES.YEAR_IN_REVIEW, squadName: 'Birdie Brigade' }, UTC).subject).toBe('Birdie Brigade\'s 2026 in Office League');
  });

  it('leaves out the championship section, with no "no championship" line, when the league\'s championship is switched off (issue 2667)', () => {
    const message = renderSystemEmailTemplate('YEAR_IN_REVIEW', { ...EMAIL_TEMPLATE_FIXTURES.YEAR_IN_REVIEW, championship: null }, UTC);

    expect(message.text).not.toContain('Championship:');
    expect(message.text).not.toContain('No championship contest counted');
    expect(message.text).not.toContain('1sts:');
    expect(message.text).toContain('2026 NFL Cup: 1st of 12, 240 points · Champion');
  });

  it('keeps the championship place but leaves out the medal counts when the league\'s cups are switched off (issue 2667)', () => {
    const fixture = EMAIL_TEMPLATE_FIXTURES.YEAR_IN_REVIEW;
    const message = renderSystemEmailTemplate('YEAR_IN_REVIEW', { ...fixture, championship: { place: fixture.championship?.place ?? null, medals: null }, cups: [] }, UTC);

    expect(message.text).toContain('2026 Office League Cup: 2nd of 12, 612.5 points · Runner-up');
    expect(message.text).not.toContain('1sts:');
    expect(message.text).not.toContain('Cups:');
  });

  it('names each trophy with its display string in the recipient\'s language, reading en-US for a language with no module of its own', () => {
    const english = renderSystemEmailTemplate('YEAR_IN_REVIEW', EMAIL_TEMPLATE_FIXTURES.YEAR_IN_REVIEW, UTC);
    const german = renderSystemEmailTemplate('YEAR_IN_REVIEW', EMAIL_TEMPLATE_FIXTURES.YEAR_IN_REVIEW, { ...UTC, language: 'de-DE' });

    for (const trophy of [CupTrophy.CHAMPION, CupTrophy.RUNNER_UP]) {
      expect(english.text).toContain(`points · ${enumLabel('CupTrophy', trophy)}`);
      expect(german.text).toContain(`points · ${enumLabel('CupTrophy', trophy, { locale: 'de-DE' })}`);
    }
    expect(german.text).toBe(english.text);
  });
});

describe('new member joined', () => {
  it('names who joined at once, as which squad, with the member count and a Members and owners button', () => {
    const message = renderSystemEmailTemplate('LEAGUE_MEMBER_JOINED', EMAIL_TEMPLATE_FIXTURES.LEAGUE_MEMBER_JOINED, UTC);

    expect(message.subject).toBe('Morgan Member joined Office League');
    expect(message.text).toContain("Morgan Member joined Office League as Morgan's Squad.");
    expect(message.text).toContain('The league has 9 members now.');
    expect(message.text).toContain('Members and owners: https://qa.primetimecommissioner.com/league/OFFICE24/admin/teams');
    expect(message.html).toContain('href="https://qa.primetimecommissioner.com/league/OFFICE24/admin/teams"');
  });

  it('lists a busy day\'s later joins the next day, each with their squad when they have one, and escapes their names', () => {
    const message = renderSystemEmailTemplate('LEAGUE_MEMBER_JOINED', {
      ...EMAIL_TEMPLATE_FIXTURES.LEAGUE_MEMBER_JOINED,
      timing: MemberJoinedTiming.NEXT_DAY,
      joined: [{ name: 'Dee <b>Bold</b>', squadName: 'Dee Squad' }, { name: 'Eve Early', squadName: null }],
    }, UTC);

    expect(message.subject).toBe('2 more joined Office League');
    expect(message.text).toContain('After the first three, 2 more people joined Office League yesterday:\nDee <b>Bold</b> (Dee Squad)\nEve Early');
    expect(message.html).toContain('Dee &lt;b&gt;Bold&lt;/b&gt; (Dee Squad)<br>Eve Early');
    expect(message.html).not.toContain('<b>Bold</b>');
  });

  it('says "one more person" when a busy day had just one join after the third, and leaves the squad out of a member without one', () => {
    const nextDay = renderSystemEmailTemplate('LEAGUE_MEMBER_JOINED', {
      ...EMAIL_TEMPLATE_FIXTURES.LEAGUE_MEMBER_JOINED,
      timing: MemberJoinedTiming.NEXT_DAY,
    }, UTC);
    const noSquad = renderSystemEmailTemplate('LEAGUE_MEMBER_JOINED', {
      ...EMAIL_TEMPLATE_FIXTURES.LEAGUE_MEMBER_JOINED,
      joined: [{ name: 'Morgan Member', squadName: null }],
      memberCount: 1,
    }, UTC);

    expect(nextDay.text).toContain('After the first three, one more person joined Office League yesterday:');
    expect(noSquad.text).toContain('Morgan Member joined Office League.');
    expect(noSquad.text).toContain('The league has 1 member now.');
  });
});

describe('contest expanded', () => {
  it('says who expanded which contest to how many entries, that it is in the payment history, with a Manage contest button', () => {
    const message = renderSystemEmailTemplate('CONTEST_EXPANDED', EMAIL_TEMPLATE_FIXTURES.CONTEST_EXPANDED, UTC);

    expect(message.subject).toBe('Masters Pool now takes 50 entries');
    expect(message.text).toContain("Masters Pool was expanded to 50 entries by Sam Commissioner. It's in Office League's payment history.");
    expect(message.text).toContain('Manage contest: https://qa.primetimecommissioner.com/league/OFFICE24/admin/contests/contest-1');
    expect(message.html).toContain('href="https://qa.primetimecommissioner.com/league/OFFICE24/admin/contests/contest-1"');
  });

  it('names Primetime Commissioner for a grant, and escapes the contest\'s name', () => {
    const message = renderSystemEmailTemplate('CONTEST_EXPANDED', {
      ...EMAIL_TEMPLATE_FIXTURES.CONTEST_EXPANDED,
      contestName: 'Pool <b>One</b>',
      entriesPerContest: 500,
      expandedBy: null,
    }, UTC);

    expect(message.text).toContain('Pool <b>One</b> was expanded to 500 entries by Primetime Commissioner.');
    expect(message.html).toContain('Pool &lt;b&gt;One&lt;/b&gt; was expanded to 500 entries by Primetime Commissioner.');
    expect(message.html).not.toContain('<b>One</b>');
  });
});

describe('results corrected after a contest settled', () => {
  it('tells a commissioner which slot was settled again on a corrected result, with the contest in the subject and a See the standings button', () => {
    const data = EMAIL_TEMPLATE_FIXTURES.CONTEST_RESULTS_CORRECTED;
    const message = renderSystemEmailTemplate('CONTEST_RESULTS_CORRECTED', data, UTC);

    expect(message.subject).toBe('Results corrected: Sunday Pick\'em');
    expect(message.text).toContain('A result in Week 12 was corrected after Sunday Pick\'em settled, so Week 12 was settled again.\nThe standings and finishes now count the corrected result.');
    expect(message.text).toContain(`See the standings: ${data.leaderboardUrl}`);
    expect(message.html).toContain(`href="${data.leaderboardUrl}"`);
  });

  it('escapes the contest\'s and slot\'s names', () => {
    const message = renderSystemEmailTemplate('CONTEST_RESULTS_CORRECTED', { ...EMAIL_TEMPLATE_FIXTURES.CONTEST_RESULTS_CORRECTED, contestName: 'Pool <b>One</b>', slotName: 'Week <i>' }, UTC);

    expect(message.html).toContain('Pool &lt;b&gt;One&lt;/b&gt;');
    expect(message.html).toContain('Week &lt;i&gt;');
    expect(message.html).not.toContain('<b>One</b>');
  });
});

describe('Premium preview period ending', () => {
  it('frames the end as the close of a gifted preview period, with the end time in the reader\'s zone, what Free allows, and a See your plan button', () => {
    const message = renderSystemEmailTemplate('LEAGUE_PLAN_PREVIEW_ENDING', EMAIL_TEMPLATE_FIXTURES.LEAGUE_PLAN_PREVIEW_ENDING, { timeZone: 'America/New_York' });

    expect(message.subject).toBe('Office League\'s Premium preview period ends in 7 days');
    expect(message.text).toContain('Office League was gifted Premium for its preview period. The preview period ends in 7 days, on Sat, Apr 24, 2027.');
    expect(message.text).toContain('After that, Office League moves to the Free plan: up to 20 entries per contest and 5 sports leagues a year.');
    expect(message.text).toContain('Nothing is deleted: contests keep the entries they have, and Premium features are locked, not removed.');
    expect(message.text).toContain('See your plan: https://qa.primetimecommissioner.com/league/OFFICE24/admin/plan');
    expect(message.html).toContain('href="https://qa.primetimecommissioner.com/league/OFFICE24/admin/plan"');
    expect(`${message.subject} ${message.text}`.toLowerCase()).not.toContain('expire');
  });

  it('says the last reminder ends tomorrow, and leaves out a Free limit set to unlimited', () => {
    const message = renderSystemEmailTemplate('LEAGUE_PLAN_PREVIEW_ENDING', {
      ...EMAIL_TEMPLATE_FIXTURES.LEAGUE_PLAN_PREVIEW_ENDING,
      daysLeft: 1,
      freeSportsLeaguesPerYear: null,
    }, UTC);

    expect(message.subject).toBe('Office League\'s Premium preview period ends tomorrow');
    expect(message.text).toContain('The preview period ends tomorrow, on Sat, Apr 24, 2027.');
    expect(message.text).toContain('After that, Office League moves to the Free plan: up to 20 entries per contest.');
  });

  it('escapes the league\'s name in the HTML', () => {
    const message = renderSystemEmailTemplate('LEAGUE_PLAN_PREVIEW_ENDING', {
      ...EMAIL_TEMPLATE_FIXTURES.LEAGUE_PLAN_PREVIEW_ENDING,
      leagueName: 'Pool <i>One</i>',
    }, UTC);

    expect(message.html).toContain('Pool &lt;i&gt;One&lt;/i&gt; was gifted Premium');
    expect(message.html).not.toContain('<i>One</i>');
  });
});

describe('the email renderers', () => {
  it('renders every template\'s preview example with a subject, a plain-text twin, the branded HTML shell and the unread-replies footer', () => {
    for (const templateKey of Object.values(EmailTemplateKey)) {
      const message = renderSystemEmailTemplate(templateKey, EMAIL_TEMPLATE_FIXTURES[templateKey], UTC);

      expect(message.templateKey).toBe(templateKey);
      expect(message.subject.length).toBeGreaterThan(0);
      expect(message.text).toContain('Primetime Commissioner');
      expect(message.text).toContain('Replies to this email aren\'t read.');
      expect(message.html).toMatch(/^<!doctype html>/);
      expect(message.html).toContain('Replies to this email aren&#39;t read.');
    }
  });

  it('names the league on the right of the brand bar in every email sent from a league, and leaves it empty in account and root admin email', () => {
    const brandBarLeague = (html: string) => /<td align="right" style="font-size:13px;color:[^"]*">([^<]*)<\/td>/.exec(html)?.[1];
    for (const templateKey of Object.values(EmailTemplateKey)) {
      const data: object = EMAIL_TEMPLATE_FIXTURES[templateKey];
      const leagueName = 'leagueName' in data && typeof data.leagueName === 'string' ? data.leagueName : '';

      expect({ templateKey, league: brandBarLeague(renderSystemEmailTemplate(templateKey, EMAIL_TEMPLATE_FIXTURES[templateKey], UTC).html) })
        .toEqual({ templateKey, league: leagueName.replace(/'/g, '&#39;').replace(/&(?!#39;)/g, '&amp;') });
    }
  });
});

describe('the site\'s type in email', () => {
  it('sets the wordmark in the brand bar in italic caps, as the site header does', () => {
    const { html } = renderSystemEmailTemplate('EVENT_NOTICE', READY_NOTICE, UTC);

    expect(html).toMatch(/font-style:italic;[^"]*text-transform:uppercase;[^"]*">Primetime Commissioner</);
  });

  it('sets small uppercase labels in label blue on white and navy haze on a navy band, never the old grey or light gold', () => {
    const { html } = renderSystemEmailTemplate('EVENT_NOTICE', READY_NOTICE, UTC);
    const labelColours = [...html.matchAll(/letter-spacing:0\.1[24]em;text-transform:uppercase;color:([^;"]+)/g)].map((match) => match[1]);

    expect(labelColours).toContain(BRAND_COLORS.fieldBlue);
    expect(labelColours).toContain(BRAND_COLORS.navyHaze);
    expect(labelColours).not.toContain(BRAND_COLORS.muted);
    expect(labelColours).not.toContain('#ffd86b');
  });
});

describe('the event notice at each stage', () => {
  it('says the event is coming up, that it isn\'t open for contests yet and how each way to play works, with a button to the league\'s contests, word for word', () => {
    const message = renderSystemEmailTemplate('EVENT_NOTICE', COMING_UP_NOTICE, UTC);

    expect(message.subject).toBe('Coming up: The Masters');
    expect(message.text.split('\n')).toEqual([
      'Primetime Commissioner',
      'The ultimate game-day contest manager',
      '',
      'Coming up soon',
      'The Masters (PGA Tour), Thu, Apr 8, 2027',
      '',
      'Hi Casey Commissioner,',
      '',
      'The Masters starts Thu, Apr 8, 2027. Get ready to set up Office League\'s contest.',
      'It isn\'t open for contests yet. We\'ll email you when it is.',
      '',
      'Ways to play:',
      'Tiered: 1 golfer per tier, best 4 count: https://qa.primetimecommissioner.com/play/golf/the-masters',
      'Survivor: pick a golfer to make the cut: https://qa.primetimecommissioner.com/play/golf/the-masters',
      '',
      'Last year in Office League:',
      'Green Jackets won Masters Pick 6.',
      '',
      'Plan your contest: https://qa.primetimecommissioner.com/league/OFFICE24/admin/contests',
      '',
      'Replies to this email aren\'t read.',
      'Not affiliated with PGA Tour or any sports league.',
    ]);
  });

  it('says the event is ready, with each way to play opening Create contest, its field and a button to every way to play, word for word', () => {
    const message = renderSystemEmailTemplate('EVENT_NOTICE', READY_NOTICE, UTC);

    expect(message.subject).toBe('Ready for contests: The Masters');
    expect(message.text.split('\n')).toEqual([
      'Primetime Commissioner',
      'The ultimate game-day contest manager',
      '',
      'Ready for contests',
      'The Masters (PGA Tour), Thu, Apr 8, 2027',
      '',
      'Hi Casey Commissioner,',
      '',
      'The Masters is ready. Pick a way to play and set up Office League\'s contest with it already chosen.',
      '',
      'Choose a way to play:',
      'Tiered: 1 golfer per tier, best 4 count: https://qa.primetimecommissioner.com/league/OFFICE24/admin/contests/new/event-1?template=template-1',
      'Survivor: pick a golfer to make the cut: https://qa.primetimecommissioner.com/league/OFFICE24/admin/contests/new/event-1?template=template-2',
      '',
      'Last year in Office League:',
      'Green Jackets won Masters Pick 6.',
      '',
      'See every way to play: https://qa.primetimecommissioner.com/play/golf/the-masters',
      'Field: 89 golfers',
      '',
      'Replies to this email aren\'t read.',
      'Not affiliated with PGA Tour or any sports league.',
    ]);
  });
});

describe('the event emails\' header and contest type tiles', () => {
  const data = READY_NOTICE;

  it("puts the sport's picture above a band naming the sport league, the email, the event and its day, so the event reads with images blocked", () => {
    const message = renderSystemEmailTemplate('EVENT_NOTICE', data, UTC);

    expect(message.html).toContain(`<img src="${data.event.imageUrl}" alt=""`);
    expect(message.html).toContain('PGA Tour · Ready for contests');
    expect(message.html).toContain('>The Masters</');
    expect(message.html).toContain('Thu, Apr 8, 2027');
    expect(message.text).toContain('Ready for contests\nThe Masters (PGA Tour), Thu, Apr 8, 2027');
    expect(message.html).toContain('Office League</td>');
  });

  it('draws each setup as one linked tile with its way to play above the rest of its name, starting with a capital', () => {
    const message = renderSystemEmailTemplate('EVENT_NOTICE', data, UTC);
    const survivor = data.setups[1];

    expect(message.html).toContain(`src="${survivor.imageUrl}"`);
    expect(message.html).toContain('>Pick a golfer to make the cut<');
    expect(message.html).not.toContain('>Survivor: pick a golfer');
    expect(message.html).toContain(`href="${survivor.url.replace(/&/g, '&amp;')}"`);
    expect(message.text).toContain(`Survivor: pick a golfer to make the cut: ${survivor.url}`);
  });

  it("labels C2's tiles \"Set up\" and C1's \"How it works\", since C1's open the contest types page rather than Create contest", () => {
    const ready = renderSystemEmailTemplate('EVENT_NOTICE', data, UTC);
    const comingUp = renderSystemEmailTemplate('EVENT_NOTICE', COMING_UP_NOTICE, UTC);

    expect(ready.html).toContain('Set up &rarr;');
    expect(ready.html).not.toContain('How it works');
    expect(comingUp.html).toContain('How it works &rarr;');
    expect(comingUp.html).not.toContain('Set up &rarr;');
  });

  it('names the event once in the Ready for contests intro', () => {
    const message = renderSystemEmailTemplate('EVENT_NOTICE', data, UTC);

    expect(message.text).toContain("The Masters is ready. Pick a way to play and set up Office League's contest with it already chosen.");
  });

  it('leaves out an event without a sport league name from the eyebrow, the heading line and the footer instead of showing an empty name', () => {
    const message = renderSystemEmailTemplate('EVENT_NOTICE', { ...data, event: { ...data.event, sportLeagueName: '' } }, UTC);

    expect(message.html).toContain('>Ready for contests<');
    expect(message.html).not.toContain(' · Ready for contests');
    expect(message.text).toContain('Ready for contests\nThe Masters, Thu, Apr 8, 2027');
    expect(message.text).toContain('Not affiliated with any sports league.');
    expect(message.text).not.toContain('with  or');
  });

  it("points C2's button at the event page when there is one, and at the contest types page without one", () => {
    const withPage = renderSystemEmailTemplate('EVENT_NOTICE', data, UTC);
    const withoutPage = renderSystemEmailTemplate('EVENT_NOTICE', { ...data, eventPageUrl: null }, UTC);

    expect(withPage.html).toContain(`href="${data.eventPageUrl}"`);
    expect(withoutPage.html).toContain(`href="${data.contestTypesUrl}"`);
    expect(withoutPage.text).toContain(`See every way to play: ${data.contestTypesUrl}`);
  });

  it("links a digest event's name to its event page when it has one, and leaves it plain otherwise", () => {
    const digest = EMAIL_TEMPLATE_FIXTURES.EVENT_WEEKLY_DIGEST;
    const message = renderSystemEmailTemplate('EVENT_WEEKLY_DIGEST', digest, UTC);

    expect(message.html).toContain(`<a href="${digest.thisWeek[0].eventPageUrl}"`);
    expect(message.html.match(/\/play\//g)).toHaveLength(1);
  });

  it("heads the digest's weeks with the This week and Next week display strings and states each event with its DigestEventState display string", () => {
    const message = renderSystemEmailTemplate('EVENT_WEEKLY_DIGEST', EMAIL_TEMPLATE_FIXTURES.EVENT_WEEKLY_DIGEST, UTC);

    expect(message.text).toContain(`${displayString('word.thisWeek')}:`);
    expect(message.text).toContain(`${displayString('word.nextWeek')}:`);
    expect(message.text).toContain(`${enumLabel('DigestEventState', DigestEventState.READY)}. Create contest: `);
    expect(message.text).toContain(enumLabel('DigestEventState', DigestEventState.CONTEST_SET_UP));
    expect(message.text).toContain(enumLabel('DigestEventState', DigestEventState.NOT_READY));
    expect(message.html).toContain(`${enumLabel('DigestEventState', DigestEventState.READY)}: <a href=`);
  });

  it('names every sport league the email mentions in the footer, saying we are affiliated with none of them', () => {
    const message = renderSystemEmailTemplate('EVENT_WEEKLY_DIGEST', EMAIL_TEMPLATE_FIXTURES.EVENT_WEEKLY_DIGEST, UTC);

    expect(message.text).toContain('Not affiliated with PGA Tour, Triple Crown, or any sports league.');
    expect(message.html).toContain('Not affiliated with PGA Tour, Triple Crown, or any sports league.');
  });
});

describe('the member contest emails\' header, contest card and places', () => {
  const standings = EMAIL_TEMPLATE_FIXTURES.CONTEST_STANDINGS;
  const results = EMAIL_TEMPLATE_FIXTURES.CONTEST_RESULTS;

  it('opens the standings with the event as a strip naming the contest and its entries, then the reader\'s best place and how it moved', () => {
    const message = renderSystemEmailTemplate('CONTEST_STANDINGS', standings, UTC);

    expect(message.text).toContain('Round 2 standings\nThe Masters (PGA Tour), Masters Pick 6 · 18 entries');
    expect(message.text).toContain('Your place: T2, Green Jackets, -9. Same place as the last update.');
    expect(message.html).toContain(`src="${standings.event.imageUrl}"`);
    expect(message.html).toContain('>T2</td>');
  });

  it('links the entry named in the reader\'s place callout to that entry opened on the contest page, in HTML and text', () => {
    const message = renderSystemEmailTemplate('CONTEST_STANDINGS', standings, UTC);
    const final = renderSystemEmailTemplate('CONTEST_RESULTS', results, UTC);
    const greenUrl = 'https://qa.primetimecommissioner.com/league/OFFICE24/contests/contest-1/entries/entry-green';

    expect(message.text).toContain(`Your place: T2, Green Jackets, -9. Same place as the last update. <${greenUrl}>`);
    const callout = message.html.slice(message.html.indexOf(`<a href="${greenUrl}"`));
    expect(callout.slice(callout.indexOf('>') + 1)).toMatch(/^Green Jackets<\/a> · -9/);
    expect(final.text).toContain(`Your place: 1st, Green Jackets, -14. Your final place. <${greenUrl}>`);
  });

  it('leaves the place callout unlinked when the reader\'s line carries no entry link', () => {
    const message = renderSystemEmailTemplate('CONTEST_STANDINGS', {
      ...standings,
      top: standings.top.map((line) => ({ ...line, entryUrl: undefined })),
      yours: standings.yours.map((line) => ({ ...line, entryUrl: undefined })),
    }, UTC);

    expect(message.text).toMatch(/Your place: T2, Green Jackets, -9\. Same place as the last update\.\n/);
  });

  it('marks the reader\'s rows "YOU" on a gold tint and leaves everyone else\'s plain', () => {
    const message = renderSystemEmailTemplate('CONTEST_STANDINGS', standings, UTC);

    expect(message.html.match(/>YOU</g)).toHaveLength(2);
    expect(message.html).not.toContain('(yours)');
  });

  it('gives a reader whose only placed entry moved up the places it climbed, and no callout to a reader with no entry', () => {
    const climbed = renderSystemEmailTemplate('CONTEST_STANDINGS', {
      ...standings,
      top: standings.top.map((line) => ({ ...line, isYours: line.entryName === 'Amen Corner' })),
      yours: [],
    }, UTC);
    const watching = renderSystemEmailTemplate('CONTEST_STANDINGS', {
      ...standings,
      top: standings.top.map((line) => ({ ...line, isYours: false })),
      yours: [],
    }, UTC);

    expect(climbed.text).toContain('Your place: 1st, Amen Corner, -12. Up 2 places since the last update.');
    expect(watching.text).not.toContain('Your place');
  });

  it('heads the final results with a trophy and the winner, then gives the reader their final place', () => {
    const message = renderSystemEmailTemplate('CONTEST_RESULTS', results, UTC);

    expect(message.text).toContain('Final results\nGreen Jackets wins');
    expect(message.text).toContain('Your place: 1st, Green Jackets, -14. Your final place.');
    expect(message.html).toContain('Masters Pick 6 · Final results');
    expect(message.html).toContain('Morgan Member · -14');
  });

  it('links the reader\'s entries in the final results, the congratulations and their place callout included, to each entry opened on the contest page', () => {
    const message = renderSystemEmailTemplate('CONTEST_RESULTS', results, UTC);
    const green = 'https://qa.primetimecommissioner.com/league/OFFICE24/contests/contest-1/entries/entry-green';

    expect(message.html.split(`<a href="${green}"`)).toHaveLength(4);
    expect(message.html).toContain('/entries/entry-long');
    expect(message.text).toContain(`Congratulations, Morgan Member won Masters Pick 6 with Green Jackets! <${green}>`);
  });

  it('links a results email that ended with no scores to the contest\'s final leaderboard, as a scored one does', () => {
    const noScores = renderSystemEmailTemplate('CONTEST_RESULTS', {
      ...results,
      outcome: { kind: ContestResultsKind.NO_SCORES, cancelledEvents: ['The Masters'] },
    }, UTC);

    expect(noScores.text).toContain(`View contest: ${results.leaderboardUrl}`);
    expect(noScores.html).toContain(`href="${results.leaderboardUrl}"`);
  });

  it('heads tied final results with every winner', () => {
    const outcome = results.outcome.kind === ContestResultsKind.SCORED ? results.outcome : undefined;
    if (!outcome) throw new Error('the fixture is scored');
    const message = renderSystemEmailTemplate('CONTEST_RESULTS', {
      ...results,
      outcome: { ...outcome, winners: [...outcome.winners, { entryName: 'Amen Corner', squadName: 'Casey & Co' }] },
    }, UTC);

    expect(message.text).toContain('Green Jackets and Amen Corner tie for first');
  });

  it('shows the new start under a moved event, and no date under a cancelled one', () => {
    const moved = renderSystemEmailTemplate('CONTEST_EVENT_CHANGED', EMAIL_TEMPLATE_FIXTURES.CONTEST_EVENT_CHANGED, UTC);
    const cancelled = renderSystemEmailTemplate('CONTEST_EVENT_CHANGED', {
      ...EMAIL_TEMPLATE_FIXTURES.CONTEST_EVENT_CHANGED,
      change: { kind: ContestEventChangeKind.CANCELLED },
    }, UTC);

    expect(moved.text).toContain('Event moved\nThe Masters (PGA Tour), Thu, Apr 15, 2027\n');
    expect(cancelled.text).toContain('Event cancelled\nThe Masters (PGA Tour)\n');
  });

  it('tells a guesser their slot\'s tiebreaker game changed, that their guess stays and when it closes, with no date under the event', () => {
    const changed = renderSystemEmailTemplate('CONTEST_EVENT_CHANGED', {
      ...EMAIL_TEMPLATE_FIXTURES.CONTEST_EVENT_CHANGED,
      contestName: 'Office Pick\'em',
      change: { kind: ContestEventChangeKind.TIEBREAKER_GAME_CHANGED, slotName: 'Week 14', gameStartsAt: new Date('2027-12-13T01:20:00.000Z') },
    }, UTC);

    expect(changed.subject).toBe('New tiebreaker game: Week 14');
    expect(changed.text).toContain('Tiebreaker game changed\nThe Masters (PGA Tour)\n');
    expect(changed.text).toContain('The tiebreaker game for Week 14 in Office Pick\'em has changed.');
    expect(changed.text).toContain('Your guess of the total score stays on your entry, and you can change it until it starts on Dec 13, 2027, 1:20 AM UTC.');
  });

  it('counts down to a reminder\'s close in hours under a day and in days beyond, and shows the contest card with the entries so far', () => {
    const reminder = EMAIL_TEMPLATE_FIXTURES.CONTEST_ENTRY_REMINDER;
    const soon = renderSystemEmailTemplate('CONTEST_ENTRY_REMINDER', reminder, UTC);
    const twoDays = renderSystemEmailTemplate('CONTEST_ENTRY_REMINDER', { ...reminder, hoursBefore: 48, entryCount: 1 }, UTC);

    expect(soon.html).toContain('>3 hours</div>');
    expect(soon.text).toContain('14 entries so far');
    expect(twoDays.html).toContain('>2 days</div>');
    expect(twoDays.text).toContain('1 entry so far');
    expect(soon.html).toContain(`src="${reminder.format.imageUrl}"`);
  });

  it('puts the event the picks are for across the top of an entry receipt', () => {
    const receipt = EMAIL_TEMPLATE_FIXTURES.CONTEST_ENTRY_COMPLETED;
    const message = renderSystemEmailTemplate('CONTEST_ENTRY_COMPLETED', receipt, UTC);

    expect(message.text).toContain('Entry completed\nThe Masters (PGA Tour), Thu, Apr 9, 2026');
    expect(message.html).toContain(`src="${receipt.event.imageUrl}"`);
    expect(message.text).toContain('Not affiliated with PGA Tour or any sports league.');
  });
});

describe('the email preview examples', () => {
  it('link and load pictures in every preview email from QA, never localhost, so each link and picture works in a real inbox', () => {
    const templateKeys = Object.values(EmailTemplateKey);
    const linksOffQa = templateKeys.flatMap((templateKey) => {
      const message = renderSystemEmailTemplate(templateKey, EMAIL_TEMPLATE_FIXTURES[templateKey], UTC);
      const hrefs = [...message.html.matchAll(/(?:href|src)="([^"]+)"/g)].map((match) => match[1]);
      const textUrls = message.text.match(/https?:\/\/\S+/g) ?? [];
      return [...hrefs, ...textUrls]
        .filter((url) => !url.startsWith('https://qa.primetimecommissioner.com/') && !url.startsWith('mailto:'))
        .map((url) => `${templateKey}: ${url}`);
    });

    expect(linksOffQa).toEqual([]);
  });
});

describe('the root admins\' automatic Re-settle email', () => {
  const resettled = EMAIL_TEMPLATE_FIXTURES.SLOT_RESETTLED_AUTOMATICALLY;

  it('says the slot was re-settled by itself, listing each contest settled again or standing for its closed year, with a link to the event', () => {
    const message = renderSystemEmailTemplate('SLOT_RESETTLED_AUTOMATICALLY', resettled, UTC);

    expect(message.subject).toBe('Re-settled automatically: Week 12 of NFL Regular Season');
    expect(message.text).toContain('- Sunday Pick\'em (Office League): settled again');
    expect(message.text).toContain('- Survivor (Family League): ');
    expect(message.text).toContain(`Open event: ${resettled.eventAdminUrl}`);
    expect(message.html).toContain(resettled.eventAdminUrl);
  });

  it('asks the root admins to step in when contests were not settled again, naming them, or when the slot never completed again, listing no contests', () => {
    const notResettled = renderSystemEmailTemplate('SLOT_RESETTLED_AUTOMATICALLY', {
      ...resettled,
      outcome: 'CONTESTS_NOT_RESETTLED',
      contests: [{ contestName: 'Sunday Pick\'em', leagueName: 'Office League', state: 'NOT_RESETTLED' }],
    }, UTC);
    const notComplete = renderSystemEmailTemplate('SLOT_RESETTLED_AUTOMATICALLY', { ...resettled, outcome: 'SLOT_NOT_COMPLETE', contests: [] }, UTC);

    expect(notResettled.subject).toBe('Re-settle needs you: Week 12 of NFL Regular Season');
    expect(notResettled.text).toContain('Sunday Pick\'em (Office League): not settled again');
    expect(notComplete.subject).toBe('Re-settle needs you: Week 12 of NFL Regular Season');
    expect(notComplete.text).toContain('have not completed it again for a day');
    expect(notComplete.text).not.toContain('Contests on the slot');
  });
});

describe('the root admin event emails read their words from the display strings', () => {
  const draft = EMAIL_TEMPLATE_FIXTURES.EVENT_STILL_DRAFT;
  const resettled = EMAIL_TEMPLATE_FIXTURES.SLOT_RESETTLED_AUTOMATICALLY;

  it.each([
    { daysLeft: 1, stillNeeded: ['its prices have not been assigned'] },
    { daysLeft: 6, stillNeeded: [] },
  ])('writes the Still in draft email with $daysLeft day(s) left and $stillNeeded.length thing(s) needed in the display strings\' words', ({ daysLeft, stillNeeded }) => {
    const data = { ...draft, daysLeft, stillNeeded };
    const message = renderSystemEmailTemplate('EVENT_STILL_DRAFT', data, UTC);
    const intro = displayString('email.eventStillDraft.intro', { count: daysLeft, event: data.eventName, day: 'Thu, Apr 8, 2027' });
    const needed = stillNeeded.length > 0
      ? `${displayString('email.eventStillDraft.stillNeeded')}:`
      : displayString('email.eventStillDraft.ready');

    expect(message.subject).toBe(displayString('email.eventStillDraft.subject', { event: data.eventName }));
    expect(message.html).toContain(displayString('email.eventStillDraft.title'));
    expect(message.text).toContain(intro);
    expect(message.text).toContain(needed);
    expect(message.text).toContain(`${displayString('email.eventStillDraft.openEvent')}: ${data.eventAdminUrl}`);
  });

  it.each(['RESETTLED', 'CONTESTS_NOT_RESETTLED', 'SLOT_NOT_COMPLETE', 'YEAR_CLOSED'] as const)(
    'writes the automatic re-settle email for the %s outcome in the display strings\' words',
    (outcome) => {
      const message = renderSystemEmailTemplate('SLOT_RESETTLED_AUTOMATICALLY', { ...resettled, outcome }, UTC);
      const what = displayString('email.slotResettledAutomatically.slotOfEvent', { slot: resettled.slotName, event: resettled.eventName });

      expect(message.subject).toBe(displayString(`email.slotResettledAutomatically.subject_${outcome}`, { what }));
      expect(message.html).toContain(displayString(`email.slotResettledAutomatically.title_${outcome}`));
      expect(message.text).toContain(displayString(`email.slotResettledAutomatically.intro_${outcome}`, { what }));
      expect(message.text).toContain(`${displayString('email.slotResettledAutomatically.contestsOnSlot')}:`);
      for (const contest of resettled.contests) {
        const state = displayString(`email.slotResettledAutomatically.state_${contest.state}`);
        expect(message.text).toContain(`${contest.contestName} (${contest.leagueName}): ${state}`);
      }
      expect(message.text).toContain(`${displayString('email.slotResettledAutomatically.openEvent')}: ${resettled.eventAdminUrl}`);
    },
  );
});

describe('the root admin test email reads its words from the display strings', () => {
  it('writes the subject, title and both sentences in the display strings\' words', () => {
    const data = EMAIL_TEMPLATE_FIXTURES.EMAIL_TEST;
    const message = renderSystemEmailTemplate('EMAIL_TEST', data, UTC);
    const words = { environment: data.environment };

    expect(message.subject).toBe(displayString('email.emailTest.subject', { product: PRODUCT_NAME, ...words }));
    expect(message.html).toContain(displayString('email.emailTest.title'));
    expect(message.text).toContain(displayString('email.emailTest.sent', { name: data.requestedBy, when: 'Oct 23, 2026, 4:20 PM UTC', ...words }));
    expect(message.text).toContain(displayString('email.emailTest.working'));
  });
});
