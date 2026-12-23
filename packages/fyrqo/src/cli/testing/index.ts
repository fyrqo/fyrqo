/**
 * `fyrqo/test` (RFC 0024): test an app at every level, with full types: a component or island (`render`,
 * `user`), its server HTML (`html`, `hydrate`), a store (`testStore`), a loader, action or endpoint
 * (`createContext`), a plugin (`pluginConformance`), and the whole app in-process (`testClient`, `loadApp`), or on the built Rust server
 * (`loadApp(root, { runtime: 'rust' })`). Jobs are `ctx.jobs.sent()`, `app.jobs.sent()` and `runJobs`; time and
 * the network are `clock` and `mockFetch`. Never part of a production build.
 */
export type {
  App,
  LoadAppOptions,
  LoadedApp,
  TestClient,
  TestClientOptions,
  TestSession,
} from './client.ts'
export { loadApp, testClient } from './client.ts'
export { clock, duration } from './clock.ts'
export type { ContextOptions, RouteContextOptions, TestContext } from './context.ts'
export { createContext, memoryFiles, memorySession } from './context.ts'
export type { MockAnswer, MockedFetch, MockMatch, MockRoutes } from './fetch.ts'
export { mockFetch } from './fetch.ts'
export type { ContextJobs, HasJobs, JobRun, SentJob, SentJobs } from './jobs.ts'
export { runJobs } from './jobs.ts'
export type { PluginConformanceOptions } from './plugin.ts'
export { pluginConformance } from './plugin.ts'
export type { Queries, Rendered } from './render.ts'
export { cleanup, html, hydrate, render, user, within } from './render.ts'
export type { TestStoreOptions } from './store.ts'
export { testStore } from './store.ts'
