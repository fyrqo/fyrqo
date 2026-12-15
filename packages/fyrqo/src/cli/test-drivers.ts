/**
 * `fyrqo/test/drivers` (RFC 0023): the checks a data driver or a `PubSub` adapter passes to behave as the built-in
 * ones do. Any test runner: `for (const c of databaseConformance(() => myDb())) test(c.name, c.run)`. No other part
 * of `fyrqo/test` is loaded, so a driver package tests itself on any runtime.
 */
export {
  type ConformanceCheck,
  databaseConformance,
  fileStoreConformance,
  type KvConformanceOptions,
  kvConformance,
  type Make,
  type PubSubConformanceOptions,
  pubsubConformance,
} from '#data/conformance'
