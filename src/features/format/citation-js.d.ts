/**
 * Type definitions for @citation-js/core
 * @citation-js/core does not include TypeScript definitions
 * See: https://github.com/citation-js/citation-js/issues/104
 */

declare module "@citation-js/core" {
  export interface CiteOptions {
    forceType?: string;
  }

  export interface GetOptions {
    format?: "real" | "string";
    type?: "json" | "string";
  }

  export class Cite {
    constructor(data: unknown, options?: CiteOptions);
    static async(data: unknown, options?: CiteOptions): Promise<Cite>;
    /** The parsed records, before `get` cleans them (absent in the stand-ins of tests) */
    data?: unknown[];
    format(
      format: "bibliography" | "citation",
      options?: {
        format?: "text" | "html" | "rtf";
        template?: string;
        lang?: string;
      }
    ): string;
    get(options?: GetOptions): unknown[];
  }

  interface TemplateConfig {
    add(name: string, template: string): void;
    get(name: string): string | undefined;
    has(name: string): boolean;
  }

  interface CSLConfig {
    templates: TemplateConfig;
  }

  interface BibtexConfig {
    constants: {
      /** LaTeX commands with arguments; each function has one parameter per argument */
      argumentCommands: Record<string, (...args: string[]) => string>;
      formattingCommands: Record<string, string | undefined>;
    };
  }

  interface Plugins {
    config: {
      get(plugin: "@csl"): CSLConfig;
      get(plugin: "@bibtex"): BibtexConfig;
    };
    input: {
      /** Run the parser of a type, a single step of the parsing chain */
      data(input: unknown, type: string): unknown;
      /** Type of an input, guessed from it */
      type(input: unknown): string;
    };
  }

  export const plugins: Plugins;

  interface Util {
    setUserAgent(userAgent: string): void;
  }

  export const util: Util;

  /** Keeps every request as `[scope, [method, url, options]]` in `_log` (internal, may be absent) */
  export const logger: { _log?: unknown[] } | undefined;
}

declare module "@citation-js/plugin-csl" {
  // Plugin is imported for side effects only
}

declare module "@citation-js/plugin-doi" {
  // Plugin is imported for side effects only
}

declare module "@citation-js/plugin-bibtex" {
  // Plugin is imported for side effects only
}

declare module "@citation-js/plugin-ris" {
  // Plugin is imported for side effects only
}
