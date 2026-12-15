import { sportLeagueNounOf, type Sport, type SportNoun } from '@poolmaster/shared/domain';
import { useQuery, type QueryKey } from '@tanstack/react-query';
import {
  getParticipantOptions,
  getParticipantQueryKey,
  listSportLeagueParticipantsOptions,
  listSportLeagueParticipantsQueryKey,
  listSportLeaguesOptions,
  listSportsOptions,
  type GetParticipantResponse,
  type ListSportLeagueParticipantsResponse,
  type ListSportLeaguesResponse,
  type ListSportsResponse,
} from '@/lib/api';
import { readsOf, readWhenKnown } from '@/lib/api-reads';
import { leagueParticipantOverviewReads } from './use-sport-league-page';

/**
 * #236 — the Manage sport screens' reads of the shared sport catalog, in one place: a sport's
 * leagues (golf's tours), and a sport league's participants (golfers, horses). Built for
 * golf first; every sport's pages read through them since #623.
 */

/**
 * Every participant read: each league's roster and Participants grid, and each participant. What
 * a participant's create, edit or mapping makes stale.
 */
export function participantReads(): QueryKey[] {
  return [readsOf(listSportLeagueParticipantsQueryKey), ...leagueParticipantOverviewReads(), readsOf(getParticipantQueryKey)];
}

/**
 * Every sport the platform runs, in its display order, with the URL segment each one's Manage
 * pages are addressed by (#2042).
 */
export function useSportsQuery() {
  return useQuery({
    ...listSportsOptions(),
    select: (answer: ListSportsResponse) => answer.sports,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** A sport's leagues; waits while no sport is given. */
export function useSportLeaguesOfSportQuery(sport: Sport | undefined) {
  return useQuery({
    ...listSportLeaguesOptions({ query: { sport } }),
    // The read can be asked with no sport (every league), so it waits by `enabled` until one is given.
    enabled: sport !== undefined,
    select: (answer: ListSportLeaguesResponse) => answer.sportLeagues,
    retry: false,
  });
}

/**
 * What screens call one sport league (#834): its own noun where it has one (the NCAA's tennis
 * championships are leagues), else its sport's (the ATP is a tour). The sport's while the sport
 * leagues load, or when no sport league is in view yet.
 */
export function useSportLeagueNoun(sport: Sport, sportLeagueId: string | undefined): SportNoun {
  const leaguesQuery = useSportLeaguesOfSportQuery(sport);
  // poolmaster-allow-list-lookup: sport leagues are reference data, a few dozen rows that do not grow with history
  const league = leaguesQuery.data?.find((candidate) => candidate.id === sportLeagueId);
  return sportLeagueNounOf(sport, league?.noun ?? null);
}

/**
 * One sport league's participants, best rank first, unranked by name (#1853): a participant
 * belongs to one league, so this is the league's whole roster, read once and never paged; screens
 * filter it by status and name in the browser.
 */
export function useLeagueRosterQuery(sportLeagueId: string) {
  return useQuery({
    ...readWhenKnown(listSportLeagueParticipantsOptions, sportLeagueId === '' ? null : { path: { sportLeagueId } }),
    select: (answer: ListSportLeagueParticipantsResponse) => answer.participants,
    retry: false,
  });
}

/** One participant, for its page and its edit page. */
export function useParticipantQuery(participantId: string) {
  return useQuery({
    ...readWhenKnown(getParticipantOptions, participantId === '' ? null : { path: { id: participantId } }),
    select: (answer: GetParticipantResponse) => answer.participant,
    retry: false,
  });
}
