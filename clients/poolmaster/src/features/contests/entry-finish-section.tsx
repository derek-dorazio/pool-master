import { ContestEntryStatus, assertNever } from '@poolmaster/contract';
import { zSubmitContestEntryRequest } from '@poolmaster/contract/sdk/schemas';
import type { ComponentProps, ReactNode } from 'react';
import { useNavigate } from 'react-router';
import type { z } from 'zod';
import type { SubmitContestEntryRequest } from '@/lib/api';
import type { ApiWrite, WriteRequest } from '@/lib/api-writes';
import { displayString } from '@poolmaster/contract/display-strings';
import { FormPage, SectionCard, SectionRow, SectionRows, type StatedRefusal } from '@/features/shared/ui';
import { pathTo } from '@/features/app-shell/navigation/pages/registry';
import { useContestLeagueCode } from './use-contest-league';

/** What the section's fields start from and are compared with: the entry's name and its tiebreaker guess, as an answer of the API has them. */
export type SavedEntryDetails = { entryName: string; tiebreakerValue: number | null };

/**
 * The tiebreaker box: its label, which names what is guessed, and the API's range for a guess.
 * `locked` is the API's reason the guess cannot be given or changed now, in words: the saved guess
 * is then shown held with that reason, is not checked and is never sent (#4704).
 */
export type EntryGuess = { label: string; min: number; max: number; locked?: string };

/** The entry's name: its label, and whether the API still takes a change of it. */
export type EntryName = { label: string; canChange: boolean };

/** The submit of a draft: its button's word, the API's reason it cannot be pressed yet, and the write that takes the name and guess that changed in its one request. */
type Submit<TAnswer, TRequest extends WriteRequest> = {
  label: string;
  refusal: StatedRefusal | null;
  write: ApiWrite<TAnswer, TRequest> & { savesOnPress?: never };
  request: (changed: SubmitContestEntryRequest) => TRequest;
};

/** The save of the name and guess alone: its write, and the saved name and guess as its answer has them. */
type Save<TAnswer, TRequest extends WriteRequest> = {
  write: ApiWrite<TAnswer, TRequest> & { savesOnPress?: never };
  request: (changed: SubmitContestEntryRequest) => TRequest;
  saved: (answer: TAnswer) => SavedEntryDetails;
};

type Section<SubmitAnswer, SubmitRequest extends WriteRequest, SaveAnswer, SaveRequest extends WriteRequest> = {
  contestId: string;
  /** The entry's status on what the screen shows, the API's: a draft is submitted, a submitted entry's fields are saved. */
  status: ContestEntryStatus;
  /** The saved name and guess. */
  saved: SavedEntryDetails;
  /** Null where the entry has nothing to submit (a random draw deals its picks): the button is Save from the start. */
  submit: Submit<SubmitAnswer, SubmitRequest> | null;
  save: Save<SaveAnswer, SaveRequest>;
  testId: string;
  /** The section's title. */
  title: string;
};

// The API reads an absent name or guess as "leave it as it is". A form that draws one always has it
// filled before it sends, so it requires it: a contest with a tiebreaker takes no submit without a guess.
const guessTaken = { tiebreakerValue: zSubmitContestEntryRequest.shape.tiebreakerValue.unwrap().unwrap() };
const nameAndGuess = zSubmitContestEntryRequest.required({ entryName: true }).extend(guessTaken);
const nameOnly = zSubmitContestEntryRequest.pick({ entryName: true }).required();
const guessOnly = zSubmitContestEntryRequest.pick({ tiebreakerValue: true }).extend(guessTaken);
const neither = zSubmitContestEntryRequest.pick({});
// A held guess is shown, not asked for: its key is the form's, and nothing requires it.
const nameAndHeldGuess = zSubmitContestEntryRequest.required({ entryName: true });
const heldGuessOnly = zSubmitContestEntryRequest.pick({ tiebreakerValue: true });

/** The name, when the form's value is not the saved one. */
function changedName(typed: string, saved: SavedEntryDetails): SubmitContestEntryRequest {
  return typed === saved.entryName ? {} : { entryName: typed };
}

/** The guess, when the form's value is not the saved one. */
function changedGuess(typed: number, saved: SavedEntryDetails): SubmitContestEntryRequest {
  return typed === saved.tiebreakerValue ? {} : { tiebreakerValue: typed };
}

/**
 * The last section of every pick screen: the entry's name, the tiebreaker guess, and the one
 * button. It is the shared form. While the entry is a draft the button submits it, and the name
 * and guess that changed travel in the submit's one request (#4313); the API's reason it cannot be
 * submitted yet holds the button and is said beside it. Once submitted the button is Save and
 * waits for a change. A refused press is said by the form.
 *
 * A guess the API no longer takes is the form's locked field: the saved guess with the API's
 * reason under it. Once a submitted entry has nothing left to save (the name closed, the guess
 * locked) it is no form: the name and the guess are plain rows, with no box and no button (#4704).
 *
 * The screen gives the name and whether it can change, the guess it asks for (null leaves it
 * off), the saved values, the entry's status, and its two writes.
 */
