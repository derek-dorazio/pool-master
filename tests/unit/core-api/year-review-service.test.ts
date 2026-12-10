/**
 * The year in review (#872, #2666): once a league's championship year closes, its close queues a
 * YEAR_IN_REVIEW_EMAILS job, and the job emails each active owner of a squad that placed its own
 * year. What the email shows follows the league's championship and cups switches (#2667). The
 * league is in memory; the email service is the real one over an in-memory outbox, so the tests
 * assert on the emails recorded.
 */
import {
  CupStatus,
  CupTrophy,
  LeagueFeatureSwitch,
  LeagueMembershipStatus,
  LeagueRole,
  type League,
  type Squad,
} from '@poolmaster/shared/domain';
import type { ChampionshipStandingView } from '../../../packages/core-api/src/modules/championship/service';
import type { CupView } from '../../../packages/core-api/src/modules/cups/service';
import { EMAIL_SETTINGS, EmailService } from '../../../packages/core-api/src/modules/email';
import type { SquadYearView } from '../../../packages/core-api/src/modules/history/service';
import { YearReviewService } from '../../../packages/core-api/src/modules/history/year-review-service';
import { PlanEntitlementsService } from '../../../packages/core-api/src/modules/plans/plan-entitlements-service';
import { PLAN_SETTINGS } from '../../../packages/core-api/src/modules/plans/plan-settings';
import { TEST_UNSUBSCRIBE, TEST_PLAN_ENTITLEMENTS } from '../../support/email-service';
import { seasonCupDefinition } from '../../support/in-memory-cups';
import { fakeLogger } from '../../support/fake-logger';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { inMemoryEmailMessages, inMemoryEmailOptOuts, inMemoryEmailSuppressions, type InMemoryEmailMessages } from '../../support/in-memory-email-messages';

/** 2 January 2026, US Eastern: 2025 is over. */
const NOW = new Date('2026-01-02T15:00:00.000Z');

/** The row's own squad, which the email reads from the squad year, not the row. */
const ROW_SQUAD = { id: 'row-squad', name: 'Row squad' } as Squad;

function standing(position: number, points: number, finishes: number[], played: number): ChampionshipStandingView {
  return {
    squad: ROW_SQUAD,
    position,
    tied: false,
    displayPosition: String(position),
    points,
    finishes: [...finishes, ...Array<number>(10 - finishes.length).fill(0)],
    podiums: 0,
    medals: { firsts: finishes[0] ?? 0, seconds: finishes[1] ?? 0, thirds: finishes[2] ?? 0, topTens: finishes.reduce((total, count) => total + count, 0) },
    played,
    movement: null,
  };
}

function cup(sportLeagueName: string, status: CupStatus, squadCount: number): CupView {
  return {
    cup: {
      id: `cup-${sportLeagueName}`,
      leagueId: 'league',
      championshipYear: 2025,
      sportLeagueId: `sl-${sportLeagueName}`,
      cupDefinitionId: seasonCupDefinition(`sl-${sportLeagueName}`).id,
      status,
      crownedAt: null,
      crownedPointsProfileId: null,
      createdAt: NOW,
    },
    definition: seasonCupDefinition(`sl-${sportLeagueName}`),
    sportLeagueName,
    isShown: true,
    isOver: status === CupStatus.CROWNED,
    expectedCrowning: null,
    isRecentlyCrowned: false,
    standings: Array.from({ length: squadCount }, () => ({}) as CupView['standings'][number]),
    contests: [],
  };
}

