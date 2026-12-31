import type { SubmitEventHandler } from 'react';
import type { FieldValues, UseFormReturn } from 'react-hook-form';
import type { WriteAction } from './api-writes';
import { extractErrorMessage } from './errors';

/**
 * What a `HandWiredFormPage` takes from its form and the write that saves it: a submit that checks the
 * form, builds the request from its values and saves, whether the save is running, and its
 * failure in words.
 *
 * `then` is what the page does once saved, usually going back to where it was opened from. A page
 * that stays open instead gives `staysWith`, the form's values as the API's answer has them: the
 * form takes those (the API may have trimmed or settled one), and Save is off until something
 * changes again (`rules/ux-rules.md` §3 *Save, Submit and Cancel*). Give neither only where the
 * save itself replaces the page (Create team: the league then has a team, so the route shows it):
 * the save stays pending until the reads that replace it are back.
 */
export function formPageSave<Fields extends FieldValues, Context, Values extends FieldValues, TAnswer, TRequest>(
  form: Pick<UseFormReturn<Fields, Context, Values>, 'formState' | 'handleSubmit' | 'reset'>,
  save: WriteAction<TAnswer, TRequest>,
  { errorFallback, request, staysWith, then }: {
    errorFallback: string;
    request: (values: Values) => TRequest;
    staysWith?: (answer: TAnswer) => Fields;
    then?: (answer: TAnswer) => void;
  },
): { errorMessage: string | null; isPending: boolean; isSubmitDisabled: boolean; onSubmit: SubmitEventHandler<HTMLFormElement> } {
  return {
    errorMessage: save.error === null ? null : extractErrorMessage(save.error, { fallback: errorFallback }),
    isPending: save.isPending,
    isSubmitDisabled: staysWith !== undefined && !form.formState.isDirty,
    onSubmit: (event) => void form.handleSubmit(async (values) => {
      const outcome = await save.run(request(values));
      if (!outcome.saved) return;
      if (staysWith !== undefined) form.reset(staysWith(outcome.answer));
      then?.(outcome.answer);
    })(event),
  };
}
