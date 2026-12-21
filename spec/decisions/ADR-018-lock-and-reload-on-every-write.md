# ADR-018: Lock and Reload on Every Write

Date: 2026-12-21

## Status

Proposed (issue #135). An earlier draft made one server do all writes; see Alternatives.

## Context

Every process (CLI command, HTTP server, MCP server) keeps its own copy of `library.json` and saves the whole copy. Whoever saves last removes the others' changes: of 8 parallel `ref update` runs that report success, 2 to 8 survive (#135).

- A long-running process writes from memory, which can be seconds behind the file. An external change is then lost even without a second `ref` process.
- Some commands read a reference, build a new value and send all of it. Three simultaneous `attach add` on one reference all reported success through one server, but in 2 of 4 runs only 1 or 2 were recorded.
- A change that could not be saved stays in memory and is written later (#133).

## Decision

**Every write, in every process, runs these steps under one lock per library:**

1. Take the lock.
2. Read the file. If its hash differs from the content in memory, replace the memory.
3. Apply the change to a draft of that content, then validate the draft.
4. Back up the file.
5. Read the file again. If it has changed since step 2, go back to step 2 (at most 5 times, then fail).
6. Replace the file atomically. Only now does the draft become the content in memory.
7. Release the lock.

The server becomes an optional accelerator for reading. No data safety depends on it.

### 1. Lock

An open `BEGIN IMMEDIATE` transaction on an empty SQLite file, through `node:sqlite` or, in the single binary, `bun:sqlite`. The OS releases it when the process ends for any reason, so no lock is ever judged stale.

| Topic | Rule |
|---|---|
| Place | `<home>/.reference-manager/locks/`, where home comes from the OS account (`os.userInfo()`), not from `HOME`, `XDG_*` or `TMPDIR`. The same on all systems, outside `AppData` (which packaged Windows applications may see redirected) and outside usual sync folders. `REFERENCE_MANAGER_LOCK_DIR` overrides it for tests and containers; all processes must then use the same value |
| Name | Hash of the library's real path in NFC and lower case. Two files that differ only in case share a lock, which only makes them wait for each other |
| New library | The file is created (`[]`, only if absent) before the name is computed. Reading never creates it |
| Path | Resolved again for each write, then used for all steps. A changed symlink therefore gets its own lock |
| Waiting | Retry every 10–30 ms without blocking the process. After 2 s say who holds the lock, after 30 s fail with "Nothing was changed", the PID and the start time |
| Handling | Keep the database object referenced until release, or garbage collection drops the lock. Open the file only through SQLite, and never delete it |

There is no takeover. A suspended holder blocks writing until it continues or is ended; the message names it. Reading is not affected.

**Node versions**: `>=22.13 <23 || >=23.4`, the versions with `node:sqlite` without a flag. Its experimental warning is suppressed. If the module is missing, reading works, and writing fails with an explanation. For Claude Desktop that means turning off its built-in Node.js for MCP.

### 2. Detecting a changed file

Writes always compare the SHA-256 of the bytes. Size and time can stay the same after a sync, and reading and hashing 15 MB takes only 15 ms.

Long-running processes also `stat` the file before each read request and reload if it differs, so they see a change that the CLI has just made. The file watcher remains as an additional hint.

If the file is missing or unreadable although it was loaded before (for example during a sync), the write retries for 2 s without the lock, then fails. It never replaces such a file.

### 3. Changes

`Library` gets one way to write: `write(change)`. `change` receives the current content and is **synchronous**, so it cannot wait for the network, a prompt or an editor. It may run more than once. `add`, `update`, `remove` followed by `save()` are no longer available outside it.

| Operation | Inside the lock |
|---|---|
| `add` | Find duplicates and assign ids. Importing happens before |
| `update`, `tags+=`, `deprecate` | Compute the new value from the current reference |
| `attach`, `fulltext` | Add or remove one entry of the current list |
| `check` | Set only `custom.check`, for all results in one write |
| `edit`, `check --fix` | Set only the fields the user changed. If one of them no longer has the value the user was shown, change nothing in that reference and tell the user |

References are found again by UUID. Conflicts:

- **Different fields**: both changes stay.
- **Same field**: the later command wins, except for `edit` and `check --fix` as above. The output shows the value that was really replaced.
- **Reference removed meanwhile**: an update fails with "was removed"; it does not come back.
- **Reference changed meanwhile**: a removal still removes it. The backup has the changed version.

### 4. Attachment files

File operations that depend on the library happen in the same lock. They are local and short.

- **Adding**: copy to a temporary name beside the destination first. Under the lock, check the current list, rename, save. A crash can leave an unrecorded file, never a record without a file.
- **Removing** (#134): save the removal, then, still under the lock, check that no reference in the saved content uses the folder, and delete. If the file has changed again since the save, keep the attachments and report them. A crash leaves files, never a reference without its files.

The deletion rules of PR #137 stay; this only closes the gap between its check and the deletion.

### 5. CLI, MCP and server

- **CLI writes always run in the CLI process.** The CLI uses a server only for reading. So a write never meets a stopping server, is never "possibly saved", and needs no resending. `add` with a relative path or from stdin works the same with and without a server.
- **CLI reads** use the server if it answers, otherwise the file. `list --include-superseded` must be passed on by the server.
- **MCP** keeps its own copy, as in ADR-008. It needs no server.
- **The HTTP write routes** use the same steps. They remain for older CLIs.

Server life cycle, kept simple because an extra server is harmless:

- `auto_start` starts it in the background and does not wait. The current command reads the file itself. Nothing is started if a live server is already recorded.
- A second lock file, held while a server runs, makes a second server exit. Losing it costs memory, not data.
- `auto_stop_minutes` stops an automatically started server when no request has run for that time. It closes its listener, finishes running requests and exits. A server started by hand runs until stopped.
- The portfile gets a `version`. A server of another version is not used, and the command suggests `ref server stop`.

**Access control** is a separate task. This ADR adds no routes. As the CLI no longer writes through the server, the write routes can later be restricted or removed without affecting it.

### 6. Settings

| Existing file | Today | After |
|---|---|---|
| Nothing set | No server | The same |
| `auto_start = true` | Commands wait for a server, which never stops | Commands do not wait. The server stops after 5 idle minutes |
| … and `auto_stop_minutes = 0` | Never stops | The same |
| … and `auto_stop_minutes = 60` | Never stops | Stops after 60 idle minutes |

Only the default of `auto_stop_minutes` changes, from 0 to 5. No file is rewritten.

### 7. What is guaranteed

> A change reported as saved is not removed by another `ref` process, if every process that writes the library is newer than 0.36.1, runs under the same user account of the same operating system, and uses the same lock directory. A later command may of course change the same field again or remove the reference.

| Outside the guarantee | What happens |
|---|---|
| **`ref` 0.36.1 or earlier still running**, above all an MCP or HTTP server | We do not overwrite its saved changes. It can overwrite ours: it saves its old copy without a lock. We cannot detect this |
| Editors, sync clients, WSL together with Windows, other accounts | The same. Their change is lost only if it lands between step 5 and step 6 |
| Two PCs writing before the sync is complete | The sync client decides, often with a conflict copy |
| Power failure | Not tested |

The first write to a library with the new version prints one notice: restart MCP clients and servers that still run an older version. The missing lock file shows that it is the first.

### 8. Related issues

- **#133** is solved by step 6: a failed change never enters memory.
- **#136**: checking before saving, keeping both changes, stopping at a damaged file and backing up external content are solved. Applying the change again replaces the three-way merge, so `save` does not need `threeWayMerge()`. #136 keeps: finding and merging conflict copies made by sync clients. The gap between steps 5 and 6 cannot be closed.

### 9. Implementation steps

Each step is one PR and improves safety by itself.

| # | Step | Accepted when |
|---|---|---|
| 1 | Lock module, Node versions (also `manifest.json`, `runtime.md`; CI adds 22.13.0) | 8 processes × 50 rounds: exactly one holder. Free after SIGKILL. Still held after forced garbage collection. One name for symlink, case, NFC/NFD and new-file variants. Passes on Linux, Windows and macOS, and between Node and Bun |
| 2 | `Library.write()`; all present pairs of change and `save()` use it. Notice about old versions. Closes #133 | **Every row of the #135 table shows 8 of 8**, also with two servers and with MCP. An external change just before a write survives 20 of 20 times with the watcher off. Failed save, retry, other write: as #133 expects |
| 3 | Changes computed inside the lock; CLI writes locally | Three simultaneous `attach add`: all recorded, 20 of 20. The same for `tags+=`. `edit` reports a conflict. `add` gives the same result with and without a server |
| 4 | Attachment files under the lock, after PR #137 | Removing one reference while another starts using the folder: no file in use is deleted, 50 of 50 |
| 5 | Server: background start, idle stop, `stat` before reading, `--include-superseded` | A read right after a CLI write shows it. The server exits after the idle time. 8 parallel commands leave one server |

After step 2 the loss in #135 is gone; steps 3 and 4 cover changes to the same reference and to files. Before step 1, check the lock directory and `node:sqlite` in Claude Desktop on Windows and macOS. Each step updates its specs.

## Rationale

1. **It is safe without coordination.** Nothing has to be found, started, stopped, replaced or asked. More or fewer servers make no difference.
2. **It also protects external changes**, which a server working from memory does not.
3. **The cost is small.** Taking the lock and reading the file twice adds about 0.04 s to a write (0.2 s on `/mnt/c`).

### Prototype results

Not committed. It uses the project's own parser, validation, backup and atomic write.

| Test (Linux, Node 24) | Result |
|---|---|
| 8 processes, different references: no server (12 rounds), one server (10), two servers (10) | 96 of 96, 80 of 80, 80 of 80 kept |
| Mixed: 3 direct, 3 through a server, 2 long-running processes with 6 updates each (10 rounds) | 180 of 180 kept |
| Three `attach add` on one reference, 20 rounds | All recorded |
| External change without notification, then an update by a long-running process | Both kept, 30 of 30, half of them with unchanged size and time |
| External write between steps 3 and 5 | Kept; the change was applied again |
| Repeated SIGKILL of the lock holder: 73 killed, 39 confirmed | None lost, file always readable |
| Holder suspended, limit 1.5 s | Fails after 1.55 s and names the PID; works again after the holder is killed |
| Lock alone: 8 processes, 150 rounds, Node, Bun and both together | Exactly one holder each time |
| `node:sqlite` in Node 22.13.0 and in plain Electron 45 | Works without a flag |

Time for one write with 7,700 references (15 MB), medians, without starting the CLI (0.7 s):

| | Lock held | 1 process | 8 processes at once |
|---|---|---|---|
| ext4 | 0.28 s | 0.43 s | 3.1 s |
| `/mnt/c` (WSL, temporary folder) | 0.60 s | 0.91 s | 7.6 s |

On `/mnt/c`, changes by a Windows process were also kept, 8 of 8.

**Not verified**: deleting attachments under the lock (section 4), Windows and macOS themselves, Claude Desktop, home directories on a network, real sync clients, sleep, power failure.

## Consequences

### Positive

- Confirmed changes stay, within the limits of section 7, with no change to anyone's configuration.
- External edits survive writes by long-running processes.
- No background process by default.

### Negative

- With a server running, `ref update` takes about 1.2 s instead of 0.9 s.
- Parallel writes wait for each other.
- Node 22.0–22.12 and 23.0–23.3 are no longer supported.
- A sandbox that cannot write to the home directory cannot write the library without `REFERENCE_MANAGER_LOCK_DIR`.
- The exported `Library` class changes: `save()` gives way to `write()`.

### Neutral

- The server is worth running only for very large libraries. With 40,000 references `show` takes 0.7 s instead of 1.4 s and `search` 2.3 s instead of 3.0 s; with 7,700, `search` is no faster.

## Alternatives Considered

### Option A: One server does all writes (earlier draft)

**Why rejected**: it writes from memory, so external changes are lost more easily than today (in review, 0 of 5 survived with polling). It needs discovery, draining, resending, replacement and authentication. In return, later writes are only about 0.3 s faster.

### Option B: Lock file created with `O_EXCL`

**Why rejected**: no dependency on SQLite, but the file stays after a crash. Someone must then guess whether its owner is alive, also when locks are short: PIDs are reused, and a suspended owner continues to write after its lock was taken over.

### Option C: Native lock package

**Why rejected**: `fs-native-extensions` is maintained and safe, but it is a native module in five binaries and the Claude Desktop bundle. It is the fallback if `node:sqlite` proves unusable.

### Option D: Lock file beside the library

**Why rejected**: every process would find it, but it would be synced, and file locks on network and WSL mounts are unreliable.

### Option E: CLI writes through a running server, with a revision check

**Why rejected**: keeps the 0.3 s, but brings back resending, "possibly saved" and a second way to write each change.

## Open Questions

1. **May CLI writes bypass a running server?** Recommended: yes. It costs 0.3 s per write for users with a server and removes most of the complexity.
2. **May an automatically started server stop after 5 idle minutes by default?** Recommended: yes. `auto_stop_minutes = 0` keeps it running.
3. **Is a new directory `~/.reference-manager` acceptable?** Recommended: yes. The standard directories depend on environment variables or can be redirected.

## References

- Issues #125, #133, #134, #135, #136; PR #137; review of PR #138
- ADR-001, ADR-008, ADR-009, ADR-010
- [Node.js: SQLite](https://nodejs.org/docs/latest-v22.x/api/sqlite.html)
- [SQLite: File Locking and Concurrency](https://www.sqlite.org/lockingv3.html), [How To Corrupt](https://www.sqlite.org/howtocorrupt.html)
- [MSIX: redirected `AppData`](https://learn.microsoft.com/en-us/windows/msix/desktop/desktop-to-uwp-behind-the-scenes)
