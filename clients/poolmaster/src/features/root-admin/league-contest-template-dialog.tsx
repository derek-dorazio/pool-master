import { displayString } from '@poolmaster/contract/display-strings';
import { zUpdateContestConfigTemplateRequest } from '@poolmaster/contract/sdk/schemas';
import { useQuery } from '@tanstack/react-query';
import { contestTemplateReads } from '@/features/contests/contest-template-reads';
import { FormDialog } from '@/features/shared/ui';
import { listContestConfigTemplatesOptions, updateContestConfigTemplateMutation } from '@/lib/api';
import { apiWrite } from '@/lib/api-writes';

const saveTemplateWrite = apiWrite(updateContestConfigTemplateMutation, {
  invalidates: () => contestTemplateReads(),
  refused: { fallback: displayString('page.rootAdmin.leagueTemplateNotSaved') },
  log: { feature: 'root-admin-league-page', action: 'leaguePage.contestTemplate.save' },
});

const templateSchema = zUpdateContestConfigTemplateRequest.pick({ active: true, isDefault: true }).required();

/**
 * Switches one contest template on or off, or makes it the default. Templates are seeded by
 * migration, so nothing else changes here; all the rest of it is in the list.
 */
export function LeagueContestTemplateDialog({ onClose, sportLeagueId, templateId }: { onClose: () => void; sportLeagueId: string; templateId: string }) {
  const { data: template } = useQuery({
    ...listContestConfigTemplatesOptions({ query: { sportLeagueId } }),
    select: ({ templates }) => templates.find(({ id }) => id === templateId),
    // The list already holds it, so opening a row does not read the whole list again.
    staleTime: Number.POSITIVE_INFINITY,
  });
  if (template === undefined) return null;
  return (
    <FormDialog
      fields={(field) => [
        field.yesNo('active', { label: displayString('page.rootAdmin.leagueTemplateActive') }),
        field.yesNo('isDefault', { label: displayString('page.rootAdmin.leagueTemplateMakeDefault') }),
      ]}
      onClose={onClose}
      open
      request={({ active, isDefault }) => ({
        path: { templateId: template.id },
        body: {
          ...(active !== template.active && { active }),
          ...(isDefault !== template.isDefault && { isDefault }),
        },
      })}
      schema={templateSchema}
      testId="root-admin-league-contest-template"
      title={template.name}
      values={{ active: template.active, isDefault: template.isDefault }}
      write={saveTemplateWrite}
    />
  );
}
