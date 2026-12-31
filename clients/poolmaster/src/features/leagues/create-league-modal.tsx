import { formText } from '@/features/shared/ui/form-text';
import { zCreateLeagueRequest } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import { useRef } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { requestMaxLength } from '@/features/shared/ui/request-bounds';
import { createLeagueMutation, getLeagueByCodeOptions, getLeagueOptions } from "@/lib/api";
import { apiWrite, useWrite } from "@/lib/api-writes";
import {
  FormField,
  FormModal,
  Input,
  Textarea,
  WebAddressBox,
} from "@/features/shared/ui";
import { buildLeagueWebAddress, rememberRecentLeagueCode } from "./league-routing";
import { suggestLeagueCode } from "./create-league-form";
import { leagueListReads } from "./use-leagues-query";
import { refusedFieldOf } from '@poolmaster/contract/error-details';
import { refusalOf } from '@/lib/errors';

const LEAGUE_CODE_PATTERN = /^[A-Z0-9]{3,16}$/;

// The lengths the API takes (#2629): its request schema's, never the form's own.
const LEAGUE_NAME_MAX = requestMaxLength(zCreateLeagueRequest.shape.name);
const LEAGUE_DESCRIPTION_MAX = requestMaxLength(zCreateLeagueRequest.shape.description.unwrap());

const createLeagueFormSchema = z.object({
  name: formText()
    .min(1, displayString('page.leagues.nameRequired'))
    .max(LEAGUE_NAME_MAX, displayString('page.leagues.nameTooLong', { max: LEAGUE_NAME_MAX })),
  leagueCode: formText()
    .regex(
      LEAGUE_CODE_PATTERN,
      "Use 3 to 16 letters or numbers.",
    ),
  description: formText()
    .max(LEAGUE_DESCRIPTION_MAX, displayString('page.leagues.descriptionTooLong', { max: LEAGUE_DESCRIPTION_MAX }))
    .optional(),
});

type CreateLeagueFormValues = z.infer<typeof createLeagueFormSchema>;

const createLeagueWrite = apiWrite(createLeagueMutation, {
  // #215 — the answer is the whole league context, not just the league: creating a league also
  // creates the creator's COMMISSIONER membership. So it fills both context reads, and the page
  // this opens next needs no second fetch.
  caches: (answer, _request, fill) => [
    fill(getLeagueByCodeOptions({ path: { leagueCode: answer.league.leagueCode } }), answer),
    fill(getLeagueOptions({ path: { id: answer.league.id } }), answer),
  ],
  // The leagues list is read again: the API, not this form, says which lists the new league is on (#3169).
  invalidates: () => leagueListReads(),
  saved: (answer) => ({ title: displayString('page.leagues.createLeagueCreated', { name: answer.league.name }), tone: 'success' }),
  log: { feature: 'create-league-modal', action: 'league.create' },
});

function normalizeLeagueCode(value: string) {
  return value
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 16);
}

type CreateLeagueModalProps = {
  isOpen: boolean;
  onClose: () => void;
  onCreated: (leagueCode: string) => void;
  /** What comes once the league exists, when the league is a step on the way to it (#1008): the dialog's one line. */
  nextStep?: string;
};

