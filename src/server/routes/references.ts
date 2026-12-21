import { type Context, Hono } from "hono";
import { z } from "zod";
import type { Config, FulltextSource } from "../../config/schema.js";
import type { CslItem } from "../../core/csl-json/types.js";
import { CslValidationError } from "../../core/csl-json/validator.js";
import type { Library } from "../../core/library.js";
import { getAttachmentLocations } from "../../features/attachments/cleanup.js";
import { addReference } from "../../features/operations/add-reference.js";
import {
  fulltextConvert,
  fulltextDiscover,
  fulltextFetch,
} from "../../features/operations/fulltext/index.js";
import {
  AmbiguousReferenceError,
  type RemoveOperationOptions,
  removeReference,
} from "../../features/operations/remove.js";
import { type UpdateOperationOptions, updateReference } from "../../features/operations/update.js";
import { isPlainObject } from "../../utils/object.js";

const RemoveSchema = z
  .object({ fields: z.array(z.string()), custom: z.array(z.string()) })
  .optional();

/**
 * Add the fields to remove to the updates, as `undefined`.
 * An invalid `custom` is left as it is, for `Library.update` to reject: merging would turn it into
 * a valid-looking object.
 */
function withRemovals(
  updates: Partial<CslItem>,
  remove: z.infer<typeof RemoveSchema>
): Partial<CslItem> {
  if (!remove) return updates;
  if (updates.custom !== undefined && !isPlainObject(updates.custom)) return updates;

  const toUndefined = (keys: string[]) => Object.fromEntries(keys.map((key) => [key, undefined]));
  return {
    ...updates,
    ...toUndefined(remove.fields),
    ...(remove.custom.length > 0 && {
      custom: { ...updates.custom, ...toUndefined(remove.custom) },
    }),
  };
}

/**
 * Handle PUT for one reference.
 * Request body: {
 *   updates: Partial<CslItem>,
 *   onIdCollision?: "fail" | "suffix",
 *   remove?: { fields: string[], custom: string[] } // removals by our own client, see ServerClient
 * }
 * An update the schema rejects is the client's fault → 400.
 */
async function handleUpdate(
  c: Context,
  library: Library,
  target: Pick<UpdateOperationOptions, "identifier" | "idType">
) {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }

  if (!body || typeof body !== "object") {
    return c.json({ error: "Request body must be an object" }, 400);
  }

  const { updates, onIdCollision, remove } = body as {
    updates?: Partial<CslItem>;
    onIdCollision?: "fail" | "suffix";
    remove?: unknown;
  };

  if (!updates || typeof updates !== "object") {
    return c.json({ error: "Request body must contain 'updates' object" }, 400);
  }
  const removals = RemoveSchema.safeParse(remove);
  if (!removals.success) {
    return c.json({ error: "'remove' must contain string arrays 'fields' and 'custom'" }, 400);
  }

  try {
    const result = await updateReference(library, {
      ...target,
      updates: withRemovals(updates, removals.data),
      onIdCollision: onIdCollision ?? "suffix",
    });
    if (!result.updated) {
      return c.json(result, result.errorType === "id_collision" ? 409 : 404);
    }
    return c.json(result);
  } catch (error) {
    if (error instanceof CslValidationError) {
      return c.json({ error: error.message }, 400);
    }
    throw error;
  }
}

/**
 * Handle DELETE for one reference.
 * Attachment files are never deleted here, only reported: the callers know which directory the user
 * configured, and delete the files themselves. See spec/architecture/http-server.md.
 */
async function handleRemove(
  c: Context,
  library: Library,
  target: Pick<RemoveOperationOptions, "identifier" | "idType">,
  config?: Config
) {
  try {
    const result = await removeReference(library, {
      ...target,
      ...(config && { locations: getAttachmentLocations(config) }),
    });
    return c.json(result, result.removed ? 200 : 404);
  } catch (error) {
    if (error instanceof AmbiguousReferenceError) {
      return c.json({ error: error.message }, 409);
    }
    throw error;
  }
}

/**
 * Create references CRUD route with the given library.
 * @param library - Library instance to use for operations
 * @param config - Configuration for fulltext operations
 * @returns Hono app with references routes
 */
