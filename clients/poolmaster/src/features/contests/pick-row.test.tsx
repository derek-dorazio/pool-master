import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

  it('says its whole title and progress before its column headings', () => {
    const title = 'Arnold Palmer Invitational presented by a sponsor: the whole field';
    within1(<PickList columns={['Rank', 'Price']} progress={{ picked: 6, picksFromGroup: 6, says: 'picked' }} testId="tier" title={title}><PickRow isPicked={false} name="Ludvig Åberg" press={trial()} testId="aberg" /></PickList>);

    expect(screen.getByTestId('tier-heading')).toHaveTextContent(`${title} · 6/6 pickedRankPrice`);
  });

  it('says after its title and in its spoken name how many of its group are picked, or saved where the page says so', () => {
    const row = <PickRow isPicked={false} name="Ludvig Åberg" press={trial()} testId="aberg" />;
    within1(
      <>
        <PickList progress={{ picked: 2, picksFromGroup: 3, says: 'picked' }} testId="tier" title="Tier 1">{row}</PickList>
        <PickList progress={{ picked: 1, picksFromGroup: 2, says: 'saved' }} testId="tier-2" title="Tier 2">{row}</PickList>
        <PickList locked progress={{ picked: 2, picksFromGroup: 2, says: 'saved' }} testId="tier-3" title="Tier 3"><LockedPickRow name="Ludvig Åberg" testId="aberg-locked" /></PickList>
      </>,
    );

    expect(screen.getByTestId('tier')).toHaveTextContent('Tier 1 · 2/3 picked');
    expect(screen.getByTestId('tier-2')).toHaveTextContent('Tier 2 · 1/2 saved');
    expect(screen.getByRole('group', { name: 'Tier 1, 2 of 3 picked' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Tier 2, 1 of 2 saved' })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Tier 3, 2 of 2 saved' })).toBeInTheDocument();
  });

  it.each([
    { picked: 0, says: 'picked', drawn: 'Tier 1 · 0/2 picked', spoken: 'Tier 1, 0 of 2 picked' },
    { picked: 1, says: 'picked', drawn: 'Tier 1 · 1/2 picked', spoken: 'Tier 1, 1 of 2 picked' },
    { picked: 2, says: 'saved', drawn: 'Tier 1 · 2/2 saved', spoken: 'Tier 1, 2 of 2 saved' },
  ] as const)('starts closed when it folds, behind a button spoken as "$spoken" that opens its rows', ({ drawn, picked, says, spoken }) => {
    within1(<PickList folds progress={{ picked, picksFromGroup: 2, says }} testId="tier" title="Tier 1"><PickRow isPicked={false} name="Ludvig Åberg" press={trial()} testId="aberg" /></PickList>);

    expect(screen.getByTestId('tier-fold-row')).toHaveTextContent(drawn);
    expect(screen.queryByTestId('aberg')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: spoken, expanded: false }));

    expect(within(screen.getByRole('group', { name: 'Tier 1' })).getByTestId('aberg')).toBeInTheDocument();
    // This list has no columns, so no empty heading line stands above its rows.
    expect(screen.queryByTestId('tier-heading')).not.toBeInTheDocument();
  });

  it('says its title and progress only in the row it folds behind, and its column headings in the open list', () => {
    within1(<PickList columns={['Rank', 'Odds']} folds progress={{ picked: 1, picksFromGroup: 2, says: 'saved' }} testId="tier" title="Tier 1"><PickRow isPicked name="Ludvig Åberg" press={trial()} testId="aberg" /></PickList>);
    fireEvent.click(screen.getByTestId('tier-fold-toggle'));

    expect(screen.getByTestId('tier-heading')).toHaveTextContent(/^RankOdds$/);
    expect(screen.getAllByText(/Tier 1/)).toHaveLength(1);
  });

  it('never folds a locked list: its picks are read with nothing to open', () => {
    within1(<PickList folds locked progress={{ picked: 1, picksFromGroup: 1, says: 'saved' }} testId="tier" title="Tier 1"><LockedPickRow name="Ludvig Åberg" testId="aberg" /></PickList>);

    expect(screen.getByTestId('aberg')).toBeVisible();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByTestId('tier-heading')).toHaveTextContent('Tier 1 · 1/1 saved');
  });

  it('stays open when a pick in it moves its progress, and says the progress once', () => {
    const list = (picked: number) => (
      <QueryClientProvider client={new QueryClient()}>
        <PickList folds progress={{ picked, picksFromGroup: 2, says: 'saved' }} testId="tier" title="Tier 1"><PickRow isPicked={picked > 0} name="Ludvig Åberg" press={trial()} testId="aberg" /></PickList>
      </QueryClientProvider>
    );
    const { rerender } = render(list(0));
    fireEvent.click(screen.getByTestId('tier-fold-toggle'));

    rerender(list(1));

    expect(screen.getByTestId('aberg')).toBeVisible();
    expect(screen.getAllByText(/1\/2 saved/)).toHaveLength(1);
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

describe("PickList's name search: a long list narrowed by name", () => {
  const NAMES = [['aberg', 'Ludvig Åberg'], ['morikawa', 'Collin Morikawa'], ['matsuyama', 'Hideki Matsuyama']] as const;

  function showField(rowOf: (id: string, name: string) => ReactNode = (id, name) => <PickRow isPicked={id === 'morikawa'} name={name} press={trial()} testId={id} />) {
    within1(
      <PickList
        progress={{ picked: 1, picksFromGroup: 6, says: 'picked' }}
        rows={NAMES.map(([id, name]) => ({ id, name, row: rowOf(id, name) }))}
        search={{ label: 'Find a golfer', placeholder: 'Search by name' }}
        testId="field"
        title="The field"
      />,
    );
    const box = screen.getByRole('searchbox', { name: 'Find a golfer' });
    return { box, type: (value: string) => fireEvent.change(box, { target: { value } }) };
  }

  it('shows only the rows whose name holds what was typed, and every row again once the box is cleared by its Clear search button', () => {
    const { box, type } = showField();

    type('ma');

    expect(screen.getByTestId('matsuyama')).toBeVisible();
    expect(screen.getByTestId('aberg')).not.toBeVisible();
    expect(screen.getByTestId('morikawa')).not.toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));

    expect(box).toHaveValue('');
    for (const [id] of NAMES) expect(screen.getByTestId(id)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Clear search' })).not.toBeInTheDocument();
    // The button went as it was pressed, so the keyboard is back in the box.
    expect(box).toHaveFocus();
  });

  it('ignores case, accents and spaces at the ends of what was typed, and Escape clears the box', () => {
    const { box, type } = showField();

    type('  ABERG ');

    expect(screen.getByTestId('aberg')).toBeVisible();
    expect(screen.getByTestId('morikawa')).not.toBeVisible();

    fireEvent.keyDown(box, { key: 'Escape' });

    expect(box).toHaveValue('');
    expect(screen.getByTestId('morikawa')).toBeVisible();
  });

  it('finds a name by its plain letters where the name has a letter of its own, and by a curly apostrophe', () => {
    within1(
      <PickList
        rows={[['hojgaard', 'Nicolai Højgaard'], ['olawrence', "Thriston O'Lawrence"]].map(([id, name]) => ({ id, name, row: <PickRow isPicked={false} name={name} press={trial()} testId={id} /> }))}
        search={{ label: 'Find a golfer' }}
        testId="field"
        title="The field"
      />,
    );
    const box = screen.getByRole('searchbox', { name: 'Find a golfer' });

    fireEvent.change(box, { target: { value: 'hojgaard' } });
    expect(screen.getByTestId('hojgaard')).toBeVisible();
    expect(screen.getByTestId('olawrence')).not.toBeVisible();

    fireEvent.change(box, { target: { value: 'O’Law' } });
    expect(screen.getByTestId('olawrence')).toBeVisible();
    expect(screen.getByTestId('hojgaard')).not.toBeVisible();
  });

  it('says that no names match, naming what was typed, in the rows\' place', () => {
    const { type } = showField();

    type('woods');

    expect(screen.getByTestId('field-search-none')).toHaveTextContent('No names match “woods”.');
    for (const [id] of NAMES) expect(screen.getByTestId(id)).not.toBeVisible();
  });

  it('keeps a picked row picked and the progress words unmoved while the search hides it', () => {
    const { type } = showField();

    type('aberg');

    expect(screen.getByTestId('morikawa')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('field-heading')).toHaveTextContent('The field · 1/6 picked');
  });

  it('tells a screen reader how many names match only once typing has rested', () => {
    vi.useFakeTimers();
    try {
      const { type } = showField();

      type('m');
      type('ma');
      expect(screen.getByTestId('field-search-spoken')).toBeEmptyDOMElement();
      // A short pause between keys is not a rest.
      act(() => { vi.advanceTimersByTime(300); });
      expect(screen.getByTestId('field-search-spoken')).toBeEmptyDOMElement();

      act(() => { vi.advanceTimersByTime(300); });
      expect(screen.getByTestId('field-search-spoken')).toHaveTextContent('Names that match: 1');

      type('woods');
      act(() => { vi.advanceTimersByTime(600); });
      expect(screen.getByTestId('field-search-spoken')).toHaveTextContent('No names match “woods”.');
    }
    finally {
      vi.useRealTimers();
    }
  });

  it('saves a press on a narrowed row, and a row the search hides while its save is on its way shows the pick once the search is cleared', async () => {
    let answer: (value: Request['body']) => void = () => undefined;
    const send = vi.fn((_request: Request) => new Promise<Request['body']>((resolve) => { answer = resolve; }));
    const write = apiSaveOnPress<Request['body'], Request>(() => ({ mutationFn: send }), {
      caches: () => [],
      invalidates: () => [],
      log: { feature: 'test', action: 'test.pickListSearch' },
      toastWhen: () => null,
    });
    const { type } = showField((id, name) => (
      <PickRow isPicked={false} name={name} press={{ pick: { write, request: { path: { entryId: 'entry-1' }, body: { golfer: id } }, label: name } }} testId={id} />
    ));

    type('aberg');
    fireEvent.click(screen.getByTestId('aberg'));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0].body).toEqual({ golfer: 'aberg' });

    type('morikawa');
    expect(screen.getByTestId('aberg')).not.toBeVisible();
    type('');

    // Still the same row, mid-save: hidden, it was never taken away.
    expect(screen.getByTestId('aberg')).toHaveAttribute('aria-pressed', 'true');
    expect(within(screen.getByTestId('aberg')).getByTestId('pick-choice-busy-spinner')).toBeInTheDocument();

    answer({ golfer: 'aberg' });
    await waitFor(() => expect(screen.getByTestId('aberg')).not.toHaveAttribute('aria-busy'));
  });

  it('keeps the arrow keys to the rows on show', () => {
    const { type } = showField();
    type('m');

    // Down from the last match goes round to the first match, past the row the search hides.
    screen.getByTestId('matsuyama').focus();
    fireEvent.keyDown(screen.getByTestId('matsuyama'), { key: 'ArrowDown' });

    expect(screen.getByTestId('morikawa')).toHaveFocus();
  });

  it('cannot be given on a locked list, by type', () => {
    // @ts-expect-error a locked list takes no search: nobody picks from it.
    const locked = <PickList locked rows={[]} search={{ label: 'Find a golfer' }} testId="field" title="The field" />;
    expect(locked).toBeTruthy();
  });
});
