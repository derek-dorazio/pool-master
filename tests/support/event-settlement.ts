/**
 * The settle-job ports an `EventLifecycleService` requires, for a test that runs no settle job.
 * Settlement fails loudly if a test reaches it unawares. A test of a settle job passes the ports it watches.
 */

import type { EventSettlementDeps } from '../../packages/core-api/src/modules/events/event-lifecycle-service';

export const NO_SETTLE_JOBS: EventSettlementDeps = {
  contestSettlement: {
    contestsToSettleOnSlot: async () => {
      throw new Error('This test runs no settle job, but contestsToSettleOnSlot was called: pass the contest settlement it watches');
    },
    settleContest: async () => {
      throw new Error('This test runs no settle job, but settleContest was called: pass the contest settlement it watches');
    },
    settleContestOnceLive: async () => {
      throw new Error('This test runs no settle job, but settleContestOnceLive was called: pass the contest settlement it watches');
    },
    squaresContestsToSettleOnGame: async () => {
      throw new Error('This test runs no settle job, but squaresContestsToSettleOnGame was called: pass the contest settlement it watches');
    },
    settleGameContest: async () => {
      throw new Error('This test runs no settle job, but settleGameContest was called: pass the contest settlement it watches');
    },
  },
  jobs: {
    request: () => {
      throw new Error('This test runs no settle job, but a contest settle job was built: pass the job queue it watches');
    },
  },
  activeJobs: {
    hasActiveJob: async () => {
      throw new Error('This test runs no settle job, but a settle job looked for the go-live job: pass the job table it watches');
    },
  },
  slots: {
    findSlots: async () => {
      throw new Error('This test runs no settle job, but a settle job read the slot\'s status: pass the slots it watches');
    },
    findStatus: async () => {
      throw new Error('This test runs no settle job, but a settle job read the slot\'s status: pass the slots it watches');
    },
  },
};
