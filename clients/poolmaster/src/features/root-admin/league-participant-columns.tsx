import { enumLabel, slotLabel } from '@poolmaster/shared/display-strings';
import { createColumnHelper } from '@tanstack/react-table';
import { type ParticipantAddedBy, ParticipantAddedByOrder, ParticipantType } from '@poolmaster/shared/domain';
import { Text } from '@/features/shared/ui';
import type { SportLeagueParticipantOverviewDto } from '@/lib/api';
import { RatingCell } from './rating-cell';

type ParticipantRow = SportLeagueParticipantOverviewDto;

const columnHelper = createColumnHelper<ParticipantRow>();

/** The participant columns a league can show beyond its name and when it was added. */
export type ParticipantColumnId = 'ranking' | 'feedId' | 'lastInFeedAt' | 'nationality' | 'shortName' | 'abbreviation' | 'team' | 'position' | 'rating' | 'ratingAsOf';

/**
 * Which columns a league's Participants grid shows (the League page spec): Rank, Feed id and Last
 * in feed on every league, Country for individual players, Short name and Abbreviation for
 * teams, Team and Position for a player on the current Season's roster (#2025), and Rating and
 * Rated as of for a rated player (#2028). A column no participant has a value for is left out, so none is
 * ever blank for the whole league.
 */
export function leagueParticipantColumnIds(
  participants: readonly ParticipantRow[],
): ParticipantColumnId[] {
  const hasValue = (key: Exclude<ParticipantColumnId, 'team' | 'position' | 'rating' | 'ratingAsOf'>, of: (participant: ParticipantRow) => boolean = () => true) =>
    participants.some((participant) => of(participant) && participant[key] !== null);
  const isIndividual = (participant: ParticipantRow) => participant.participantType === ParticipantType.INDIVIDUAL;
  const isTeam = (participant: ParticipantRow) => participant.participantType === ParticipantType.TEAM;
  const wanted: [ParticipantColumnId, boolean][] = [
    ['ranking', hasValue('ranking')],
    ['nationality', hasValue('nationality', isIndividual)],
    ['shortName', hasValue('shortName', isTeam)],
    ['abbreviation', hasValue('abbreviation', isTeam)],
    ['team', participants.some((participant) => participant.roster !== null)],
    ['position', participants.some((participant) => participant.roster !== null)],
    ['rating', participants.some((participant) => participant.roster?.rating != null)],
    ['ratingAsOf', participants.some((participant) => participant.roster?.ratingAsOf != null)],
    ['feedId', hasValue('feedId')],
    ['lastInFeedAt', hasValue('lastInFeedAt')],
  ];
  return wanted.filter(([, shown]) => shown).map(([id]) => id);
}

const OPTIONAL_COLUMNS = {
  ranking: columnHelper.accessor('ranking', {
    header: 'Rank',
    meta: { info: 'Its rank in the league, 1 best. Blank when unranked.', type: { kind: 'number' } },
  }),
  nationality: columnHelper.accessor('nationality', {
    header: 'Country',
    meta: { info: 'The country the player represents.', type: { kind: 'enum' } },
  }),
  shortName: columnHelper.accessor('shortName', {
    header: 'Short name',
    meta: { info: 'The team\'s short name, where space is tight.', type: { kind: 'text' } },
  }),
  abbreviation: columnHelper.accessor('abbreviation', {
    header: 'Abbreviation',
    meta: { info: 'The team\'s abbreviation as its feed sends it.', type: { kind: 'text' } },
  }),
  team: columnHelper.accessor((participant) => participant.roster?.teamName ?? null, {
    id: 'team',
    header: 'Team',
    meta: { info: 'The team the player is on in the current Season, as the roster sync last read it.', type: { kind: 'text' } },
  }),
  position: columnHelper.accessor((participant) => participant.roster?.positionCode ?? null, {
    id: 'position',
    header: 'Position',
    meta: { info: 'The player\'s position in the current Season, as the roster sync last read it.', type: { kind: 'text' } },
  }),
  rating: columnHelper.accessor((participant) => participant.roster?.rating ?? null, {
    id: 'rating',
    header: 'Rating',
    meta: { info: 'The player\'s rating: their average score over their team\'s latest completed games, as the league\'s rating profile counts it. What player tiers and prices order by.', type: { kind: 'number' } },
    // One decimal place reads cleanly; the stored rating keeps its full value.
    cell: ({ getValue }) => <RatingCell rating={getValue()} />,
  }),
  ratingAsOf: columnHelper.accessor((participant) => (participant.roster?.ratingAsOf == null ? null : slotLabel(participant.roster.ratingAsOf)), {
    id: 'ratingAsOf',
    header: 'Rated as of',
    meta: { info: 'The latest completed slot the rating counts.', type: { kind: 'text' } },
  }),
  feedId: columnHelper.accessor('feedId', {
    header: 'Feed id',
    meta: { info: 'The provider\'s id for it, which the syncs match on. Blank when no provider knows it.', type: { kind: 'text' } },
  }),
  lastInFeedAt: columnHelper.accessor('lastInFeedAt', {
    header: 'Last in feed',
    meta: { info: 'When a sync last saw it in the provider\'s feed.', type: { kind: 'datetime', direction: 'past' } },
  }),
} satisfies Record<ParticipantColumnId, unknown>;

/** The League page's Participants grid columns for the ids `leagueParticipantColumnIds` chose. */
export function leagueParticipantColumns(columnIds: readonly ParticipantColumnId[]) {
  return [
    columnHelper.accessor('name', {
      header: 'Participant',
      meta: { info: 'The player or team. ⤢ opens its details.', type: { kind: 'text' } },
      cell: ({ getValue }) => <Text variant="strong">{getValue()}</Text>,
    }),
    ...columnIds.map((id) => OPTIONAL_COLUMNS[id]),
    columnHelper.accessor('addedBy', {
      header: 'Added by',
      meta: {
        info: 'Feed: a sync found it in the provider\'s feed. Admin: added by hand.',
        type: { kind: 'enum', order: ParticipantAddedByOrder, label: (value) => enumLabel('ParticipantAddedBy', value as ParticipantAddedBy) },
      },
      cell: ({ getValue }) => enumLabel('ParticipantAddedBy', getValue()),
    }),
    columnHelper.accessor('createdAt', {
      header: 'Added',
      meta: { info: 'When it joined the league.', type: { kind: 'date', direction: 'past' } },
    }),
  ];
}
