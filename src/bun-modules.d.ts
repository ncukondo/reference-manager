/** The parts of Bun's built-in modules that the single binary uses. */

declare module "bun:sqlite" {
  export class Database {
    constructor(path: string, options?: { create?: boolean; readwrite?: boolean });
    exec(sql: string): void;
    close(): void;
  }
}

declare module "bun:ffi" {
  export function dlopen(
    library: string,
    symbols: Record<string, { args: string[]; returns: string }>
  ): { symbols: Record<string, (...args: unknown[]) => unknown>; close(): void };
}
