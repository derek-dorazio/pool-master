import { formText } from '@/features/shared/ui/form-text';
import { TeamIconKey } from '@poolmaster/shared/domain';
import { z } from 'zod';

/** A team's name and icon, as Create team and Edit team both submit them. */
export const teamFormSchema = z.object({
  name: formText().min(1, 'Name is required'),
  iconKey: z.enum(TeamIconKey),
});

export type TeamFormValues = z.infer<typeof teamFormSchema>;

/** Create team's: a blank name is the API's to choose, after the member (#2638). */
export const createTeamFormSchema = teamFormSchema.extend({ name: formText() });
