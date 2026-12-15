/**
 * The one maker of a test event's fact source (#3281): a root admin writing a kickoff or a period
 * score through the test-event routes. It takes the answer of the test-event check
 * (`SportEventRepository.isTestEvent`) and gives a source only for a test event, so a caller holds
 * one only after making the check. Deleted with `TestDataFactSource` by #3290.
 */
import type { TestDataFactSource } from '@poolmaster/shared/domain';

export function testDataSourceOf(isTestEvent: boolean, userId: string): TestDataFactSource | null {
  return isTestEvent ? { kind: 'TEST_DATA', userId } : null;
}
