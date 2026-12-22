import { describe, expect, it } from "vitest";
import {
  buildUserAgent,
  contactAddress,
  serviceOfUrl,
  splitContactHint,
  withContactHint,
} from "./contact.js";

describe("contact", () => {
  const email = "user@example.com";

  describe("contactAddress", () => {
    it("returns the trimmed address", () => {
      expect(contactAddress({ email: ` ${email} ` })).toBe(email);
    });

    it.each([undefined, "", "   "])("returns undefined for %j", (value) => {
      expect(contactAddress({ email: value })).toBeUndefined();
    });
  });

  describe("buildUserAgent", () => {
    it("names the tool and its project page, with no contact when none is given", () => {
      const ua = buildUserAgent();
      expect(ua).toMatch(
        /^reference-manager\/\S+ \(https:\/\/github\.com\/ncukondo\/reference-manager\)$/
      );
    });

    it("adds the given address as mailto", () => {
      expect(buildUserAgent(email)).toMatch(/; mailto:user@example\.com\)$/);
    });

    it("treats a blank address as none", () => {
      expect(buildUserAgent("  ")).not.toContain("mailto");
    });
  });

  describe("serviceOfUrl", () => {
    it.each([
      ["https://api.crossref.org/works/10.1000%2Fxyz", "crossref"],
      ["https://openlibrary.org/api/books?bibkeys=ISBN:1", "openlibrary"],
      ["https://www.googleapis.com/books/v1/volumes?q=isbn:1", undefined],
      ["not a url", undefined],
    ])("%s -> %s", (url, service) => {
      expect(serviceOfUrl(url)).toBe(service);
    });
  });

  describe("withContactHint", () => {
    it.each([429, 403])("tells how to set an address when Crossref answers %i", (status) => {
      const message = withContactHint("Failed", "crossref", status, {});

      expect(message).toMatch(/^Failed\. /);
      expect(message).toContain("Crossref");
      expect(message).not.toContain("Open Library");
      expect(message).toContain('"email"');
      expect(message).toContain("REFERENCE_MANAGER_EMAIL");
    });

    it("names Open Library for Open Library", () => {
      const message = withContactHint("Failed", "openlibrary", 429, {});

      expect(message).toContain("Open Library");
      expect(message).not.toContain("Crossref");
    });

    it("gives no hint for a service whose limit does not depend on a contact", () => {
      expect(withContactHint("Failed", undefined, 429, {})).toBe("Failed");
    });

    it("gives no hint when an address is set", () => {
      expect(withContactHint("Failed", "crossref", 429, { email })).toBe("Failed");
    });

    it("gives a hint when the address is blank", () => {
      expect(withContactHint("Failed", "crossref", 429, { email: " " })).not.toBe("Failed");
    });

    it("gives no hint for other statuses", () => {
      expect(withContactHint("Failed", "crossref", 404, {})).toBe("Failed");
      expect(withContactHint("Failed", "crossref", undefined, {})).toBe("Failed");
    });
  });

  describe("splitContactHint", () => {
    it("splits the hint off an error", () => {
      const error = withContactHint("Crossref API responded with status 429", "crossref", 429, {});

      const { message, hint } = splitContactHint(error);

      expect(message).toBe("Crossref API responded with status 429");
      expect(hint).toContain("REFERENCE_MANAGER_EMAIL");
      expect(error).toBe(`${message}. ${hint}`);
    });

    it("leaves an error without a hint as it is", () => {
      expect(splitContactHint("Not found")).toEqual({ message: "Not found" });
    });
  });
});
