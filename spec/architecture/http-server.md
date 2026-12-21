# HTTP Server

> **Internal component** — Used for performance optimization only.
> External access should use CLI or MCP.

## Framework

- HTTP framework: **Hono**
- Binding: `127.0.0.1` only (localhost)

## Purpose

Performance optimization for large CSL files:
- Keep library in memory for fast access
- File watching for external change detection
- Shared across CLI invocations

This is an internal implementation detail. Users interact via CLI commands, which automatically use the server when available.

## Port Management

- Dynamic port allocation by default
- `--port <port>` option for specific port
- Active port written to portfile

### Portfile

Location: `{data}/server.port` (platform-specific data directory)

Format (JSON):
```json
{
  "port": 3000,
  "pid": 12345,
  "library": "/path/to/library.json",
  "started_at": "2025-12-16T10:30:00Z"
}
```

### Startup Failures

A background server (`--daemon` or `auto_start`) writes its stderr to `server.log` next to the
portfile, recreated on each start. The parent waits for the portfile and stops as soon as the child
exits, reporting the child's error (e.g. an invalid library, a port in use) instead of a timeout.
A child that writes no portfile within 30 s is killed, so that it cannot come up after its failure
was reported.

## API Endpoints

| Method | Endpoint | Purpose |
|--------|----------|---------|
| `GET` | `/api/references` | List all references |
| `GET` | `/api/references?query=...` | Search references |
| `POST` | `/api/references` | Add reference(s) |
| `PUT` | `/api/references/:uuid` | Update reference |
| `DELETE` | `/api/references/:uuid` | Remove reference |
| `POST` | `/api/cite` | Generate citations |
| `GET` | `/health` | Health check |

`POST` and `PUT` answer `400` when the resulting reference would not match the CSL-JSON schema.

`DELETE` answers `409` and removes nothing if several references have the given id or uuid; `error`
tells the user what to do instead. It never deletes attachment files. If there are any, the response
has an `attachments` field with their location (see `spec/features/json-output.md`). The CLI deletes
them itself after the server has saved the removal, using its own `attachments.directory`: requests
cannot make the server delete files, and the result is the same without a server.

Warnings that do not fail a request, such as a failed backup, are returned in the header
`X-Reference-Manager-Warnings`: a URI-encoded JSON array of strings. See `spec/features/write-safety.md`.

**Note:** Internal API — no public stability guarantee.

### Pagination Query Parameters

For `GET /api/references`. See `spec/features/pagination.md` for details.

| Parameter | Type | Description |
|-----------|------|-------------|
| `query` | `string` | Search query (optional, omit for list all) |
| `sort` | `string` | Sort field: `created`, `updated`, `published`, `author`, `title`, `relevance` |
| `order` | `string` | Sort order: `asc`, `desc` |
| `limit` | `number` | Maximum results (0 = unlimited, default: unlimited) |
| `offset` | `number` | Skip count (default: 0) |

**Response format:**

```json
{
  "items": [...],
  "total": 150,
  "limit": 10,
  "offset": 0,
  "nextOffset": 10
}
```

## File Watching

Server mode enables file watching (via `chokidar`):
- Detects external changes to library file
- Self-write detection via hash comparison
- Automatic reload on external changes

See `spec/features/file-monitoring.md` for details.

## Server Commands

```bash
reference-manager server start [--port <port>] [--daemon]
reference-manager server stop
reference-manager server status
```

| Option | Description |
|--------|-------------|
| `--port` | Specify port number |
| `--daemon` / `-d` | Run in background |

## Performance

| Library Size | Direct Access | Server API |
|--------------|---------------|------------|
| Small (< 100) | ~50ms | ~10ms |
| Medium (100-1000) | ~200ms | ~15ms |
| Large (1000-10000) | ~2s | ~20ms |
| Very Large (> 10000) | ~10s+ | ~30ms |
