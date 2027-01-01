/**
 * ETag/304 support plugin for Fastify.
 *
 * On response: computes MD5 hash of JSON body, sets ETag header, unless the route set its own.
 * On request: checks If-None-Match header against current ETag.
 * If match -> returns 304 Not Modified (no body, saves bandwidth).
 *
 * Sets Cache-Control from `cacheControlFor` (#1181): public for an anonymous read on the named
 * public list, which CloudFront and the browser keep; private and revalidated for everything else.
 */

import fp from 'fastify-plugin';
import crypto from 'node:crypto';
import type { Clock } from '../core/clock';
import { cacheControlFor, type PublicCacheLifetimes } from '../core/public-cache';

export interface EtagPluginOptions {
  /** The clock the Cache-Control lifetime is read against (#3082). */
  readonly now: Clock;
  readonly publicLifetimes: PublicCacheLifetimes;
}

export const etagPlugin = fp<EtagPluginOptions>((app, options) => {
  app.addHook('onSend', async (request, reply, payload) => {
    // Only for GET requests with JSON responses
    if (request.method !== 'GET') return payload;
    // A route that names its own version (the leaderboards, #1436) set the ETag and answered any
    // 304 itself, without serializing a body to hash.
    if (reply.hasHeader('ETag')) {
      reply.header('Cache-Control', cacheControlFor(request, reply, options.now(), options.publicLifetimes));
      return payload;
    }
    if (!payload || typeof payload !== 'string') return payload;

    // Compute ETag from response body
    const hash = crypto.createHash('md5').update(payload).digest('hex');
    const etag = `"${hash}"`;

    reply.header('ETag', etag);
    reply.header('Cache-Control', cacheControlFor(request, reply, options.now(), options.publicLifetimes));

    // Check If-None-Match
    const ifNoneMatch = request.headers['if-none-match'];
    if (ifNoneMatch === etag) {
      reply.status(304);
      return ''; // empty body for 304
    }

    return payload;
  });
});
