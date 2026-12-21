# ADR-018: Lock and Reload on Every Write; Remove the HTTP and MCP Servers

Date: 2026-12-21

## Status

Proposed (issue #135). Once implemented, ADR-005, 008, 009, 010 and 017 become "Superseded by ADR-018", each in the step that removes its subject.

## Context

Every process keeps its own copy of `library.json` and saves the whole copy, so whoever saves last removes the others' changes: of 8 parallel `ref update` runs that report success, 2 to 8 survive (#135).

Long-running processes also overwrite changes made by editors and sync clients. Some commands build a new value from an old read, so simultaneous `attach add` on one reference can lose entries. A change that could not be saved stays in memory and is written later (#133).

The optional HTTP server hides part of this, but MCP does not use it, and it saves only about 0.3 s per command:

| 7,760 references, 23 MB, median | `show` | `search` | `update` |
|---|---|---|---|
| With server | 0.33 s | 0.58 s | |
| Without | 0.60 s | 0.85 s | |
| Without, 2 / 4 / 8 times as many | 0.89 / 1.47 / 2.61 s | 1.28 / 2.22 / 4.28 s | 1.21 / 2.12 / 3.85 s |

## Decision

1. **Every write runs under one short lock per library** and starts from the current file.
2. **The HTTP server and the MCP server are removed.** Every `ref` process runs one command, works on the file itself, and ends.

### 1. The steps of a write

1. Take the lock.
2. Read the file. If its hash differs from the content in memory, replace the memory.
3. Apply the change to a draft, then validate it. If nothing changed, stop here.
4. Back up the file.
5. Write and sync a temporary file beside the library.
6. Read the library again. If its hash differs from step 2, or its inode, size, mtime or ctime differ before and after this read, delete the temporary file and go back to step 2 (at most 5 times, then fail).
7. Rename the temporary file. Only now does the draft become the content in memory.
8. Release the lock.

Size and time alone can stay the same after a sync, hence the hash. A file that is missing or unreadable is retried for 2 s without the lock, then the command fails; it is never replaced. Temporary files older than a day, left by killed processes, are deleted.

### 2. Lock

An open `BEGIN IMMEDIATE` transaction on an empty SQLite file, through `node:sqlite` or, in the single binary, `bun:sqlite`. The OS releases it when the process ends for any reason, so no lock is ever judged stale or taken over.

| Topic | Rule |
|---|---|
| Place | `<account home>/.reference-manager/locks/`. Other files there may come from old versions and are not touched |
| Account home | Independent of `HOME`, or two processes could use different locks. Node: `os.userInfo().homedir`. Bun returns `$HOME` there, so on Linux and macOS the binary lets `/bin/sh` expand `~<login name>` (3 ms). Account without a home (some containers): `HOME` |
| Override | `REFERENCE_MANAGER_LOCK_DIR`, for tests, sandboxes and containers. **Set in only one process, it silently removes the protection** |
| File | One of 256, chosen by the hash of the library's real path in NFC and lower case. Sharing one only means waiting. Resolved again for each write |
| New library | Created as `[]`, only if absent, before its path is resolved. Reading never creates it. If a backup for the path exists, warn: the drive may not be connected |
| Waiting | Retry every 10–30 ms. Say so after 2 s; fail after 30 s with the same holder. Its PID and start time are in a file beside the lock, for messages only, as they can be out of date |
| Handling | Keep the database object referenced, or garbage collection drops the lock. Never open the file in another way or delete it |

**Node versions**: `>=22.13 <23 || >=23.4`, which have `node:sqlite` without a flag. Its experimental warning is suppressed. Without a usable lock (module missing, directory not writable, no file locks there), reading works, and writing fails with the directory and the variable in the message.

### 3. Changes

`Library.write(change)` is the only way to write. `change` gets the draft, which has `add`, `update` and `remove`. It is **synchronous**, so it cannot wait for the network, a prompt or an editor, and it may run more than once.

| Operation | In `change` |
|---|---|
| `add` | Find duplicates and assign ids, both through an index built once. Importing happens before |
| `update`, `tags+=`, `deprecate` | Compute the new value; repeat the target and cycle checks |
| `attach add`, `detach`, `sync`, `fulltext` | Add, rename or remove entries of the current list. `attach open` creates an empty list only if there is still none |
| `check` | Set only `custom.check`, for all results in one write |
| `edit`, `check --fix` | Set only the fields the user changed; tags and notes are added as in `tags+=`. If a field no longer has the value the user was shown, leave that reference alone and say so |

References are found again by UUID, or by id if the file has no UUID for them. A UUID or id that occurs twice is refused, as in #137. Two changes to different fields both stay; for the same field the later command wins, except as above. An update of a removed reference fails; a removal also removes a reference that has changed (it is in the backup).

**Commands that wait** (search TUI and other prompts, `edit`, `check --fix`, `attach open`, network requests) hold no lock meanwhile. What they show may be old; what they write is computed from the current file, so nothing needs to watch it. Edited text that cannot be saved is kept and its path printed. Writes within a process run one after another. A command with several writes says which were saved.

### 4. Attachment files

Copying and checking happen without the lock. Under it there are only renames in the reference's folder, limited to 5 s, so that a cloud drive that does not answer cannot block all writing.

| File operation | Order |
|---|---|
| Add | Copy to a temporary name; under the lock: check the list, rename, save. An unrecorded file of that name is not overwritten without `--force`. If saving fails, remove the new file |
| Replace (`--force`) | Copy to a temporary name; under the lock: save, then rename over the old file |
| Rename (`sync`) | Create the new name as a link or copy, save, remove the old name |
| `--move` | Delete the source after the save |
| `detach --remove-files`, `remove` | Save and release. Make the checks of #137. Take the lock again: if the library is unchanged since the checks, rename the files aside, release, delete. Otherwise check again, up to 3 times, then keep and report them |

A crash can leave an extra file, never a reference without its file.

### 5. What is removed

| | Goes |
|---|---|
| HTTP server | `ref server`, `src/server/`, client, detection, daemon, portfile, `hono` |
| MCP server | `ref mcp`, `src/mcp/`, `manifest.json`, `.mcpbignore`, the `.mcpb` steps in `release.yml`, `@modelcontextprotocol/sdk` |
| Used only by them | `src/features/file-watcher/`, `chokidar`, the warnings response header |
| Settings | `server.*`, `watch.*`, `mcp.*`, `REFERENCE_MANAGER_MCP_DEFAULT_LIMIT`. If still present, they are ignored without an error, whatever their value. `ref config set` says that the key was removed; `unset` works |
| Abstractions | `ILibrary`, `ILibraryOperations`, `ExecutionContext.mode`: one implementation is left. Operations take `Library`. The class `OperationsLibrary` stays as what commands call, so commands and their tests hardly change |
| Public API | `FileWatcher`, and `save`, `reload`, `add`, `update`, `remove` of `Library`, which keeps loading, reading and `write()` |

About 13,000 lines including tests; production packages go from 221 to 133. Specs, both READMEs and shell completion follow.

**Notice for users**

- `ref mcp` and `ref server …` stay as hidden commands that say on stderr what replaces them and exit with 1. `ref mcp`: remove the entry or extension from the client; an agent with a terminal runs `ref` directly. `ref server`: names the PID in the old portfile if that process exists, but does not end it, as PIDs are reused.
- The first write of an account, unless to a library just created, says once: end MCP clients, extensions and servers that run an older version. A marker in the lock directory records it.
- CHANGELOG and README: run `ref server stop` **before** upgrading, uninstall the Claude Desktop extension (an installed file does not update itself), and do not pin an old version to keep `ref mcp`.

### 6. What is guaranteed

> A change reported as saved is not removed by another `ref` process, if every process that writes the library is newer than 0.36.1, runs under the same user account of the same operating system, and uses the same lock directory. A later command may of course change the same field again or remove the reference.

| Outside the guarantee | What happens |
|---|---|
| **0.36.1 or earlier still running**, above all an MCP server from an extension or a pinned version | We keep its saved changes. It can overwrite ours, and we cannot detect it. An old HTTP server writes only when an old client asks it to |
| Editors, sync clients, WSL together with Windows, other accounts | A change is lost only if it lands between the last look at the file and the rename |
| Paths to one file that do not resolve to the same one (bind mounts, `subst`, UNC, 8.3 names); containers that do not share the lock directory and the kernel | The same: different locks |
| Two PCs writing before the sync is complete | The sync client decides, often with a conflict copy |

### 7. Related issues

- **#133** is solved by step 7 of a write.
- **#136**: looking before saving, keeping both changes, stopping at a damaged file and backing up external content are solved; applying the change again replaces the merge. #136 shrinks to conflict copies made by sync clients; `threeWayMerge()` stays, unused, until that is decided. The merge, `--prefer` and conflict files, never connected, leave `write-safety.md`.
- **#115, #116** concern only MCP and are closed with step 2.

### 8. Implementation steps

One PR each; every one updates its specs.

| # | Step | Accepted when |
|---|---|---|
| 1 | Lock module, Node versions (CI adds 22.13.0). Tests, `test-fixtures/*.sh` and `vitest.isolation.ts` set `REFERENCE_MANAGER_LOCK_DIR` | 8 processes × 50 rounds: exactly one holder; also Node with Bun. Free after SIGKILL, held after forced garbage collection. Node and the binary choose the same directory with `HOME` (Windows: `USERPROFILE`) changed. Linux, Windows, macOS |
| 2 | Remove MCP | `ref mcp` explains itself. Old `mcp.*` settings do no harm |
| 3 | `Library.write()` for all writes, and remove the HTTP server and file watcher. Notices. Closes #133 | **8 of 8 in the #135 test**, also on Windows, where a rename refused with `EPERM` or `EBUSY` is retried. An external change just before a write survives 20 of 20. Failed save, then another write: as #133 expects |
| 4 | Changes computed under the lock (section 3) | Three simultaneous `attach add` or `tags+=`: all recorded, 20 of 20. `attach add` during `check --all` stays. **1,000 references added to 7,700: lock held under 1 s**, same duplicates as today. `edit` reports a conflict and keeps the text |
| 5 | Attachment files (section 4) | Remove one reference while another starts using the folder: no file in use deleted, 50 of 50. A save that fails, for each row of the table: no file lost. A folder that does not answer: others can write |

**No step makes `main` less safe.** MCP was never coordinated with anything, so step 2 loses nothing. The server does protect parallel commands today, so it goes in the PR that brings the lock, as a commit of its own. Earlier would leave a gap; later would mean porting its routes and client to `write()` only to delete them.

**Nothing is released before step 5**, so users meet one breaking release with one migration.

## Rationale

1. **Safe without coordination.** Nothing has to be found, started, stopped or asked, and external changes are covered too.
2. **The price is small**: about 0.3 s per command for those who ran a server. If libraries outgrow this, an index file for reading can follow.
3. **MCP needs a long-running writer, a watcher and a distribution of its own** for one group: people on Claude Desktop without a terminal (ADR-017).

### Prototype results

Not committed; it uses the project's parser, validation, backup and duplicate search. Linux, Node 24, 7,700 references (15 MB) unless noted.

| Test | Result |
|---|---|
| 8 processes at once, different references | 48 of 48 kept; 96 of 96 with an earlier order of steps |
| Three `attach add` at once on one reference, 200 references | All recorded, 10 of 10 (earlier order: 20 of 20) |
| Lock alone: 8 processes, 150 rounds, Node, Bun and both | Exactly one holder each time |
| SIGKILL of the lock holder, 1,500 references: 55 killed, 57 confirmed writes | None lost, file always readable |
| Account home with `HOME` changed or unset: Node, Bun script, Bun binary | Same directory. Without an account, all use `HOME` |
| Adding 1,000 references, 100 of them duplicates | Lock held 0.29 s, search and ids 0.04 s of it (today's search: 20 s). Same result as today's search for 200 of 200 mixed cases |
| Another program changes the file during continuous writing (stress test), changes lost | Check, then `write-file-atomic`: 36 of 138. Steps 5–7 without `stat`: 12 of 139. **As specified: 0 of 145** |

| One write, without 0.7 s to start the CLI | Lock held | 1 process | 8 at once |
|---|---|---|---|
| ext4 | 0.16–0.29 s | 0.4 s | 2.9 s |
| `/mnt/c` from WSL | 0.51 s | 0.8 s | 6.5 s |

**Not verified**: section 4, Windows and macOS themselves (including the account home in Bun on Windows), network homes, real sync clients, sleep, power failure.

## Consequences

### Positive

- Confirmed changes stay, within the limits of section 6, without any configuration.
- Less code, fewer dependencies, no background process.

### Negative

- People who use `ref` only through Claude Desktop lose it. Agents with a terminal use the CLI.
- Commands take about 0.3 s longer without a server, and parallel writes wait for each other.
- Node 22.0–22.12 and 23.0–23.3 are no longer supported.
- A sandbox that cannot write to the account's home needs `REFERENCE_MANAGER_LOCK_DIR`.

## Alternatives Considered

| Option | Why rejected |
|---|---|
| A. One server does all writes (first draft) | Writes from memory, so external changes are lost more easily. Needs discovery, draining and replacement |
| B. Keep a server for reading | 0.3 s for a life cycle of its own and 310–380 MB of memory |
| C. Lock file created with `O_EXCL` | Stays after a crash. Guessing whether its owner is alive fails when PIDs are reused, and a suspended owner writes on after a takeover |
| D. Native lock package | A native module in five binaries. `fs-native-extensions` is the fallback if `node:sqlite` proves unusable |
| E. Lock file beside the library | Would be synced; file locks on network and WSL mounts are unreliable |

## Open Questions

1. **A last 0.36.x release that announces the removal?** Recommended: no. The hidden commands and the release notes do the same.
2. **How long do the hidden commands stay?** Recommended: until 1.0.

## References

- Issues #115, #116, #133, #134, #135, #136; PR #137; reviews of PR #138
- [Node.js: SQLite](https://nodejs.org/docs/latest-v22.x/api/sqlite.html)
- [SQLite: File Locking and Concurrency](https://www.sqlite.org/lockingv3.html), [How To Corrupt](https://www.sqlite.org/howtocorrupt.html)
