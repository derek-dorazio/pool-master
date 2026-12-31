import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { formatContestTypeName, formatParticipantCount, ContestType, type Sport, type SportNoun, sportVocabulary } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import type { ContestConfigTemplateDto, ContestOfferingDto } from '@/lib/api';
import { buildLeagueAdminContestPath } from '@/features/leagues/league-routing';
import { ChoiceCard, ChoiceCardText, CountPeek, FormSection, Text, formatDateDisplay, useDisplayPreferences } from '@/features/shared/ui';
import { offeringParticipantsQueryOptions } from '../contest-offering-participants-query';
import { FORMAT_CHOICES, formatChoicesFor, type CreatableContestType } from './create-contest-helpers';
import type { WaitingFormat } from './use-create-contest-form';

type CoveredOffering = Pick<ContestOfferingDto, 'endsAt' | 'label' | 'participantCount' | 'seasonSlotIds' | 'sportEventId' | 'startingSlotId' | 'startsAt'>;

/** What an offering covers, as the API says it: its slots' name and their dates. How many it covers is `CoversCount`'s. */
function OfferingCoverage({ offering }: { offering: CoveredOffering }) {
  const displayPreferences = useDisplayPreferences();
  const dates = offering.startsAt === null
    ? null
    : [offering.startsAt, offering.endsAt ?? offering.startsAt].map((date) => formatDateDisplay(date, displayPreferences));
  return (
    <span className="min-w-0 flex-1">
      <Text size="inherit" tone="inherit" weight="semibold">{offering.label}</Text>
      {dates === null ? null : (
        <Text className="block" variant="caption">{dates[0] === dates[1] ? dates[0] : displayString('word.dateRange', { first: dates[0], last: dates[1] })}</Text>
      )}
    </span>
  );
}

/** How many a contest of an offering covers (#3453), as the API counts them, opening who they are. */
function CoversCount({ leagueId, offering, participant }: { leagueId: string; offering: CoveredOffering; participant: SportNoun }) {
  const count = offering.participantCount === null ? null : formatParticipantCount(offering.participantCount, participant);
  return (
    <CountPeek
      count={count}
      nameOf={(covered) => covered.name}
      names={offeringParticipantsQueryOptions(leagueId, offering)}
      testId={`contest-covers-count-${offering.startingSlotId}`}
      title={displayString('page.contests.createCoversPeek', { count: count ?? '', covers: offering.label })}
    />
  );
}

/**
 * The slots a contest of the chosen setup covers (#2020): one line when it can start at one slot
 * only, else a card for each slot it can start at. Under each, how many it covers (#3453), which
 * opens their names.
 */
