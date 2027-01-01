import type { ReactNode } from 'react';
import { formatContestTypeName, formatParticipantCount, type ContestType, type Sport, type SportNoun, sportVocabulary } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import type { ContestConfigTemplateDto, CreateContestSetUpStartDto } from '@/lib/api';
import { buildLeagueAdminContestPath } from '@/features/leagues/league-routing';
import { ChoiceCard, ChoiceCardText, CountPeek, FormSection, Row, Stack, Text, TextLink, formatDateDisplay, useDisplayPreferences } from '@/features/shared/ui';
import { offeringParticipantsQueryOptions } from '../contest-offering-participants-query';
import { contestTypeRow } from '../contest-type-table';
import { formatChoicesFor, type CreatableContestType } from './create-contest-helpers';
import type { WaitingFormat } from './use-create-contest-form';

type CoveredStart = Pick<CreateContestSetUpStartDto, 'endsAt' | 'label' | 'participantCount' | 'seasonSlotIds' | 'startingSlotId' | 'startsAt'>;

/** What a contest from a start covers, as the API says it: its slots' name and their dates. How many it covers is `CoversCount`'s. */
function StartCoverage({ start }: { start: CoveredStart }) {
  const displayPreferences = useDisplayPreferences();
  const dates = start.startsAt === null
    ? null
    : [start.startsAt, start.endsAt ?? start.startsAt].map((date) => formatDateDisplay(date, displayPreferences));
  return (
    <span className="block min-w-0 flex-1">
      <Text size="inherit" tone="inherit" weight="semibold">{start.label}</Text>
      {dates === null ? null : (
        <Text as="p" variant="caption">{dates[0] === dates[1] ? dates[0] : displayString('word.dateRange', { first: dates[0], last: dates[1] })}</Text>
      )}
    </span>
  );
}

/** How many a contest from a start covers (#3453), as the API counts them, opening who they are. */
function CoversCount({ leagueId, participant, sportEventId, start }: { leagueId: string; participant: SportNoun; sportEventId: string; start: CoveredStart }) {
  const count = start.participantCount === null ? null : formatParticipantCount(start.participantCount, participant);
  return (
    <CountPeek
      count={count}
      nameOf={(covered) => covered.name}
      names={offeringParticipantsQueryOptions(leagueId, { seasonSlotIds: start.seasonSlotIds, sportEventId })}
      testId={`contest-covers-count-${start.startingSlotId}`}
      title={displayString('page.contests.createCoversPeek', { count: count ?? '', covers: start.label })}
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
  onSelect,
  participant,
  selected,
  sportEventId,
  starts,
}: {
  leagueId: string;
  onSelect: (startingSlotId: string) => void;
  participant: SportNoun;
  selected: CoveredStart | null;
  sportEventId: string;
  starts: readonly CoveredStart[];
}) {
  if (selected === null) {
    return null;
  }
  return (
    <div className="grid gap-2" data-testid="create-contest-covers">
      <Text variant="meta">{displayString('page.contests.createCovers')}</Text>
      {starts.length < 2 ? (
        <Stack gap="tight">
          <StartCoverage start={selected} />
          <CoversCount leagueId={leagueId} participant={participant} sportEventId={sportEventId} start={selected} />
        </Stack>
      ) : (
        <div aria-label={displayString('page.contests.createCovers')} className="grid gap-2 md:grid-cols-2" role="radiogroup">
          {starts.map((start) => (
            <Stack gap="tight" key={start.startingSlotId}>
              <ChoiceCard
                isSelected={start.startingSlotId === selected.startingSlotId}
                onSelect={() => onSelect(start.startingSlotId)}
                testId={`contest-covers-${start.startingSlotId}`}
              >
                <StartCoverage start={start} />
              </ChoiceCard>
              <CoversCount leagueId={leagueId} participant={participant} sportEventId={sportEventId} start={start} />
            </Stack>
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
  leagueCode,
  leagueId,
  runningContestIds,
  waitingFormats,
  onSelectFormat,
  onSelectPreset,
  onSelectStartingSlot,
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
  onSelectStartingSlot: (startingSlotId: string) => void;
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
      {contestType !== null ? <CoversChoice leagueId={leagueId} onSelect={onSelectStartingSlot} participant={participant} selected={selectedStart} sportEventId={sportEventId} starts={templateStarts} /> : null}
      {contestType !== null ? extra : null}
    </FormSection>
  );
}
