import { describe, expect, it } from '@jest/globals';
import { ifNoneMatchHas, sendLeaderboard } from '../../../packages/core-api/src/modules/contests/leaderboard-etag';
import { asFastifyReply, asFastifyRequest } from '../../support/fastify-doubles';

describe('ifNoneMatchHas', () => {
  const etag = '"lb-board-key-hash"';

  it('matches the tag alone, in a list, weak, or as *', () => {
    expect(ifNoneMatchHas(etag, etag)).toBe(true);
    expect(ifNoneMatchHas(`"other", ${etag}`, etag)).toBe(true);
    expect(ifNoneMatchHas(`W/${etag}`, etag)).toBe(true);
    expect(ifNoneMatchHas('*', etag)).toBe(true);
  });

  it('does not match no header or another board\'s tag, so the board is sent', () => {
    expect(ifNoneMatchHas(undefined, etag)).toBe(false);
    expect(ifNoneMatchHas('"lb-another-board"', etag)).toBe(false);
  });
});

describe('sendLeaderboard', () => {
  // The tag is the leaderboard cache's (#3114): the hash of the board's key.
  const read = { etag: '"lb-board-key-hash"', board: { rows: ['eagles'] } };

  function reply() {
    const sent: unknown[] = [];
    const calls = { header: new Map<string, string>(), code: 200, sent };
    const fake = {
      header: jest.fn().mockImplementation((name: string, value: string) => { calls.header.set(name, value); return fake; }),
      code: jest.fn().mockImplementation((status: number) => { calls.code = status; return fake; }),
      send: jest.fn().mockImplementation((body?: unknown) => { sent.push(body); return fake; }),
    };
    return { fake, calls };
  }

  it('answers 304 with no body when the reader holds this board, and the mapped board with its tag otherwise', () => {
    const { etag } = read;
    const held = reply();
    const fresh = reply();

    sendLeaderboard(asFastifyRequest({ headers: { 'if-none-match': etag } }), asFastifyReply(held.fake), read, (each) => each.board);
    sendLeaderboard(asFastifyRequest({ headers: {} }), asFastifyReply(fresh.fake), read, (each) => each.board);

    expect([held.calls.code, held.calls.sent, held.calls.header.get('ETag')]).toEqual([304, [undefined], etag]);
    expect([fresh.calls.code, fresh.calls.sent, fresh.calls.header.get('ETag')]).toEqual([200, [{ rows: ['eagles'] }], etag]);
  });
});
