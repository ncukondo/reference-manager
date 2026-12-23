# JSON Output Format

## Purpose

Provide machine-readable JSON output for external tool integration.

## Common Options

```
-o, --output <format>  Output format: json|text (default: text)
--full                 Include full CSL-JSON data in JSON output
```

## Supported Commands

| Command | `-o json` | `--full` |
|---------|-----------|----------|
| `add` | Yes | Yes |
| `remove` | Yes | Yes |
| `update` | Yes | Yes |
| `list` | Use `-o json` or `--json` | N/A (always full) |
| `search` | Use `-o json` or `--json` | N/A (always full) |
| `fulltext get` | Yes | N/A |

## CSL-JSON Items

Every CSL-JSON item in JSON or YAML output (`item` of `add`/`remove`/`deprecate --full`, `before` and
`after` of `update --full`, the `items` of `list`/`search`, `raw` of `show`, `check --full`) is written as `export` and the library file write it: `keyword` is the
CSL-JSON string `"a; b"`, not the in-memory array. See `spec/features/metadata.md`.
See: `toSerializableCslItem` in `src/core/csl-json/serializer.ts`

## Output Destination

| Mode | stdout | stderr |
|------|--------|--------|
| `-o text` | (none) | Human-readable messages |
| `-o json` | JSON | (none, except fatal errors) |

## Types

### Common Types

```typescript
type DuplicateType =
  | "doi"              // DOI match
  | "pmid"             // PMID match
  | "isbn"             // ISBN match (book)
  | "isbn-title"       // ISBN + title match (book-section)
  | "title-author-year"; // Title + authors + year match

type FailureReason =
  | "not_found"        // Identifier not found
  | "fetch_error"      // Network/API error
  | "parse_error"      // Parse error
  | "validation_error" // Validation error
  | "unknown";         // Other errors
```

## Command Specifications

### add

**Schema:**

```typescript
interface AddJsonOutput {
  summary: {
    total: number;
    added: number;
    skipped: number;
    failed: number;
  };

  added: Array<{
    source: string;        // Input source (DOI, PMID, file path, etc.)
    id: string;            // Generated citation key
    uuid: string;          // Internal UUID
    title: string;         // Title
    idChanged?: boolean;   // True if ID was changed due to collision
    originalId?: string;   // Original ID before collision resolution
    warnings?: string[];   // How it was imported (RIS record without a type, URL that could not be archived)
    item?: CslItem;        // Full CSL-JSON (--full only)
  }>;

  skipped: Array<{
    source: string;        // Input source
    reason: "duplicate";   // Skip reason
    existingId: string;    // Existing entry's citation key
    duplicateType: DuplicateType;  // Type of duplicate match (hyphen-case)
    inSameInput?: true;    // The match was added earlier by the same call, not in the library
  }>;

  failed: Array<{
    source: string;        // Input source
    reason: FailureReason; // Failure category
    error: string;         // Error message detail
  }>;
}
```

**Example:**

```json
{
  "summary": { "total": 3, "added": 1, "skipped": 1, "failed": 1 },
  "added": [
    {
      "source": "12345678",
      "id": "smith-2024",
      "uuid": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
      "title": "Article Title"
    }
  ],
  "skipped": [
    {
      "source": "10.1000/existing",
      "reason": "duplicate",
      "existingId": "existing-2024",
      "duplicateType": "doi"  // or "pmid", "isbn", "isbn-title", "arxiv", "eric", "scopus", "title-author-year"
    }
  ],
  "failed": [
    {
      "source": "99999999",
      "reason": "not_found",
      "error": "PMID 99999999 not found in PubMed"
    }
  ]
}
```

**Exit Codes:**

| Code | Condition |
|------|-----------|
| `0` | At least one item added |
| `1` | All items failed or skipped |

### remove

**Schema:**

```typescript
interface RemoveJsonOutput {
  success: boolean;
  id: string;          // Specified ID
  uuid?: string;       // Removed item's UUID (success only)
  title?: string;      // Removed item's title (success only)
  attachments?: {      // Only if there is something to report
    directory: string; // Absolute path of its folder
    deleted: string[]; // Names of the deleted files (--force)
    kept: Array<{      // What is left in the folder
      filename: string;
      reason?: string; // Why it was not deleted; absent if that was not requested
    }>;
    unverified: Array<{ // Recorded files not found or not checkable; they may still exist
      filename: string;
      reason: string;
    }>;
  };
  item?: CslItem;      // Full CSL-JSON (--full only, success only)
  error?: string;      // Error message (failure only)
}
```

