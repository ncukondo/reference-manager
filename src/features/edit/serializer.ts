import type { CslItem } from "../../core/csl-json/types.js";
import type { EditFormat } from "./edit-session.js";
import { deserializeFromJson, serializeToJson } from "./json-serializer.js";
import { deserializeFromYaml } from "./yaml-deserializer.js";
import { serializeToYaml } from "./yaml-serializer.js";

/** The text that the editor shows. */
export function serialize(items: CslItem[], format: EditFormat): string {
  return format === "yaml" ? serializeToYaml(items) : serializeToJson(items);
}

/** Read the text back. `_extractedUuid` tells which reference an item belongs to. */
export function deserialize(content: string, format: EditFormat): Record<string, unknown>[] {
  return format === "yaml" ? deserializeFromYaml(content) : deserializeFromJson(content);
}
