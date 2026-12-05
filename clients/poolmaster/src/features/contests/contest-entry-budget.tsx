import { displayString } from '@poolmaster/shared/display-strings';
import { formatDollars, type Sport, type SportNoun } from '@poolmaster/shared/domain';
import { useState } from 'react';
import type { SelectionStateResponse } from '@/lib/api';
import {
  Notice,
  Button,
  Checkbox,
  cn,
  FormField,
  Heading,
  InlineError,
  Input,
  ProgressIndicator,
  SectionBody,
  SectionCard,
  SectionEmpty,
  SectionNote,
  SectionRow,
  SectionRows,
  StatusBadge,
  Tile,
} from '@/features/shared/ui';
import { selectionParticipantLabel, unavailableParticipantLabel } from './contest-sport';
import type { SelectionGroup, SelectionParticipant } from './contest-entry-selection';

type BudgetLineupSummary = NonNullable<SelectionStateResponse['lineupSummary']>;

/**
 * The spend against the cap, kept in view while the list scrolls: spent of cap, what is left,
 * and what that leaves per open place. Over the cap it turns red and says what to do; when the
 * cheapest participants left cannot fill the open places it warns, without blocking anything.
 */
export function BudgetSpendBar({ noun, summary }: { noun: SportNoun; summary: BudgetLineupSummary }) {
  const { cheapestFill, isOverBudget, openSlots, remaining, salaryCap, spent } = summary;
  const perOpenPlace = openSlots > 0 && remaining > 0 ? remaining / openSlots : null;
  const cannotFill = openSlots > 0 && !isOverBudget && (cheapestFill === null || cheapestFill > remaining);

  return (
    <Tile
      className={cn('sticky top-0 z-10 space-y-3', isOverBudget ? 'border-destructive' : null)}
      data-testid="contest-entry-spend-bar"
      padding="sm"
    >
      <ProgressIndicator
        label={displayString('page.contests.budgetSpentOfCap', { spent: formatDollars(spent), cap: formatDollars(salaryCap) })}
        max={salaryCap}
        tone={isOverBudget ? 'danger' : 'default'}
        value={spent}
      />
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
        <span
          className={isOverBudget ? 'font-semibold text-destructive' : 'font-semibold text-foreground'}
          data-testid="contest-entry-budget-remaining"
        >
          {isOverBudget
            ? displayString('page.contests.budgetOverCap', { amount: formatDollars(-remaining) })
            : displayString('page.contests.budgetLeft', { amount: formatDollars(remaining) })}
        </span>
        <span className="text-muted-foreground">
          {openSlots === 0 ? displayString('page.contests.budgetEveryPlaceFilled') : displayString('page.contests.budgetPlacesToFill', { count: openSlots })}
        </span>
        {perOpenPlace !== null ? (
          <span className="text-muted-foreground" data-testid="contest-entry-budget-per-place">
            {displayString('page.contests.budgetAboutPerPlace', { amount: formatDollars(Math.floor(perOpenPlace)) })}
          </span>
        ) : null}
      </div>
      {isOverBudget ? (
        <InlineError testId="contest-entry-over-budget">
          {displayString('page.contests.budgetOverCapHelp', { participants: noun.many, participant: noun.one })}
        </InlineError>
      ) : cannotFill ? (
        <p className="text-sm text-muted-foreground" data-testid="contest-entry-budget-unfillable">
          {cheapestFill === null
            ? displayString('page.contests.budgetNotEnoughLeft', { participants: noun.many, count: openSlots })
            : displayString('page.contests.budgetCheapestLeft', { participants: noun.many, count: openSlots, amount: formatDollars(cheapestFill) })}
        </p>
      ) : null}
    </Tile>
  );
}

function BudgetParticipantRow({
  canSelect,
  isBusy,
  isRosterFull,
  noun,
  onSelect,
  participant,
  sport,
}: {
  canSelect: boolean;
  isBusy: boolean;
  isRosterFull: boolean;
  noun: SportNoun;
  onSelect: (participant: SelectionParticipant) => void;
  participant: SelectionParticipant;
  sport: Sport | null;
}) {
  const isSelected = Boolean(participant.isSelected);
  const hasPrice = participant.price !== undefined && participant.price !== null;
  // A held participant stays tappable even after withdrawing: tapping again removes them.
  const isDisabled = isBusy
    || !canSelect
    || (!isSelected && (!participant.isAvailable || !hasPrice || isRosterFull));

  let actionLabel = displayString('page.contests.budgetAddParticipant', { participant: noun.one });
  if (isSelected) {
    actionLabel = displayString('page.contests.budgetPicked');
  } else if (!participant.isAvailable) {
    actionLabel = unavailableParticipantLabel(participant, sport);
  } else if (!hasPrice) {
    actionLabel = displayString('page.contests.budgetNoPrice');
  } else if (isRosterFull) {
    actionLabel = displayString('page.contests.budgetRosterFull');
  }

  return (
    <Button
      className={cn(
        'gap-3 px-4 py-3',
        isSelected ? 'border-primary bg-primary/5 hover:bg-primary/5' : 'hover:border-foreground/30',
      )}
      data-testid={`contest-entry-participant-${participant.sportEventParticipantId}`}
      disabled={isDisabled}
      layout="row"
      onClick={() => onSelect(participant)}
      variant="secondary"
    >
      <Checkbox aria-label={actionLabel} checked={isSelected} readOnly tabIndex={-1} />
      <span className="min-w-0 flex-1">
        <span className="block font-medium text-foreground">{selectionParticipantLabel(participant)}</span>
        <span className="block text-xs text-muted-foreground">{actionLabel}</span>
      </span>
      <span className="font-semibold tabular-nums text-foreground">
        {hasPrice ? formatDollars(participant.price ?? 0) : '—'}
      </span>
    </Button>
  );
}

