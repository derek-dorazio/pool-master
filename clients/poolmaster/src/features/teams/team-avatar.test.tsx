import { TeamIconKey } from '@poolmaster/contract';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TeamAvatar } from './team-avatar';
import { getTeamIconOption } from './team-icon-catalog';

describe('TeamAvatar', () => {
  it.each([
    ['sm', 'h-9'],
    ['md', 'h-12'],
    ['lg', 'h-16'],
  ] as const)('draws the %s square in the icon colour', (size, squareClass) => {
    render(<TeamAvatar iconKey={TeamIconKey.CAPTAIN_SMILE_OCEAN} label="Team icon" size={size} />);

    expect(screen.getByLabelText('Team icon')).toHaveClass(
      squareClass,
      `team-icon-theme-${getTeamIconOption(TeamIconKey.CAPTAIN_SMILE_OCEAN).theme}`,
    );
    expect(screen.getByLabelText('Team icon')).not.toHaveClass('bg-primary/10');
  });

  it('defaults to the small square used in lists', () => {
    render(<TeamAvatar iconKey={TeamIconKey.CAPTAIN_SMILE_OCEAN} label="Team icon" />);

    expect(screen.getByLabelText('Team icon')).toHaveClass('h-9');
  });
});
