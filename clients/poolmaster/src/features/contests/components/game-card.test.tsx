import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WriteRequest } from '@/lib/api-writes';
import { dismissAllToasts, getShownToasts } from '@/lib/toast-store';
import { gallerySaveOnPress } from '@/test/gallery-sends';
import { GameCard, type GameCardProps, type GameSide } from './game-card';
import { refusedByTheApi } from '@/test/refused-by-the-api';

const BILLS = { id: 'bills', name: 'Buffalo Bills', isChosen: false } satisfies GameSide;
const CHIEFS = { id: 'chiefs', name: 'Kansas City Chiefs', isChosen: false } satisfies GameSide;

function drawCard<TAnswer = never, TRequest extends WriteRequest = never>(props: Partial<GameCardProps<TAnswer, TRequest>> = {}) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ul>
        <GameCard<TAnswer, TRequest>
          lock={{ isLocked: false, locksAt: null }}
          matchup="BUF at KC"
          pickName="Buffalo Bills at Kansas City Chiefs"
          sides={[BILLS, CHIEFS]}
          startsAt="2099-09-13T17:00:00.000Z"
          status="SCHEDULED"
          testId="game"
          {...props}
        />
      </ul>
    </QueryClientProvider>,
  );
  return screen.getByTestId('game');
}

const trial = (choose = vi.fn(), isHeld = false) => ({ trial: { choose, isHeld } });

