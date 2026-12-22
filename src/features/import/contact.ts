/**
 * The user's contact address for external services (#162).
 *
 * It comes from the `email` setting or `REFERENCE_MANAGER_EMAIL`; nothing in the source. Crossref (DOI)
 * and Open Library (ISBN) ask clients for one, and allow more requests from those that give it. No
 * service requires it, so without one the requests carry none.
 *
 * Kept apart from the fetcher, which loads citation-js: the CLI's output reads the hints too.
 */

import packageJson from "../../../package.json" with { type: "json" };

/**
 * Contact address of the user, from the `email` setting (env `REFERENCE_MANAGER_EMAIL`).
 */
export interface ContactOptions {
  email?: string | undefined;
}

/** The address to send: trimmed, undefined when blank */
export function contactAddress(contact: ContactOptions): string | undefined {
  const address = contact.email?.trim();
  return address ? address : undefined;
}

/**
 * User-Agent naming this tool, with the user's address as `mailto` when one is set.
 */
export function buildUserAgent(email?: string): string {
  const address = contactAddress({ email });
  const project = "https://github.com/ncukondo/reference-manager";
  return address
    ? `reference-manager/${packageJson.version} (${project}; mailto:${address})`
    : `reference-manager/${packageJson.version} (${project})`;
}

/** Services whose limit is higher for clients that give a contact address */
export type ContactService = "crossref" | "openlibrary";

const SERVICE_HOSTS: Record<string, ContactService> = {
  "api.crossref.org": "crossref",
  "openlibrary.org": "openlibrary",
};

/** The service a request went to, when its limit depends on a contact address */
export function serviceOfUrl(url: string): ContactService | undefined {
  try {
    return SERVICE_HOSTS[new URL(url).hostname];
  } catch {
    return undefined;
  }
}

const HOW_TO_SET = 'set "email" in the config or the REFERENCE_MANAGER_EMAIL environment variable';

/** Shown when a service limits a client that gave no contact address */
const CONTACT_HINTS: Record<ContactService, string> = {
  crossref: `Crossref allows more requests from clients that give a contact address: ${HOW_TO_SET}.`,
  openlibrary: `Open Library allows more requests from clients that give a contact address: ${HOW_TO_SET}.`,
};

/** Statuses a service answers when it limits or blocks a client */
const LIMITED_STATUSES = new Set([403, 429]);

/**
 * Add how to set a contact address to an error, when a service that allows more requests with one
 * limited or blocked a client without one.
 */
export function withContactHint(
  message: string,
  service: ContactService | undefined,
  status: unknown,
  contact: ContactOptions
): string {
  if (service === undefined || contactAddress(contact) !== undefined) return message;
  if (typeof status !== "number" || !LIMITED_STATUSES.has(status)) return message;
  return `${message}. ${CONTACT_HINTS[service]}`;
}

/**
 * Split the hint off an error, so that the CLI can print it whole on its own line.
 */
export function splitContactHint(error: string): { message: string; hint?: string } {
  for (const hint of Object.values(CONTACT_HINTS)) {
    const suffix = `. ${hint}`;
    if (error.endsWith(suffix)) {
      return { message: error.slice(0, -suffix.length), hint };
    }
  }
  return { message: error };
}
