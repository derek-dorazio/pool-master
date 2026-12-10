/**
 * An in-memory outbox whose first write fails part way (#3003), for a test that a multi-recipient
 * notice loses nobody to the told check. Written one email at a time, the first recipient's email
 * is taken and the second's fails; written as one write of many, the write fails whole, as one
 * statement does. Every write after the failure goes through.
 */
import type { InMemoryEmailMessages } from './in-memory-email-messages';

export function failFirstOutboxWrite(outbox: InMemoryEmailMessages): void {
  const record = outbox.record.bind(outbox);
  const recordMany = outbox.recordMany.bind(outbox);
  let failed = false;
  let single = 0;
  jest.spyOn(outbox, 'record').mockImplementation(async (input) => {
    single += 1;
    if (!failed && single === 2) {
      failed = true;
      throw new Error('outbox write failed');
    }
    return record(input);
  });
  jest.spyOn(outbox, 'recordMany').mockImplementation(async (inputs) => {
    if (!failed) {
      failed = true;
      throw new Error('outbox write failed');
    }
    return recordMany(inputs);
  });
}
