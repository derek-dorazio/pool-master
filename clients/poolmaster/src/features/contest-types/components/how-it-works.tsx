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

/**
 * The three steps as How to Play's slim strip (#1701). It leads the page on a computer and follows
 * the ways to play on a phone, so a page places it once for each and `shownOn` says which this is.
 */
export function HowItWorksStrip({ shownOn, testId }: { shownOn: 'computer' | 'phone'; testId: string }) {
  return (
    <div className={shownOn === 'phone' ? 'md:hidden' : 'max-md:hidden'}>
      <StepStrip
        steps={howItWorks().map(({ picture, title }) => ({
          picture: <StepIllustration step={picture} />,
          title,
        }))}
        testId={testId}
      />
    </div>
  );
}

/** The three steps with their pictures, three across and compact, for the sign-in page. */
export function HowItWorksSteps({ testId }: { testId: string }) {
  return (
    <NumberedSteps
      density="compact"
      steps={howItWorks().map(({ picture, title }) => ({
        picture: <StepIllustration step={picture} />,
        title,
      }))}
      testId={testId}
    />
  );
}