export function CreateLeagueModal({
  isOpen,
  onClose,
  onCreated,
  nextStep,
}: CreateLeagueModalProps) {
  const hasEditedLeagueCodeRef = useRef(false);
  const form = useForm<CreateLeagueFormValues>({
    resolver: zodResolver(createLeagueFormSchema),
    defaultValues: {
      name: "",
      leagueCode: "",
      description: "",
    },
  });
  const registeredName = form.register("name");
  const registeredDescription = form.register("description");
  const leagueCode = form.watch("leagueCode");

  function seedLeagueCodeFromName(nameValue: string) {
    if (hasEditedLeagueCodeRef.current) {
      return;
    }

    const suggestedCode = suggestLeagueCode(nameValue);
    if (suggestedCode) {
      // Checked as typed only once a save was tried: a name two letters in is not yet an error.
      form.setValue("leagueCode", suggestedCode, {
        shouldDirty: false,
        shouldValidate: form.formState.isSubmitted,
      });
    }
  }

  const create = useWrite(createLeagueWrite);

  function handleClose() {
    if (create.isPending) {
      return;
    }

    form.reset();
    create.reset();
    hasEditedLeagueCodeRef.current = false;
    onClose();
  }

  async function handleSubmit(values: CreateLeagueFormValues) {
    const outcome = await create.run({
      body: {
        name: values.name,
        leagueCode: values.leagueCode,
        ...(values.description ? { description: values.description } : {}),
      },
    });
    if (!outcome.saved) return;
    const { leagueCode: createdCode } = outcome.answer.league;
    rememberRecentLeagueCode(createdCode);
    hasEditedLeagueCodeRef.current = false;
    form.reset();
    onCreated(createdCode);
  }

  const isTakenAddress = refusedFieldOf(refusalOf(create.error)) === 'leagueCode';
  const leagueCodeError = form.formState.errors.leagueCode?.message
    ?? (isTakenAddress ? displayString('page.leagues.createLeagueAddressTaken') : undefined);

  if (!isOpen) {
    return null;
  }

  return (
    <FormModal
      description={nextStep ? displayString('page.leagues.createLeagueThenSetUp', { nextStep }) : undefined}
      error={isTakenAddress ? null : create.error}
      errorFallback={displayString('page.leagues.createLeagueWeCouldNot')}
      errorTitle={displayString('page.leagues.createLeagueLeagueNotCreated')}
      isPending={create.isPending}
      onCancel={handleClose}
      onOpenChange={(open) => {
        if (!open) handleClose();
      }}
      onSave={() => void form.handleSubmit(handleSubmit)()}
      open={isOpen}
      pendingLabel={displayString('page.leagues.createLeagueCreating')}
      saveLabel={displayString('page.leagues.createLeagueCreateLeague')}
      saveTestId="create-league-submit"
      testId="create-league-modal"
      title={displayString('page.leagues.createLeagueCreateYourLeague')}
    >
      <div className="space-y-5">
        <FormField
          error={form.formState.errors.name?.message}
          id="create-league-name"
          label={displayString('page.leagues.createLeagueLeagueName')}
        >
          <Input
            data-testid="create-league-name"
            disabled={create.isPending}
            id="create-league-name"
            {...registeredName}
            // The address is suggested as the name is typed (#3435), not when the name loses focus:
            // the address box appearing on blur moved Create league from under the first click.
            onChange={(event) => {
              void registeredName.onChange(event);
              seedLeagueCodeFromName(event.target.value);
            }}
            placeholder={displayString('page.leagues.createLeagueBigDawgs')}
            type="text"
          />
        </FormField>

        <div className="space-y-3">
          <FormField
            error={leagueCodeError}
            help={displayString('page.leagues.createLeagueYourLeagueS')}
            id="create-league-code"
            label={displayString('page.leagues.createLeagueLeagueWebAddress')}
          >
            <Input
              className="font-mono uppercase"
              data-testid="create-league-code"
              disabled={create.isPending}
              id="create-league-code"
              onChange={(event) => {
                hasEditedLeagueCodeRef.current = true;
                if (isTakenAddress) create.reset();
                form.setValue(
                  "leagueCode",
                  normalizeLeagueCode(event.target.value),
                  {
                    shouldDirty: true,
                    shouldValidate: true,
                  },
                );
              }}
              placeholder={displayString('page.leagues.createLeagueBigdawgs')}
              type="text"
              value={leagueCode}
            />
          </FormField>
          {leagueCode ? (
            <WebAddressBox isLive={false} notLiveHint={displayString('page.leagues.createLeagueOpensOnceThe')} testId="create-league-address" url={buildLeagueWebAddress(leagueCode)} />
          ) : null}
        </div>

        <FormField
          error={form.formState.errors.description?.message}
          id="create-league-description"
          label={displayString('page.leagues.createLeagueDescription')}
          optional
        >
          <Textarea
            data-testid="create-league-description"
            disabled={create.isPending}
            id="create-league-description"
            {...registeredDescription}
            placeholder={displayString('page.leagues.createLeagueWeekendPoolFor')}
          />
        </FormField>
      </div>
    </FormModal>
  );
}
