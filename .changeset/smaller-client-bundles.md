---
"sendwich": patch
---

`sendwich/client` no longer bundles Effect Schema, so an app that imports `httpUpload` ships about 14 KB less gzipped JavaScript, and one that imports `s3Upload` about 13 KB less. `sendwich/server` still parses every request with Schema.

The `TypeError` for an invalid option changed. It now names the option and says what to pass, such as `sendwich s3Upload option key is not a function. Pass a function that returns each file's object key.` in place of `sendwich s3Upload options are not valid: Expected a function` followed by `at ["key"]`. Options of the wrong type that TypeScript already rejects, such as a `retry` that is not an object, are no longer checked at runtime.

When an `s3Handler` route refuses an upload as `forbidden` or `bad_input`, `error.data` now holds the route's whole reply body.
