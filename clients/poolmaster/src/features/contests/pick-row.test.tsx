import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { apiSaveOnPress } from '@/lib/api-writes';
import { LockedPickRow, PickList, PickRow, type PickRowFact } from './pick-row';
import { refusalOf } from '@/features/shared/ui';

type Request = { path: { entryId: string }; body: { golfer: string } };

const FACTS: PickRowFact[] = [{ label: 'Rank', fact: { kind: 'figure', text: '4' } }, { label: 'Odds', fact: { kind: 'figure', text: '+1400' } }, { label: 'Price', fact: { kind: 'figure', text: '$10.5M' } }];

function within1(ui: ReactNode) {
  return render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
}

const trial = (choose = vi.fn(), isHeld = false) => ({ trial: { choose, isHeld } });

describe('PickRow: one compact line for a participant a member picks from', () => {
  it('is a button named by the participant, their affiliation and each fact with its label, pressed when picked', () => {
    within1(
      <PickList columns={['Rank', 'Odds']} testId="tier" title="Tier 1">
        <PickRow affiliation="SWE" facts={FACTS.slice(0, 2)} isPicked name="Ludvig Åberg" press={trial()} testId="aberg" />
        <PickRow affiliation="USA" facts={[{ label: 'Rank', fact: { kind: 'figure', text: '5' } }, { label: 'Odds', fact: { kind: 'figure', text: '+1600' } }]} isPicked={false} name="Collin Morikawa" press={trial()} testId="morikawa" />
      </PickList>,
    );

    const tier = screen.getByRole('group', { name: 'Tier 1' });
    expect(within(tier).getByRole('button', { name: 'Ludvig Åberg SWE Rank 4 Odds +1400', pressed: true })).toBe(screen.getByTestId('aberg'));
    expect(within(tier).getByRole('button', { name: 'Collin Morikawa USA Rank 5 Odds +1600', pressed: false })).toBe(screen.getByTestId('morikawa'));
  });

  it('shows the facts in the order given, and leaves a fourth out', () => {
    within1(
      <PickList testId="tier" title="Tier 1">
        <PickRow facts={[...FACTS, { label: 'Wins', fact: { kind: 'figure', text: '2' } }]} isPicked={false} name="Ludvig Åberg" press={trial()} testId="aberg" />
      </PickList>,
    );

    expect(screen.getByTestId('aberg')).toHaveTextContent('Ludvig Åberg Rank 4 Odds +1400 Price $10.5M');
    expect(screen.getByTestId('aberg')).not.toHaveTextContent('Wins');
  });

  it('marks the third fact, and its column heading, as left off on a phone', () => {
    within1(
      <PickList columns={['Rank', 'Odds', 'Price']} testId="tier" title="Tier 1">
        <PickRow facts={FACTS} isPicked={false} name="Ludvig Åberg" press={trial()} testId="aberg" />
      </PickList>,
    );

    expect(screen.getByTestId('aberg-fact-2')).toHaveTextContent('$10.5M');
    expect(screen.getByTestId('aberg-fact-2')).toHaveClass('max-sm:hidden');
    expect(screen.getByTestId('aberg-fact-1')).not.toHaveClass('max-sm:hidden');
    // The heading line is the same words a screen reader already hears on each row, so it is drawn only.
    const headings = screen.getByTestId('tier-heading');
    expect(headings).toHaveAttribute('aria-hidden', 'true');
    expect(headings).toHaveTextContent('Tier 1RankOddsPrice');
    expect(within(headings).getByText('Price')).toHaveClass('max-sm:hidden');
  });

  it('says how far along the list is after its title when given the progress', () => {
    within1(<PickList progress="2 of 3 picked" testId="tier" title="Tier 1"><PickRow isPicked={false} name="Ludvig Åberg" press={trial()} testId="aberg" /></PickList>);

    expect(screen.getByTestId('tier')).toHaveTextContent('Tier 1 · 2 of 3 picked');
  });

  it('shows the status it is given as a badge in the row, and none otherwise', () => {
    within1(
      <PickList testId="tier" title="Tier 1">
        <PickRow isPicked={false} name="Hideki Matsuyama" press={trial()} status={{ kind: 'status', enumName: 'SportEventParticipantStatus', value: 'WITHDRAWN' }} testId="matsuyama" />
        <PickRow isPicked={false} name="Ludvig Åberg" press={trial()} testId="aberg" />
      </PickList>,
    );

    expect(screen.getByTestId('matsuyama-status')).toHaveTextContent('Withdrawn');
    expect(screen.queryByTestId('aberg-status')).not.toBeInTheDocument();
  });

  it('marks the facts of a row that shows a status as left off on a phone, where the badge stands in their place', () => {
    within1(
      <PickList testId="tier" title="Tier 1">
        <PickRow facts={FACTS.slice(0, 1)} isPicked={false} name="Hideki Matsuyama" press={trial()} status={{ kind: 'status', enumName: 'SportEventParticipantStatus', value: 'WITHDRAWN' }} testId="matsuyama" />
      </PickList>,
    );

    expect(screen.getByTestId('matsuyama-fact-0')).toHaveClass('max-sm:hidden');
  });

  it('a press on a row reaches its press, and a refused row takes none and says why', () => {
    const choose = vi.fn();
    const chooseRefused = vi.fn();
    within1(
      <PickList testId="tier" title="Tier 1">
        <PickRow isPicked={false} name="Ludvig Åberg" press={trial(choose)} testId="aberg" />
        <PickRow isPicked={false} name="Hideki Matsuyama" press={trial(chooseRefused)} testId="matsuyama" refusal={refusalOf('ParticipantPickRefusal', 'WITHDRAWN', { sport: 'GOLF' })} />
      </PickList>,
    );

    fireEvent.click(screen.getByTestId('aberg'));
    fireEvent.click(screen.getByTestId('matsuyama'));

    expect(choose).toHaveBeenCalledTimes(1);
    expect(chooseRefused).not.toHaveBeenCalled();
    expect(screen.getByTestId('matsuyama')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('matsuyama')).toHaveAccessibleDescription('Withdrawn');
    // With no status badge to say it, the reason is drawn after the name, and not read a second time.
    expect(screen.getByTestId('matsuyama-reason')).toHaveTextContent('Withdrawn');
    expect(screen.getByTestId('matsuyama-reason')).toHaveAttribute('aria-hidden', 'true');
  });

  it('given a pick, sends its request on the press and shows the row picked with a spinner in the check box until the answer', async () => {
    let answer: (value: Request['body']) => void = () => undefined;
    const send = vi.fn((_request: Request) => new Promise<Request['body']>((resolve) => { answer = resolve; }));
    const write = apiSaveOnPress<Request['body'], Request>(() => ({ mutationFn: send }), {
      caches: () => [],
      invalidates: () => [],
      log: { feature: 'test', action: 'test.pickRow' },
      toastWhen: () => null,
    });
    const request = { path: { entryId: 'entry-1' }, body: { golfer: 'aberg' } };
    within1(
      <PickList testId="tier" title="Tier 1">
        <PickRow isPicked={false} name="Ludvig Åberg" press={{ pick: { write, request, label: 'Ludvig Åberg' } }} testId="aberg" />
      </PickList>,
    );

    fireEvent.click(screen.getByTestId('aberg'));

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0]).toEqual(request);
    expect(screen.getByTestId('aberg')).toHaveAttribute('aria-pressed', 'true');
    expect(within(screen.getByTestId('aberg')).getByTestId('pick-choice-busy-spinner')).toBeInTheDocument();

    answer(request.body);
    await waitFor(() => expect(screen.getByTestId('aberg')).not.toHaveAttribute('aria-busy'));
  });
});

