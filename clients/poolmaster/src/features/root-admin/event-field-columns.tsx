import { enumLabel } from '@poolmaster/contract/display-strings';
import { createColumnHelper } from '@tanstack/react-table';
import { EnumBadge, StatusBadge, Text } from '@/features/shared/ui';
import { FieldValueSetByOrder, type FieldValueSetBy, SportEventParticipantStatus } from '@poolmaster/contract';
import type { EventFieldColumnsShown, EventFieldRow } from './event-field-rows';

const columnHelper = createColumnHelper<EventFieldRow>();

export function fieldOutLabel(entry: EventFieldRow['entry']): string {
  return enumLabel('SportEventParticipantStatus', entry.status);
}

/**
 * The Event page's Field grid columns (the Event page spec): each participant with the values it
 * is ordered by, its tier, who set it and when its feed last listed it. A column the
 * field has no values for is left off. Read-only: ⤢ opens the participant to correct it.
 */
export function eventFieldColumns(shown: EventFieldColumnsShown) {
  return [
    columnHelper.accessor('name', {
      header: 'Participant',
      meta: { info: 'The participant. Guest marks one from outside the sport league; a participant out of the field says why. ⤢ opens its details.', type: { kind: 'text' } },
      cell: ({ row }) => (
        <span className="flex flex-wrap items-center gap-2">
          <Text variant="strong">{row.original.name}</Text>
          {row.original.entry.affiliatedWithSportLeague ? null : <StatusBadge tone="warning">Guest</StatusBadge>}
          {(row.original.entry.status === SportEventParticipantStatus.ACTIVE) ? null : <EnumBadge enum="SportEventParticipantStatus" value={row.original.entry.status} />}
        </span>
      ),
    }),
    ...(shown.abbreviation ? [columnHelper.accessor('abbreviation', {
      header: 'Abbreviation',
      meta: { info: 'The team\'s abbreviation as its feed sends it.', type: { kind: 'text' } },
    })] : []),
    ...(shown.country ? [columnHelper.accessor('nationality', {
      header: 'Country',
      meta: { info: 'The country the participant represents.', type: { kind: 'text' } },
    })] : []),
    ...(shown.seed ? [columnHelper.accessor('seedNumber', {
      header: 'Seed',
      meta: { info: 'Its seed in the event, 1 first.', type: { kind: 'number' } },
    })] : []),
    columnHelper.accessor('ranking', {
      header: 'Rank',
      meta: { info: 'Its rank coming into the event, 1 best.', type: { kind: 'number' } },
    }),
    columnHelper.accessor('oddsToWin', {
      header: 'Odds',
      meta: { info: 'Its odds to win the event.', type: { kind: 'number' } },
    }),
    columnHelper.accessor('tierNumber', {
      header: 'Tier',
      meta: { info: 'The pick tier it is in. Blank while untiered.', type: { kind: 'number' } },
      cell: ({ row }) => row.original.tierLabel ?? '',
    }),
    columnHelper.accessor('setBy', {
      header: 'Set by',
      meta: {
        info: 'Auto: automatic tiering or pricing set its values. Manual: a root admin placed its tier, which automatic tiering then keeps.',
        type: { kind: 'enum', order: FieldValueSetByOrder, label: (value) => enumLabel('FieldValueSetBy', value as FieldValueSetBy) },
      },
      cell: ({ getValue }) => {
        const setBy = getValue();
        return setBy === null ? '' : enumLabel('FieldValueSetBy', setBy);
      },
    }),
    ...(shown.lastInFeed ? [columnHelper.accessor('lastInFeedAt', {
      header: 'Last in feed',
      meta: { info: 'When a sync last saw it in its provider\'s feed. Blank if none has.', type: { kind: 'datetime', direction: 'past' } },
    })] : []),
  ];
}
