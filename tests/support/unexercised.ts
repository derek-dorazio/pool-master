/**
 * A fake's port method that no service test reads through the fake. It throws rather than
 * re-implementing the adapter's query untested: a test that needs it adds the method back to the
 * fake together with a case in the fake's contract suite (rules/testing-rules.md §2 *In-memory fakes*).
 */
export function unexercised(method: string): () => never {
  return () => {
    throw new Error(`${method} is not in this fake: add it with a case in its contract suite (rules/testing-rules.md §2 *In-memory fakes*).`);
  };
}
