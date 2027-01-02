import { displayString, enumLabel, slotLabel } from '@poolmaster/contract/display-strings';
import { type ParticipantAddedBy, ParticipantAddedByOrder, ParticipantType } from '@poolmaster/contract';
import { formatRating, type DataGridColumns } from '@/features/shared/ui';
import type { SportLeagueParticipantOverviewDto } from '@/lib/api';

type ParticipantRow = SportLeagueParticipantOverviewDto;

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

/** The columns some leagues have and others do not, a rating written in the viewer's `locale`. */
function optionalColumns(locale: string): Record<ParticipantColumnId, DataGridColumns<ParticipantRow>[number]> {
  return {
    ranking: {
      accessorKey: 'ranking',
      header: displayString('page.rootAdmin.leagueParticipantsRank'),
      meta: { info: displayString('page.rootAdmin.leagueParticipantsRankInfo'), type: { kind: 'number' } },
    },
    nationality: {
      accessorKey: 'nationality',
      header: displayString('page.rootAdmin.leagueParticipantsCountry'),
      meta: { info: displayString('page.rootAdmin.leagueParticipantsCountryInfo'), type: { kind: 'enum' } },
    },
    shortName: {
      accessorKey: 'shortName',
      header: displayString('page.rootAdmin.leagueParticipantsShortName'),
      meta: { info: displayString('page.rootAdmin.leagueParticipantsShortNameInfo'), type: { kind: 'text' } },
    },
    abbreviation: {
      accessorKey: 'abbreviation',
      header: displayString('page.rootAdmin.leagueParticipantsAbbreviation'),
      meta: { info: displayString('page.rootAdmin.leagueParticipantsAbbreviationInfo'), type: { kind: 'text' } },
    },
    team: {
      id: 'team',
      accessorFn: (participant) => participant.roster?.teamName ?? null,
      header: displayString('page.rootAdmin.leagueParticipantsTeam'),
      meta: { info: displayString('page.rootAdmin.leagueParticipantsTeamInfo'), type: { kind: 'text' } },
    },
    position: {
      id: 'position',
      accessorFn: (participant) => participant.roster?.positionCode ?? null,
      header: displayString('page.rootAdmin.leagueParticipantsPosition'),
      meta: { info: displayString('page.rootAdmin.leagueParticipantsPositionInfo'), type: { kind: 'text' } },
    },
    rating: {
      id: 'rating',
      accessorFn: (participant) => participant.roster?.rating ?? null,
      header: displayString('page.rootAdmin.leagueParticipantsRating'),
      // One decimal place reads cleanly; the stored rating keeps two.
      meta: {
        info: displayString('page.rootAdmin.leagueParticipantsRatingInfo'),
        type: { kind: 'figure', text: ({ roster }) => (roster?.rating == null ? '' : formatRating(roster.rating, locale)) },
      },
    },
    ratingAsOf: {
      id: 'ratingAsOf',
      accessorFn: (participant) => (participant.roster?.ratingAsOf == null ? null : slotLabel(participant.roster.ratingAsOf)),
      header: displayString('page.rootAdmin.leagueParticipantsRatedAsOf'),
      meta: { info: displayString('page.rootAdmin.leagueParticipantsRatedAsOfInfo'), type: { kind: 'text' } },
    },
    feedId: {
      accessorKey: 'feedId',
      header: displayString('page.rootAdmin.leagueParticipantsFeedId'),
      meta: { info: displayString('page.rootAdmin.leagueParticipantsFeedIdInfo'), type: { kind: 'text' } },
    },
    lastInFeedAt: {
      accessorKey: 'lastInFeedAt',
      header: displayString('page.rootAdmin.leagueParticipantsLastInFeed'),
      meta: { info: displayString('page.rootAdmin.leagueParticipantsLastInFeedInfo'), type: { kind: 'datetime', direction: 'past' } },
    },
  };
}

/** The League page's Participants grid columns for the ids `leagueParticipantColumnIds` chose. */
export function leagueParticipantColumns(columnIds: readonly ParticipantColumnId[], locale: string): DataGridColumns<ParticipantRow> {
  const optional = optionalColumns(locale);
  return [
    {
      accessorKey: 'name',
      header: displayString('page.rootAdmin.leagueParticipantsName'),
      meta: { info: displayString('page.rootAdmin.leagueParticipantsNameInfo'), type: { kind: 'name' } },
    },
    ...columnIds.map((id) => optional[id]),
    {
      accessorKey: 'addedBy',
      header: displayString('page.rootAdmin.leagueParticipantsAddedBy'),
      meta: {
        info: displayString('page.rootAdmin.leagueParticipantsAddedByInfo'),
        type: { kind: 'enum', order: ParticipantAddedByOrder, label: (value) => enumLabel('ParticipantAddedBy', value as ParticipantAddedBy) },
      },
    },
    {
      accessorKey: 'createdAt',
      header: displayString('page.rootAdmin.leagueParticipantsAdded'),
      meta: { info: displayString('page.rootAdmin.leagueParticipantsAddedInfo'), type: { kind: 'date', direction: 'past' } },
    },
  ];
}
