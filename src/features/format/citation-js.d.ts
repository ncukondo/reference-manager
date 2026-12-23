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

  interface Plugins {
    config: {
      get(plugin: "@csl"): CSLConfig;
    };
    input: {
      /** Run a single step of the parsing chain */
      chainLink(input: unknown): unknown;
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
