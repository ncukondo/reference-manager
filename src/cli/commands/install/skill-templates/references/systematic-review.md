---
name: ref/systematic-review
description: Workflow for conducting systematic literature reviews using reference-manager. Covers search strategy, screening, and evidence synthesis.
---

# Systematic Review Workflow

Guide for conducting systematic literature reviews with `ref`.

## 1. Build Search Set

Add references from multiple sources:

```bash
# From DOIs (e.g., exported from database search)
ref add 10.1234/study1 10.1234/study2 10.1234/study3

# From files exported by PubMed (.nbib), Scopus or Web of Science (.ris, .bib)
ref add pubmed-results.nbib
ref add scopus-results.ris
ref add wos-results.bib

# By PMID list
ref add pmid:12345678 pmid:23456789 pmid:34567890
```

## 2. Tag and Organize

Use tags (`custom.tags`) to track screening stages:

```bash
# Tag references for screening
ref update <id> --set "custom.tags+=screening"

# After title/abstract screening: move to the next stage
ref update <id> --set "custom.tags-=screening"
ref update <id> --set "custom.tags+=included"     # or excluded

# After full-text review
ref update <id> --set "custom.tags-=included"
ref update <id> --set "custom.tags+=final-included"
```

`+=` and `-=` keep the other tags; `custom.tags=a,b` replaces them all. Give one `--set` per field in a command.

## 3. Full-Text Collection

```bash
# Auto-fetch open access full texts
ref fulltext fetch <id>

# Attach manually obtained PDFs
ref fulltext attach <id> path/to/paper.pdf

# Convert PDF to Markdown for text analysis
ref fulltext convert <id>
```

## 4. Quality Check

```bash
# Check for retractions or corrections ([UNVERIFIED]: not checked, the output says why)
ref check <id>

# Retractions only, without comparing the metadata against upstream sources
ref check <id> --no-metadata
```

## 5. Export for Analysis

```bash
# Export included studies as BibTeX
ref export --search "tag:final-included" -o bibtex > included.bib

# Export as CSL-JSON (an array) for custom analysis or Pandoc
ref export --search "tag:final-included" > included.json
```

## Tips

- Use `ref list --sort published --order desc` to review chronologically
- Use `ref search "tag:screening"` to find unprocessed references
- Use `ref show <id>` to inspect full metadata before decisions
- Duplicates are auto-detected on `ref add` — review skip messages