function CoversChoice({
  leagueId,
  offerings,
  onSelect,
  participant,
  selected,
}: {
  leagueId: string;
  offerings: readonly CoveredOffering[];
  onSelect: (startingSlotId: string) => void;
  participant: SportNoun;
  selected: CoveredOffering | null;
}) {
  if (selected === null) {
    return null;
  }
  return (
    <div className="grid gap-2" data-testid="create-contest-covers">
      <Text variant="meta">{displayString('page.contests.createCovers')}</Text>
      {offerings.length < 2 ? (
        <div className="grid justify-items-start gap-1">
          <OfferingCoverage offering={selected} />
          <CoversCount leagueId={leagueId} offering={selected} participant={participant} />
        </div>
      ) : (
        <div aria-label={displayString('page.contests.createCovers')} className="grid gap-2 md:grid-cols-2" role="radiogroup">
          {offerings.map((offering) => (
            <div className="grid gap-1" key={offering.startingSlotId}>
              <ChoiceCard
                isSelected={offering.startingSlotId === selected.startingSlotId}
                onSelect={() => onSelect(offering.startingSlotId)}
                testId={`contest-covers-${offering.startingSlotId}`}
              >
                <OfferingCoverage offering={offering} />
              </ChoiceCard>
              <CoversCount leagueId={leagueId} offering={offering} participant={participant} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Set up, step 1 (#3960): the formats that can open on the event, one card each, then those
 * offered on it that cannot yet, each saying what it waits for. Once one is chosen, the presets
 * of the chosen format to start from, what a contest of it covers, and any choice the format adds
 * (a squares contest's game). A format the league already runs on the event links to that contest.
 */
export function CreateContestFormatSection({
  extra,
  isBudgetUnavailable,
  isFormatChosen,
  leagueCode,
  leagueId,
  runningContestIds,
  waitingFormats,
  onSelectFormat,
  onSelectPreset,
  onSelectStartingSlot,
  presets,
  selectedOffering,
  selectedTemplateId,
  contestType,
  offeredContestTypes,
  sport,
  templateOfferings,
}: {
  /** What the chosen format adds under its presets: a squares contest's game. */
  extra?: ReactNode;
  /** The chosen event has no prices yet, so a budget contest cannot run on it. */
  isBudgetUnavailable: boolean;
  /** Whether a format is chosen yet: nothing is, until the commissioner or the link picks one. */
  isFormatChosen: boolean;
  leagueCode: string;
  leagueId: string;
  /** The league's contest already running each format on the event, as the API names it. */
  runningContestIds: ReadonlyMap<ContestType, string>;
  /** The formats offered on the event that cannot open yet, with what each waits for. */
  waitingFormats: readonly WaitingFormat[];
  onSelectFormat: (format: CreatableContestType) => void;
  onSelectPreset: (templateId: string) => void;
  onSelectStartingSlot: (startingSlotId: string) => void;
  presets: readonly Pick<ContestConfigTemplateDto, 'description' | 'id' | 'name' | 'templateKey'>[];
  /** The offering the contest is made from: the chosen preset on the chosen event, at its chosen start. */
  selectedOffering: CoveredOffering | null;
  selectedTemplateId: string;
  contestType: ContestType;
  /** The formats that can open on the chosen event, from the league's offerings (#2020). */
  offeredContestTypes: readonly ContestType[];
  sport: Sport | null;
  /** The chosen preset's offerings on the event: one for each slot it can start at. */
  templateOfferings: readonly CoveredOffering[];
}) {
  const { participant } = sportVocabulary(sport);
  return (
    <FormSection
      help={displayString('page.contests.createFormatHelp')}
      step={1}
      testId="create-contest-format"
      title={displayString('page.contests.createFormat')}
    >
      <div aria-label={displayString('page.contests.createFormat')} className="grid gap-2 md:grid-cols-2" role="radiogroup">
        {formatChoicesFor(offeredContestTypes).map((choice) => {
          const isSelected = isFormatChosen && choice.contestType === contestType;
          const runningContestId = runningContestIds.get(choice.contestType);
          // A budget contest needs a priced field; the card says so rather than vanishing.
          const isUnavailable = choice.contestType === ContestType.BUDGET_PICK && isBudgetUnavailable;
          const Icon = choice.icon;
          // The link to a contest already running sits beside the card, never inside its button.
          return (
            <div className="grid gap-1" key={choice.contestType}>
              <ChoiceCard
                isDisabled={isUnavailable && !isSelected}
                isSelected={isSelected}
                onSelect={() => onSelectFormat(choice.contestType)}
                testId={`contest-format-${choice.contestType}`}
              >
                <ChoiceCardText
                  description={isUnavailable ? displayString('page.contests.createNoPrices', { participants: participant.many }) : choice.describe(participant)}
                  label={(
                    <>
                      <Icon aria-hidden size={16} />
                      {formatContestTypeName(choice.contestType)}
                    </>
                  )}
                />
              </ChoiceCard>
              {runningContestId === undefined ? null : (
                <Text asChild size="sm">
                  <Link className="justify-self-start underline" data-testid={`contest-format-${choice.contestType}-running`} to={buildLeagueAdminContestPath(leagueCode, runningContestId)}>
                    {displayString('page.contests.createSetupRunning')}
                  </Link>
                </Text>
              )}
            </div>
          );
        })}
        {waitingFormats.map((waiting) => {
          const Icon = FORMAT_CHOICES[waiting.contestType].icon;
          return (
            <ChoiceCard isDisabled isSelected={false} key={waiting.contestType} onSelect={() => undefined} testId={`contest-format-${waiting.contestType}`}>
              <ChoiceCardText
                description={waiting.openingReason === null ? FORMAT_CHOICES[waiting.contestType].describe(participant) : displayString('page.contests.createSetupNotYet', { reason: enumLabel('ContestOpeningReason', waiting.openingReason) })}
                label={(
                  <>
                    <Icon aria-hidden size={16} />
                    {formatContestTypeName(waiting.contestType)}
                  </>
                )}
              />
            </ChoiceCard>
          );
        })}
      </div>
      {offeredContestTypes.length === 0 && waitingFormats.length === 0 ? (
        <Text as="p" data-testid="create-contest-no-formats" variant="meta">{displayString('page.contests.createSetupNoFormats')}</Text>
      ) : null}
      {!isFormatChosen && offeredContestTypes.length > 0 ? (
        <Text as="p" data-testid="create-contest-choose-format" variant="meta">{displayString('page.contests.createSetupChooseFormat')}</Text>
      ) : null}
      {isFormatChosen ? (
      <div className="grid gap-2">
        <Text variant="meta">{displayString('page.contests.createStartFrom')}</Text>
        {/* Each template by its own name and description (#802); every contest starts from one (#2014). */}
        <div aria-label={displayString('page.contests.createStartFrom')} className="grid gap-2 md:grid-cols-2" role="radiogroup">
          {presets.map((template) => (
            <ChoiceCard
              isSelected={template.id === selectedTemplateId}
              key={template.id}
              onSelect={() => onSelectPreset(template.id)}
              testId={`contest-template-${template.templateKey}`}
            >
              <ChoiceCardText description={template.description} label={template.name} />
            </ChoiceCard>
          ))}
        </div>
      </div>
      ) : null}
      {isFormatChosen ? <CoversChoice leagueId={leagueId} offerings={templateOfferings} onSelect={onSelectStartingSlot} participant={participant} selected={selectedOffering} /> : null}
      {isFormatChosen ? extra : null}
    </FormSection>
  );
}
