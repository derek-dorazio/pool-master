import { render, screen, within } from '@testing-library/react';
import { ContestType, Sport } from '@poolmaster/contract';
import { describe, expect, it } from 'vitest';
import { FormatIllustration, HowItWorksSteps, HowItWorksStrip, SportIllustration } from './index';

describe('the drawn pictures', () => {
  it('draws a different picture for every contest type, hidden from a screen reader because its name stands beside it', () => {
    const types = Object.values(ContestType);
    render(<>{types.map((contestType) => <FormatIllustration contestType={contestType} key={contestType} testId={contestType} />)}</>);
    for (const contestType of types) expect(screen.getByTestId(contestType)).toHaveAttribute('aria-hidden', 'true');
    const pictures = types.map((contestType) => screen.getByTestId(contestType).innerHTML);

    expect(new Set(pictures).size).toBe(types.length);
  });

  it('says which sport it is, unless the name stands beside it', () => {
    const { rerender } = render(<SportIllustration sport={Sport.GOLF} />);
    expect(screen.getByRole('img')).toHaveAccessibleName();

    rerender(<SportIllustration decorative sport={Sport.GOLF} />);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });
});

describe('how a pool runs', () => {
  it('shows the same three steps in the same order on How to Play and beside sign in', () => {
    render(<><HowItWorksStrip shownOn="computer" testId="strip" /><HowItWorksSteps testId="steps" /></>);

    const titles = (testId: string) => within(screen.getByTestId(testId)).getAllByRole('heading').map((heading) => heading.textContent);
    expect(titles('strip')).toHaveLength(3);
    expect(titles('steps')).toEqual(titles('strip'));
  });
});
