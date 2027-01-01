import type { Prisma, PrismaClient } from '@prisma/client';
import { ContestType } from '@poolmaster/shared/domain';
import { COVERING_TEMPLATE_KEY } from './sync-slots';
import { newTemplateScoringConfigurationId } from './scoring-configuration';
import { newTemplateRulesConfigurationId, testRules } from './rules-configuration';

/**
 * A league's own Clutch Card template, a contest type picking players (`ContestTypeDefinition.picksPlayers`),
 * active unless told not to. It carries the covering key, so it goes with its league at cleanup.
 */
export async function playerPickTemplate(prisma: PrismaClient | Prisma.TransactionClient, sportLeagueId: string, active = true): Promise<string> {
  const template = await prisma.contestConfigTemplate.create({
    data: {
      scoringConfigurationId: await newTemplateScoringConfigurationId(prisma),
      sportLeagueId, contestType: ContestType.CLUTCH_CARD, templateKey: COVERING_TEMPLATE_KEY, name: 'Clutch Card',
      description: 'A test Clutch Card setup.', sortOrder: 1, rulesConfigurationId: await newTemplateRulesConfigurationId(prisma, testRules(ContestType.CLUTCH_CARD)), coverageMode: 'ONE_SLOT', active,
    },
    select: { id: true },
  });
  return template.id;
}
