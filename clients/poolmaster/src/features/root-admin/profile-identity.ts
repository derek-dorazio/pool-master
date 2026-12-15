import type { z } from 'zod';
import { formText } from '@/features/shared/ui/form-text';

/** A profile's code, name and description as a tier or pricing profile's form sends them: trimmed. */
export function profileIdentityOf<Identity extends { code: string; name: string; description: string }>(values: Identity): Identity {
  return { ...values, code: formText().parse(values.code), name: formText().parse(values.name), description: formText().parse(values.description) };
}

/** What a profile's form says of a code or description the request schema refuses. */
const IDENTITY_WORDING: Readonly<Partial<Record<string, Partial<Record<z.core.$ZodIssue['code'], string>>>>> = {
  code: { invalid_format: 'Use capital letters, digits and underscores, starting with a letter.' },
  description: { too_small: 'Say what the profile is for.' },
};

/**
 * An error map, passed beside a form's number wording, that words the identity fields' issues.
 * Issues on other fields are left to the next map, then to Zod.
 */
export function profileErrors(next: z.core.$ZodErrorMap): z.core.$ZodErrorMap {
  return (issue) => {
    const field = [...(issue.path ?? [])].reverse().find((segment) => typeof segment === 'string');
    const wording = typeof field === 'string' ? IDENTITY_WORDING[field]?.[issue.code] : undefined;
    return wording ?? next(issue);
  };
}
