import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { LeagueChangeRefusal, LeaguePlan, PlanFeature, PlanFeatureGroup } from '@poolmaster/contract';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { buildLeague, updateLeagueDetailsData } from '@/features/leagues/test/fixtures';
import { refusalOf } from '@/features/shared/ui';
import { apiWrite } from '@/lib/api-writes';
import { buildPlanEntitlements, buildPlanFeatureGroups } from '../test/fixtures';
import { PlanCards, PlanComparisonTable, PlanLockedNotice, PlanNote, type PlanCard } from './index';

function inApp(children: ReactNode) {
  return render(<MemoryRouter>{children}</MemoryRouter>);
}

const FREE_EMAILS = [
  PlanFeature.EMAIL_CONTEST_OPENED,
  PlanFeature.EMAIL_CONTEST_ENTRY_COMPLETED,
  PlanFeature.EMAIL_CONTEST_RESULTS,
];
const groups = buildPlanFeatureGroups();
const FREE: PlanCard = {
  plan: {
    plan: LeaguePlan.FREE,
    pricing: 'FREE',
    adds: { comparedWith: null, caps: [{ cap: 'ENTRIES_PER_CONTEST', limit: 20 }, { cap: 'SPORTS_LEAGUES_PER_YEAR', limit: 1 }], features: [...FREE_EMAILS, PlanFeature.PAST_YEARS] },
  },
  action: null,
};
const PRO: PlanCard = {
  plan: {
    plan: LeaguePlan.PRO,
    pricing: 'FREE_FOR_NOW',
    adds: { comparedWith: LeaguePlan.FREE, caps: [{ cap: 'ENTRIES_PER_CONTEST', limit: null }], features: [PlanFeature.EMAIL_CONTEST_STANDINGS, PlanFeature.CHAMPIONSHIP, PlanFeature.EMAIL_CONTEST_ENTRY_REMINDER] },
  },
  action: null,
};
const on = (plan: LeaguePlan, action: PlanCard['action']): PlanCard => ({ plan: { ...PRO.plan, plan }, action });
/** The lines a card lists, in the order drawn. */
const linesOn = (plan: LeaguePlan) => within(screen.getByTestId(`plan-card-${plan}-highlights-items`)).getAllByRole('listitem').map((line) => line.textContent);

