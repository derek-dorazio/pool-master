/**
 * Run after every season file (the suite's `setupFilesAfterEnv`): the setups `rows.ts` declares for
 * the file were all created by its rows. See `declared-setups.ts`.
 */
import { expectDeclaredSetupsCreated } from './declared-setups';

afterAll(() => {
  expectDeclaredSetupsCreated();
});
