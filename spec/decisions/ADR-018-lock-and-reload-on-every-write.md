# ADR-018: Lock and Reload on Every Write; Remove the HTTP and MCP Servers

Date: 2026-12-21

## Status

Accepted (issue #135). Once implemented, ADR-005, 008, 009, 010 and 017 become "Superseded by ADR-018", each in the step that removes its subject.

## Context

Every process keeps its own copy of `library.json` and saves the whole copy, so whoever saves last removes the others' changes: of 8 parallel `ref update` runs that report success, 2 to 8 survive (#135).

Changes by editors and sync clients are lost in the same way. Simultaneous `attach add` on one reference can lose entries, because the new list is built from an old read. A change that could not be saved is written later (#133).

The optional HTTP server hides part of this, but MCP does not use it, and it saves only about 0.3 s per command:

| 7,760 references, 23 MB, median | `show` | `search` | `update` |
|---|---|---|---|
| With server | 0.33 s | 0.58 s | |
| Without | 0.60 s | 0.85 s | |
| Without, 2 / 4 / 8 times as many | 0.89 / 1.47 / 2.61 s | 1.28 / 2.22 / 4.28 s | 1.21 / 2.12 / 3.85 s |

## Decision

1. **Every write runs under one short lock per library** and starts from the current file.
2. **The HTTP server and the MCP server are removed.** Every `ref` process runs one command and ends.

### 1. The steps of a write

1. Take the lock.
2. Read the file. If its hash differs from the content in memory, replace the memory.
3. Apply the change to a draft, then validate it. If nothing changed, stop here.
4. Back up the file.
5. Write and sync a temporary file beside the library's real path, with the library's mode and owner.
6. Read the library again. If its hash differs from step 2, or its inode, size, mtime or ctime differ before and after this read, delete the temporary file and go back to step 2 (at most 5 times, then fail).
7. Rename the temporary file. If Windows refuses this (`EPERM`, `EBUSY`), go back to step 6, for at most 2 s. Only now does the draft become the content in memory.
8. Release the lock.

Size and time alone can stay the same after a sync, hence the hash. An unreadable file, or a missing one that this process has loaded or that has backups, is retried for 2 s without the lock, as a sync client may be replacing it. Then the command fails and names the backups; it never replaces the file. A missing library without backups is new and is created at once. Temporary files older than a day, left by killed processes, are deleted.

### 2. Lock

An open `BEGIN IMMEDIATE` transaction on an empty SQLite file, through `node:sqlite` or, in the single binary, `bun:sqlite`. The OS releases it when the process ends for any reason, so no lock is ever judged stale or taken over.

| Topic | Rule |
|---|---|
| Place | `<account home>/.reference-manager/locks/`. Other files there may come from old versions and are not touched |
| Account home | Independent of `HOME`, or two processes could use different locks. Node: `os.userInfo().homedir`. Bun takes both name and home from the environment, so the binary asks the system (4 ms), see below |
| Override | `REFERENCE_MANAGER_LOCK_DIR`. **Set in only one process, it silently removes the protection** |
| File | One of 256, chosen by the hash of the library's real path in NFC and lower case. Sharing one only means waiting. Resolved again for each write |
| New library | Created as `[]`, only if absent, before its path is resolved: written to a temporary file and hard-linked to its name, so that it is never seen empty. Without hard links, it is created directly. A symbolic link to a missing file is refused. Reading never creates it |
| Waiting | Retry every 10–30 ms. Say so after 2 s and then every 10 s; fail after 30 s in which the lock did not change hands. PID, start time and a value that is new for each acquisition are in a file beside the lock. The PID is for messages only, as it can be out of date. A process pauses for up to 30 ms before it takes the same lock again, so that others get a turn. An interruption (Ctrl+C) ends the waiting, and the change is not made |
| Handling | Once taken, change something in the transaction (never committed): SQLite opens a file that can only be read without an error, and then excludes nobody. Keep the database object referenced, or garbage collection drops the lock. Never open the file in another way or delete it |

**Account home in the binary**: `/bin/sh`, started with a fixed `PATH` and nothing else in its environment, runs `id -un` (the name that belongs to the user id, never `USER`) and expands `~<name>`. The name must match `[A-Za-z_][A-Za-z0-9_.@-]*`, as it is not quoted, and the result must be an absolute path. `HOME` is used only if the user id has no account, as in some containers; Node does the same when `os.userInfo()` finds none. In every other case, writing fails and names `REFERENCE_MANAGER_LOCK_DIR`: a silent fallback would mean two different locks. On Windows, the binary calls `GetUserProfileDirectoryW` through `bun:ffi`, as Node does, because Bun believes `USERPROFILE`.

**Node versions**: `>=22.13 <23 || >=23.4`, which have `node:sqlite` without a flag. Its experimental warning is suppressed. Without a usable lock (module missing, directory not writable, no file locks there), reading works, and writing fails with the directory and the variable in the message.

### 3. Changes

`Library.write(change)` is the only way to write. `change` gets the draft, which has `add`, `update` and `remove`. It is **synchronous**, so it cannot wait for anything, and it may run more than once.

| Operation | In `change` |
|---|---|
| `add` | Find duplicates and assign ids, both through an index built once. Importing happens before |
| `update`, `tags+=`, `deprecate` | Compute the new value; repeat the target and cycle checks |
| `attach add`, `detach`, `sync`, `fulltext` | Add, rename or remove entries of the current list. `attach open` creates an empty list only if there is still none |
| `check` | Set only `custom.check`, for all results in one write |
| `edit`, `check --fix` | Set only the fields the user changed; tags and notes are added as in `tags+=`. If a field no longer has the value the user was shown, leave that reference alone and say so |

References are found again by UUID, or by id if the file has no UUID for them. A UUID or id that occurs twice is refused, as in #137. Two changes to different fields both stay; for the same field the later command wins, except as above. An update of a removed reference fails; a changed reference can still be removed.

**Commands that wait** (search TUI and other prompts, `edit`, `check --fix`, `attach open`, network requests) hold no lock meanwhile. What they show may be old; what they write is computed from the current file, so nothing needs to watch it. Edited text that cannot be saved is kept and its path printed. Writes within a process run one after another. A command with several writes says which were saved.

### 4. Attachment files

Copying and checking happen without the lock. Under it there are only renames in the reference's folder, limited to 5 s, so that a cloud drive that does not answer cannot block all writing. A rename cannot be cancelled: after a time-out the command touches no more files, ends, and reports the result as unknown.

| File operation | Order |
|---|---|
| Add | Copy to a temporary name; under the lock: check the list, rename, save. If saving fails, remove the new file. An unrecorded file of that name is refused without `--force`; with it, "Replace" applies |
| Replace (`--force`) | Copy to a temporary name; under the lock: save, then rename over the old file. If that rename fails, report a failure; the old file stays, and the new one is kept beside it with its path printed |
| Rename (`sync`) | Create the new name as a link or copy, only if it is free, save, remove the old name. If both names are the same file (only the case differs), rename and save |
| `--move` | Delete the source last, after the save **and** the rename. If the source is the destination file itself, copy, rename and delete nothing |
| `detach --remove-files`, `remove` | Save and release. Make the checks of #137. Take the lock again: if the library is unchanged since the checks, rename the files aside, release, delete. Otherwise check again, up to 3 times, then keep and report them |

A crash can leave an extra file, never a reference without its file. `attach sync` ignores temporary and set-aside names; those older than a day are deleted. If the folder disappears during a copy because of a parallel `remove`, it is created again.

Notes from step 5 (how the implementation differs from the table; the decision is unchanged):

- Rename (`sync`): the old name is removed under the lock, together with the other renames. Before that, sync checks under the lock that each file is still the one it listed without the lock: a file to rename or record must not have been recorded, replaced or deleted meanwhile, and a missing file must still be missing. The new names must still be free in the folder and in the list, also in names that differ only in letter case or Unicode form (#200). Otherwise it changes nothing and asks the user to run it again.
- `detach --remove-files`: if the list records one of the detached names again by the time of the second lock, all the detached files are kept, not only that one.
- `fulltext detach --remove-files` does not pass the paths of the library and its backups to the checks of #137. Only `fulltext.pdf` and `fulltext.md` can be deleted there, so the risk is low; passing the paths is left for later.

### 5. What is removed

| | Goes |
|---|---|
| HTTP server | `ref server`, `src/server/`, `server-client`, `server-detection`, `server-daemon` and `spawn-args` in `src/cli/`, the server path in `completion.ts`, the `server` entry in `vite.config.ts`, `hono`, `@hono/node-server` |
| MCP server | `ref mcp`, `src/mcp/`, `manifest.json`, `.mcpbignore`, the `manifest.json` and `.mcpb` steps in `release.yml`, `@modelcontextprotocol/sdk` |
| Used only by them | `src/features/file-watcher/`, `chokidar`, `@types/chokidar`, collecting warnings and their response header |
| Settings | `server.*`, `watch.*`, `mcp.*`, `REFERENCE_MANAGER_MCP_DEFAULT_LIMIT`. Ignored without an error if still present, whatever their value. `ref config set` says that the key was removed; `unset` works |
| Abstractions | `ILibrary`, `ILibraryOperations`, `ExecutionContext.mode`: one implementation is left. Operations take `Library` (note from step 3b: as `LibraryAccess`, a `Pick` of its `find`, `getAll` and `write`, so that commands can still pass them `OperationsLibrary`). The class `OperationsLibrary` stays, so commands and their tests hardly change |
| Tests | Those that start a server, in `*.e2e.test.ts` and `test-fixtures/*.sh`. Their checks that are not about a server stay |
| Public API | `FileWatcher`, and `save`, `reload`, `add`, `update`, `remove` of `Library`, which keeps loading, reading and `write()` |

About 13,000 lines including tests; production packages go from 221 to 133. **To keep**: `.mcp.json` (a development tool), `reportWarning()`, the release step in `release.yml` (`release-binary.yml` waits for it), and `mcp` and `server` among the quiet commands of the update notifier.

**Notice for users**

- `ref mcp` and `ref server …` stay until 1.0 as hidden commands, also hidden from shell completion. They say on stderr only what replaces them (an MCP client reads stdout) and exit with 1. `ref mcp`: remove the entry or extension from the client; an agent with a terminal runs `ref` directly. `ref server`: names the PID in the old portfile if that process exists, but does not end it, as PIDs are reused.
- The first write of an account, unless to a library just created, says once: end MCP clients, extensions and servers that run a version without the lock. A marker in the lock directory records it.
- CHANGELOG and README: run `ref server stop` **before** upgrading, uninstall the Claude Desktop extension (an installed file does not update itself), and do not pin an old version to keep `ref mcp`. Agents with a terminal use the CLI directly; the MCP setup sections are replaced by that.

### 6. What is guaranteed

> A change reported as saved is not removed by another `ref` process, if every process that writes the library has the lock (the first version released after step 5, or later), runs under the same user account of the same operating system, and uses the same lock directory.

| Outside the guarantee | What happens |
|---|---|
| **A version without the lock still running**, above all an MCP server from an extension or a pinned version | We keep its saved changes. It can overwrite ours, and we cannot detect it. An old HTTP server writes only when an old client asks it to |
| Editors, sync clients, WSL together with Windows, other accounts | A change is lost if it lands between the last look at the file and the rename. This gap is small, but cannot be closed |
| Paths to one file that do not resolve to the same one (bind mounts, `subst`, UNC, 8.3 names); containers that do not share the lock directory and the kernel | The same: different locks |
| Two PCs writing before the sync is complete | The sync client decides, often with a conflict copy |

### 7. Related issues

- **#133** is solved by the draft (steps 3 and 7 of a write).
- **#136**: looking before saving, keeping both changes, stopping at a damaged file and backing up external content are solved; applying the change again replaces the merge. #136 shrinks to conflict copies made by sync clients; `threeWayMerge()` stays, unused, until that is decided. The merge, `--prefer` and conflict files, never connected, leave `write-safety.md`. Decided in ADR-019.
- **#115, #116** concern only MCP and are closed with step 2.

### 8. Implementation steps

One PR each, with its specs, READMEs and shell completion.

| # | Step | Accepted when |
|---|---|---|
| 1 | Lock module, Node versions (CI adds 22.13.0), `node:sqlite` and `bun:sqlite` as externals in `vite.config.ts`. All tests, `test-fixtures/*.sh` and `vitest.isolation.ts` set `REFERENCE_MANAGER_LOCK_DIR` | 8 processes × 50 rounds: exactly one holder; also Node with Bun. Free after SIGKILL, held after forced garbage collection. Node and the binary choose the same directory with `HOME` and `USER` changed and unset (Windows: `USERPROFILE`, `USERNAME`); an unusable name fails. Linux, Windows, macOS, with the Bun version that builds the releases (now 1.3.10; CI has none) |
| 2 | Remove MCP. Independent of step 1; whichever comes second regenerates `package-lock.json` | `ref mcp` writes only to stderr. Old `mcp.*` settings do no harm |
| 3a | `Library.write()` for all writes. `add` finds duplicates and ids under the lock, through the index. Commands and shell completion never contact a server; `ref server` is only its notice. Closes #133 | **8 of 8 in the #135 test**, also on Windows. Two simultaneous `add` of one DOI: one reference. **1,000 references added to 7,700: lock held under 1 s**, same duplicates as today. An external change just before a write survives 20 of 20. Failed save, then another write: as #133 expects. Mode, owner and symlink of the library stay. The CLI's handlers for SIGINT and SIGTERM both abort the `signal` of the lock: after either one, a waiting command ends and writes nothing. Nothing in `src/server/` or the client can be reached from the CLI |
| 3b | Delete what can no longer be reached: server, client, watcher, settings, dependencies, old methods of `Library`, `ILibrary` | Deletions only. Old `server.*` and `watch.*` settings do no harm |
| 4 | Remaining changes computed under the lock (section 3) | Three simultaneous `attach add` or `tags+=`: all recorded, 20 of 20. `attach add` during `check --all` stays. `check --fix` marks and supersedes in one write. `edit` reports a conflict and keeps the text |
| 5 | Attachment files (section 4) | Remove one reference while another starts using the folder: no file in use deleted, 50 of 50. A save or rename that fails, for each row of the table: no file lost. `--move --force` on the attachment itself: file unchanged. A folder that does not answer: others can write |

**No step makes `main` less safe.** MCP was never coordinated with anything, so step 2 loses nothing. The server protects parallel commands today, so 3a replaces it by the lock in one PR. With 3a alone:

- No server of this version can run. The CLI contacts or starts one in three places: command context, shell completion, `ref server`. With these cut in a copy of the code, and MCP removed, none of the 30 files concerned could be reached from the CLI. The old methods of `Library` stay until 3b only so that this unused code compiles.
- `add` must move under the lock here, not in step 4: a server does the duplicate search and the insertion of a request in one go, so two parallel `add` through it practically never create a duplicate today.
- New attachment lists and `tags+=` are still computed from an earlier read until step 4, as they are today with a server too.

**From step 2 on, nothing is released from `main` until step 5 is done**, so users meet one breaking release with one migration. An urgent fix would branch from the last release.

## Rationale

1. **Safe without coordination.** No process has to find, start, stop or ask another, and external changes are covered too.
2. **The price is small**, see Context. If libraries outgrow this, an index file for reading can follow.
3. **MCP needs a long-running writer, a watcher and its own distribution** for one group: people on Claude Desktop without a terminal (ADR-017).

### Prototype results

Not committed; details are in the description of PR #138. Linux, 7,700 references (15 MB).

- All writes of 8 parallel processes were kept, and none was lost when lock holders were killed.
- Changes by another program during continuous writing (stress test), lost: 36 of 138 with "check, then `write-file-atomic`", 12 of 139 without the comparison of inode, size and times in step 6, 0 of 145 as specified. The review lost 1 of 66 with the specified steps: the gap is smaller, not closed.
- Adding 1,000 references holds the lock for 0.29 s, with the same duplicates as today's search, which takes 20 s.
- Node, a Bun script and a Bun binary (1.3.14) choose the same directory with `HOME`, `USER` and `PATH` changed or unset, for three accounts and for a user id without an account.
- In review, a small model of section 4 (add, replace, detach; 65 rounds, processes killed at random) never lost a recorded file.

| One write, without 0.7 s to start the CLI | Lock held | 1 process | 8 at once |
|---|---|---|---|
| ext4 | 0.16–0.29 s | 0.4 s | 2.9 s |
| `/mnt/c` from WSL | 0.51 s | 0.8 s | 6.5 s |

**Not verified**: section 4 beyond that model, Windows and macOS themselves (including the account home in the binary), network homes, real sync clients, sleep, power failure.

## Consequences

**Positive**: confirmed changes stay, within the limits of section 6, without any configuration. Less code, fewer dependencies, no background process.

**Negative**:

- People who use `ref` only through Claude Desktop lose it. Agents with a terminal use the CLI.
- Commands take about 0.3 s longer for those who ran a server. Parallel writes wait for each other.
- Node 22.0–22.12 and 23.0–23.3 are no longer supported.
- A sandbox that cannot write to the account's home, and the binary with an unusual login name, need `REFERENCE_MANAGER_LOCK_DIR`.

## Alternatives Considered

| Option | Why rejected |
|---|---|
| A. One server does all writes (first draft) | Writes from memory, so external changes are lost more easily. Needs discovery, draining and replacement |
| B. Keep a server for reading | Saves 0.3 s; costs a life cycle and 310–380 MB of memory |
| C. Lock file created with `O_EXCL` | Stays after a crash. PIDs are reused, and a suspended owner writes on after a takeover |
| D. Native lock package | A native module in five binaries. `fs-native-extensions` is the fallback if `node:sqlite` proves unusable |
| E. Lock file beside the library | Would be synced; file locks on network and WSL mounts are unreliable |

## Open Questions

1. **Release the present `main` once before step 1?** Recommended: yes. It has fixes against data loss that users do not have yet, such as backups before each write (#124), serialized saves (#132) and attachments of removed references (#137). Otherwise they wait for all steps. It can also announce the removal.

## References

- Issues #115, #116, #133, #134, #135, #136; PR #137; reviews of PR #138
- [Node.js: SQLite](https://nodejs.org/docs/latest-v22.x/api/sqlite.html)
- [SQLite: File Locking and Concurrency](https://www.sqlite.org/lockingv3.html), [How To Corrupt](https://www.sqlite.org/howtocorrupt.html)
