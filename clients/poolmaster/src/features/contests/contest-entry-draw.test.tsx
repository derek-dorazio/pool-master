import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DrawPending } from './contest-entry-draw';

describe('DrawPending', () => {
  it('says the draw has not run and how many the entry will be dealt', () => {
    render(<DrawPending noun={{ one: 'golfer', many: 'golfers' }} rosterSize={3} />);

    expect(screen.getByTestId('contest-entry-draw-pending')).toHaveTextContent('deals this entry 3 golfers at random');
  });
});
