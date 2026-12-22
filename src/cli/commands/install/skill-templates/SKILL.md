---
name: ref
description: Manage academic references in CSL-JSON format. Add papers by DOI/PMID/ISBN/arXiv, search and list references, generate citations, manage full-text PDFs, and check for retractions.
allowed-tools:
  - Bash
  - Read
  - Write
  - Edit
  - Glob
  - Grep
---

# ref — Reference Manager

A CLI tool for managing academic references using CSL-JSON as the single source of truth.

## Quick Reference

| Task | Command |
|------|---------|
| Add by DOI | `ref add 10.1234/example` |
| Add by PMID | `ref add pmid:12345678` |
| Add by ISBN | `ref add ISBN:978-0-123456-78-9` |
| Add by arXiv | `ref add 2301.12345` |
| Add from BibTeX | `ref add references.bib` |
| Add from RIS | `ref add references.ris` |
| Search | `ref search "query"` |
| List all | `ref list` |
| Show details | `ref show <id>` |
| Generate citation | `ref cite <id>` |
| Export BibTeX | `ref export <id> -o bibtex` |
| Export CSL-JSON (Pandoc) | `ref export --all > references.json` |
| Attach full-text | `ref fulltext attach <id> paper.pdf` |
| Fetch full-text | `ref fulltext fetch <id>` |
| Check retractions | `ref check <id>` |
| Remove | `ref remove <id>` |
| Update fields | `ref update <id> --set "title=New Title"` |
| Add a tag | `ref update <id> --set "custom.tags+=review"` |
| Add keywords | `ref update <id> --set "keyword+=deep learning; RNA"` |
| Configure | `ref config set <key> <value>` |
| Contact address | `ref config set email user@example.com` |

## Search Syntax

- Simple text: `ref search "machine learning"`
- By author: `ref search "author:Smith"`
- By year: `ref search "year:2024"`
- By keyword: `ref search "keyword:diabetes"`
- By tag: `ref search "tag:review"`
- By ID: `ref search "id:smith2024"`
- Combined: `ref search "author:Smith year:2024"`
- Phrase: `ref search 'title:"deep learning"'`
- Consecutive uppercase letters are case-sensitive: `ref search "RNA"` does not match "rna"

Fields: `author`, `title`, `year`, `doi`, `pmid`, `pmcid`, `isbn`, `url`, `keyword`, `tag`, `id`.

## Fields

- Tags live in `custom.tags`: `--set "custom.tags+=x"` adds, `--set "custom.tags-=x"` removes,
  `--set "custom.tags=a,b"` replaces. Use one `--set` per field in a command
- `keyword` is one string of keywords separated by `;` (a comma belongs to a keyword):
  `--set "keyword=AI; Diabetes Mellitus, Type 2"`, `--set "keyword+=a; b"`. JSON output has it as
  that string too
- A contact address for Crossref, PubMed and the like: `ref config set email <address>`, or the
  environment variable `REFERENCE_MANAGER_EMAIL`

## Output Formats

- `-o json` — JSON for programs (`add`, `update`, `remove`, `show`, `list`, `search`, `check`, ...)
- `ref export` prints CSL-JSON: one object for one ID, an array otherwise. Use
  `ref export --all > references.json` or `ref export --search "tag:cited" > references.json` as a
  Pandoc bibliography. (`list` and `search` with `-o json` wrap the items: `{ items, total, ... }`)
- `-o bibtex` (`export`, `list`, `search`, `show`), `-o yaml` (`export`, `show`)
- `--ids-only`, `--pandoc-key`, `--latex-key` (`list`, `search`)

## Full Help

Run `ref --help` for all commands and options.
Run `ref <command> --help` for command-specific help.
