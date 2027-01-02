import { displayString } from '@poolmaster/contract/display-strings';
import { zExtendPlanRenewalRequest } from '@poolmaster/contract/sdk/schemas';
import { leagueListReads } from '@/features/leagues/use-leagues-query';
import { FormDialog } from '@/features/shared/ui';
import { extendRunningPlanRenewalsMutation } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';
import { customerLeagueReads } from './use-customers-query';

const extendPreviewsWrite = apiWrite(extendRunningPlanRenewalsMutation, {
  invalidates: () => [...customerLeagueReads(), ...leagueListReads()],
  saved: ({ extendedCount }) => (extendedCount === 0
    ? { title: displayString('page.rootAdmin.extendPreviewsNone'), tone: 'default' }
    : { title: displayString('page.rootAdmin.extendPreviewsSaved', { count: extendedCount }), tone: 'success' }),
  refused: { fallback: displayString('page.rootAdmin.extendPreviewsNotSaved') },
  log: { feature: 'root-admin-customer-leagues', action: 'previews.extend' },
});

/** Moves every running Premium preview out at once; one that already ends later keeps its date (#986). */
export function ExtendPreviewsDialog({ onClose, open }: { onClose: () => void; open: boolean }) {
  return (
    <FormDialog
      description={displayString('page.rootAdmin.extendPreviewsDescription')}
      fields={(field) => [field.number('months', { label: displayString('page.rootAdmin.extendPreviewsMonths') })]}
      onClose={onClose}
      open={open}
      request={(body) => ({ body })}
      schema={zExtendPlanRenewalRequest}
      testId="root-admin-extend-previews"
      title={displayString('page.rootAdmin.extendPreviews')}
      values={{ months: '' }}
      write={extendPreviewsWrite}
    />
  );
}
