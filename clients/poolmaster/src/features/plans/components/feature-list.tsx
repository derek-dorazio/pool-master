import { Check, Minus } from 'lucide-react';
import { Eyebrow, HelpTip, Icon, Text } from '@/features/shared/ui';

/**
 * A plan's feature list (#1590): a small-caps label, then one feature per line behind its mark.
 * The plan cards list what each plan adds with ticks; the move-down check lists what the lower
 * plan hides with dashes (`removed`). Features are not data rows, so this is not a `SectionRow` list.
 */
export function FeatureList({
  features,
  label,
  labelHelp,
  removed = false,
  testId,
}: {
  features: readonly string[];
  /** The list's small-caps label, such as "Everything in Pro, plus" or "Locked on Free". */
  label: string;
  /** What the list means, behind a (?) after its label: the sentence, and its name for a screen reader ("About Locked on Free"). */
  labelHelp?: { about: string; text: string };
  /** A list of what a lower plan hides: muted dashes and muted features in place of ticks. */
  removed?: boolean;
  testId?: string;
}) {
  return (
    <div className="space-y-2" data-testid={testId}>
      <div className="flex items-center gap-1" data-testid={testId ? `${testId}-label` : undefined}>
        <Eyebrow tone="muted">{label}</Eyebrow>
        {labelHelp ? <HelpTip label={labelHelp.about} testId={`${testId ?? 'feature-list'}-help`}>{labelHelp.text}</HelpTip> : null}
      </div>
      <ul className="space-y-2" data-testid={testId ? `${testId}-items` : undefined}>
        {features.map((feature) => (
          <li className="flex gap-2" key={feature}>
            <span className="mt-0.5 flex shrink-0">
              <Icon data-testid={testId ? `${testId}-mark` : undefined} icon={removed ? Minus : Check} size={16} tone={removed ? 'muted' : 'primary'} />
            </span>
            <Text tone={removed ? 'muted' : 'default'}>{feature}</Text>
          </li>
        ))}
      </ul>
    </div>
  );
}
