/**
 * The generated SDK (this package's `generate` task builds `generated/`; never committed, never
 * edited by hand): one typed
 * function per route, every request and response type, and the fetch client they call through.
 * The web app's query options are `@poolmaster/contract/sdk/query-options`, apart from this entry
 * so that a caller of the SDK outside the browser never loads React's query library.
 */

export * from './generated/hey-api';
export { createClient, createConfig, type Client, type ResolvedRequestOptions } from './generated/hey-api/client';
export { client } from './generated/hey-api/client.gen';
export type { components, operations, paths } from './generated/api-types';
/** Literal API paths, for the few callers the SDK cannot serve (see the file's own comment). */
export { API_ROUTES } from './generated/api-routes';

/**
 * What a caller may pass as a call's `meta`, which the SDK hands through to the client's
 * interceptors. Declared here, beside the generated client it types, because the generated
 * modules are not importable on their own.
 */
declare module './generated/hey-api/core/types.gen' {
  interface ClientMeta {
    /** A login, logout, register or refresh call: its 401 is its answer, never a cue to refresh. */
    authLifecycle?: true;
  }
  interface Config {
    meta?: ClientMeta;
  }
}