**Example (success):**

```json
{
  "success": true,
  "id": "smith-2024",
  "uuid": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  "title": "Article Title"
}
```

**Example (failure):**

```json
{
  "success": false,
  "id": "nonexistent-id",
  "error": "Reference not found: nonexistent-id"
}
```

**Exit Codes:**

| Code | Condition |
|------|-----------|
| `0` | Successfully removed, even if attachments were kept |
| `1` | Not found, several references match, or fulltext attached and no `--force` outside a TTY |

### update

**Schema:**

```typescript
interface UpdateJsonOutput {
  success: boolean;
  id: string;           // Updated item's ID
  uuid?: string;        // UUID (success only)
  title?: string;       // Updated title (success only)
  unchanged?: boolean;  // True if no changes detected
  changes?: string[];   // List of changed field names (success only, when updated)
  idChanged?: boolean;  // True if ID was changed
  previousId?: string;  // Previous ID (idChanged only)
  before?: CslItem;     // Before update (--full only, success only)
  after?: CslItem;      // After update (--full only, success only)
  error?: string;       // Error message (failure only)
}
```

**Example (success with changes):**

```json
{
  "success": true,
  "id": "smith-2024",
  "uuid": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  "title": "Updated Title",
  "changes": ["title", "volume"]
}
```

**Example (no changes):**

```json
{
  "success": true,
  "id": "smith-2024",
  "uuid": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  "title": "Same Title",
  "unchanged": true
}
```

**Example (with ID change):**

```json
{
  "success": true,
  "id": "jones-2024",
  "uuid": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  "title": "Article",
  "changes": ["id"],
  "idChanged": true,
  "previousId": "smith-2024"
}
```

**Example (failure):**

```json
{
  "success": false,
  "id": "nonexistent-id",
  "error": "Reference not found: nonexistent-id"
}
```

**Exit Codes:**

| Code | Condition |
|------|-----------|
| `0` | Successfully updated or unchanged |
| `1` | Not found or validation error |

### fulltext get

**Schema:**

```typescript
interface FulltextGetJsonOutput {
  id: string;            // Reference identifier
  success: boolean;
  paths?: {
    pdf?: string;        // Absolute path to PDF
    markdown?: string;   // Absolute path to Markdown
  };
  error?: string;        // Error message (failure only)
}
```

Single ID returns an object; multiple IDs return an array (consistent with `export` command convention).

**Example (single ID, success):**

```json
{
  "id": "smith-2024",
  "success": true,
  "paths": {
    "pdf": "/path/to/attachments/smith-2024/fulltext.pdf",
    "markdown": "/path/to/attachments/smith-2024/fulltext.md"
  }
}
```

**Example (single ID, failure):**

```json
{
  "id": "doe-2022",
  "success": false,
  "error": "No fulltext attached to 'doe-2022'"
}
```

**Example (multiple IDs):**

```json
[
  {
    "id": "smith-2024",
    "success": true,
    "paths": {
      "pdf": "/path/to/attachments/smith-2024/fulltext.pdf",
      "markdown": "/path/to/attachments/smith-2024/fulltext.md"
    }
  },
  {
    "id": "jones-2023",
    "success": true,
    "paths": {
      "pdf": "/path/to/attachments/jones-2023/fulltext.pdf"
    }
  },
  {
    "id": "doe-2022",
    "success": false,
    "error": "No fulltext attached to 'doe-2022'"
  }
]
```

**Exit Codes:**

| Code | Condition |
|------|-----------|
| `0` | All identifiers succeeded |
| `1` | Any identifier failed |

## Fatal Error Output

When a fatal error occurs (e.g., library file read failure):

```json
{
  "success": false,
  "error": "Failed to load library: ENOENT"
}
```

## Usage Examples

```bash
# Basic JSON output
ref add 12345678 -o json

# With full CSL-JSON data
ref add 12345678 -o json --full

# Parse results with jq
ref add paper.bib -o json | jq '.added[].id'

# Check for failures
ref add "$doi" -o json | jq -e '.summary.failed == 0'

# Get added IDs and cite them
ref add 12345678 -o json | jq -r '.added[].id' | xargs ref cite

# Remove with confirmation data
ref remove smith-2024 -o json --full > removed.json

# List in JSON format
ref list -o json
ref list --json

# Search with JSON output
ref search "machine learning" -o json
```
