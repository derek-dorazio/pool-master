/**
 * The slot kind definitions (#4424): which kinds a bracket chains and which play the third-place
 * rule, read through the reader the app builds.
 */
import { describe, expect, it } from '@jest/globals';
import { SlotKind, SlotKindOrder } from '@poolmaster/shared/domain';
import { slotKindDefinitions } from '../../support/slot-kind-definitions';

const kindsWith = (fact: 'isChainRound' | 'playedByLosers' | 'sendsLosersOn') =>
  slotKindDefinitions.allDefinitions().filter((definition) => definition[fact]).map((definition) => definition.code);

describe('slot kind definitions', () => {
  it('answers every slot kind once, in the order a phase plays them, each with a description', () => {
    const all = slotKindDefinitions.allDefinitions();
    expect(all.map((definition) => definition.code)).toEqual(Object.values(SlotKind).sort((left, right) => SlotKindOrder.orderIndex[left] - SlotKindOrder.orderIndex[right]));
    expect(all.filter((definition) => definition.description === '')).toEqual([]);
  });

  it('chains only the knockout rounds that feed one another, from the round of 64 to the final', () => {
    expect(kindsWith('isChainRound')).toEqual([SlotKind.ROUND_OF_64, SlotKind.ROUND_OF_32, SlotKind.ROUND_OF_16, SlotKind.QUARTERFINAL, SlotKind.SEMIFINAL, SlotKind.FINAL]);
  });

  it('sends the semifinals\' losers, and only theirs, to the third-place match', () => {
    expect(kindsWith('sendsLosersOn')).toEqual([SlotKind.SEMIFINAL]);
    expect(kindsWith('playedByLosers')).toEqual([SlotKind.THIRD_PLACE]);
  });
});
