import { ContestEntryStatus, assertNever } from '@poolmaster/contract';
import { zSubmitContestEntryRequest } from '@poolmaster/contract/sdk/schemas';
import type { ComponentProps } from 'react';
import { useNavigate } from 'react-router';
import type { z } from 'zod';
import type { SubmitContestEntryRequest } from '@/lib/api';
import type { ApiWrite, WriteRequest } from '@/lib/api-writes';
import { FormPage, type StatedRefusal } from '@/features/shared/ui';
import { pathTo } from '@/features/app-shell/navigation/pages/registry';
import { useContestLeagueCode } from './use-contest-league';

/** What the section's fields start from and are compared with: the entry's name and its tiebreaker guess, as an answer of the API has them. */
export type SavedEntryDetails = { entryName: string; tiebreakerValue: number | null };

/** The tiebreaker box: its label, which names what is guessed, and the API's range for a guess. */
export type EntryGuess = { label: string; min: number; max: number };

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
 * The screen gives which of the two fields it asks for (`nameLabel`, `guess`; null leaves one
 * off), the saved values, the entry's status, and its two writes.
 */
export function EntryFinishSection<SubmitAnswer, SubmitRequest extends WriteRequest, SaveAnswer, SaveRequest extends WriteRequest>({ guess, nameLabel, ...section }: Section<SubmitAnswer, SubmitRequest, SaveAnswer, SaveRequest> & {
  /** The tiebreaker box, while a guess can be given or changed; null leaves it off. */
  guess: EntryGuess | null;
  /** The name box's label, while the name can change; null leaves it off. */
  nameLabel: string | null;
}) {
  const guessOf = (saved: SavedEntryDetails) => saved.tiebreakerValue ?? '' as const;

  if (nameLabel !== null && guess !== null) {
    return (
      <FinishForm
        {...section}
        changed={(values, saved) => ({ ...changedName(values.entryName, saved), ...changedGuess(values.tiebreakerValue, saved) })}
        fields={(field) => [field.text('entryName', { label: nameLabel }), field.number('tiebreakerValue', guess)]}
        hasFields
        key="name-and-guess"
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
        hasFields
        key="name"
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
        hasFields
        key="guess"
        schema={guessOnly}
        values={(saved) => ({ tiebreakerValue: guessOf(saved) })}
      />
    );
  }
  return <FinishForm {...section} changed={() => ({})} fields={() => []} hasFields={false} key="neither" schema={neither} values={() => ({})} />;
}

type FormPageOf<Schema extends z.ZodObject> = ComponentProps<typeof FormPage<Schema, unknown, never>>;

/** The form for one set of fields: it submits a draft, and saves a submitted entry's fields. Which is the API's status. */
function FinishForm<Schema extends z.ZodObject, SubmitAnswer, SubmitRequest extends WriteRequest, SaveAnswer, SaveRequest extends WriteRequest>({ changed, contestId, fields, hasFields, save, saved, schema, status, submit, testId, title, values }: Section<SubmitAnswer, SubmitRequest, SaveAnswer, SaveRequest> & {
  /** What of the checked values differs from the saved ones: only that is sent, since the API refuses a name or a guess it no longer takes even when it is the saved one. */
  changed: (values: z.output<Schema>, saved: SavedEntryDetails) => SubmitContestEntryRequest;
  fields: FormPageOf<Schema>['fields'];
  /** Whether the form draws any field. With none, a submitted entry has nothing left to save here. */
  hasFields: boolean;
  schema: Schema;
  values: (saved: SavedEntryDetails) => FormPageOf<Schema>['values'];
}) {
  const navigate = useNavigate();
  const leagueCode = useContestLeagueCode();
  const shared = { fields, inSection: true, schema, testId, title, values: values(saved) } as const;
  const saves = hasFields ? (
    <FormPage
      {...shared}
      request={(checked) => save.request(changed(checked, saved))}
      savedValues={(answer) => values(save.saved(answer))}
      write={save.write}
    />
  ) : null;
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
