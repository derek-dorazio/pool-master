import { enumLabel, tierLabel } from '@poolmaster/shared/display-strings';
import { assertNever, ReleaseCheckKey, SportEventReleaseAtKind } from '@poolmaster/shared/domain';
import { formatDateTimeDisplay, type DisplayPreferences } from '@/features/shared/ui';
import type { ReleaseCheckDto, SportEventOverviewDto } from '@/lib/api';
import { plural } from '@/lib/plural';

/** The value a ready check was judged on, as data in a few words. */
export function releaseCheckValueText(check: ReleaseCheckDto): string {
  switch (check.key) {
    case ReleaseCheckKey.ROUNDS_SCHEDULED:
      return plural(check.value, 'round');
    case ReleaseCheckKey.FIELD_LOADED:
      return `${plural(check.value, 'participant')} active`;
    case ReleaseCheckKey.TIERS_ASSIGNED:
      return `${plural(check.value, 'participant')} without a tier`;
    case ReleaseCheckKey.TIERS_FILLED:
      return check.value.length === 0 ? 'None empty' : `Empty: ${check.value.map(tierLabel).join(', ')}`;
    case ReleaseCheckKey.PRICES_ASSIGNED:
      return check.value === null ? 'Not priced' : `${plural(check.value, 'participant')} without a price`;
    case ReleaseCheckKey.BRACKET_COMPLETE:
      return check.value.length === 0 ? 'Complete' : check.value.join(', ');
    case ReleaseCheckKey.SEEDS_PRESENT:
      return `${plural(check.value, 'participant')} without a seed`;
    case ReleaseCheckKey.SEATS_FILLED:
      return [
        `${plural(check.value.emptySeats, 'bracket seat')} empty`,
        ...(check.value.unnamedSeedGroups.length === 0 ? [] : [`No name this season: ${check.value.unnamedSeedGroups.join(', ')}`]),
      ].join('; ');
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
