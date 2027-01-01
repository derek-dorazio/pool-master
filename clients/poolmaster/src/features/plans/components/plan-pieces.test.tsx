import { fireEvent, render, screen, within } from '@testing-library/react';
import { PlanFeature, PlanFeatureGroup } from '@poolmaster/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { buildPlanEntitlements, buildPlanFeatureGroups, buildPlanListResponse } from '../test/fixtures';
import { IncludedWithPlan, PlanCards, PlanComparisonTable, PlanLockedNotice, PlanNote, type PlanCard } from './index';

const listLeaguePlansMock = vi.fn();
bindApiMocks({ listLeaguePlans: listLeaguePlansMock });

function inApp(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter>{children}</MemoryRouter></QueryClientProvider>);
}

const FREE: PlanCard = { plan: 'FREE', price: { words: '$0' }, action: null, adds: null, lines: ['Every contest type'] };

describe('PlanCards', () => {
  it('draws each card in the order given with the price, lines and bigger contest words it is handed', () => {
    inApp(<PlanCards cards={[
      { ...FREE, plan: 'PRO', price: { words: 'Free', note: 'for now' }, adds: 'FREE', lines: ['8 more emails'], biggerContests: { words: 'Bigger contests: 50 entries $10', note: 'Expanding is free for now.' } },
      FREE,
    ]} />);

    expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual(['Pro', 'Free']);
    expect(screen.getByTestId('plan-card-PRO-price')).toHaveTextContent(/^Freefor now$/);
    expect(screen.getByTestId('plan-card-PRO-highlights-label')).toHaveTextContent('Everything in Free, plus');
    expect(screen.getByTestId('plan-card-PRO-highlights-items')).toHaveTextContent('8 more emails');
    expect(screen.getByTestId('plan-card-PRO-expansion')).toHaveTextContent('Bigger contests: 50 entries $10Expanding is free for now.');
    expect(screen.getByTestId('plan-card-FREE-price')).toHaveTextContent(/^\$0$/);
    expect(screen.queryByTestId('plan-card-FREE-expansion')).not.toBeInTheDocument();
  });

  it('draws each kind of action: a mark with no button, a link to its page, and a button that opens what the page holds', () => {
    const opens = vi.fn();
    inApp(<PlanCards cards={[
      { ...FREE, action: { kind: 'mark', words: 'Your plan', isCurrent: true, testId: 'mark' } },
      { ...FREE, plan: 'PRO', action: { kind: 'goes', label: 'Start free', to: '/start', testId: 'goes' } },
      { ...FREE, plan: 'PREMIUM', action: { kind: 'opens', label: 'Move up to Premium', isMain: true, isHeld: false, opens, testId: 'opens' } },
      { ...FREE, plan: 'PLATINUM', action: { kind: 'opens', label: 'Move to Platinum', isMain: false, isHeld: true, opens, testId: 'held' } },
    ]} />);

    expect(within(screen.getByTestId('plan-card-FREE')).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByTestId('mark')).toHaveTextContent('Your plan');
    expect(screen.getByRole('link', { name: 'Start free' })).toHaveAttribute('href', '/start');
    fireEvent.click(screen.getByTestId('held'));
    expect(opens).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('opens'));
    expect(opens).toHaveBeenCalledTimes(1);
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

describe('PlanNote and IncludedWithPlan', () => {
  beforeEach(() => {
    listLeaguePlansMock.mockReset();
  });

  it('names the first plan the API lists with the feature, and links to the plans', async () => {
    listLeaguePlansMock.mockResolvedValue({ data: buildPlanListResponse([
      buildPlanEntitlements({ plan: 'FREE', features: [] }),
      buildPlanEntitlements({ plan: 'PRO', features: [PlanFeature.RECORD_BOOK] }),
      buildPlanEntitlements(),
    ]) });
    inApp(<PlanNote features={[PlanFeature.RECORD_BOOK]} leagueCode="BIGDAWGS" testId="note" />);

    expect(await screen.findByText('Included with Pro.')).toBeInTheDocument();
    expect(within(screen.getByTestId('note')).getByRole('link')).toHaveAttribute('href', '/league/BIGDAWGS/admin/plan');
  });

  it('names no plan when the plans cannot be read', async () => {
    listLeaguePlansMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Plans are down.' } }, status: 500 });
    inApp(<div data-testid="words"><IncludedWithPlan features={[PlanFeature.RECORD_BOOK]} /></div>);

    await vi.waitFor(() => expect(screen.getByTestId('words')).toHaveTextContent(/not included/i));
  });
});
