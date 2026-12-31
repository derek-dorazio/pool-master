import { formText } from '@/features/shared/ui/form-text';
import { useState } from 'react';

/**
 * The entry's name being typed in the Name and submit card of a pick screen whose picks save one
 * at a time (#1769). The card's one button sends it with the submit or the save (#4313).
 */
export function useEntryName({ editable, savedName }: {
  /** The contest's entries are open (`entriesOpen`): the field shows. A name typed before they closed is not sent after. */
  editable: boolean;
  savedName: string;
}) {
  // Null until the viewer types, so a refetch never overwrites what is being typed.
  const [edited, setDraft] = useState<string | null>(null);
  const draft = editable ? edited : null;
  const value = draft ?? savedName;
  const typed = formText().parse(value);
  return {
    /** Shows the saved name again, once the typed one is saved. */
    clear: () => setDraft(null),
    /** The name typed differs from the saved one, so the card's button sends it. */
    isChanged: draft !== null && typed !== savedName,
    isValid: typed !== '',
    onChange: setDraft,
    /** The name as it is sent: without the spaces around it. */
    typed,
    value,
  };
}
