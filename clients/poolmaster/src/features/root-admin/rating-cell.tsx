import { formatRating, useDisplayPreferences } from '@/features/shared/ui';

/** A player's rating in the viewer's locale, to one decimal place; blank until rated. */
export function RatingCell({ rating }: { rating: number | null }) {
  const { locale } = useDisplayPreferences();
  return rating === null ? null : <>{formatRating(rating, locale)}</>;
}
