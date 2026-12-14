import { displayString } from '@poolmaster/shared/display-strings';
import { useQuery } from '@tanstack/react-query';
import { OptionalEmailCategory } from '@poolmaster/shared/domain';
import { getUserEmailPreferencesOptions, getUserEmailPreferencesQueryKey } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { SELF_USER_ID } from './user-routing';

/**
 * Which categories of email a member gets (#844 slice 5): one switch per category, the same for
 * every league. Account and membership emails have no switch. Each switch is named by
 * `enumLabel('OptionalEmailCategory', …)`; these are its explanations, page sentences (#1962).
 */
export const EMAIL_CATEGORY_COPY: Record<OptionalEmailCategory, { description: string }> = {
  [OptionalEmailCategory.COMMISSIONER_UPDATES]: {
    get description() {
      return displayString('page.account.emailCategoryCommissionerUpdatesDescription');
    },
  },
  [OptionalEmailCategory.CONTEST_UPDATES]: {
    get description() {
      return displayString('page.account.emailCategoryContestUpdatesDescription');
    },
  },
  [OptionalEmailCategory.LIVE_STANDINGS]: {
    get description() {
      return displayString('page.account.emailCategoryLiveStandingsDescription');
    },
  },
  [OptionalEmailCategory.RESULTS]: {
    get description() {
      return displayString('page.account.emailCategoryResultsDescription');
    },
  },
  [OptionalEmailCategory.RECEIPTS]: {
    get description() {
      return displayString('page.account.emailCategoryReceiptsDescription');
    },
  },
};

const OWN_EMAIL_PREFERENCES = { path: { userId: SELF_USER_ID } };

/**
 * The signed-in member's switches: their one cache entry, holding the API's whole answer. Built
 * when asked, since the generated key carries the client's base URL.
 */
export function ownEmailPreferencesQueryKey() {
  return getUserEmailPreferencesQueryKey(OWN_EMAIL_PREFERENCES);
}

/** The signed-in user's email preferences read: what a profile write or an unsubscribe makes stale. */
export function ownEmailPreferenceReads() {
  return [readsOf(getUserEmailPreferencesQueryKey, OWN_EMAIL_PREFERENCES)];
}

export function useOwnEmailPreferences(enabled = true) {
  return useQuery({
    ...getUserEmailPreferencesOptions(OWN_EMAIL_PREFERENCES),
    enabled,
  });
}
