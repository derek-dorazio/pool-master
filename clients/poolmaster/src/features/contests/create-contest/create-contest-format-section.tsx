import type { ReactNode } from 'react';
import { formatContestTypeName, formatParticipantCount, type ContestType, type Sport, type SportNoun, sportVocabulary } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import type { ContestConfigTemplateDto, CreateContestSetUpStartDto } from '@/lib/api';
import { buildLeagueAdminContestPath } from '@/features/leagues/league-routing';
import { ChoiceCard, ChoiceCards, ChoiceCardText, CountPeek, FormSection, Row, Stack, Text, TextLink, formatDateDisplay, useDisplayPreferences } from '@/features/shared/ui';
import { offeringParticipantsQueryOptions } from '../contest-offering-participants-query';
import { contestTypeRow } from '../contest-type-table';
import { formatChoicesFor, type CreatableContestType } from './create-contest-helpers';
import { STARTING_SLOT_PARAM, type WaitingFormat } from './use-create-contest-form';

type CoveredStart = Pick<CreateContestSetUpStartDto, 'endsAt' | 'label' | 'participantCount' | 'seasonSlotIds' | 'startingSlotId' | 'startsAt'>;

/**
 * The slots a contest of the chosen setup covers (#2020), as the API says them: one line when it
 * can start at one slot only, else a card for each slot it can start at, kept in the address. Under
 * each, its dates and how many it covers (#3453), which opens who they are.
 */
function CoversChoice({ leagueId, participant, selected, sportEventId, starts }: {
  leagueId: string;
  participant: SportNoun;
  selected: CoveredStart | null;
  sportEventId: string;
  starts: readonly CoveredStart[];
}) {
  const displayPreferences = useDisplayPreferences();
  if (selected === null) {
    return null;
  }
  const datesOf = (start: CoveredStart): string | undefined => {
    if (start.startsAt === null) return undefined;
    const [first, last] = [start.startsAt, start.endsAt ?? start.startsAt].map((date) => formatDateDisplay(date, displayPreferences));
    return first === last ? first : displayString('word.dateRange', { first, last });
  };
  const countOf = (start: CoveredStart) => {
    const count = start.participantCount === null ? null : formatParticipantCount(start.participantCount, participant);
    return {
      count,
      nameOf: (covered: { name: string }) => covered.name,
      names: offeringParticipantsQueryOptions(leagueId, { seasonSlotIds: start.seasonSlotIds, sportEventId }),
      title: displayString('page.contests.createCoversPeek', { count: count ?? '', covers: start.label }),
    };
  };
  if (starts.length > 1) {
    return (
      <ChoiceCards
        label={displayString('page.contests.createCovers')}
        options={starts.map((start) => ({ value: start.startingSlotId, label: start.label, description: datesOf(start), count: countOf(start) }))}
        param={STARTING_SLOT_PARAM}
        testId="contest-covers"
      />
    );
  }
  const dates = datesOf(selected);
  return (
    <Stack gap="tight" testId="contest-covers">
      <Text variant="meta">{displayString('page.contests.createCovers')}</Text>
      <Text weight="semibold">{selected.label}</Text>
      {dates === undefined ? null : <Text as="p" variant="caption">{dates}</Text>}
      <CountPeek {...countOf(selected)} testId={`contest-covers-${selected.startingSlotId}-count`} />
    </Stack>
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
  leagueCode,
  leagueId,
  runningContestIds,
  waitingFormats,
  onSelectFormat,
  onSelectPreset,
  presets,
  selectedStart,
  selectedTemplateId,
  contestType,
  offeredContestTypes,
  sport,
  sportEventId,
  templateStarts,
}: {
  /** What the chosen format adds under its presets: a squares contest's game. */
  extra?: ReactNode;
  leagueCode: string;
  leagueId: string;
  /** The league's contest already running each format on the event, as the API names it. */
  runningContestIds: ReadonlyMap<ContestType, string>;
  /** The formats offered on the event that cannot open yet, with what each waits for. */
  waitingFormats: readonly WaitingFormat[];
  onSelectFormat: (format: CreatableContestType) => void;
  onSelectPreset: (templateId: string) => void;
  presets: readonly Pick<ContestConfigTemplateDto, 'description' | 'id' | 'name' | 'templateKey'>[];
  /** The start the contest is made from: the chosen preset on the chosen event, at its chosen start. */
  selectedStart: CoveredStart | null;
  selectedTemplateId: string;
  /** The chosen format; null until the commissioner or the link picks one. */
  contestType: ContestType | null;
  /** The formats that can open on the chosen event, as the API answers them (#2020). */
  offeredContestTypes: readonly ContestType[];
  sport: Sport | null;
  /** The event the contest is set up on. */
  sportEventId: string;
  /** The chosen preset's starts on the event: one for each slot it can start at. */
  templateStarts: readonly CoveredStart[];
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
          const isSelected = choice.contestType === contestType;
          const runningContestId = runningContestIds.get(choice.contestType);
          // The link to a contest already running sits beside the card, never inside its button.
          return (
            <div className="grid gap-1" key={choice.contestType}>
              <ChoiceCard
                isSelected={isSelected}
                onSelect={() => onSelectFormat(choice.contestType)}
                testId={`contest-format-${choice.contestType}`}
              >
                <ChoiceCardText
                  description={choice.describe(participant)}
                  icon={choice.icon}
                  label={formatContestTypeName(choice.contestType)}
                />
              </ChoiceCard>
              {runningContestId === undefined ? null : (
                <Row>
                  <TextLink size="sm" testId={`contest-format-${choice.contestType}-running`} to={buildLeagueAdminContestPath(leagueCode, runningContestId)} underline="always">
                    {displayString('page.contests.createSetupRunning')}
                  </TextLink>
                </Row>
              )}
            </div>
          );
        })}
        {waitingFormats.map((waiting) => {
          const row = contestTypeRow(waiting.contestType);
          return (
            <ChoiceCard isDisabled isSelected={false} key={waiting.contestType} onSelect={() => undefined} testId={`contest-format-${waiting.contestType}`}>
              <ChoiceCardText
                description={displayString('page.contests.createSetupNotYet', { reason: enumLabel('ContestOpeningReason', waiting.setUpRefusal) })}
                icon={row.icon}
                label={formatContestTypeName(waiting.contestType)}
              />
            </ChoiceCard>
          );
        })}
      </div>
      {offeredContestTypes.length === 0 && waitingFormats.length === 0 ? (
        <Text as="p" data-testid="create-contest-no-formats" variant="meta">{displayString('page.contests.createSetupNoFormats')}</Text>
      ) : null}
      {contestType === null && offeredContestTypes.length > 0 ? (
        <Text as="p" data-testid="create-contest-choose-format" variant="meta">{displayString('page.contests.createSetupChooseFormat')}</Text>
      ) : null}
      {contestType !== null ? (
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
      {contestType !== null ? <CoversChoice leagueId={leagueId} participant={participant} selected={selectedStart} sportEventId={sportEventId} starts={templateStarts} /> : null}
      {contestType !== null ? extra : null}
    </FormSection>
  );
}
