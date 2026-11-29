---
"sendwich": patch
---

`sendwich/client` no longer bundles Effect Schema, so an app that imports `httpUpload` ships about 14 KB less gzipped JavaScript, and one that imports `s3Upload` about 13 KB less. `sendwich/server` still parses every request with Schema.

Some `TypeError` messages for invalid options changed. Each one now names the option and says what to pass, such as `key is not a function. Pass a function that returns each file's object key.` in place of `Expected a function`. The path suffix, such as `at ["key"]`, stays the same.
