/**
 * ETag and 304 for the polled leaderboards (#1436), from the board's identity rather than a hash
 * of the body: an unchanged poll is answered without serializing the board at all. The tag is the
 * leaderboard cache's (#3114): the hash of the key of the board sent, the same on every task. The
 * access check runs before this, so a reader turned away never gets a 304.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { LeaderboardRead } from './service';

/** Whether an If-None-Match header names this tag, or any tag (`*`). */
export function ifNoneMatchHas(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header.split(',').some((tag) => {
    const trimmed = tag.trim();
    return trimmed === '*' || trimmed === etag || trimmed === `W/${etag}`;
  });
}

/**
 * Answers a leaderboard read with its ETag: 304 and no body when the reader already holds this
 * board, else the board mapped by `toResponse`.
 */
export function sendLeaderboard<Board>(
  request: FastifyRequest,
  reply: FastifyReply,
  read: LeaderboardRead<Board>,
  toResponse: (read: LeaderboardRead<Board>) => unknown,
): FastifyReply {
  const { etag } = read;
  reply.header('ETag', etag);
  if (ifNoneMatchHas(request.headers['if-none-match'], etag)) return reply.code(304).send();
  return reply.send(toResponse(read));
}
