// @vitest-environment node
// The docs-only classifier that lets documentation-only changes pass the
// required Lemcentre gates without booting the browser guest.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { isDocsOnly } from "../../scripts/lib/docs-only.mjs";

describe("isDocsOnly", () => {
  it("accepts changes confined to docs/, .planning/ and the listed root docs", () => {
    expect(isDocsOnly(["docs/adr/0030-try.md", "docs/specs/x.md"])).toBe(true);
    expect(isDocsOnly([".planning/DEPRECATED.md"])).toBe(true);
    expect(isDocsOnly(["README.md", "CONTEXT.md", "AGENTS.md"])).toBe(true);
  });

  it("refuses any change outside the allowlist", () => {
    expect(isDocsOnly(["docs/adr/x.md", "src/main.tsx"])).toBe(false);
    expect(isDocsOnly([".github/workflows/ci.yml"])).toBe(false);
    expect(isDocsOnly(["ops/lemcentre-runner/README.md"])).toBe(false);
    expect(isDocsOnly(["scripts/docs-only.mjs"])).toBe(false);
    expect(isDocsOnly(["tests/e2e/fixtures/article.md"])).toBe(false);
    expect(isDocsOnly(["src/fixtures/notes.md"])).toBe(false);
  });

  it("never widens to markdown elsewhere or look-alike paths", () => {
    expect(isDocsOnly(["NOTES.md"])).toBe(false);
    expect(isDocsOnly(["src/README.md"])).toBe(false);
    expect(isDocsOnly(["docs"])).toBe(false);
    expect(isDocsOnly(["docsx/a.md"])).toBe(false);
  });

  it("treats an empty or blank change list as not docs-only (full gate)", () => {
    expect(isDocsOnly([])).toBe(false);
    expect(isDocsOnly(["", "  "])).toBe(false);
  });
});

describe("scripts/docs-only.mjs", () => {
  const cli = resolve(import.meta.dirname, "..", "..", "scripts", "docs-only.mjs");
  const run = (input: string) =>
    spawnSync(process.execPath, [cli], { input, encoding: "utf8" }).stdout;

  it("prints true for a docs-only diff and false otherwise", () => {
    expect(run("docs/adr/a.md\nREADME.md\n")).toBe("true\n");
    expect(run("docs/adr/a.md\nsrc/main.tsx\n")).toBe("false\n");
    expect(run("")).toBe("false\n");
  });
});

describe("factory-validation.yml docs-only wiring", () => {
  const doc = parseYaml(
    readFileSync(
      resolve(import.meta.dirname, "..", "..", ".github", "workflows", "factory-validation.yml"),
      "utf8",
    ),
  );
  const job = doc.jobs["factory-validation"];

  it("keeps the required check running on lemcentre, even if classify fails", () => {
    expect(job["runs-on"]).toEqual(["self-hosted", "lemcentre"]);
    expect(job.needs).toBe("classify");
    // never a bare dependency: a failed classify would SKIP the required
    // check, and GitHub counts a skipped required check as passing.
    expect(job.if).toBe("${{ !cancelled() }}");
  });

  it("skips only the guest launch, and only on a docs-only verdict", () => {
    const launch = job.steps.find((step: { id?: string }) => step.id === "launch");
    expect(launch.if).toBe("needs.classify.outputs.docs_only != 'true'");
    expect(doc.jobs.classify["runs-on"]).toBe("ubuntu-latest");
  });
});
