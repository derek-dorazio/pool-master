import { displayString } from '@poolmaster/contract/display-strings';
import { PickOutcome } from '@poolmaster/contract';
import { Check, X } from 'lucide-react';
import { Text, cn } from '@/features/shared/ui';

const OUTCOME_TONES: Partial<Record<PickOutcome, 'done' | 'danger'>> = { [PickOutcome.CORRECT]: 'done', [PickOutcome.BUSTED]: 'danger' };

/** An entry's pick on a game: the team, then a green ✓ once it came true or a red ✗ once it missed. In a grid's narrow column a long name is cut on a phone; with `wraps` it takes a second line instead. */
export function PickCell({ label, pick, testId, wraps = false }: { label: string; pick: { outcome: PickOutcome }; testId: string; wraps?: boolean }) {
  return (
    <Text
      as="span"
      className={cn('inline-flex items-center gap-1', !wraps && 'whitespace-nowrap')}
      data-outcome={pick.outcome}
      data-testid={testId}
      size="inherit"
      tone={OUTCOME_TONES[pick.outcome] ?? 'inherit'}
      weight="medium"
    >
      <span className={wraps ? undefined : 'max-w-20 truncate sm:max-w-none'}>{label}</span>
      {pick.outcome === PickOutcome.CORRECT ? <Check aria-label={displayString('page.contests.lbRight')} size={14} strokeWidth={3} /> : null}
      {pick.outcome === PickOutcome.BUSTED ? <X aria-label={displayString('page.contests.lbMissed')} size={14} strokeWidth={3} /> : null}
      {pick.outcome === PickOutcome.PUSH ? <Text tone="muted" variant="caption">{displayString('page.contests.lbPush')}</Text> : null}
    </Text>
  );
}
