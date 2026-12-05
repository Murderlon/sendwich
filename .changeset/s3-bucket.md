---
"sendwich": minor
---

Manage stored files without a second S3 client. `s3Bucket({ endpoint, region, credentials })` from `sendwich/server` makes a bucket that every `s3Handler` route shares. `bucket.url(key, { download })` signs a read that saves the file under the name you pass, and `bucket.remove(keys)` deletes one key or many. `onUploaded`'s `object.name` and `verify`'s `name` now hold the file name the browser sent.

Breaking changes:

- `s3Handler` takes only a bucket made by `s3Bucket`. Plain `{ endpoint, region, credentials }` throws a `TypeError`. To migrate, wrap the settings: `bucket: s3Bucket({ endpoint, region, credentials })`.
- `route.url` and the `url` argument of `onUploaded` are gone. Call `bucket.url` instead.
- The type `S3Bucket` now names the bucket that `s3Bucket` returns. The settings type is `S3BucketOptions`.
- `StoredObject` and `VerifiedUpload` have a required `name`, so a value you build by hand in a test needs one.
- `bucket.remove` needs `s3:DeleteObject` on the credentials.
- Uploads that started on 0.1.0 and finish after the upgrade start again from the beginning, because their grants carry no file name.
