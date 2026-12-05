import { displayString } from '@poolmaster/shared/display-strings';
import { PlanFeature, YearReviewStatus } from '@poolmaster/shared/domain';
import { useState } from 'react';
import { sendYearReview, type LeagueDto } from '@/lib/api';
import { extractErrorMessage, throwApiError } from '@/lib/errors';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';
import { hasPlanFeature } from '@/features/plans/plan-features';
import { Notice, Button, ConfirmDialog } from '@/features/shared/ui';
import { useYearReviewQuery } from './use-championship-query';

/**
 * "Your 2026 year in review is ready to send" for the commissioner (#872, plan Q6), on league home
 * and Championships from 1 January until it is sent. Sending emails every squad's owners, once,
 * so it asks first. Nothing shows for a member, a year with nothing counted, once it is sent, or
 * on a plan without the year in review email (#948).
 */
export function YearReviewBanner({ isCommissioner, league }: { isCommissioner: boolean; league: Pick<LeagueDto, 'id' | 'planEntitlements'> }) {
  const leagueId = league.id;
  const [isConfirming, setIsConfirming] = useState(false);
  const reviewQuery = useYearReviewQuery(leagueId, isCommissioner && hasPlanFeature(league, PlanFeature.EMAIL_YEAR_IN_REVIEW));
  const sendMutation = useInvalidatingMutation({
    mutationFn: async (year: number) => {
      const response = await sendYearReview({ path: { id: leagueId, year } });
      if (!response.data?.yearReview) {
        throwApiError(response.error, 'Send year in review response is missing data.');
      }
      return response.data.yearReview;
    },
    onSuccess: () => setIsConfirming(false),
    invalidates: [QueryKeys.championship.yearReview(leagueId)],
  });
  const review = reviewQuery.data;

  if (sendMutation.isSuccess) {
    return (
      <Notice data-testid="year-review-sent" tone="success">
        {displayString('page.championships.reviewOnItsWay', { year: String(sendMutation.data.year) })}
      </Notice>
    );
  }
  // A ready review always names its closed year; null comes only with nothing to send.
  const year = review?.year ?? null;
  if (review?.status !== YearReviewStatus.READY || year === null) {
    return null;
  }
  const close = () => {
    if (!sendMutation.isPending) {
      sendMutation.reset();
      setIsConfirming(false);
    }
  };

  return (
    <>
      <Notice
        action={(
          <Button data-testid="year-review-send" onClick={() => setIsConfirming(true)} size="sm" type="button">
            {displayString('page.championships.reviewSendButton', { year })}
          </Button>
        )}
        data-testid="year-review-ready"
        title={displayString('page.championships.reviewReady', { year })}
      >
        {displayString('page.championships.reviewBody', { year })}
      </Notice>
      <ConfirmDialog
        confirmLabel={displayString('page.championships.yearReviewSend')}
        description={displayString('page.championships.reviewConfirmDesc', { year })}
        isPending={sendMutation.isPending}
        onCancel={close}
        onConfirm={() => sendMutation.mutate(year)}
        onOpenChange={(open) => (open ? setIsConfirming(true) : close())}
        open={isConfirming}
        pendingLabel={displayString('page.championships.yearReviewSending')}
        testId="year-review-dialog"
        title={displayString('page.championships.reviewConfirmTitle', { year })}
      >
        {sendMutation.isError ? (
          <Notice tone="danger">{extractErrorMessage(sendMutation.error, { fallback: displayString('page.championships.reviewSendFailed') })}</Notice>
        ) : null}
      </ConfirmDialog>
    </>
  );
}
