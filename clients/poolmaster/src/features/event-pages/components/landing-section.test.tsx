import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { LandingSection } from './landing-section';

describe('LandingSection', () => {
  it('heads its content with the eyebrow, display title and intro, at the address a menu link jumps to', () => {
    render(
      <LandingSection eyebrow="The cards" id="card-types" intro="One stat line a sport." testId="section" title="Five ways to score">
        <p>Body</p>
      </LandingSection>,
    );

    expect(screen.getByTestId('section')).toHaveAttribute('id', 'card-types');
    expect(screen.getByText('The cards')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Five ways to score' })).toHaveClass('font-display');
    expect(screen.getByText('One stat line a sport.')).toBeInTheDocument();
    expect(screen.getByText('Body')).toBeInTheDocument();
  });

  it('leaves out the eyebrow and intro when it has none', () => {
    render(<LandingSection testId="section" title="Ready before kickoff"><p>Body</p></LandingSection>);

    expect(screen.getByTestId('section')).toHaveTextContent(/^Ready before kickoffBody$/);
  });
});
