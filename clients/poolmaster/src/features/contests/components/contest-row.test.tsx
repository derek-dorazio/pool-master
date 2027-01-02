import { render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { ContestStatus } from '@poolmaster/contract';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { DisplayPreferencesContext } from '@/features/shared/ui';
import { ContestRow } from './contest-row';

function drawRow(props: Partial<ComponentProps<typeof ContestRow>> = {}) {
  // A member in US Eastern writing en-US, as the API answers one with no zone or locale set.
  render(
    <DisplayPreferencesContext.Provider value={{ timeZone: 'America/New_York', locale: 'en-US', hour12: undefined }}>
    <MemoryRouter>
      <ul>
        <ContestRow
        name="Masters Pick 6"
        startsAt="2026-04-09T12:00:00.000Z"
        status={{ kind: 'status', enumName: 'ContestStatus', value: ContestStatus.OPEN }}
        testId="row"
        to="/league/BIGDAWGS/contests/contest-1"
        {...props}
        />
      </ul>
    </MemoryRouter>
    </DisplayPreferencesContext.Provider>,
  );
  return screen.getByTestId('row');
}

describe('ContestRow', () => {
  it('marks the contest the viewer came from and scrolls it into view', () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
    const row = drawRow({ isHighlighted: true });

    expect(row).toHaveAttribute('data-highlighted', 'true');
    expect(scroll).toHaveBeenCalledTimes(1);
    scroll.mockRestore();
  });

  it('leaves an ordinary row untinted and where it is', () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
    const row = drawRow();

    expect(row).not.toHaveAttribute('data-highlighted');
    expect(scroll).not.toHaveBeenCalled();
    scroll.mockRestore();
  });

  it('opens its contest from anywhere on the row', () => {
    const row = drawRow();

    expect(row).toHaveAttribute('href', '/league/BIGDAWGS/contests/contest-1');
    expect(within(row).getByText('Masters Pick 6')).toBeInTheDocument();
  });

  it('says when the contest starts, then what kind of contest it is', () => {
    drawRow({ details: 'Tiered' });

    expect(screen.getByTestId('row-date')).toHaveTextContent('Starts Apr 9, 2026, 8:00 AM EDT');
    expect(screen.getByTestId('row')).toHaveTextContent(/Starts Apr 9, 2026, 8:00 AM EDT\s*·\s*Tiered/);
  });

  it('says when it finished in place of its start once it has', () => {
    drawRow({ completedAt: '2026-04-12T23:00:00.000Z' });

    expect(screen.getByTestId('row-date')).toHaveTextContent('Finished Apr 12, 2026');
    expect(screen.getByTestId('row-date')).not.toHaveTextContent('Starts');
  });

  it('shows no date line for a contest without an event yet', () => {
    drawRow({ startsAt: null });

    expect(screen.queryByTestId('row-date')).not.toBeInTheDocument();
  });

  it('shows the list\'s own figure beside the status badge', () => {
    drawRow({ trailing: 'Double points' });

    expect(screen.getByTestId('row-trailing')).toHaveTextContent('Double points');
    expect(screen.getByTestId('row-status')).toHaveTextContent('Open');
  });

  it('shows no figure when the list has none', () => {
    drawRow();

    expect(screen.queryByTestId('row-trailing')).not.toBeInTheDocument();
  });

  it('shows the list\'s note about the contest', () => {
    drawRow({ note: 'You have an entry' });

    expect(screen.getByTestId('row')).toHaveTextContent('You have an entry');
  });
});