export function EntryFinishSection<SubmitAnswer, SubmitRequest extends WriteRequest, SaveAnswer, SaveRequest extends WriteRequest>({ guess, name, ...section }: Section<SubmitAnswer, SubmitRequest, SaveAnswer, SaveRequest> & {
  /** The tiebreaker guess, where the screen has one; null leaves it off. */
  guess: EntryGuess | null;
  name: EntryName;
}) {
  const guessOf = (saved: SavedEntryDetails) => saved.tiebreakerValue ?? '' as const;
  const nameLabel = name.canChange ? name.label : null;

  if (guess?.locked !== undefined) {
    if (nameLabel !== null) {
      return (
        <FinishForm
          {...section}
          changed={(values, saved) => changedName(values.entryName, saved)}
          fields={(field) => [field.text('entryName', { label: nameLabel }), field.number('tiebreakerValue', guess)]}
          key="name-and-held-guess"
          nothingToSave={null}
          schema={nameAndHeldGuess}
          values={(saved) => ({ entryName: saved.entryName, tiebreakerValue: guessOf(saved) })}
        />
      );
    }
    return (
      <FinishForm
        {...section}
        changed={() => ({})}
        fields={(field) => [field.number('tiebreakerValue', guess)]}
        key="held-guess"
        nothingToSave={(
          <SectionCard headingLevel={3} testId={section.testId} title={section.title}>
            <SectionRows>
              <SectionRow name={name.label} testId={`${section.testId}-entryName`} value={section.saved.entryName} />
              {section.saved.tiebreakerValue === null
                ? <SectionRow name={guess.label} note={guess.locked} testId={`${section.testId}-tiebreakerValue`} valueNone={displayString('page.contests.finishNoGuess')} />
                : <SectionRow name={guess.label} note={guess.locked} testId={`${section.testId}-tiebreakerValue`} value={String(section.saved.tiebreakerValue)} />}
            </SectionRows>
          </SectionCard>
        )}
        schema={heldGuessOnly}
        values={(saved) => ({ tiebreakerValue: guessOf(saved) })}
      />
    );
  }
  if (nameLabel !== null && guess !== null) {
    return (
      <FinishForm
        {...section}
        changed={(values, saved) => ({ ...changedName(values.entryName, saved), ...changedGuess(values.tiebreakerValue, saved) })}
        fields={(field) => [field.text('entryName', { label: nameLabel }), field.number('tiebreakerValue', guess)]}
        key="name-and-guess"
        nothingToSave={null}
        schema={nameAndGuess}
        values={(saved) => ({ entryName: saved.entryName, tiebreakerValue: guessOf(saved) })}
      />
    );
  }
  if (nameLabel !== null) {
    return (
      <FinishForm
        {...section}
        changed={(values, saved) => changedName(values.entryName, saved)}
        fields={(field) => [field.text('entryName', { label: nameLabel })]}
        key="name"
        nothingToSave={null}
        schema={nameOnly}
        values={(saved) => ({ entryName: saved.entryName })}
      />
    );
  }
  if (guess !== null) {
    return (
      <FinishForm
        {...section}
        changed={(values, saved) => changedGuess(values.tiebreakerValue, saved)}
        fields={(field) => [field.number('tiebreakerValue', guess)]}
        key="guess"
        nothingToSave={null}
        schema={guessOnly}
        values={(saved) => ({ tiebreakerValue: guessOf(saved) })}
      />
    );
  }
  // Nothing to ask for and nothing held to show: a submitted entry draws no section.
  return <FinishForm {...section} changed={() => ({})} fields={() => []} key="neither" nothingToSave={<></>} schema={neither} values={() => ({})} />;
}

type FormPageOf<Schema extends z.ZodObject> = ComponentProps<typeof FormPage<Schema, unknown, never>>;

/** The form for one set of fields: it submits a draft, and saves a submitted entry's fields. Which is the API's status. */
function FinishForm<Schema extends z.ZodObject, SubmitAnswer, SubmitRequest extends WriteRequest, SaveAnswer, SaveRequest extends WriteRequest>({ changed, contestId, fields, nothingToSave, save, saved, schema, status, submit, testId, title, values }: Section<SubmitAnswer, SubmitRequest, SaveAnswer, SaveRequest> & {
  /** What of the checked values differs from the saved ones: only that is sent, since the API refuses a name or a guess it no longer takes even when it is the saved one. */
  changed: (values: z.output<Schema>, saved: SavedEntryDetails) => SubmitContestEntryRequest;
  fields: FormPageOf<Schema>['fields'];
  /**
   * Null while the form has a field that can be saved. Else what stands in the form's place once
   * the entry is submitted, when a Save could never turn on: the held values as rows, or nothing.
   */
  nothingToSave: ReactNode;
  schema: Schema;
  values: (saved: SavedEntryDetails) => FormPageOf<Schema>['values'];
}) {
  const navigate = useNavigate();
  const leagueCode = useContestLeagueCode();
  const shared = { fields, inSection: true, schema, testId, title, values: values(saved) } as const;
  const saves = nothingToSave === null ? (
    <FormPage
      {...shared}
      request={(checked) => save.request(changed(checked, saved))}
      savedValues={(answer) => values(save.saved(answer))}
      write={save.write}
    />
  ) : nothingToSave;
  if (submit === null) return saves;

  switch (status) {
    case ContestEntryStatus.DRAFT:
      return (
        <FormPage
          {...shared}
          refusal={submit.refusal}
          request={(checked) => submit.request(changed(checked, saved))}
          submits={submit.label}
          // A submit ends on the contest's page (#1739).
          then={() => void navigate(pathTo('contest', { leagueCode, contestId }))}
          write={submit.write}
        />
      );
    case ContestEntryStatus.SUBMITTED:
      return saves;
    default:
      return assertNever(status);
  }
}
