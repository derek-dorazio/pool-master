import { displayString } from '@poolmaster/contract/display-strings';
import { NumberedSteps, StepStrip } from '@/features/shared/ui';
import { StepIllustration, type StepPicture } from './illustrations';

/** How a pool runs, in three steps, each with its picture: How to Play and the sign-in page show the same ones. */
function howItWorks(): readonly { picture: StepPicture; title: string }[] {
  return [
    { picture: 'league', title: displayString('page.contestTypes.howItWorksStartLeague') },
    { picture: 'contest', title: displayString('page.contestTypes.howItWorksPickContest') },
    { picture: 'live', title: displayString('page.contestTypes.howItWorksFollowLive') },
  ];
}

/** The three steps as How to Play's slim strip (#1701). */
export function HowItWorksStrip({ className, testId }: { className?: string; testId: string }) {
  return (
    <StepStrip
      className={className}
      steps={howItWorks().map(({ picture, title }) => ({
        picture: <StepIllustration className="aspect-[16/10] w-full" step={picture} />,
        title,
      }))}
      testId={testId}
    />
  );
}

/** The three steps with their pictures, three across and compact, for the sign-in page. */
export function HowItWorksSteps({ testId }: { testId: string }) {
  return (
    <NumberedSteps
      className="grid-cols-3 gap-3"
      density="compact"
      steps={howItWorks().map(({ picture, title }) => ({
        picture: <StepIllustration className="aspect-[16/10] w-full" step={picture} />,
        title,
      }))}
      testId={testId}
    />
  );
}
