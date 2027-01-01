import bcrypt from 'bcryptjs';

/**
 * What `passwordHash` stores for a password. Slow by design: hash before the first write. `cost` is the
 * system config's `security.passwordHashCost`.
 */
export function hashPassword(password: string, cost: number): Promise<string> {
  return bcrypt.hash(password, cost);
}

/** Whether `password` is the one `passwordHash` was made from. */
export function isPasswordOf(password: string, passwordHash: string): Promise<boolean> {
  return bcrypt.compare(password, passwordHash);
}
