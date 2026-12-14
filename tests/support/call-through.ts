/**
 * A class method as it is now, to call on an instance: what a spy that replaces the method on
 * the prototype calls through to. Read it before the spy replaces it. The instance is passed
 * explicitly, so the method never runs without its `this`.
 *
 * ```ts
 * const transitionStatus = callThrough(PrismaContestRepository.prototype, 'transitionStatus');
 * jest.spyOn(PrismaContestRepository.prototype, 'transitionStatus')
 *   .mockImplementation(function (this: PrismaContestRepository, ...args) { return transitionStatus(this, ...args); });
 * ```
 */
export function callThrough<C, K extends keyof C>(prototype: C, name: K): CallThrough<C, C[K]>;
export function callThrough<K extends PropertyKey>(
  prototype: Record<K, (...args: unknown[]) => unknown>,
  name: K,
): (self: unknown, ...args: unknown[]) => unknown {
  const method = prototype[name];
  return (self, ...args) => method.apply(self, args);
}

/** The method `M` of `C`, called with its instance first. */
type CallThrough<C, M> = M extends (...args: infer A) => infer R ? (self: C, ...args: A) => R : never;