describe('YearReviewService', () => {
  let world: InMemoryContestWorld;
  let outbox: InMemoryEmailMessages;
  let squadYears: SquadYearView[];
  let league: League;

  beforeEach(() => {
    world = new InMemoryContestWorld();
    outbox = inMemoryEmailMessages();
    squadYears = [];
    league = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
  });

  function service(email?: Pick<EmailService, 'sendMany'>): YearReviewService {
    const logger = fakeLogger();
    return new YearReviewService({
      history: { getLeagueSquadYears: async () => squadYears },
      leagues: world.leagueRepo(),
      planEntitlements: new PlanEntitlementsService({ leagues: world.leagueRepo(), readConfig: () => PLAN_SETTINGS.defaults({}) }),
      memberships: world.membershipRepo(),
      squadMemberships: world.squadMembershipRepo(),
      users: world.userRepo(),
      email: email ?? new EmailService({ now: () => new Date(),
        messages: outbox,
        providerName: 'smtp',
        readConfig: () => EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'prod' }),
        planEntitlements: TEST_PLAN_ENTITLEMENTS,
        senderAddress: 'noreply@poolmaster.test',
        suppressions: inMemoryEmailSuppressions(),
        optOuts: inMemoryEmailOptOuts(),
        unsubscribe: TEST_UNSUBSCRIBE,
        logger,
      }),
      appBaseUrl: 'https://app.example.test/',
      logger,
    });
  }

  function send(): Promise<{ changedCount: number }> {
    return service().sendJobYear({ leagueId: league.id, championshipYear: 2025 });
  }

  function switches(change: Partial<Pick<League, 'championshipSwitch' | 'cupsSwitch'>>): void {
    league = { ...league, ...change };
    world.leagues.set(league.id, league);
  }

  /** A squad with one active owner, its 2025 in the championship and cups. */
  function owner(firstName: string, squadName: string, year: Omit<SquadYearView, 'squad' | 'year' | 'isOver'>): { userId: string; squad: Squad } {
    const user = world.addUser({ firstName, lastName: 'Owner' });
    world.addMember(league.id, user.id);
    const squad = world.addSquad(league.id, squadName);
    world.addSquadMember(squad.id, user.id);
    squadYears.push({ squad, year: 2025, isOver: true, ...year });
    return { userId: user.id, squad };
  }

  function sentTo(userId: string): { subject: string; text: string } | undefined {
    const row = outbox.rows.find((candidate) => candidate.templateKey === 'YEAR_IN_REVIEW' && candidate.recipientUserId === userId);
    return row === undefined ? undefined : { subject: row.subject ?? '', text: row.textBody ?? '' };
  }

  const championshipYear = (squadCount: number): SquadYearView['championship'] => ({
    cupName: 'Office League Cup',
    isOver: true,
    standing: standing(2, 6125, [4, 2, 1], 18),
    squadCount,
    pointsBehindLeader: 100,
    contestsCounted: 20,
    contestsToGo: 0,
  });

  const eaglesYear = (): Omit<SquadYearView, 'squad' | 'year' | 'isOver'> => ({
    championship: championshipYear(12),
    cups: [
      { view: cup('NFL', CupStatus.CROWNED, 12), contestsCounted: 4, standing: { ...standing(1, 2400, [], 0), wins: 2, podiums: 3, contestsCounted: 4, pointsAfter: [], trophy: CupTrophy.CHAMPION } },
      { view: cup('PGA Tour', CupStatus.OPEN, 12), contestsCounted: 3, standing: { ...standing(5, 0, [], 0), displayPosition: 'T5', wins: 0, podiums: 0, contestsCounted: 0, pointsAfter: [], trophy: null } },
    ],
  });

  it('emails each active owner of a squad that placed its own year, with its championship place and trophy, medals and the cups it placed in', async () => {
    const commissioner = world.addUser({ firstName: 'Casey', lastName: 'Commish' });
    world.addMember(league.id, commissioner.id, { role: LeagueRole.COMMISSIONER });
    const eagles = owner('Erin', 'Eagles', eaglesYear());
    const idle = owner('Ivy', 'Idlers', { championship: null, cups: [] });
    const leaver = owner('Lee', 'Leavers', eaglesYear());
    for (const membership of world.memberships.values()) {
      if (membership.userId === leaver.userId) world.memberships.set(membership.id, { ...membership, status: LeagueMembershipStatus.INACTIVE });
    }

    expect(await send()).toEqual({ changedCount: 1 });

    const email = sentTo(eagles.userId);
    expect(email?.subject).toBe('Eagles\' 2025 in Office League');
    expect(email?.text).toContain('2025 Office League Cup: 2nd of 12, 612.5 points · Runner-up');
    expect(email?.text).toContain('1sts: 4\n2nds: 2\n3rds: 1\nTop 10s: 7\nContests played: 18');
    expect(email?.text).toContain('2025 NFL Season Cup: 1st of 12, 240 points · Champion');
    // A cup the squad has a 0-point row in is no place of its.
    expect(email?.text).not.toContain('PGA Tour');
    expect(email?.text).toContain('See your 2025: https://app.example.test/league/OFFICE24/team?year=2025');
    // A squad that placed in nothing gets nothing; nor does an owner who left the league.
    expect(sentTo(idle.userId)).toBeUndefined();
    expect(sentTo(leaver.userId)).toBeUndefined();
    expect(sentTo(commissioner.id)).toBeUndefined();
  });

  it('sends nobody a second email when the job runs again for the same year', async () => {
    const eagles = owner('Erin', 'Eagles', eaglesYear());

    await send();
    await send();

    expect(outbox.rows.filter((row) => row.recipientUserId === eagles.userId)).toHaveLength(1);
  });

  it('leaves out the championship section, and the medals with it, when the league\'s championship is switched off, still listing its cups (issue 2667)', async () => {
    switches({ championshipSwitch: LeagueFeatureSwitch.OFF });
    const eagles = owner('Erin', 'Eagles', eaglesYear());

    await send();

    const text = sentTo(eagles.userId)?.text ?? '';
    expect(text).toContain('2025 NFL Season Cup: 1st of 12, 240 points · Champion');
    expect(text).not.toContain('Office League Cup');
    expect(text).not.toContain('No championship contest counted');
    expect(text).not.toContain('1sts:');
  });

  it('leaves out the cups and the medal counts when the league\'s cups are switched off, still giving its championship place (issue 2667)', async () => {
    switches({ cupsSwitch: LeagueFeatureSwitch.OFF });
    const eagles = owner('Erin', 'Eagles', eaglesYear());
    const cupOnly = owner('Cory', 'Cuppers', {
      championship: null,
      cups: [{ view: cup('NFL', CupStatus.CROWNED, 4), contestsCounted: 2, standing: { ...standing(3, 900, [], 0), wins: 0, podiums: 1, contestsCounted: 2, pointsAfter: [], trophy: null } }],
    });

    await send();

    const text = sentTo(eagles.userId)?.text ?? '';
    expect(text).toContain('2025 Office League Cup: 2nd of 12, 612.5 points · Runner-up');
    expect(text).not.toContain('NFL Season Cup');
    expect(text).not.toContain('1sts:');
    // A squad that placed only in a cup placed in nothing the email shows.
    expect(sentTo(cupOnly.userId)).toBeUndefined();
  });

  it('sends nothing when the league has both its championship and its cups switched off (issue 2667)', async () => {
    switches({ championshipSwitch: LeagueFeatureSwitch.OFF, cupsSwitch: LeagueFeatureSwitch.OFF });
    owner('Erin', 'Eagles', eaglesYear());

    expect(await send()).toEqual({ changedCount: 0 });
    expect(outbox.rows).toEqual([]);
  });

  it('sends nothing for a league that is gone', async () => {
    expect(await service().sendJobYear({ leagueId: 'no-such-league', championshipYear: 2025 })).toEqual({ changedCount: 0 });
    expect(outbox.rows).toEqual([]);
  });

  it('queues every owner\'s email in one outbox write, however many squads placed (#1459)', async () => {
    const year = { championship: { cupName: 'Office League Cup', isOver: true, standing: standing(1, 100, [1], 1), squadCount: 3, pointsBehindLeader: 0, contestsCounted: 1, contestsToGo: 0 }, cups: [] };
    const owners = [owner('Erin', 'Eagles', year), owner('Finn', 'Falcons', year), owner('Gail', 'Gulls', year)];
    const batched = jest.spyOn(outbox, 'recordMany');

    await send();

    expect(batched).toHaveBeenCalledTimes(1);
    expect(batched.mock.calls[0]?.[0]).toHaveLength(3);
    expect(owners.every(({ userId }) => sentTo(userId) !== undefined)).toBe(true);
  });

  it('emails a squad that placed only in a cup with a "no championship" line and every medal count at 0', async () => {
    const cupOnly = owner('Cory', 'Cuppers', {
      championship: null,
      cups: [{ view: cup('NFL', CupStatus.CROWNED, 4), contestsCounted: 2, standing: { ...standing(3, 900, [], 0), wins: 0, podiums: 1, contestsCounted: 2, pointsAfter: [], trophy: null } }],
    });

    await send();

    const text = sentTo(cupOnly.userId)?.text ?? '';
    expect(text).toContain('2025 NFL Season Cup: 3rd of 4, 90 points');
    expect(text).toContain('No championship contest counted for Cuppers in 2025.');
    expect(text).toContain('1sts: 0\n2nds: 0\n3rds: 0\nTop 10s: 0\nContests played: 0');
  });
});
