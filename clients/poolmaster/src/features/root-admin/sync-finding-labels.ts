import { displayString, eventNameLabel, enumLabel, slotLabel } from '@poolmaster/contract/display-strings';
import { ProviderSyncFindingSeverity, ProviderSyncFindingStatus, SeriesFormat } from '@poolmaster/contract';
import type { StatusBadgeProps } from '@/features/shared/ui';
import type { ProviderSyncFindingDto } from '@/lib/api';
import { providerSeasonPlaceLabel } from './provider-season-place-label';

/** Each severity's badge tone on Findings and the Sports page (#1999): layout, not a domain value. */
export const SYNC_FINDING_SEVERITY_TONES: Record<ProviderSyncFindingSeverity, StatusBadgeProps['tone']> = {
  [ProviderSyncFindingSeverity.ERROR]: 'failed',
  [ProviderSyncFindingSeverity.WARNING]: 'info',
  [ProviderSyncFindingSeverity.INFO]: 'neutral',
};

/** Each status's badge tone. */
export const SYNC_FINDING_STATUS_TONES: Record<ProviderSyncFindingStatus, StatusBadgeProps['tone']> = {
  [ProviderSyncFindingStatus.OPEN]: 'active',
  [ProviderSyncFindingStatus.RESOLVED]: 'completed',
  [ProviderSyncFindingStatus.WAIVED]: 'inactive',
};

/**
 * What the finding is about, after its sport league: the feed's value with its name when it sent
 * one ("Scottie Scheffler (2081)"), else the feed's place ("Postseason · 5"), else our own team ("Kansas City Chiefs"), else our own slot
 * with its event ("Week 5 · NFL 2026"), else a series match with the Games the feed gives a winner
 * and its event ("Round 2, match 1, best of 7: 5 games won · NBA Playoffs"), else its event, else
 * its Provider; null when none.
 */
export function syncFindingSubject(
  finding: Pick<ProviderSyncFindingDto, 'providerValue' | 'providerValueName' | 'providerSeasonPlace' | 'participant' | 'seasonSlot' | 'seriesMatch' | 'reasonCount' | 'sportEvent' | 'provider'>,
): string | null {
  if (finding.providerValue !== null) {
    return finding.providerValueName === null ? finding.providerValue : `${finding.providerValueName} (${finding.providerValue})`;
  }
  if (finding.providerSeasonPlace !== null) {
    const place = providerSeasonPlaceLabel(finding.providerSeasonPlace);
    return finding.providerValueName === null ? place : `${finding.providerValueName} (${place})`;
  }
  if (finding.participant !== null) return finding.participant.name;
  if (finding.seasonSlot !== null) {
    const slot = slotLabel(finding.seasonSlot);
    return finding.sportEvent === null ? slot : `${slot} · ${eventNameLabel(finding.sportEvent)}`;
  }
  if (finding.seriesMatch !== null) {
    const series = seriesMatchLabel(finding.seriesMatch, finding.reasonCount);
    return finding.sportEvent === null ? series : `${series} · ${eventNameLabel(finding.sportEvent)}`;
  }
  return (finding.sportEvent === null ? null : eventNameLabel(finding.sportEvent)) ?? finding.provider?.name ?? null;
}

/**
 * Why it was raised, apart from the feed's own name for the value (#2677): the reason's code, then
 * its words, with the count the reason carries ("GAME_AMBIGUOUS_ON_DAY: More than one game of its
 * two teams on its day (2)"); null when the finding has no reason.
 */
export function syncFindingReason(finding: Pick<ProviderSyncFindingDto, 'reason' | 'reasonCount'>): string | null {
  if (finding.reason === null) return null;
  const words = enumLabel('ProviderSyncFindingReason', finding.reason);
  return `${finding.reason}: ${finding.reasonCount === null ? words : `${words} (${String(finding.reasonCount)})`}`;
}

/** The dialog's title: its kind, then what it is about. */
export function syncFindingTitle(finding: ProviderSyncFindingDto): string {
  const subject = syncFindingSubject(finding);
  const kind = enumLabel('ProviderSyncFindingKind', finding.kind);
  return subject === null ? kind : `${kind} · ${subject}`;
}

/** A series finding's match, worded by how its series is won: Games won in a best-of series, legs played in a tie over legs. */
function seriesMatchLabel({ roundNumber: round, matchNumber: match, seriesGames: games, seriesFormat }: NonNullable<ProviderSyncFindingDto['seriesMatch']>, won: number | null): string {
  switch (seriesFormat) {
    case SeriesFormat.SINGLE_GAME:
    case SeriesFormat.BEST_OF:
      return won === null ? displayString('word.seriesMatch', { round, match, games }) : displayString('word.seriesMatchGamesWon', { round, match, games, won });
    case SeriesFormat.AGGREGATE:
      return won === null ? displayString('word.seriesTie', { round, match, games }) : displayString('word.seriesTieLegsPlayed', { round, match, games, won });
  }
}
