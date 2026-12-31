import { formText } from '@/features/shared/ui/form-text';
import { useState } from 'react';
import { displayString } from '@poolmaster/contract/display-strings';
import { updateContestEntryMutation, type ContestDetailDto } from '@/lib/api';
import { apiWrite, useWrite } from '@/lib/api-writes';
import { contestEntryWriteReads } from './use-contest-entries';

/** The entry's new name. The entry's own read is among the contest's entry reads. */
export const renameEntryWrite = apiWrite(updateContestEntryMutation, {
  log: { feature: 'entry-name', action: 'entry.rename' },
  invalidates: (_answer, request) => contestEntryWriteReads(request.path.contestId),
  saved: () => ({ title: displayString('page.contests.entryNameSaved'), tone: 'success' }),
});

/**
 * The entry's name on a pick screen whose picks save one at a time (#1769): the draft being typed
 * in the Name and submit card, and the save that the card's one button runs.
 */
export function useEntryName({ contest, entryId, savedName }: { contest: Pick<ContestDetailDto, 'id'>; entryId: string; savedName: string }) {
  // Null until the viewer types, so a refetch never overwrites what is being typed.
  const [draft, setDraft] = useState<string | null>(null);
  const rename = useWrite(renameEntryWrite);
  const value = draft ?? savedName;
  const trimmed = formText().parse(value);
  return {
    error: rename.error,
    /** The name typed differs from the saved one, so the card's button saves it. */
    isChanged: draft !== null && trimmed !== savedName,
    isPending: rename.isPending,
    isValid: trimmed !== '',
    onChange: setDraft,
    reset: rename.reset,
    /** Saves the typed name when it changed. Answers false only when the save was refused. */
    save: async () => {
      if (draft === null || trimmed === savedName || trimmed === '') return true;
      const outcome = await rename.run({ path: { contestId: contest.id, entryId }, body: { name: trimmed } });
      if (outcome.saved) setDraft(null);
      return outcome.saved;
    },
    value,
  };
}
