import { AdminOverrideLockScope } from '@poolmaster/shared/domain';
import { raiseParticipantEventVersionsJobHandler } from '../../../packages/core-api/src/modules/events/participant-event-versions-job';

// #3910 — the RAISE_PARTICIPANT_EVENT_VERSIONS job: the events whose field holds the participants,
// locked in the order the repository answers them, then raised through their one owner.

function recordingDeps(fielding: string[]) {
  const calls: string[] = [];
  return {
    calls,
    deps: {
      sportEvents: {
        findIdsFielding: (ids: string[]) => { calls.push(`find ${ids.join(',')}`); return Promise.resolve(fielding); },
        markScheduleChanged: (ids: string[]) => { calls.push(`raise ${ids.join(',')}`); return Promise.resolve(); },
      },
      locks: {
        lockEach: (scope: AdminOverrideLockScope, ids: readonly string[]) => { calls.push(`lock ${scope} ${ids.join(',')}`); return Promise.resolve(); },
      },
    },
  };
}

describe('The RAISE_PARTICIPANT_EVENT_VERSIONS job', () => {
  it('locks the events fielding the participants before raising their schedule versions, and answers how many it raised', async () => {
    const { calls, deps } = recordingDeps(['ev-1', 'ev-2']);

    const outcome = await raiseParticipantEventVersionsJobHandler(deps)({ participantIds: ['p-1'] });

    expect(calls).toEqual(['find p-1', `lock ${AdminOverrideLockScope.SPORT_EVENT} ev-1,ev-2`, 'raise ev-1,ev-2']);
    expect(outcome).toEqual({ changedCount: 2 });
  });

  it('raises nothing and answers zero when no event fields the participants', async () => {
    const { calls, deps } = recordingDeps([]);

    await expect(raiseParticipantEventVersionsJobHandler(deps)({ participantIds: ['p-9'] })).resolves.toEqual({ changedCount: 0 });
    expect(calls).toEqual(['find p-9', `lock ${AdminOverrideLockScope.SPORT_EVENT} `, 'raise ']);
  });
});
