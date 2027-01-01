import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/errors';
import { StrandedClutchCardsRefusal } from './stranded-clutch-cards';

// The Clutch Cards a refused change would strand, read from the refusal's typed details (#3557).

const MASTERS = { contestId: '00000000-0000-4000-8000-0000000000c1', name: 'Masters Clutch Card', sportLeagueId: '00000000-0000-4000-8000-0000000000a1', sportLeagueName: 'PGA Tour' };

function refusal(code: string, details?: unknown) {
  return new ApiError({ error: { code, kind: 'CONFLICT', message: 'Refused.', ...(details !== undefined && { details }) } });
}

describe('StrandedClutchCardsRefusal', () => {
  it('lists a refused sport league profile edit\'s running Clutch Cards by name, and how many more there are', () => {
    render(<StrandedClutchCardsRefusal error={refusal('SPORT_LEAGUE_CLUTCH_CARD_RUNNING', { strandedClutchCards: [MASTERS], strandedClutchCardTotal: 21 })} testId="refusal" />);

    expect(screen.getByTestId('refusal')).toHaveTextContent('Masters Clutch Card');
    expect(screen.getByTestId('refusal')).not.toHaveTextContent('PGA Tour');
    expect(screen.getByTestId('refusal')).toHaveTextContent('and 20 more');
  });

  it('shows nothing for a refusal of another code, or one whose details do not parse', () => {
    const { container } = render(
      <>
        <StrandedClutchCardsRefusal error={refusal('SPORT_LEAGUE_NOT_FOUND', { strandedClutchCards: [MASTERS], strandedClutchCardTotal: 1 })} testId="other" />
        <StrandedClutchCardsRefusal error={refusal('SPORT_LEAGUE_CLUTCH_CARD_RUNNING', { strandedClutchCards: [{ name: 'No id' }] })} testId="unparsed" />
        <StrandedClutchCardsRefusal error={new Error('offline')} testId="network" />
      </>,
    );

    expect(container).toBeEmptyDOMElement();
  });
});