describe('LockedPickRow: a pick that can no longer change', () => {
  it('is a plain line of a list, not a button, in a list that says Locked once, with the same name and facts', () => {
    within1(
      <PickList columns={['Rank', 'Odds']} locked testId="picks" title="Your picks">
        <LockedPickRow affiliation="SWE" facts={FACTS.slice(0, 2)} name="Ludvig Åberg" testId="aberg" />
      </PickList>,
    );

    const list = screen.getByRole('list', { name: 'Your picks' });
    const row = within(list).getByRole('listitem');
    expect(row).toBe(screen.getByTestId('aberg'));
    expect(row).toHaveTextContent('Ludvig Åberg SWE Rank 4 Odds +1400');
    expect(screen.getAllByText('Locked')).toHaveLength(1);
    expect(within(row).queryByRole('img')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
  });

  it('says why a pick is out of the event after its name, read as part of the line', () => {
    within1(
      <PickList locked testId="picks" title="Your picks">
        <LockedPickRow name="Hideki Matsuyama" reason="Withdrawn" testId="matsuyama" />
      </PickList>,
    );

    expect(screen.getByTestId('matsuyama-reason')).toHaveTextContent('Withdrawn');
    expect(screen.getByTestId('matsuyama-reason')).not.toHaveAttribute('aria-hidden');
  });
});
