import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { Button } from '@/features/shared/ui';

/**
 * A tier row's Move up, Move down and Remove buttons (#1409), shared by the tier profile editor
 * and an event's own tiers. The first tier can't move up, the last can't move down, and the only
 * tier can't be removed. Test ids are `${testId}-up-${index}`, `-down-` and `-remove-`.
 */
export function TierRowButtons({
  index,
  count,
  move,
  remove,
  testId,
}: {
  index: number;
  count: number;
  move: (from: number, to: number) => void;
  remove: (index: number) => void;
  testId: string;
}) {
  const tier = String(index + 1);
  return (
    <>
      <Button aria-label={`Move tier ${tier} up`} data-testid={`${testId}-up-${String(index)}`} disabled={index === 0} onClick={() => move(index, index - 1)} size="xs" type="button" variant="icon">
        <ArrowUp aria-hidden size={14} />
      </Button>
      <Button aria-label={`Move tier ${tier} down`} data-testid={`${testId}-down-${String(index)}`} disabled={index === count - 1} onClick={() => move(index, index + 1)} size="xs" type="button" variant="icon">
        <ArrowDown aria-hidden size={14} />
      </Button>
      <Button aria-label={`Remove tier ${tier}`} data-testid={`${testId}-remove-${String(index)}`} disabled={count === 1} onClick={() => remove(index)} size="xs" type="button" variant="icon">
        <X aria-hidden size={14} />
      </Button>
    </>
  );
}
