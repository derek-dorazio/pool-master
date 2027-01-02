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

/** The salt and digest of a hash no password is known to make; only the cost before them decides how long a check takes. */
const UNMATCHED_SALT_AND_DIGEST = 'j426yAoe9I2O0y4PPGTFluzmby6twgj1o8GZOQz0bppD755D5DYKu';

/** Takes as long as checking `password` against a hash made at `cost`, for a sign-in that has no hash to check. */
export async function spendPasswordCheck(password: string, cost: number): Promise<void> {
  await bcrypt.compare(password, `$2b$${String(cost).padStart(2, '0')}$${UNMATCHED_SALT_AND_DIGEST}`);
}
