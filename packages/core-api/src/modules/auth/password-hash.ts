import bcrypt from 'bcryptjs';

/**
 * How costly a password hash is to make, as a power of two: what slows down guessing passwords from
 * a leaked table. System tuning, not a product rule, so it is here beside the one function that
 * uses it and not in the domain model: it protects security, and no person is ever told it. A hash
 * carries its own cost, so passwords stored under another one still sign in.
 */
const PASSWORD_HASH_COST = 12;

/** What `passwordHash` stores for a password. Slow by design: hash before the first write. */
export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, PASSWORD_HASH_COST);
}

/** Whether `password` is the one `passwordHash` was made from. */
export function isPasswordOf(password: string, passwordHash: string): Promise<boolean> {
  return bcrypt.compare(password, passwordHash);
}