describe('PlanCards', () => {
  it('draws each card in the order given with the bigger contest words it is handed', () => {
    inApp(<PlanCards cards={[{ ...PRO, biggerContests: { words: 'Bigger contests: 50 entries $10', note: 'Expanding is free for now.' } }, FREE]} featureGroups={groups} />);

    expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual(['Pro', 'Free']);
    expect(screen.getByTestId('plan-card-PRO-expansion')).toHaveTextContent('Bigger contests: 50 entries $10Expanding is free for now.');
    expect(screen.queryByTestId('plan-card-FREE-expansion')).not.toBeInTheDocument();
  });

  it('words each kind of price the API sends, whichever plan has it: $0, or free for now', () => {
    inApp(<PlanCards cards={[{ ...FREE, plan: { ...FREE.plan, pricing: 'FREE_FOR_NOW' } }, { ...PRO, plan: { ...PRO.plan, pricing: 'FREE' } }]} featureGroups={groups} />);

    expect(screen.getByTestId('plan-card-FREE-price')).toHaveTextContent(/^Freefor now$/);
    expect(screen.getByTestId('plan-card-PRO-price')).toHaveTextContent(/^\$0$/);
  });

  it('lists everything the lowest plan has: its limits, every contest type, and three or more emails as one counted line', () => {
    inApp(<PlanCards cards={[FREE]} featureGroups={groups} />);

    expect(linesOn(LeaguePlan.FREE)).toEqual(['Up to 20 entries per contest', '1 sports league a year', 'Every contest type', '3 emails', 'Past years']);
  });

  it('lists on a higher plan only what the API says it adds, under the plan it is compared with, fewer than three of a group by name', () => {
    inApp(<PlanCards cards={[PRO]} featureGroups={groups} />);

    expect(screen.getByTestId('plan-card-PRO-highlights-label')).toHaveTextContent('Everything in Free, plus');
    expect(linesOn(LeaguePlan.PRO)).toEqual(['Unlimited entries per contest', 'Automatic reminder email', 'Standings email', 'League championship']);
  });

  it('counts the emails a higher plan adds as more of them', () => {
    inApp(<PlanCards cards={[{ ...PRO, plan: { ...PRO.plan, adds: { ...PRO.plan.adds, caps: [], features: FREE_EMAILS } } }]} featureGroups={groups} />);

    expect(linesOn(LeaguePlan.PRO)).toEqual(['3 more emails']);
  });

  it('draws each kind of action: a mark with no button, a link to its page, and a button that opens what the page holds', () => {
    const opens = vi.fn();
    inApp(<PlanCards cards={[
      on(LeaguePlan.FREE, { kind: 'mark', words: 'Your plan', isCurrent: true, testId: 'mark' }),
      on(LeaguePlan.PRO, { kind: 'goes', label: 'Start free', to: '/start', testId: 'goes' }),
      on(LeaguePlan.PREMIUM, { kind: 'opens', label: 'Move up to Premium', isMain: true, isHeld: false, opens, testId: 'opens' }),
      on(LeaguePlan.PLATINUM, { kind: 'opens', label: 'Move to Platinum', isMain: false, isHeld: true, opens, testId: 'held' }),
    ]} featureGroups={groups} />);

    expect(within(screen.getByTestId('plan-card-FREE')).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByTestId('mark')).toHaveTextContent('Your plan');
    expect(screen.getByRole('link', { name: 'Start free' })).toHaveAttribute('href', '/start');
    fireEvent.click(screen.getByTestId('held'));
    expect(opens).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('opens'));
    expect(opens).toHaveBeenCalledTimes(1);
  });
});

