---
name: ref/manuscript-writing
description: Workflow for managing references while writing academic manuscripts. Covers citation generation, bibliography export, and reference verification.
---

# Manuscript Writing Workflow

Guide for managing references during academic manuscript writing with `ref`.

## 1. Find and Cite

```bash
# Search your library
ref search "Smith 2024"

# Generate an inline citation
ref cite <id>

# Generate citation in specific style
ref cite <id> --style apa
ref cite <id> --style vancouver

# Get Pandoc/LaTeX citation keys (the key is the ID: [@smith2024])
ref search "author:Smith" --pandoc-key
ref search "author:Smith" --latex-key
```

## 2. Build Bibliography

```bash
# Export the cited references as BibTeX
ref export <id1> <id2> <id3> -o bibtex > references.bib

# Export by search query
ref export --search "tag:cited" -o bibtex > references.bib

# Export all references as CSL-JSON for Pandoc
ref export --all > references.json
pandoc manuscript.md --citeproc --bibliography references.json -o manuscript.docx
```

`ref export` prints CSL-JSON (an array for several references), which Pandoc reads as a
bibliography. Do not use `ref list -o json` for this: it wraps the items in `{ items, total, ... }`.

## 3. Add New References During Writing

```bash
# Quick add by DOI from a paper you're reading
ref add 10.1234/example

# Add BibTeX from stdin
echo '<bibtex>' | ref add -i bibtex

# Add and immediately get citation key
ref add 10.1234/example -o json | jq -r '.added[0].id'
```

## 4. Verify Before Submission

```bash
# Check all cited references for retractions ([UNVERIFIED]: not checked, the output says why)
ref check <id1> <id2> <id3>

# Compare the metadata with Crossref/PubMed (done by default; --no-metadata skips it)
ref check <id>

# Show full details for final review
ref show <id>
```

## 5. Full-Text Management

```bash
# Attach supplementary files
ref fulltext attach <id> paper.pdf
ref fulltext attach <id> supplement.pdf

# Get full-text path for reading
ref fulltext get <id>

# Open in default viewer
ref fulltext open <id>
```

## Tips

- Use `ref search "<query>" --pandoc-key` to get `@id` keys for Pandoc
- Use `ref show <id> --output yaml` for quick metadata overview
- Use `ref url <id>` to get DOI/PubMed URLs for linking
- Tag references with `ref update <id> --set "custom.tags+=cited"` to track what's in the manuscript
