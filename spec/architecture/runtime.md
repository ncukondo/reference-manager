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

## Processes

No background process: every command loads the library file, does its work and ends. Several can run at the same
time; a lock keeps their writes apart (`spec/features/library-lock.md`).
