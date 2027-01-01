import { ContestStatus } from '@poolmaster/contract';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LifecyclePanel } from './lifecycle-panel';

const ANSWERED_AT = '2026-04-03T12:00:00Z';

describe('LifecyclePanel', () => {
  beforeEach(() => { vi.useFakeTimers({ now: Date.parse(ANSWERED_AT) }); });
  afterEach(() => { vi.useRealTimers(); });

  it('drops a number that counts to a time, its label with it, once the time has passed, and keeps the others', () => {
    render(
      <LifecyclePanel
        stats={[
          { label: 'Yet to enter', testId: 'yet-to-enter', value: '3' },
          { label: 'Until close', testId: 'until-close', until: { at: '2026-04-03T12:00:40Z', asOf: { answeredAt: ANSWERED_AT, receivedAt: Date.now() } } },
        ]}
        status={ContestStatus.OPEN}
        title="Members can enter"
      />,
    );
    expect(screen.getByTestId('until-close')).toHaveTextContent('under 1m');

    act(() => { vi.advanceTimersByTime(40_000); });

    expect(screen.queryByText('Until close')).not.toBeInTheDocument();
    expect(screen.getByTestId('yet-to-enter')).toHaveTextContent('3');
  });
});
