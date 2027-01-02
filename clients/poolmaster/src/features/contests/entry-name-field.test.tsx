import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { EntryNameField } from './entry-name-field';

describe('EntryNameField', () => {
  it('labels the field Entry name, caps it at 100 characters and passes each change up', () => {
    const onChange = vi.fn();
    render(<EntryNameField onChange={onChange} testId="name" value="Tiger 1" />);

    const input = screen.getByLabelText('Entry name');
    expect(input).toHaveValue('Tiger 1');
    expect(input).toHaveAttribute('maxLength', '100');
    fireEvent.change(input, { target: { value: 'Tiger 2' } });
    expect(onChange).toHaveBeenCalledWith('Tiger 2');
  });

  it('has no Save or Cancel of its own when the page saves the name', () => {
    render(<EntryNameField onChange={vi.fn()} testId="name" value="Tiger 1" />);

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows why the last save was refused under the field, and holds the field while the page is busy', () => {
    render(<EntryNameField disabled error="That name is taken." onChange={vi.fn()} testId="name" value="Tiger 2" />);

    expect(screen.getByTestId('name')).toBeDisabled();
    expect(screen.getByText('That name is taken.')).toBeInTheDocument();
  });
});
