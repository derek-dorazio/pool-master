import { formText } from '@/features/shared/ui/form-text';
import { zCreateLeagueRequest } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import { useRef } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useQueryClient } from "@tanstack/react-query";
import { requestMaxLength } from '@/features/shared/ui/request-bounds';
import { createLeague } from "@/lib/api";
import { getLogger } from "@/lib/logger";
import {
  FormField,
  FormModal,
  Input,
  Textarea,
  WebAddressBox,
} from "@/features/shared/ui";
import { buildLeagueWebAddress, rememberRecentLeagueCode } from "./league-routing";
import { suggestLeagueCode } from "./create-league-form";
import { seedLeagueContext } from "./league-cache";
import { leagueListReads } from "./use-leagues-query";
import { ApiError, hasErrorCode } from '@/lib/errors';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';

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
  const logger = getLogger().child({
    feature: "create-league-modal",
  });
  const queryClient = useQueryClient();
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

  const createLeagueMutation = useInvalidatingMutation({
    mutationFn: async (values: CreateLeagueFormValues) => {
      const response = await createLeague({
        body: {
          name: values.name,
          leagueCode: values.leagueCode,
          ...(values.description ? { description: values.description } : {}),
        },
      });

      // #215 — the whole league context, not just the league. Creating a league also creates
      // the creator's COMMISSIONER membership, so the 201 carries the same shape the two
      // league reads carry and the page we are about to navigate to needs no second fetch.
      return response.data;
    },
    onMutate: (values) => {
      logger.debug(
        {
          action: "league.create.started",
          data: {
            leagueCode: values.leagueCode,
            hasDescription: Boolean(values.description),
          },
        },
        "Starting league creation flow",
      );
    },
    onSuccess: (context) => {
      const league = context.league;
      logger.info(
        {
          action: "league.create.succeeded",
          data: {
            leagueCode: league.leagueCode,
          },
        },
        "Created league successfully",
      );
      // The new league's page reads this cache on arrival and now finds it populated.
      seedLeagueContext(queryClient, context);
      rememberRecentLeagueCode(league.leagueCode);
      hasEditedLeagueCodeRef.current = false;
      form.reset();
      onCreated(league.leagueCode);
    },
    // The leagues list is read again: the API, not this form, says which lists the new league is on (#3169).
    invalidates: leagueListReads(),
    onError: (error, values) => {
      const payload = {
        action: "league.create.failed",
        data: {
          leagueCode: values.leagueCode,
          hasDescription: Boolean(values.description),
        },
        err: error,
      };

      // ApiError wraps every SDK rejection (the client's error interceptor, lib/api.ts) so it is
      // always `instanceof Error`; check for it explicitly rather than
      // `error instanceof Error` to keep distinguishing an expected API
      // rejection from a genuine unexpected exception.
      if (!(error instanceof ApiError)) {
        logger.error(payload, "League creation failed unexpectedly");
      } else {
        logger.warn(payload, "League creation was rejected");
      }
    },
  });

  function handleClose() {
    if (createLeagueMutation.isPending) {
      return;
    }

    form.reset();
    createLeagueMutation.reset();
    hasEditedLeagueCodeRef.current = false;
    onClose();
  }

  async function handleSubmit(values: CreateLeagueFormValues) {
    try {
      await createLeagueMutation.mutateAsync(values);
    } catch {
      // Mutation state drives the error UI for expected create failures.
    }
  }

  const isTakenAddress =
    hasErrorCode(createLeagueMutation.error, "LEAGUE_CODE_CONFLICT") ||
    hasErrorCode(createLeagueMutation.error, "LEAGUE_CODE_RESERVED");
  const leagueCodeError = form.formState.errors.leagueCode?.message
    ?? (isTakenAddress ? displayString('page.leagues.createLeagueAddressTaken') : undefined);

  if (!isOpen) {
    return null;
  }

  return (
    <FormModal
      description={nextStep ? displayString('page.leagues.createLeagueThenSetUp', { nextStep }) : undefined}
      error={createLeagueMutation.isError && !isTakenAddress ? createLeagueMutation.error : null}
      errorFallback={displayString('page.leagues.createLeagueWeCouldNot')}
      errorTitle={displayString('page.leagues.createLeagueLeagueNotCreated')}
      isPending={createLeagueMutation.isPending}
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
            disabled={createLeagueMutation.isPending}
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
              disabled={createLeagueMutation.isPending}
              id="create-league-code"
              onChange={(event) => {
                hasEditedLeagueCodeRef.current = true;
                if (isTakenAddress) createLeagueMutation.reset();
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
            disabled={createLeagueMutation.isPending}
            id="create-league-description"
            {...registeredDescription}
            placeholder={displayString('page.leagues.createLeagueWeekendPoolFor')}
          />
        </FormField>
      </div>
    </FormModal>
  );
}
