import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PickChoiceSet } from '@/features/shared/ui';
import { PickedLine, PickOption } from './pick-option';

/** A game's side as a setup preview draws it: a trial, which saves nothing. The saving press is the shared `PickChoice`'s, tested there. */
function drawOption(props: { isHeld?: boolean; isPicked?: boolean; usedIn?: string | null } = {}) {
  const choose = vi.fn();
  render(
    <PickChoiceSet label="Bills at Chiefs" selects="one">
      <PickOption isPicked={props.isPicked ?? false} press={{ trial: { choose, isHeld: props.isHeld ?? false } }} testId="option" usedIn={props.usedIn}>
        <span>Kansas City</span>
      </PickOption>
    </PickChoiceSet>,
  );
  return { choose, option: screen.getByRole('radio', { name: /Kansas City/ }) };
}

describe('PickOption', () => {
  it('picks its team on a tap while it is not the pick, unchecked and unmarked', () => {
    const { choose, option } = drawOption();

    expect(option).not.toBeChecked();
    expect(screen.queryByTestId('pick-choice-chosen-mark')).not.toBeInTheDocument();
    fireEvent.click(option);

    expect(choose).toHaveBeenCalledTimes(1);
  });

  it('shows the pick checked with a check mark, and a second tap picks nothing', () => {
    const { choose, option } = drawOption({ isPicked: true });

    expect(option).toBeChecked();
    expect(screen.getByTestId('pick-choice-chosen-mark')).toBeInTheDocument();
    fireEvent.click(option);

    expect(choose).not.toHaveBeenCalled();
  });

  it('says which week it was used in and cannot be picked when a survivor entry used the team in another week', () => {
    const { choose, option } = drawOption({ usedIn: 'Week 11' });

    fireEvent.click(option);

    expect(choose).not.toHaveBeenCalled();
    expect(option).toHaveAttribute('aria-disabled', 'true');
    expect(option).toHaveAccessibleDescription('Used · Week 11');
  });

  it('keeps the used team marked as the pick, not Used, in the week it was picked', () => {
    const { option } = drawOption({ isPicked: true, usedIn: 'Week 11' });

    expect(option).not.toHaveTextContent('Used');
    expect(option).toBeChecked();
  });

  it('cannot be tapped while the preview is reading its trial again', () => {
    const { choose, option } = drawOption({ isHeld: true });

    fireEvent.click(option);

    expect(choose).not.toHaveBeenCalled();
    expect(option).toHaveAttribute('aria-disabled', 'true');
  });
});

describe('PickedLine', () => {
  it('marks the entry\'s locked pick "Picked" and leaves the other side plain, neither a button', () => {
    render(
      <>
        <PickedLine isPicked testId="picked"><span>Kansas City</span></PickedLine>
        <PickedLine isPicked={false} testId="other"><span>Buffalo</span></PickedLine>
      </>,
    );

    expect(screen.getByTestId('picked')).toHaveAttribute('data-picked', 'true');
    expect(screen.getByLabelText('Picked')).toBeInTheDocument();
    expect(screen.getByTestId('other')).not.toHaveAttribute('data-picked');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
