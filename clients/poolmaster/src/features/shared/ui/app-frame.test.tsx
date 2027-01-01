import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { PRODUCT_NAME } from '@poolmaster/contract';
import { actionOf } from './action-of';
import { AppFrame, type AppFrameProps } from './app-frame';

const LINKS = [
  { label: 'How to Play', testId: 'bar-how-to-play', to: '/how-to-play' },
  { label: 'Plans', testId: 'bar-plans', to: '/plans' },
];
const FOOTER = [{ label: 'How to Play', testId: 'footer-how-to-play', to: '/how-to-play' }];

const CHOOSER = {
  current: { name: 'League One' },
  rows: [{ id: 'ONE', name: 'League One', to: '/league/ONE', isCurrent: true, isCommissioner: false, quietNote: null }],
  join: actionOf.goes({ label: 'Join another league', to: '?joinLeague=1' }),
  create: actionOf.goes({ label: 'Create league', to: '?createLeague=1' }),
  testId: 'chooser',
};

function showFrame(props: Partial<AppFrameProps> = {}) {
  return render(
    <MemoryRouter>
      <AppFrame end={{ links: LINKS }} footerLinks={FOOTER} home="/" navigation={<nav aria-label="League">bar</nav>} {...props}>
        <p>The page</p>
      </AppFrame>
    </MemoryRouter>,
  );
}

describe('AppFrame', () => {
  it('draws one header, one main holding the page, and one footer', () => {
    showFrame();

    expect(screen.getAllByRole('banner')).toHaveLength(1);
    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(screen.getAllByRole('contentinfo')).toHaveLength(1);
    expect(screen.getByRole('main')).toHaveTextContent('The page');
  });

  it('says its bar is a navy surface, so the gold words in it stay the gold that reads on navy', () => {
    showFrame();

    expect(screen.getByRole('banner')).toHaveAttribute('data-surface', 'inverse');
  });

  it('adds no navigation landmark of its own round the navigation it is given', () => {
    showFrame();

    expect(screen.getAllByRole('navigation')).toHaveLength(1);
    expect(screen.getByRole('banner')).not.toContainElement(screen.getByRole('navigation'));
    expect(screen.getByRole('main')).not.toContainElement(screen.getByRole('navigation'));
  });

  it('opens with a Skip to content link, the first thing the keyboard meets', () => {
    showFrame();

    const skip = screen.getByRole('link', { name: 'Skip to content' });
    expect(screen.getAllByRole('link')[0]).toBe(skip);
  });

  it('moves the keyboard to the page when Skip to content is pressed, and leaves the address as it was', async () => {
    const user = userEvent.setup();
    showFrame();
    const before = window.location.href;

    await user.click(screen.getByRole('link', { name: 'Skip to content' }));

    expect(screen.getByRole('main')).toHaveFocus();
    expect(window.location.href).toBe(before);
  });

  it('makes the brand a link home, named Home and showing the product\'s name', () => {
    showFrame({ home: '/start-here' });

    const home = within(screen.getByRole('banner')).getByRole('link', { name: 'Home' });
    expect(home).toHaveAttribute('href', '/start-here');
    expect(home).toHaveTextContent(PRODUCT_NAME);
  });

  it('ends the bar with a signed-out visitor\'s links', () => {
    showFrame();

    const end = screen.getByTestId('app-frame-end');
    expect(within(end).getByTestId('bar-how-to-play')).toHaveAttribute('href', '/how-to-play');
    expect(within(end).getByTestId('bar-plans')).toHaveAttribute('href', '/plans');
  });

  it('ends the bar with the account it is given, and no links', () => {
    showFrame({ end: { account: <button type="button">Account</button> } });

    const end = screen.getByTestId('app-frame-end');
    expect(within(end).getByRole('button', { name: 'Account' })).toBeInTheDocument();
    expect(within(end).queryByRole('link')).not.toBeInTheDocument();
  });

  it('draws the league chooser from its data', () => {
    showFrame({ chooser: CHOOSER });

    const place = screen.getByTestId('app-frame-chooser');
    expect(within(place).getByTestId('chooser-toggle')).toHaveAccessibleName('League: League One');
  });

  it('leaves no empty place in the bar when there is no chooser', () => {
    showFrame();

    expect(screen.queryByTestId('app-frame-chooser')).not.toBeInTheDocument();
  });

  it('draws the footer\'s links in the footer', () => {
    showFrame();

    expect(within(screen.getByRole('contentinfo')).getByTestId('footer-how-to-play')).toHaveAttribute('href', '/how-to-play');
  });
});
