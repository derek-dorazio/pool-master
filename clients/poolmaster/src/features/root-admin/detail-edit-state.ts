import { useState } from 'react';
import type { FieldValues, UseFormReturn } from 'react-hook-form';

/** The save a see-then-Edit dialog runs: what `DetailEditModal` shows of it. */
interface SaveState {
  error: Error | null;
  isPending: boolean;
  reset: () => void;
}

/**
 * The see-then-Edit state of a dialog opened from outside that edits one form through one save:
 * its mode, and the `DetailEditModal` props every such dialog sets the same way. Cancel in Edit
 * puts the form back to `current` and clears the save's error; closing reports to `onClose`.
 */
export function useDetailEditState<Values extends FieldValues>({ form, current, onClose }: {
  form: UseFormReturn<Values>;
  current: Values;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<'view' | 'edit'>('view');
  const modalProps = (save: SaveState) => ({
    canSave: form.formState.isValid && form.formState.isDirty,
    error: save.error,
    isPending: save.isPending,
    mode,
    onCancel: onClose,
    onCancelEdit: () => {
      form.reset(current);
      save.reset();
      setMode('view');
    },
    onEdit: () => setMode('edit'),
    // Opened from outside, so the one change the dialog reports is a close.
    onOpenChange: onClose,
  });
  return { mode, setMode, modalProps };
}
