import { displayString } from '@poolmaster/contract/display-strings';
import { PickOutcome } from '@poolmaster/contract';
import { Check, X } from 'lucide-react';
import { InlinePair, Text } from '@/features/shared/ui';

const OUTCOME_TONES: Partial<Record<PickOutcome, 'done' | 'danger'>> = { [PickOutcome.CORRECT]: 'done', [PickOutcome.BUSTED]: 'danger' };

/** An entry's pick on a game: the team, then a green ✓ once it came true or a red ✗ once it missed. A long name takes a second line. */
export function PickCell({ label, pick, testId }: { label: string; pick: { outcome: PickOutcome }; testId: string }) {
  return (
    <Text
      data-outcome={pick.outcome}
      data-testid={testId}
      tone={OUTCOME_TONES[pick.outcome] ?? 'inherit'}
      weight="medium"
    >
      <InlinePair>
        <span>{label}</span>
        {pick.outcome === PickOutcome.CORRECT ? <Check aria-label={displayString('page.contests.lbRight')} size={14} strokeWidth={3} /> : null}
        {pick.outcome === PickOutcome.BUSTED ? <X aria-label={displayString('page.contests.lbMissed')} size={14} strokeWidth={3} /> : null}
        {pick.outcome === PickOutcome.PUSH ? <Text tone="muted" variant="caption">{displayString('page.contests.lbPush')}</Text> : null}
      </InlinePair>
    </Text>
  );
}
