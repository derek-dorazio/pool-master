import { enumLabel } from '@poolmaster/contract/display-strings';
import { assertNever, releaseBlockerWords, ReleaseCheckKey, SportEventReleaseAtKind, type Sport } from '@poolmaster/contract';
import { formatDateTimeDisplay, type DisplayPreferences } from '@/features/shared/ui';
import type { ReleaseCheckDto, SportEventOverviewDto } from '@/lib/api';
import { plural } from '@/lib/plural';

/**
 * What a ready check says beside its name: why it failed (`releaseBlockerWords`), or the value it
 * passed on, as data in a few words.
 */
export function releaseCheckValueText(check: ReleaseCheckDto, sport: Sport): string {
  if (!check.passed) return releaseBlockerWords(check, sport).join(', ');
  switch (check.key) {
    case ReleaseCheckKey.ROUNDS_SCHEDULED:
      return plural(check.value, 'round');
    case ReleaseCheckKey.FIELD_LOADED:
      return `${plural(check.value, 'participant')} active`;
    case ReleaseCheckKey.TIERS_ASSIGNED:
      return `${plural(0, 'participant')} without a tier`;
    case ReleaseCheckKey.TIERS_FILLED:
      return 'None empty';
    case ReleaseCheckKey.PRICES_ASSIGNED:
      return `${plural(0, 'participant')} without a price`;
    case ReleaseCheckKey.BRACKET_COMPLETE:
      return 'Complete';
    case ReleaseCheckKey.SEATS_FILLED:
      return `${plural(0, 'bracket seat')} empty`;
    case ReleaseCheckKey.CONTEST_SETUPS_ON:
      return `${plural(check.value, 'contest template')} on`;
    case ReleaseCheckKey.FORMAT_SCORED:
      return enumLabel('CompetitionFormat', check.value);
    default:
      return assertNever(check);
  }
}

/** When automatic release tries, or when the event was released; a dash when neither applies. */
export function releaseTriesText(overview: Pick<SportEventOverviewDto, 'releaseAt' | 'releaseAtKind'> | undefined, preferences: DisplayPreferences): string {
  if (overview?.releaseAt == null) return '—';
  const at = formatDateTimeDisplay(overview.releaseAt, preferences);
  return overview.releaseAtKind === SportEventReleaseAtKind.ACTUAL ? `Released ${at}` : `Hourly from ${at}`;
}
