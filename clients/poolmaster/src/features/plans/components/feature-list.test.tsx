import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { FeatureList } from './feature-list';

describe('FeatureList', () => {
  it('lists the features it is given under its label, in their order', () => {
    render(<FeatureList features={['Championships', 'Custom entry limits']} label="Everything in Pro, plus" testId="list" />);

    expect(screen.getByText('Everything in Pro, plus')).toBeInTheDocument();
    expect(within(screen.getByTestId('list-items')).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Championships', 'Custom entry limits']);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('lists the features with no test ids when none is given', () => {
    render(<FeatureList features={['Championships']} label="Included" />);

    expect(screen.getByRole('listitem')).toHaveTextContent('Championships');
    expect(screen.queryAllByTestId(/./)).toEqual([]);
  });

  it('marks a feature a lower plan takes away differently from one a plan has', () => {
    render(<><FeatureList features={['Championships']} label="Included" testId="has" /><FeatureList features={['Championships']} label="Locked" removed testId="loses" /></>);

    expect(screen.getByTestId('loses-mark').innerHTML).not.toBe(screen.getByTestId('has-mark').innerHTML);
  });

  it('says what the list means behind one (?) beside the label, when given', () => {
    render(
      <MemoryRouter>
        <FeatureList features={[]} label="Locked on Free" labelHelp={{ about: 'About Locked on Free', text: 'They come back.' }} removed testId="list" />
      </MemoryRouter>,
    );

    expect(within(screen.getByTestId('list-label')).getByRole('button', { name: 'About Locked on Free' })).toBeInTheDocument();
  });
});
