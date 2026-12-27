# Oddsplug API (`oddsplug_server`)

## Node version

The API runs on **Node 24** (`node:24.24.0-alpine` in the Dockerfile, Node 24 on Namecheap).

**Node 26 is blocked:** `jsonwebtoken` and `web-push` (and `google-auth-library`) load
`buffer-equal-constant-time`, which needs `buffer.SlowBuffer`, and Node 26 removed it. The API then
crashes at start (`Cannot read properties of undefined (reading 'prototype')`). There is no fixed
release yet; do not patch or override that package. Move to Node 26 once these libraries no longer use it.
