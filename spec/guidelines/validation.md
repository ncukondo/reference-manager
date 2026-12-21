# Validation

- CSL-JSON validated with **zod v4**
- Structural validation before write
  - `add` / `update` of the draft in `Library.write()` reject an invalid item at once
  - `Library.write()` validates the whole library before it is saved and leaves file and memory untouched
    on failure
- Reading is strict: invalid items are never skipped or repaired silently, because the next save
  would make the loss permanent
- `CslValidationError` names the item `id`, its position, the field and how to fix it.
  See: `src/core/csl-json/validator.ts`
