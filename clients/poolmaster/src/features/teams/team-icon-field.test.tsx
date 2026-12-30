import { TeamIconKey } from '@poolmaster/contract';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { getTeamIconOption } from './team-icon-catalog';
import { TeamIconField } from './team-icon-field';

function renderField({ disabled, isViewerOwn = true }: { disabled?: boolean; isViewerOwn?: boolean } = {}) {
  const onChange = vi.fn();
  function Field() {
    const [value, setValue] = useState<TeamIconKey>(TeamIconKey.CAPTAIN_SMILE_FIELD);
    return (
      <TeamIconField
        disabled={disabled}
        isViewerOwn={isViewerOwn}
        onChange={(iconKey) => {
          onChange(iconKey);
          setValue(iconKey);
        }}
        value={value}
      />
    );
  }
  render(<Field />);
  return { onChange };
}

const labelOf = (iconKey: TeamIconKey) => getTeamIconOption(iconKey).label;

describe('TeamIconField', () => {
  it('shows the chosen icon and none of the others until Change is pressed', async () => {
    renderField();

    expect(screen.getByRole('group', { name: 'Your icon' })).toHaveTextContent(labelOf(TeamIconKey.CAPTAIN_SMILE_FIELD));
    expect(screen.queryByTestId('team-icon-palette')).not.toBeInTheDocument();
    const change = screen.getByRole('button', { name: 'Change your icon' });
    expect(change).toHaveAttribute('aria-expanded', 'false');

    await userEvent.click(change);

    expect(change).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('team-icon-palette')).toBeInTheDocument();
    expect(screen.getByTestId(`team-icon-${TeamIconKey.CAPTAIN_SMILE_FIELD}`)).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId(`team-icon-${TeamIconKey.TURBO_TURTLE_MIDNIGHT}`)).toHaveAttribute('aria-pressed', 'false');
  });

  it('gives the form the icon that is pressed, closes the icons and shows it as the chosen one', async () => {
    const { onChange } = renderField();

    await userEvent.click(screen.getByRole('button', { name: 'Change your icon' }));
    await userEvent.click(screen.getByTestId(`team-icon-${TeamIconKey.TURBO_TURTLE_MIDNIGHT}`));

    expect(onChange).toHaveBeenCalledExactlyOnceWith(TeamIconKey.TURBO_TURTLE_MIDNIGHT);
    expect(screen.queryByTestId('team-icon-palette')).not.toBeInTheDocument();
    expect(screen.getByTestId('team-icon-chosen')).toHaveTextContent(labelOf(TeamIconKey.TURBO_TURTLE_MIDNIGHT));
  });

  it('is worked by keyboard alone, and the focus returns to Change once an icon is chosen', async () => {
    const { onChange } = renderField();
    const change = screen.getByRole('button', { name: 'Change your icon' });

    await userEvent.tab();
    expect(change).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await userEvent.tab();
    await userEvent.tab();
    expect(within(screen.getByTestId('team-icon-palette')).getAllByRole('button')[1]).toHaveFocus();
    await userEvent.keyboard('{Enter}');

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(change).toHaveFocus();
  });

  it('closes on a second press of Change and leaves the icon as it was', async () => {
    const { onChange } = renderField();
    const change = screen.getByRole('button', { name: 'Change your icon' });

    await userEvent.click(change);
    await userEvent.click(change);

    expect(screen.queryByTestId('team-icon-palette')).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('takes no icon while the form is disabled', async () => {
    const { onChange } = renderField({ disabled: true });

    await userEvent.click(screen.getByRole('button', { name: 'Change your icon' }));
    await userEvent.click(screen.getByTestId(`team-icon-${TeamIconKey.TURBO_TURTLE_MIDNIGHT}`));

    expect(onChange).not.toHaveBeenCalled();
  });

  it("speaks of the icon, not the viewer's icon, when a commissioner edits someone else's team", () => {
    renderField({ isViewerOwn: false });

    expect(screen.getByRole('group', { name: 'Icon' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change icon' })).toBeInTheDocument();
  });
});
