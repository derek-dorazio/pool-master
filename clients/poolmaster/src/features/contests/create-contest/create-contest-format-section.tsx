import { formatContestTypeName, ContestType, type SportDefinition, sportVocabulary } from '@poolmaster/shared/domain';
import type { ContestConfigTemplateDto } from '@/lib/api';
import { ChoiceCard, ChoiceCardText, FormSection, Text } from '@/features/shared/ui';
import { formatChoicesFor, type CreatableContestType } from './create-contest-helpers';

/**
 * Create contest, step 2: the sport's formats, one card each, then the presets of the chosen
 * format to start from, and Custom for rules typed by hand.
 */
export function CreateContestFormatSection({
  isBudgetUnavailable,
  onSelectFormat,
  onSelectPreset,
  presets,
  selectedTemplateId,
  contestType,
  offeredContestTypes,
  sportDefinition,
}: {
  /** The chosen event has no prices yet, so a budget contest cannot run on it. */
  isBudgetUnavailable: boolean;
  onSelectFormat: (format: CreatableContestType) => void;
  onSelectPreset: (templateId: string) => void;
  presets: readonly Pick<ContestConfigTemplateDto, 'description' | 'id' | 'name' | 'templateKey'>[];
  selectedTemplateId: string;
  contestType: ContestType;
  /** The contest types the sport offers, from the API (#2020). */
  offeredContestTypes: readonly ContestType[];
  sportDefinition: SportDefinition;
}) {
  const { participant } = sportVocabulary(sportDefinition);
  return (
    <FormSection
      help="The format is how members pick. A preset fills in its usual rules; you can change any of them in the next step."
      step={2}
      testId="create-contest-format"
      title="Format"
    >
      <div aria-label="Format" className="grid gap-2 md:grid-cols-2" role="radiogroup">
        {formatChoicesFor(offeredContestTypes).map((choice) => {
          const isSelected = choice.contestType === contestType;
          // A budget contest needs a priced field; the card says so rather than vanishing.
          const isUnavailable = choice.contestType === ContestType.BUDGET_PICK && isBudgetUnavailable;
          const Icon = choice.icon;
          return (
            <ChoiceCard
              isDisabled={isUnavailable && !isSelected}
              isSelected={isSelected}
              key={choice.contestType}
              onSelect={() => onSelectFormat(choice.contestType)}
              testId={`contest-format-${choice.contestType}`}
            >
              <ChoiceCardText
                description={isUnavailable ? `This event’s ${participant.many} have no prices yet.` : choice.describe(participant)}
                label={(
                  <>
                    <Icon aria-hidden size={16} />
                    {formatContestTypeName(choice.contestType)}
                  </>
                )}
              />
            </ChoiceCard>
          );
        })}
      </div>
      <div className="grid gap-2">
        <Text variant="meta">Start from</Text>
        {/* Each template by its own name and description (#802); every contest starts from one (#2014). */}
        <div aria-label="Start from" className="grid gap-2 md:grid-cols-2" role="radiogroup">
          {presets.map((template) => (
            <ChoiceCard
              isSelected={template.id === selectedTemplateId}
              key={template.id}
              onSelect={() => onSelectPreset(template.id)}
              testId={`contest-template-${template.templateKey}`}
            >
              <ChoiceCardText description={template.description} label={template.name} />
            </ChoiceCard>
          ))}
        </div>
      </div>
    </FormSection>
  );
}