describe('PlanCards, a card that moves the league', () => {
  /** Two cards, the move to Premium the main one, both held when a refusal is given. */
  function drawMoves(refusal: ReturnType<typeof refusalOf<'LeagueChangeRefusal'>>) {
    const send = vi.fn(() => Promise.resolve(updateLeagueDetailsData(buildLeague())));
    const write = apiWrite(() => ({ mutationFn: send }), {
      invalidates: () => [],
      asks: { title: () => 'Move?', confirmLabel: (request: { path: { id: string }; body: { plan: LeaguePlan } }) => `Move to ${request.body.plan}` },
      log: { feature: 'plan-pieces-test', action: 'league.plan.move' },
    });
    const moves = (plan: LeaguePlan): PlanCard['action'] => ({
      kind: 'moves', label: `To ${plan}`, action: { write, request: { path: { id: 'league-1' }, body: { plan } } }, isMain: plan === LeaguePlan.PREMIUM, refusal, testId: `to-${plan}`,
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <PlanCards cards={[on(LeaguePlan.PRO, moves(LeaguePlan.PRO)), on(LeaguePlan.PREMIUM, moves(LeaguePlan.PREMIUM))]} featureGroups={groups} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    return send;
  }

  it('asks first, naming its own plan on the button that goes ahead, then sends its one request', async () => {
    const send = drawMoves(null);

    fireEvent.click(screen.getByTestId('to-PREMIUM'));
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Move to PREMIUM' }));

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send).toHaveBeenCalledWith({ path: { id: 'league-1' }, body: { plan: 'PREMIUM' } }, expect.anything());
  });

  it('has the yellow button only where its page says it is the main move', () => {
    drawMoves(null);

    expect(screen.getByTestId('to-PREMIUM')).toHaveAttribute('data-variant', 'primary');
    expect(screen.getByTestId('to-PRO')).toHaveAttribute('data-variant', 'secondary');
  });

  it('is held with the API\'s reason under it, and then asks nothing and sends nothing', () => {
    const send = drawMoves(refusalOf('LeagueChangeRefusal', LeagueChangeRefusal.LEAGUE_INACTIVE));

    const held = screen.getByTestId('to-PRO');
    expect(held).toHaveAccessibleDescription(/inactive/);
    fireEvent.click(held);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
  });
});

describe('PlanComparisonTable', () => {
  it('tints the plan it is told to, folds a group to the counts sent, and says what the league uses only where the API says it is over', () => {
    const plans = [buildPlanEntitlements({ plan: 'FREE', features: [] }), buildPlanEntitlements({ plan: 'PRO' })];
    inApp(<PlanComparisonTable
      featureGroups={buildPlanFeatureGroups(plans)}
      highlightedPlan="PRO"
      initiallyFolded={[PlanFeatureGroup.HISTORY]}
      plans={plans}
      usage={{ capUsage: { ENTRIES_PER_CONTEST: 34, SPORTS_LEAGUES_PER_YEAR: 2 }, plansBelowUse: { ENTRIES_PER_CONTEST: ['FREE'], SPORTS_LEAGUES_PER_YEAR: [] } }}
    />);

    expect(screen.getByTestId('plan-comparison-column-PRO')).toHaveAttribute('data-highlighted', 'true');
    expect(screen.getByTestId('plan-comparison-over-ENTRIES_PER_CONTEST-FREE')).toHaveTextContent('You use 34');
    expect(screen.queryByTestId('plan-comparison-over-SPORTS_LEAGUES_PER_YEAR-FREE')).not.toBeInTheDocument();
    const history = within(screen.getByTestId('plan-comparison-section-HISTORY'));
    expect(history.getByText('3 of 3')).toBeInTheDocument();
    expect(history.queryByTestId('plan-comparison-row-RECORD_BOOK')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('plan-comparison-toggle-HISTORY'));
    expect(history.getByTestId('plan-comparison-row-RECORD_BOOK')).toBeInTheDocument();
  });
});

describe('PlanLockedNotice', () => {
  const onFree = { planEntitlements: buildPlanEntitlements({ plan: 'FREE', features: [] }) };
  const switchedOff = { planEntitlements: buildPlanEntitlements({ switchedOff: [PlanFeature.CHAMPIONSHIP] }) };

  it('sends a commissioner to the plan for a feature the plan leaves out', () => {
    inApp(<PlanLockedNotice feature={PlanFeature.CHAMPIONSHIP} league={onFree} leagueCode="BIGDAWGS" managesLeague />);

    expect(screen.getByTestId('plan-locked-CHAMPIONSHIP-change')).toHaveAttribute('href', '/league/BIGDAWGS/admin/plan');
  });

  it('sends a commissioner to the championship settings for a feature the league switched off', () => {
    inApp(<PlanLockedNotice feature={PlanFeature.CHAMPIONSHIP} league={switchedOff} leagueCode="BIGDAWGS" managesLeague />);

    expect(screen.getByTestId('plan-locked-CHAMPIONSHIP-settings')).toHaveAttribute('href', '/league/BIGDAWGS/admin/championships/edit');
    expect(screen.queryByTestId('plan-locked-CHAMPIONSHIP-change')).not.toBeInTheDocument();
  });

  it('offers a member nothing either way, under the title the page gives', () => {
    inApp(<>
      <PlanLockedNotice feature={PlanFeature.CHAMPIONSHIP} league={onFree} leagueCode="BIGDAWGS" managesLeague={false} title="Trophy case" />
      <PlanLockedNotice feature={PlanFeature.CHAMPIONSHIP} league={switchedOff} leagueCode="BIGDAWGS" managesLeague={false} />
    </>);

    expect(screen.getByText('Trophy case')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});

describe('PlanNote', () => {
  it('names the plan it is given and links to the league\'s plans', () => {
    inApp(<PlanNote leagueCode="BIGDAWGS" plan={LeaguePlan.PRO} testId="note" />);

    expect(screen.getByTestId('note')).toHaveTextContent('Included with Pro.');
    expect(within(screen.getByTestId('note')).getByRole('link')).toHaveAttribute('href', '/league/BIGDAWGS/admin/plan');
  });
});