describe('GameCard', () => {
  afterEach(() => dismissAllToasts());

  it('is a list item naming the game by its kickoff and its matchup, with its two sides and no markers when nothing marks it', () => {
    const card = drawCard();
    expect(card.tagName).toBe('LI');
    expect(within(card).getByTestId('game-kickoff')).toHaveTextContent('9/13/2099, 5:00 PM UTC');
    expect(within(card).getByTestId('game-matchup')).toHaveTextContent('BUF at KC');
    expect(within(card).getByTestId('game-team-bills')).toHaveTextContent('Buffalo Bills');
    for (const marker of ['schedule', 'tiebreaker-game', 'not-in-slate', 'locked', 'locks', 'outcome', 'footnote']) {
      expect(within(card).queryByTestId(`game-${marker}`)).not.toBeInTheDocument();
    }
  });

  it('draws its markers in one order whatever order they are given in: schedule status, tiebreaker, not in the slate, lock, outcome', () => {
    const card = drawCard({
      outcome: { enum: 'PickOutcome', value: 'CORRECT', points: 4 },
      lock: { isLocked: true, locksAt: '2099-09-13T16:55:00.000Z' },
      notInSlate: { topN: 25 },
      isTiebreakerGame: true,
      status: 'POSTPONED',
    });
    const markers = ['schedule', 'tiebreaker-game', 'not-in-slate', 'locked', 'outcome'].map((marker) => within(card).getByTestId(`game-${marker}`));
    expect(markers.map((marker) => marker.textContent)).toEqual(['Postponed', 'Tiebreaker game', 'No Top 25 team', 'Locked', 'Correct · 4 pts']);
    markers.slice(1).forEach((marker, index) => {
      expect(markers[index]?.compareDocumentPosition(marker)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    });
  });

  it('says when an open game locks', () => {
    const open = drawCard({ lock: { isLocked: false, locksAt: '2099-09-13T16:55:00.000Z' } });
    expect(within(open).getByTestId('game-locks')).toHaveTextContent('Locks 9/13/2099, 4:55 PM UTC');
    expect(within(open).queryByTestId('game-locked')).not.toBeInTheDocument();
  });

  it('reads a survivor week\'s outcome in its short words', () => {
    expect(within(drawCard({ outcome: { enum: 'SurvivorWeekOutcome', value: 'ELIMINATED' } })).getByTestId('game-outcome')).toHaveTextContent('Out');
  });

  it('presses a side that can be picked, and draws one that cannot as a line marked when it is the pick', () => {
    const choose = vi.fn();
    const card = drawCard({ sides: [{ ...BILLS, press: trial(choose) }, { ...CHIEFS, isChosen: true }] });
    fireEvent.click(within(card).getByRole('radio', { name: 'Buffalo Bills' }));
    expect(choose).toHaveBeenCalledTimes(1);
    expect(within(card).getAllByRole('radio')).toHaveLength(1);
    expect(within(card).getByTestId('game-team-chiefs')).toHaveAttribute('data-picked', 'true');
    expect(within(card).getByLabelText('Picked')).toBeInTheDocument();
  });

  it.each([
    { pickRefusal: 'TEAM_USED', usedIn: 'Week 11', words: 'Used · Week 11' },
    { pickRefusal: 'TEAM_WITHDRAWN', usedIn: null, words: 'Withdrawn' },
  ] as const)('says $words on a side refused as $pickRefusal, and takes no press on it', ({ pickRefusal, usedIn, words }) => {
    const choose = vi.fn();
    const card = drawCard({ sides: [{ ...BILLS, pickRefusal, usedIn, press: trial(choose) }, CHIEFS] });
    const side = within(card).getByTestId('game-team-bills');
    expect(side).toHaveTextContent(words);
    expect(side).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(side);
    expect(choose).not.toHaveBeenCalled();
  });

  it('draws a side not known yet as "To be decided"', () => {
    expect(drawCard({ sides: [BILLS, null] })).toHaveTextContent(/Buffalo BillsTo be decided$/);
  });

  it('draws a third side, a tie, between the two teams it is given between', () => {
    expect(drawCard({ sides: [BILLS, { id: 'tie', name: 'Tie', isChosen: false }, CHIEFS] })).toHaveTextContent(/Buffalo BillsTieKansas City Chiefs$/);
  });

  it('puts the poll rank before the name and the spread after it', () => {
    const card = drawCard({ sides: [{ ...BILLS, pollRank: 4, spread: '+3.5' }, CHIEFS] });
    expect(within(card).getByTestId('game-team-bills')).toHaveTextContent(/^#4Buffalo Bills\+3.5$/);
  });

  it('takes a pick\'s number on the picked side only, which also says what a value would swap', () => {
    const choose = vi.fn();
    const number = { label: 'Confidence', value: 2, options: [{ value: 3, note: 'swaps with GB' }, { value: 2 }], choose };
    const open = drawCard({ sides: [{ ...BILLS, isChosen: true, press: { ...trial(), number } }, { ...CHIEFS, press: { ...trial(), number } }] });
    const control = within(open).getByTestId('game-confidence');
    expect(control).toHaveAccessibleName('Confidence');
    expect(control).toHaveValue('2');
    expect(within(control).getAllByRole('option').map((option) => option.textContent)).toEqual(['–', '3 · swaps with GB', '2']);
    fireEvent.change(control, { target: { value: '3' } });
    expect(choose).toHaveBeenCalledWith(3);
  });

  it('shows a saved number as words once the pick takes no press', () => {
    const ranked = drawCard({ sides: [{ ...BILLS, isChosen: true, savedNumber: 2 }, { ...CHIEFS, savedNumber: 2 }] });
    expect(within(ranked).getByTestId('game-confidence-value')).toHaveTextContent('Confidence 2');
    expect(within(ranked).queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('says Not ranked on a read-only pick saved with no number', () => {
    expect(within(drawCard({ sides: [{ ...BILLS, isChosen: true, savedNumber: null }, CHIEFS] })).getByTestId('game-confidence-value')).toHaveTextContent('Not ranked');
  });

  it('saves a side\'s pick through its press, and names the side when the save is refused', async () => {
    type Request = { path: { entryId: string }; body: { team: string } };
    const send = vi.fn((_request: Request): Promise<string> => Promise.reject(refusedByTheApi()));
    const write = gallerySaveOnPress(send, { action: 'test.pick', refused: 'That game has started.' });
    const request = { path: { entryId: 'entry-1' }, body: { team: 'bills' } };
    const card = drawCard<string, Request>({ sides: [{ ...BILLS, press: { pick: { write, request, label: 'Buffalo Bills' } } }, CHIEFS] });
    fireEvent.click(within(card).getByTestId('game-team-bills'));
    await waitFor(() => expect(getShownToasts()).toEqual([expect.objectContaining({ title: 'Buffalo Bills' })]));
    expect(send.mock.calls.map(([sent]) => sent)).toEqual([request]);
  });

  it('draws the saved tiebreaker under the sides', () => {
    expect(within(drawCard({ footnote: 'Tiebreaker: 41 total points.' })).getByTestId('game-footnote')).toHaveTextContent('Tiebreaker: 41 total points.');
  });
});
