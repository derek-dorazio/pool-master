import { formText } from '@/features/shared/ui/form-text';
import { zUserProfileUpdateRequest } from '@poolmaster/contract/sdk/schemas';
import { z } from 'zod';
import type { CustomerUserDto } from '@/lib/api';
import { requestMaxLength } from '@/features/shared/ui/request-bounds';

export const CUSTOMER_USER_ROLES = ['MEMBER', 'ROOT_ADMIN'] as const;

const FIRST_NAME_MAX = requestMaxLength(zUserProfileUpdateRequest.shape.firstName);
const LAST_NAME_MAX = requestMaxLength(zUserProfileUpdateRequest.shape.lastName);

/** The name checks are the profile write's own (zUserProfileUpdateRequest), the same as My account's. */
export const customerUserFormSchema = z.object({
  firstName: formText().min(1, 'Enter a first name.').max(FIRST_NAME_MAX, `Keep it to ${String(FIRST_NAME_MAX)} characters.`),
  lastName: formText().min(1, 'Enter a last name.').max(LAST_NAME_MAX, `Keep it to ${String(LAST_NAME_MAX)} characters.`),
  role: z.enum(CUSTOMER_USER_ROLES),
});
export type CustomerUserFormValues = z.infer<typeof customerUserFormSchema>;

export function customerUserFormValues(user: CustomerUserDto): CustomerUserFormValues {
  return { firstName: user.firstName, lastName: user.lastName, role: user.isRootAdmin ? 'ROOT_ADMIN' : 'MEMBER' };
}

/** What a Save changes: the name when either part moved, and the role when it moved. */
export type CustomerUserChange = {
  name: { firstName: string; lastName: string } | null;
  isRootAdmin: boolean | null;
};

export function customerUserChange(user: CustomerUserDto, values: CustomerUserFormValues): CustomerUserChange {
  const firstName = formText().parse(values.firstName);
  const lastName = formText().parse(values.lastName);
  // poolmaster-allow-enum-literal: the Role field's own encoding of isRootAdmin; LeagueRole and EmailCategory only share the words
  const isRootAdmin = values.role === 'ROOT_ADMIN';
  return {
    name: firstName === user.firstName && lastName === user.lastName ? null : { firstName, lastName },
    isRootAdmin: isRootAdmin === user.isRootAdmin ? null : isRootAdmin,
  };
}
