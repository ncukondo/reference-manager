import { describe, expect, it } from "vitest";
import { mergeConfig } from "vitest/config";
import baseConfig from "../vitest.config";
import workspace from "../vitest.workspace";

/**
 * A project of vitest.workspace.ts is merged with the config it extends, and merging joins arrays
 * instead of replacing them: an `include` in the base would add every test to every project, so
 * `npm run test:e2e` would run the unit and remote tests too.
 */
describe("vitest projects", () => {
  const projects = workspace as Array<{
    extends?: string;
    test: { name: string; include: string[] };
  }>;

  it.each(projects.map((project) => [project.test.name, project] as const))(
    "should give %s only the files of its own include",
    (_, project) => {
      const merged = project.extends ? mergeConfig(baseConfig, project) : project;
      expect(merged.test?.include).toEqual(project.test.include);
    }
  );

  it("should keep the e2e and remote tests out of the unit project", () => {
    const byName = Object.fromEntries(projects.map((project) => [project.test.name, project.test]));
    const unit = byName.unit as { exclude?: string[] };
    expect(unit.exclude).toEqual(
      expect.arrayContaining([...(byName.e2e?.include ?? []), ...(byName.remote?.include ?? [])])
    );
  });
});
