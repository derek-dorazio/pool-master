import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RatingCell } from './rating-cell';

describe('RatingCell', () => {
  it('shows a rating to one decimal place, and nothing for a player not yet rated', () => {
    expect(render(<RatingCell rating={18.46} />).container).toHaveTextContent('18.5');
    expect(render(<RatingCell rating={null} />).container).toBeEmptyDOMElement();
  });
});
