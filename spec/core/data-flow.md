# Data Flow

Conceptual data flow diagrams for major operations.

## Module Layers

```
┌──────────────────────────────────────┐
│                CLI                   │
│  Routing + output formatting         │
└─────────────────┬────────────────────┘
                  │
                  ↓
┌──────────────────────────────────────┐
│       features/operations/           │
│  Unified operations (add, list, etc) │
└─────────────────┬────────────────────┘
                  │
                  ↓
┌──────────────────────────────────────┐
│            Features                  │
│  import, search, duplicate, merge    │
└─────────────────┬────────────────────┘
                  │
                  ↓
┌──────────────────────────────────────┐
│              Core                    │
│  Library, Reference, CSL-JSON        │
└─────────────────┬────────────────────┘
                  │
                  ↓
┌──────────────────────────────────────┐
│          Utils / Config              │
└──────────────────────────────────────┘
```

## Library Load

```
File Path
  ↓
Parse CSL-JSON
  ↓
Validate Schema
  ↓
Create Reference instances
  ├─ Generate UUIDs (if missing)
  └─ Generate IDs (if missing)
  ↓
Build indices (uuid, id, doi, pmid)
  ↓
Compute file hash
  ↓
Library ready
```

## Add Reference

```
Input (file, identifier, or stdin)
  ↓
Format Detection (auto or explicit)
  ↓
Parse/Fetch
  ├─ File → Parse (JSON, BibTeX, RIS)
  └─ Identifier → Fetch (PMID, DOI)
  ↓
Library.write() — under the lock, on the current file:
  Duplicate Detection
    ├─ Duplicate found → Skip
    └─ No duplicate → Continue
    ↓
  Generate ID (if missing)
    ├─ Handle collisions (suffix a, b, c...)
    ↓
  Add to the draft
```

## Search

```
Query String
  ↓
Tokenize
  ├─ Split by whitespace
  ├─ Handle quoted phrases
  └─ Extract field prefixes
  ↓
Normalize (NFKC, lowercase, remove punctuation)
  ↓
Match
  ├─ ID fields: exact match
  └─ Content fields: partial match
  ├─ All tokens must match (AND)
  ↓
Sort (match strength, year, author, title)
  ↓
Format Output
```

## Write

```
Library.write(change)
  ↓
Take the lock of the library
  ↓
Read the file ←──────────────────────────────┐
  ↓                                          │
Apply the change to a draft                  │
  ↓                                          │
Validate → refuse if it could not be read back
  ↓                                          │
Back up the file (warn and continue on failure)
  ↓                                          │
Write and sync a temporary file              │
  ↓                                          │
Read the file again ── changed ──────────────┘
  ↓
Rename the temporary file
  ↓
The draft becomes the content in memory
  ↓
Release the lock
```

See `features/write-safety.md`.
