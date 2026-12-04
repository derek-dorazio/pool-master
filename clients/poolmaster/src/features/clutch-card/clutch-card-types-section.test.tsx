import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ClutchCardTypesSection } from './clutch-card-types-section';
import type { ClutchCardType } from './clutch-card-types';

const WITHOUT_DESCRIPTION: ClutchCardType = {
  code: 'NEW_PROFILE',
  words: { name: 'New profile', description: null },
  formula: 'points + rebounds',
  leagueNames: ['NBA'],
};

describe('Clutch Card types section', () => {
  it('shows a card type with no description as its name, leagues and formula alone', () => {
    render(<ClutchCardTypesSection cardTypes={[WITHOUT_DESCRIPTION]} />);

    const card = screen.getByTestId('clutch-card-type-NEW_PROFILE');
    expect(card).toHaveTextContent('New profile');
    expect(card).toHaveTextContent('NBA');
    expect(screen.getByTestId('clutch-card-type-NEW_PROFILE-formula')).toHaveTextContent('points + rebounds');
    expect(within(card).getAllByRole('paragraph')).toHaveLength(2);
  });

  it('renders nothing while no league offers a Clutch Card', () => {
    const { container } = render(<ClutchCardTypesSection cardTypes={[]} />);

    expect(container).toBeEmptyDOMElement();
  });
});
