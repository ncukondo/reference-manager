# Validation

- CSL-JSON validated with **zod v4**
- Structural validation before write
  - `Library.add` / `Library.update` reject an invalid item before it enters memory, so a running
    server stays able to save
  - `Library.save` validates the whole library and leaves the file untouched on failure
- Reading is strict: invalid items are never skipped or repaired silently, because the next save
  would make the loss permanent
- `CslValidationError` names the item `id`, its position, the field and how to fix it.
  See: `src/core/csl-json/validator.ts`
