# ADR-018: One Server per Library Does All Writes

Date: 2026-12-21

## Status

Proposed (issue #135). On acceptance it supersedes "Independent from HTTP server" in ADR-008 and Option C in ADR-010, and narrows the local mode of ADR-009.

## Context

Processes that write the same `library.json` overwrite each other: 8 parallel `ref update` runs all report success, and 2 to 8 of the changes survive (#135). The causes:

- With `auto_start`, parallel commands each start a server.
- There is one portfile for all libraries, in the temporary directory. If it names another library, the CLI writes directly. Temporary directories also differ between environments and get cleaned.
- MCP always writes directly.
- `server.auto_stop_minutes` exists but nothing uses it.

The maintainer has decided (#135): one server per library; CLI and MCP write through it and never fall back silently; the server is resident or stops when idle, by configuration; an explicit exception allows direct writing under the same lock; an outdated server is replaced.

### Measurements

Linux (WSL2, ext4), Node 24, 7,700 references (15 MB), medians:

| | No server | Server running | Server started by the command |
|---|---|---|---|
| `ref search` | 1.2 s | 1.25 s | – |
| `ref update` | 1.2 s | 0.9 s | 1.95 s |

About 0.7 s of each is loading the CLI. Reading and indexing the file takes 0.15 s. An idle server uses 310–380 MB and no measurable CPU.

### A single server is not enough

Two more problems appeared when testing the current server:

- **Changes composed by the client.** `attach add` reads a reference, builds the new attachment list and sends all of it. Three simultaneous `attach add` on one reference all reported success, but in 2 of 4 runs only 1 or 2 were recorded.
- **Server and local results differ.** Through a server, `ref add <relative path>` looks in the server's working directory, `ref add` from stdin fails (MCP `add` sends its input the same way), and `list --include-superseded` has no effect. These must be fixed before the server becomes the default.

## Decision

**The server owns `library.json` and nothing else.** Network requests, input files, attachments, converters, editors and citation settings stay in the client.

### 1. Lock

The server holds an operating-system lock for its whole life: an open `BEGIN IMMEDIATE` transaction on an empty SQLite file. It uses the built-in `node:sqlite`, or `bun:sqlite` in the single binary (Bun 1.3.14 has no `node:sqlite`). No dependency is added, but the minimum Node version becomes 22.13, the first without a flag for `node:sqlite`.

- **Recovery**: the OS releases the lock when the process ends, for any reason. No lock is ever judged stale, so there is nothing to steal. A PID is only a hint for messages and waiting, so a reused one cannot cause a second writer.
- **Never delete the lock file.** A new file would be a second lock. The server compares the file's inode with the one it opened before each save, and stops if they differ.
- **Open the lock file only through SQLite.** On Unix, closing any other handle to it in the same process drops the lock.
- **Location**: `<state>/servers/<key>/lock.db`. `<state>` is `$XDG_STATE_HOME/reference-manager` (default `~/.local/state/reference-manager`) on Linux, `~/Library/Application Support/reference-manager/run` on macOS and `%LOCALAPPDATA%\reference-manager\run` on Windows. Not the data directory, which may be synced; not cache or temp, which get cleaned.
- **Library identity**: `<key>` is `<file name>-<hash>` of the real path. For a missing file, the nearest existing parent is resolved. Each path component is lower-cased if the lower-cased name is the same file (device and inode). This is needed because `realpath` keeps the caller's spelling on `/mnt/c` in WSL.

The lock covers one OS user on one machine. Other users, other PCs, and WSL together with Windows are left to #136.

### 2. Finding the server

`server.json` in the same directory, mode 0600, replaced atomically:
`{ state, pid, port, instance, token, version, protocol, library, startedBy, startedAt }`

1. The server takes the lock **before** loading the library. If it is taken, it exits with a dedicated code.
2. It writes `state: "starting"`, loads, listens, then writes `"ready"`. If loading fails it writes `"failed"` with the error, so that every waiting client can show the reason.
3. A client uses a `ready` record after a handshake (section 8). It waits while the state is `starting` and that process is alive, up to today's 30 s. Otherwise it starts a server, with a random pause between attempts. Clients never test the lock themselves, because that could make a starting server fail.

Starting one server too many is harmless: the lock decides. Records left by a crash are overwritten by the next server.

### 3. Settings

| Setting | Meaning | Default |
|---|---|---|
| `server.auto_start` | A command that writes may start a server | `true` (was `false`) |
| `server.auto_stop_minutes` | Stop an automatically started server after this idle time. `0` = resident: it starts on first use and stays | `5` (was `0`, unused) |

There is no new key and no file is rewritten. What users will see:

| Existing file | Today | After |
|---|---|---|
| Nothing set | Direct access, no server | The first write starts a server, which stops after 5 idle minutes |
| `auto_start = true` | Any command starts a server, which never stops | Only writes start it; it stops after 5 idle minutes |
| … and `auto_stop_minutes = 60` | Never stops | Stops after 60 idle minutes |
| `auto_stop_minutes = 0` | No effect | Resident |
| `auto_start = false` | Direct access | Reading is unchanged. Writing needs a running server or `--direct`, otherwise it fails and names these options |

### 4. Idle, stopping and resending

Idle means that no request is running and none has ended within the idle time. Handshakes count as requests; `ref server status` and reloads of the file do not. An open MCP client or TUI does not keep the server alive.

Every stop (idle, `ref server stop`, signal, replacement) uses the same steps:

1. Answer new requests with `503 draining`, before any handler runs. Remove `server.json` if it is still our own.
2. Finish running requests and saves. A request is answered only after its save, so no confirmed change is left to write.
3. Keep answering `503` for 100 ms, for clients that read the record just before it was removed.
4. Close the listener, release the lock **last**, exit.

| What the client sees | Meaning | Action |
|---|---|---|
| Connection refused, or `503 draining` | Not applied | Find or start a server and send again |
| Connection lost after sending a read | – | Send again |
| Connection lost after sending a write | Unknown: the server crashed | Do **not** send again. Fail with "may or may not have been saved" and how to check |

Writes use a new connection each time. A reused one can be closed by the server just as a request is sent, which looks like the last case.

**Limit**: a request that meets a normal stop is always resent. After a crash it is not, because `add` could then be applied twice.

### 5. Commands

| Use | Behaviour |
|---|---|
| Commands that write | Use the server; start one if needed |
| Commands that only read | Use a running server, otherwise read the file. They never start one: it would not be faster, and replacing the file is atomic, so a reader always sees a complete state. A missing library reads as empty and is not created |
| Completion | As above, but gives up on a server after 200 ms. (Today it may wait for a server to start) |
| TUI | Reads as above, connects to the server at the first write, reconnects after a stop |
| MCP | A client for reads and writes. It connects at the first tool call, not at startup, and reconnects after a stop |
| `ref server start` | Resident until stopped. Replaces an automatically started server; fails if one was started by hand |
| `ref server stop`, `status` | Act on the configured library; `--all` for every library. They use HTTP, as Windows cannot deliver SIGTERM |

**MCP inside Electron.** Claude Desktop is reported to run Node extensions in an Electron utility process, where `process.execPath` is not a Node executable. There, MCP does not spawn: it takes the lock and runs the same server inside its own process, and other clients connect to it. The rules above apply unchanged.

### 6. Direct writing

`--direct`, or `REFERENCE_MANAGER_DIRECT=1` for environments that cannot run a background process. There is no config key, so that a shared config file cannot turn it on unnoticed.

Each operation takes the lock, reloads the file, applies the change, saves and releases. The lock is not held while an editor or a prompt is open. If a server holds the lock, the command fails at once and says so. If another direct writer holds it, the command waits up to 10 s. If the lock cannot be used at all, nothing is written.

### 7. Different versions

- A client **newer** than the server asks it to stop and starts its own. The new server keeps `startedBy` and an explicitly given port. A server that is busy with another request declines; the client then uses it if `protocol` matches, or waits.
- A client **older** than the server uses it if `protocol` matches, otherwise it fails and asks for an update. Older never replaces newer, so two installed versions cannot replace each other in turn.
- A server that does not stop within 30 s is reported, never killed.

Versions up to 0.36.1 do not know the lock:

| Left over | Handling |
|---|---|
| Server | At start, the new server reads the old portfile. If a live server is there for the same library, it is stopped with SIGTERM first |
| CLI | The new server also writes the old portfile. The old CLI then connects, is refused, and prints "served by a newer reference-manager" instead of writing. Confirmed with the current CLI. The portfile holds one library only, so this is best effort. Removed at 1.0 |
| MCP process, extra servers from the old start race | Cannot be found. The release notes ask users to restart MCP clients. #136 limits the damage |

### 8. Access

Only processes of the same user may use the API. Today it relies on the loopback address alone; the assessment was given to the maintainer separately.

- A random 256-bit token per server start, stored only in `server.json`, is required on every route.
- The client first sends a nonce, and the server proves that it knows the token (HMAC). Another process that later gets the same port cannot pose as the server or collect the token.
- Requests with an `Origin` header, an unexpected `Host` or a content type other than JSON are refused. No CORS headers are sent.
- Clients connect to `127.0.0.1`, not `localhost`, which can resolve to another address.
- Apart from the backup directory, the API accepts no file paths, and no URLs to open.

### 9. Different settings in client and server

Settings that shape a request are applied by the client, so they cannot differ:

- The client imports, fetches and checks. It sends finished changes: one request holds a list of changes and is saved once. For additions, the server finds duplicates and assigns ids.
- Attachments are handled by the client after the server has saved, as in #134.
- Backup settings, including `--backup-dir` and `--no-backup`, are sent with each write and apply to that save. The current warning that they have no effect goes away.
- An update carries the **revision** of the reference it was based on. If the reference has changed since, the server answers `409`. Commands such as `attach` read again and retry; `edit` tells the user.

Only `watch.*`, `auto_stop_minutes` and the port belong to the server. `ref server status` shows them, and changes apply from the next start.

### 10. Boundaries

- **#133** (undo in memory after a failed save) comes first. Stopping relies on it: a change that was reported as failed must not be written at shutdown.
- **#136** (compare and merge before saving) handles every writer outside the lock: other PCs, WSL and Windows, editors, other users, old versions, and programs that use the exported `Library`. This ADR adds no merging, and #136 needs no knowledge of the lock.

### 11. Implementation steps

Each step can be merged alone and leaves data no less safe than before. The problem is solved only after step 6, so release then.

| # | Step | Accepted when |
|---|---|---|
| 1 | Lock and library identity (internal) | 8 processes × 50 rounds: exactly one holder each time. After SIGKILL the lock is free within 1 s. Symlink, relative and case variants give one key. Passes on the three CI systems and in the Linux binary |
| 2 | Requests: work moved to the client, lists of changes, revisions, backup settings. After #133 and #137 | The three differences in Context are gone. Three simultaneous `attach add` on one reference, 20 times: all recorded. `check --all` saves once |
| 3 | Server takes the lock; record, token, old portfile | 8 parallel first writes with `auto_start = true`, 20 times: 8 changes, one server. Two libraries are served at once. Requests without a token get `401` |
| 4 | Idle stop, draining, resending, `stop`/`status`, replacement | 500 writes across 50 or more stops: none lost, doubled or unknown. With repeated SIGKILL: no confirmed write lost, none doubled |
| 5 | New defaults, no silent direct writes, `--direct`, reading rules | The #135 table shows 8 of 8 in every row. The first write including the start takes at most 2 s with 7,700 references, and reading is no slower |
| 6 | MCP as a client, including inside Electron | CLI and MCP writing in parallel lose nothing. Checked by hand in Claude Desktop on macOS and Windows |

Each step updates its specs. A smaller entry point for the server would save about 0.45 s per start (0.23 s instead of 0.68 s to load); do it in step 4 or 5.

## Rationale

1. **The OS decides who holds the lock.** Every scheme based on files must guess whether the owner is alive, and guesses fail with PID reuse, sleeping computers and simultaneous recovery.
2. **A server without its own view of files, network or settings** gives the same result as local access, keeps requests short and has little to attack.
3. **"Unknown" is reported, not hidden.** In the crash test, 28 of 93 interrupted writes had in fact been saved. Resending would have doubled them.

### Prototype results

A small server and client with this protocol (not committed), on Linux only:

| Test | Result |
|---|---|
| 8 processes take the lock at once, 130 rounds (Node 85, Bun 45; 40 with SIGKILL of the holder) | Exactly one holder in every round |
| The same with `BEGIN EXCLUSIVE`, 150 rounds | Never two holders, but **none** in 12 rounds: contenders block each other. Hence `IMMEDIATE` |
| SIGKILL of the holder, 60 times, Node and Bun | Lock free again after 2 ms (median), 17 ms at most |
| 8 clients without a server, 25 rounds | One server each time, 200 of 200 writes, none doubled |
| 540 writes across 72 idle stops | None lost, doubled or unknown. Without the 100 ms of step 3: 1 unknown |
| 432 writes while newer clients replace servers | None lost, doubled or unknown |
| 1,440 writes with SIGKILL about every 0.2 s | No confirmed write lost, none doubled, 93 reported as unknown |

**Not verified**: anything on Windows and macOS (lock, detached start, file permissions, case handling); a real power failure; a state directory on NFS; `node:sqlite` and the in-process server inside Claude Desktop.

## Consequences

### Positive

- Confirmed changes from one user's CLI and MCP on one machine no longer disappear.
- Commands behave the same with and without a server.
- No lock file ever needs manual cleaning, and no memory stays in use after work ends.

### Negative

- By default, a background process appears after a write.
- The first write after a pause takes about 0.75 s longer than today; later ones are about 0.3 s faster.
- Files with `auto_start = false` need a change or `--direct` for writing.
- Node 22.0–22.12 is no longer supported. `node:sqlite` is marked experimental in some supported versions, so its use stays in one small module.

### Neutral

- Reading commands no longer start a server.
- The exported `Library` class does not take the lock.

## Alternatives Considered

### Lock

| Option | Why rejected |
|---|---|
| Lock file with PID or heartbeat (`proper-lockfile`, last release 2021) | Must guess whether a lock is stale; two processes can both decide to take it over |
| Native `flock`/`LockFileEx` package (`fs-ext`, `os-lock`, `fs-native-extensions`) | Equally safe, but a native module: `fs-ext` and `os-lock` compile at install, all complicate the five binaries and the Claude Desktop bundle. `fs-native-extensions` is maintained and is the fallback if `node:sqlite` proves unusable |
| Fixed port or socket name derived from the library | Ports collide, and another user can occupy them. Socket files on macOS stay behind after a crash |
| Lock file beside the library | Would be synced by cloud storage |

### Architecture

| Option | Why rejected |
|---|---|
| No server; every process locks, reloads and saves | Also prevents loss and is simpler. But every MCP process still keeps its own copy, each write costs a full load, and the maintainer chose the server. It remains as `--direct` |
| Unix socket or named pipe instead of TCP and a token | Best protection on Unix, but path length limits, different permissions on Windows and unverified support in Bun make three variants. Can be added later behind the same record |
| MCP always hosts the server | Closing the chat application would stop the server for everyone |
| Reads start a server too | No faster, and brings a 310–380 MB process to users who only read |
| Remember request ids on disk to resend after a crash | Needs a second file kept consistent with the library, for a rare case |
| One `server.mode` key | Clearer names, but breaks every existing file for the same behaviour |

## Open Questions

1. **Is Node 22.13 acceptable as the minimum, with `node:sqlite` for the lock?** Recommended: yes. Otherwise use `fs-native-extensions`.
2. **Should writes fail when a file says `auto_start = false`?** Recommended: yes, with a message naming the options. The alternative is to treat it as `--direct`. That is equally safe under the lock, but such a setting was not made as a request for direct writing.
3. **May MCP in Claude Desktop host the server in its own process?** Recommended: yes. It needs a check on a real installation before step 6. Without it, Claude Desktop users with the built-in Node may be unable to write.

## References

- Issues #125, #133, #134, #135, #136; PR #137
- ADR-005, ADR-008, ADR-009, ADR-010, ADR-017
- [Node.js: SQLite](https://nodejs.org/docs/latest-v22.x/api/sqlite.html)
- [SQLite: File Locking and Concurrency](https://www.sqlite.org/lockingv3.html)
- [Report on the Node runtime built into Claude Desktop](https://dev.classmethod.jp/articles/claude-desktop-mcpb-bundled-node-electron-runtime/) (Japanese)
