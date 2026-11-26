# Security policy

## Report a vulnerability

Report a vulnerability privately, through GitHub's private vulnerability reporting: open the repository's **Security** tab and select **Report a vulnerability**. Do not open a public issue, pull request or discussion for it.

Include the sendwich version, the entry you use, and the steps or a minimal app that shows the problem. The conversation, the fix and the advisory stay in that private report until a release ships the fix.

## What is sensitive

The most sensitive code is the server side of `s3Upload`: the `s3Handler` route from `sendwich/server`. It signs S3 requests with the bucket's credentials, and it issues and checks the signed, expiring grant that limits each file to the owner, key, size and type the route allowed. A way to make the route presign a request outside a grant, accept a forged or expired grant, or confirm an upload that does not match its grant is a vulnerability. So is a way to read the route's secret or the bucket credentials through it.

`sendwich/client` checks restrictions such as `accept` and `maxSize` in the browser only to save a request. The app's backend is the authority, so a way to get past a client-side restriction is not a vulnerability by itself.

## Supported versions

Only the latest release gets security fixes.
