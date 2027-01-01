import { render, screen } from '@testing-library/react';
import { Award } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { Eyebrow } from './eyebrow';

describe('Eyebrow', () => {
  it('draws its icon before the words and hides it from a screen reader, since the words say it', () => {
    render(<Eyebrow data-testid="kind" icon={Award}>Best ball</Eyebrow>);

    expect(screen.getByTestId('kind').innerHTML).toMatch(/^<svg [^>]*aria-hidden="true".*<\/svg>Best ball$/);
  });
});
