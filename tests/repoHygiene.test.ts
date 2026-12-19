/**
 * Nothing the application needs may be invisible to git.
 *
 * `coverage/` in `.gitignore` — meant for test-coverage output — also matched
 * `src/app/settings/content/coverage/`, so an entire route was silently never
 * committed. It existed on one machine, worked there, was documented and
 * linked from Settings, and was simply absent from the repository. A fresh
 * clone got a 404.
 *
 * The rule that catches that class of mistake is simple: if it is under `src`,
 * `tests`, `docs` or `pipeline`, git must be able to see it.
 */

import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

/** Paths git is deliberately ignoring under a directory. */
function ignoredUnder(dir: string): string[] {
  const output = execFileSync(
    "git",
    ["status", "--ignored", "--porcelain", "--", dir],
    { encoding: "utf8" },
  );
  return output
    .split("\n")
    .filter((line) => line.startsWith("!! "))
    .map((line) => line.slice(3).trim())
    .filter(Boolean);
}

describe("the repository can see its own source", () => {
  it("ignores nothing under src", () => {
    expect(ignoredUnder("src")).toEqual([]);
  });

  it("ignores nothing under tests or docs", () => {
    expect(ignoredUnder("tests")).toEqual([]);
    expect(ignoredUnder("docs")).toEqual([]);
  });

  it("ignores only build artefacts under pipeline", () => {
    const allowed = /^pipeline\/(\.venv|\.pytest_cache|.*__pycache__)\//;
    const unexpected = ignoredUnder("pipeline").filter((p) => !allowed.test(p));
    expect(unexpected).toEqual([]);
  });

  it("keeps the coverage route visible", () => {
    // Named explicitly, because this is the file that was actually lost.
    // `git check-ignore` exits 0 when a path IS ignored, so a matching rule
    // would return a path here instead of throwing.
    let matchedRule: string | null = null;
    try {
      matchedRule = execFileSync(
        "git",
        ["check-ignore", "-v", "src/app/settings/content/coverage/page.tsx"],
        { encoding: "utf8" },
      ).trim();
    } catch {
      matchedRule = null; // exit 1: not ignored, which is correct
    }
    expect(matchedRule).toBeNull();
  });
});