/**
 * A budget entry's lineup: the spend bar, the picked golfers (tap one to remove them), and the
 * field as one price list, dearest first, that a name search narrows.
 */
export function BudgetLineupBuilder({
  canSelect,
  group,
  isBusy,
  noun,
  onParticipantSelect,
  sport,
  summary,
}: {
  canSelect: boolean;
  group: SelectionGroup;
  isBusy: boolean;
  /** What the event's sport calls a participant: "golfer", "horse". */
  noun: SportNoun;
  onParticipantSelect: (participant: SelectionParticipant) => void;
  /** The contest's sport, whose words name a participant's status. */
  sport: Sport | null;
  summary: BudgetLineupSummary | null;
}) {
  const [search, setSearch] = useState('');
  const picked = group.participants.filter((participant) => participant.isSelected);
  const isRosterFull = picked.length >= group.picksFromGroup;
  const query = search.trim().toLowerCase();
  const listed = query
    ? group.participants.filter((participant) => participant.participantName.toLowerCase().includes(query))
    : group.participants;

  return (
    <div className="space-y-4" data-testid="contest-entry-budget-builder">
      {summary ? <BudgetSpendBar noun={noun} summary={summary} /> : null}
      <div>
        <Heading level={4} variant="subtitle">
          {displayString('page.contests.budgetYourPicksCount', { participants: noun.many, picked: picked.length, total: group.picksFromGroup })}
        </Heading>
        {picked.length ? (
          <div className="mt-2 flex flex-wrap gap-2">
            {picked.map((participant) => (
              <Button
                aria-label={displayString('page.contests.budgetRemoveName', { name: participant.participantName })}
                data-testid={`contest-entry-selected-${participant.sportEventParticipantId}`}
                disabled={isBusy || !canSelect}
                key={participant.sportEventParticipantId}
                onClick={() => onParticipantSelect(participant)}
                size="sm"
                variant="secondary"
              >
                {`${selectionParticipantLabel(participant)} · ${formatDollars(participant.price ?? 0)} ×`}
              </Button>
            ))}
          </div>
        ) : (
          <p className="mt-1 text-sm text-muted-foreground">
            {displayString('page.contests.budgetPickUnderCap', { n: group.picksFromGroup, participants: noun.many })}
          </p>
        )}
      </div>
      <FormField label={displayString('page.contests.budgetFindParticipant', { participant: noun.one })}>
        <Input
          data-testid="contest-entry-budget-search"
          onChange={(event) => setSearch(event.target.value)}
          placeholder={displayString('page.contests.budgetSearchByName')}
          type="search"
          value={search}
        />
      </FormField>
      <div className="space-y-3">
        {listed.map((participant) => (
          <BudgetParticipantRow
            canSelect={canSelect}
            isBusy={isBusy}
            isRosterFull={isRosterFull}
            key={participant.sportEventParticipantId}
            noun={noun}
            onSelect={onParticipantSelect}
            participant={participant}
            sport={sport}
          />
        ))}
        {!listed.length ? <Notice>{displayString('page.contests.budgetNoMatch', { participant: noun.one, search: search.trim() })}</Notice> : null}
      </div>
    </div>
  );
}

/** A budget entry once entries close: its golfers with their prices, and the spend. */
export function LockedBudgetLineup({
  group,
  noun,
  summary,
}: {
  group: SelectionGroup;
  noun: SportNoun;
  summary: BudgetLineupSummary | null;
}) {
  const picked = group.participants.filter((participant) => participant.isSelected);

  return (
    <SectionCard
      headingLevel={4}
      testId="contest-entry-budget-locked"
      title={displayString('page.contests.budgetYourPicks', { participants: noun.many })}
      trailing={<StatusBadge tone="locked">{displayString('page.contests.budgetLocked')}</StatusBadge>}
    >
      {picked.length ? (
        <SectionRows>
          {picked.map((participant) => (
            <SectionRow
              key={participant.sportEventParticipantId}
              name={selectionParticipantLabel(participant)}
              testId={`contest-entry-locked-participant-${participant.sportEventParticipantId}`}
              value={formatDollars(participant.price ?? 0)}
            />
          ))}
        </SectionRows>
      ) : (
        <SectionEmpty>{displayString('page.contests.budgetNoneSaved', { participant: noun.one })}</SectionEmpty>
      )}
      {summary ? (
        <SectionBody>
          <SectionNote testId="contest-entry-budget-locked-spend">
            {displayString('page.contests.budgetSpentOfSalaryCap', { spent: formatDollars(summary.spent), cap: formatDollars(summary.salaryCap) })}
          </SectionNote>
        </SectionBody>
      ) : null}
    </SectionCard>
  );
}
