import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";

/**
 * Compute SHA-256 hash of a string (as UTF-8) or of raw bytes
 */
export function computeHash(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

/**
 * Compute SHA-256 hash of a file
 */
export async function computeFileHash(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);

    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", (error) => reject(error));
  });
}
