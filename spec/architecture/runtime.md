# Runtime & Distribution

## Node.js

- Supported versions: **`>=22.13 <23 || >=23.4`**, which have `node:sqlite` without a flag
  (see `features/library-lock.md`)
- CI runs the current 22 on Linux, Windows and macOS, and 22.13.0 on Linux

## Distribution

- Distributed as a global CLI:
  ```bash
  npm install -g reference-manager
  ```

## Server Startup Model

- `reference-manager` CLI automatically starts a local background server when needed
- Server lifecycle:
  - Auto-start on demand
  - PID and port tracked via portfile
  - Reused across CLI invocations