export function createReferencesRoute(library: Library, config?: Config) {
  const route = new Hono();

  // GET / - Get all references (getAll now returns Promise<CslItem[]>)
  route.get("/", async (c) => {
    const items = await library.getAll();
    return c.json(items);
  });

  // GET /uuid/:uuid - Get reference by UUID
  route.get("/uuid/:uuid", async (c) => {
    const uuid = c.req.param("uuid");
    const item = await library.find(uuid, { idType: "uuid" });

    if (!item) {
      return c.json({ error: "Reference not found" }, 404);
    }

    return c.json(item);
  });

  // GET /id/:id - Get reference by citation ID
  route.get("/id/:id", async (c) => {
    const id = c.req.param("id");
    const item = await library.find(id);

    if (!item) {
      return c.json({ error: "Reference not found" }, 404);
    }

    return c.json(item);
  });

  // POST / - Create new reference
  route.post("/", async (c) => {
    // Parse + validate request body. Failures here are the client's fault → 400.
    let body: unknown;
    try {
      body = await c.req.json();
    } catch (error) {
      return c.json(
        {
          error: "Invalid request body",
          details: error instanceof Error ? error.message : String(error),
        },
        400
      );
    }

    // Persist the reference. An item the schema rejects is the client's fault → 400.
    // Other failures (save IO, library invariants) are server-side faults → 500.
    try {
      const result = await addReference(library, { item: body as never });
      return c.json(result.item, 201);
    } catch (error) {
      if (error instanceof CslValidationError) {
        return c.json({ error: "Invalid reference", details: error.message }, 400);
      }
      return c.json(
        {
          error: "Failed to save reference",
          details: error instanceof Error ? error.message : String(error),
        },
        500
      );
    }
  });

  // PUT /uuid/:uuid - Update reference by UUID
  route.put("/uuid/:uuid", (c) =>
    handleUpdate(c, library, { identifier: c.req.param("uuid"), idType: "uuid" })
  );

  // PUT /id/:id - Update reference by citation ID
  route.put("/id/:id", (c) => handleUpdate(c, library, { identifier: c.req.param("id") }));

  // DELETE /uuid/:uuid - Delete reference by UUID
  route.delete("/uuid/:uuid", (c) =>
    handleRemove(c, library, { identifier: c.req.param("uuid"), idType: "uuid" }, config)
  );

  // DELETE /id/:id - Delete reference by citation ID
  route.delete("/id/:id", (c) =>
    handleRemove(c, library, { identifier: c.req.param("id") }, config)
  );

  // Fulltext retrieval routes (require config)
  if (config) {
    // GET /uuid/:uuid/fulltext/discover
    route.get("/uuid/:uuid/fulltext/discover", async (c) => {
      const uuid = c.req.param("uuid");
      const result = await fulltextDiscover(library, {
        identifier: uuid,
        idType: "uuid",
        fulltextConfig: config.fulltext,
      });

      if (!result.success) {
        return c.json({ error: result.error }, 400);
      }

      return c.json(result);
    });

    // POST /uuid/:uuid/fulltext/fetch
    route.post("/uuid/:uuid/fulltext/fetch", async (c) => {
      const uuid = c.req.param("uuid");
      let body: { source?: string; force?: boolean } = {};
      try {
        body = await c.req.json();
      } catch {
        // No body is OK - use defaults
      }

      const result = await fulltextFetch(library, {
        identifier: uuid,
        idType: "uuid",
        fulltextConfig: config.fulltext,
        fulltextDirectory: config.attachments.directory,
        source: body.source as FulltextSource | undefined,
        force: body.force,
      });

      if (!result.success) {
        return c.json({ error: result.error }, 400);
      }

      return c.json(result);
    });

    // POST /uuid/:uuid/fulltext/convert
    route.post("/uuid/:uuid/fulltext/convert", async (c) => {
      const uuid = c.req.param("uuid");
      const body = await c.req.json().catch(() => ({}));

      // Validate body.from and body.converter
      const validFrom = ["xml", "pdf", undefined] as const;
      if (body.from !== undefined && !validFrom.includes(body.from)) {
        return c.json({ error: `Invalid 'from' value: must be 'xml', 'pdf', or omitted` }, 400);
      }
      if (body.converter !== undefined && typeof body.converter !== "string") {
        return c.json({ error: `Invalid 'converter' value: must be a string or omitted` }, 400);
      }

      const result = await fulltextConvert(library, {
        identifier: uuid,
        idType: "uuid",
        fulltextDirectory: config.attachments.directory,
        from: body.from as "xml" | "pdf" | undefined,
        converter: body.converter as string | undefined,
        fulltextConfig: config.fulltext,
      });

      if (!result.success) {
        return c.json({ error: result.error, code: result.code, hints: result.hints }, 400);
      }

      return c.json(result);
    });
  }

  return route;
}
