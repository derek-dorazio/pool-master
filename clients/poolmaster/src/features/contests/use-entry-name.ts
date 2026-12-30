import { formText } from '@/features/shared/ui/form-text';
import { useState } from 'react';
import { displayString } from '@poolmaster/contract/display-strings';
import { getSelectionStateQueryKey, updateContestEntryMutation, type ContestDetailDto } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { apiWrite, useWrite } from '@/lib/api-writes';
import { contestEntryWriteReads } from './use-contest-entries';

/**
 * The entry's name, its tiebreaker, or both, saved by a card's button. The entry's own read is
 * among the contest's entry reads; the entry's selection rooms show its name and tiebreaker too.
 */
const saveEntryDetailsWrite = apiWrite(updateContestEntryMutation, {
  log: { feature: 'entry-details', action: 'entry.saveDetails' },
  invalidates: (_answer, request) => [
    ...contestEntryWriteReads(request.path.contestId),
    readsOf(getSelectionStateQueryKey, { path: { contestId: request.path.contestId }, query: { entryId: request.path.entryId } }),
  ],
  saved: (_answer, request) => ({
    title: request.body.tiebreakerValue === undefined ? displayString('page.contests.entryNameSaved') : displayString('page.contests.entryDetailsSaved'),
    tone: 'success',
  }),
});

/** The save of an entry's name and tiebreaker from the selection room's card. */
export function useEntryDetailsSave(contestId: string, entryId: string) {
  const details = useWrite(saveEntryDetailsWrite);
  return {
    error: details.error,
    isPending: details.isPending,
    reset: details.reset,
    /** Saves what changed; answers whether it landed. */
    save: async (body: { name?: string; tiebreakerValue?: number }) => (await details.run({ path: { contestId, entryId }, body })).saved,
  };
}

/**
 * The entry's name on a pick screen whose picks save one at a time (#1769): the draft being typed
 * in the Name and submit card, and the save that the card's one button runs.
 */
export function useEntryName({ contest, entryId, savedName }: { contest: Pick<ContestDetailDto, 'id'>; entryId: string; savedName: string }) {
  // Null until the viewer types, so a refetch never overwrites what is being typed.
  const [draft, setDraft] = useState<string | null>(null);
  const rename = useWrite(saveEntryDetailsWrite);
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
