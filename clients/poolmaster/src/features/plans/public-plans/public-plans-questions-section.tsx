import { displayString } from '@poolmaster/contract/display-strings';
import { FaqList, SectionCard } from '@/features/shared/ui';

/** The questions under the comparison: who picks a plan, and what a plan does and doesn't limit. */
export function PublicPlansQuestionsSection() {
  return (
    <SectionCard testId="public-plans-questions" title={displayString('page.plans.publicPlansQuestions')}>
      <FaqList
        items={[
          { question: displayString('page.plans.publicPlansWhoChoosesQuestion'), answer: displayString('page.plans.publicPlansWhoChoosesAnswer') },
          { question: displayString('page.plans.publicPlansLowerPlanQuestion'), answer: displayString('page.plans.publicPlansLowerPlanAnswer') },
          { question: displayString('page.plans.publicPlansMemberLimitQuestion'), answer: displayString('page.plans.publicPlansMemberLimitAnswer') },
          { question: displayString('page.plans.publicPlansSportsLeagueQuestion'), answer: displayString('page.plans.publicPlansSportsLeagueAnswer') },
        ]}
        testId="public-plans-question"
      />
    </SectionCard>
  );
}
