import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildEntries,
  buildReport,
  dedupeKey,
  findCommand,
  normalizeEntry,
  splitPathList,
} from "../src/path.ts";
import type { PathFs } from "../src/path.ts";

interface FakeOptions {
  platform?: NodeJS.Platform;
  dirs?: string[];
  files?: string[];
  nonExecutable?: string[];
  env?: Record<string, string | undefined>;
  cwd?: string;
  unreadable?: string[];
}

export function makeFs(options: FakeOptions = {}): PathFs {
  const platform = options.platform ?? "linux";
  const dirs = new Set(options.dirs ?? []);
  const files = new Set(options.files ?? []);
  const nonExecutable = new Set(options.nonExecutable ?? []);
  const unreadable = new Set(options.unreadable ?? []);
  const env: Record<string, string | undefined> = { PATH: "", ...options.env };
  const cwd = options.cwd ?? (platform === "win32" ? "C:\\work" : "/work");
  return {
    platform,
    env,
    cwd,
    delimiter: platform === "win32" ? ";" : ":",
    kind(path) {
      if (dirs.has(path)) return "dir";
      if (files.has(path)) return "file";
      return "missing";
    },
    isExecutable(path) {
      return files.has(path) && !nonExecutable.has(path);
    },
    readdir(path) {
      if (unreadable.has(path)) throw new Error("EACCES");
      const names: string[] = [];
      for (const entry of [...dirs, ...files]) {
        const cut = Math.max(entry.lastIndexOf("/"), entry.lastIndexOf("\\"));
        const parent = entry.slice(0, cut);
        if (parent === path) names.push(entry.slice(cut + 1));
      }
      return names;
    },
    realpath(path) {
      return path;
    },
  };
}

test("splitPathList keeps empty entries", () => {
  assert.deepEqual(splitPathList("/a::/b:", ":"), ["/a", "", "/b", ""]);
});

test("normalizeEntry strips surrounding quotes", () => {
  assert.equal(normalizeEntry('"C:\\Program Files\\nodejs"', "win32", "C:\\work"), "C:\\Program Files\\nodejs");
});

test("normalizeEntry removes a trailing separator", () => {
  assert.equal(normalizeEntry("C:\\bin\\", "win32", "C:\\work"), "C:\\bin");
});

test("normalizeEntry keeps a drive root intact", () => {
  assert.equal(normalizeEntry("C:\\", "win32", "C:\\work"), "C:\\");
});

test("normalizeEntry resolves a relative entry against cwd", () => {
  assert.equal(normalizeEntry("tools", "linux", "/work"), "/work/tools");
});

test("normalizeEntry resolves dot segments", () => {
  assert.equal(normalizeEntry(".", "linux", "/work"), "/work");
  assert.equal(normalizeEntry("../bin", "linux", "/work/app"), "/work/bin");
});

test("normalizeEntry treats an empty entry as cwd", () => {
  assert.equal(normalizeEntry("", "linux", "/work"), "/work");
});

test("dedupeKey is case-insensitive on win32 only", () => {
  assert.equal(dedupeKey("C:\\Bin", "win32"), dedupeKey("c:\\bin", "win32"));
  assert.notEqual(dedupeKey("/Bin", "linux"), dedupeKey("/bin", "linux"));
});

test("buildEntries flags duplicates with the first index", () => {
  const fs = makeFs({
    platform: "win32",
    dirs: ["C:\\a", "C:\\b"],
    env: { PATH: "C:\\a;C:\\b;C:\\A" },
  });
  const entries = buildEntries(fs);
  assert.equal(entries.length, 3);
  assert.equal(entries[2]!.duplicateOf, 0);
  assert.equal(entries[1]!.duplicateOf, null);
});

test("buildEntries flags missing directories", () => {
  const fs = makeFs({ dirs: ["/a"], env: { PATH: "/a:/gone" } });
  const entries = buildEntries(fs);
  assert.equal(entries[0]!.exists, true);
  assert.equal(entries[1]!.exists, false);
});

test("buildEntries classifies an empty entry", () => {
  const fs = makeFs({ dirs: ["/work"], env: { PATH: ":/bin" }, cwd: "/work" });
  const entries = buildEntries(fs);
  assert.equal(entries[0]!.kind, "empty");
  assert.equal(entries[0]!.resolved, "/work");
});

test("buildEntries classifies node_modules/.bin", () => {
  const fs = makeFs({ dirs: ["/p/node_modules/.bin"], env: { PATH: "/p/node_modules/.bin" } });
  assert.equal(buildEntries(fs)[0]!.kind, "node-modules");
});

test("buildEntries detects nvm", () => {
  const fs = makeFs({
    dirs: ["/home/u/.nvm/versions/node/v20/bin"],
    env: { PATH: "/home/u/.nvm/versions/node/v20/bin" },
  });
  const entry = buildEntries(fs)[0]!;
  assert.equal(entry.kind, "version-manager");
  assert.equal(entry.manager, "nvm");
});

test("buildEntries detects pyenv-win", () => {
  const fs = makeFs({
    platform: "win32",
    dirs: ["C:\\Users\\u\\.pyenv\\pyenv-win\\bin"],
    env: { PATH: "C:\\Users\\u\\.pyenv\\pyenv-win\\bin" },
  });
  assert.equal(buildEntries(fs)[0]!.manager, "pyenv");
});

test("buildEntries detects volta", () => {
  const fs = makeFs({
    platform: "win32",
    dirs: ["C:\\Users\\u\\.volta\\bin"],
    env: { PATH: "C:\\Users\\u\\.volta\\bin" },
  });
  assert.equal(buildEntries(fs)[0]!.manager, "volta");
});

test("collectManagers reports an env-only manager", () => {
  const fs = makeFs({ dirs: ["/usr/bin"], env: { PATH: "/usr/bin", NVM_HOME: "C:\\nvm" } });
  const report = buildReport(fs, null);
  const nvm = report.managers.find((manager) => manager.name === "nvm");
  assert.ok(nvm);
  assert.equal(nvm.entryIndex, null);
  assert.match(nvm.evidence, /NVM_HOME/);
});

test("findCommand returns the first match as winner and later ones as shadowed", () => {
  const fs = makeFs({
    dirs: ["/a", "/b"],
    files: ["/a/tool", "/b/tool"],
    env: { PATH: "/a:/b" },
  });
  const entries = buildEntries(fs);
  const { hits } = findCommand("tool", entries, fs);
  assert.equal(hits.length, 2);
  assert.equal(hits[0]!.path, "/a/tool");
  assert.equal(hits[0]!.wins, true);
  assert.equal(hits[1]!.path, "/b/tool");
  assert.equal(hits[1]!.wins, false);
  assert.equal(hits[1]!.shadowedBy, 0);
});

test("findCommand honours PATHEXT order within one directory", () => {
  const fs = makeFs({
    platform: "win32",
    dirs: ["C:\\bin"],
    files: ["C:\\bin\\tool.exe", "C:\\bin\\tool.cmd"],
    env: { PATH: "C:\\bin", PATHEXT: ".COM;.EXE;.BAT;.CMD" },
  });
  const { hits } = findCommand("tool", buildEntries(fs), fs);
  assert.deepEqual(hits.map((hit) => hit.extension), [".exe", ".cmd"]);
  assert.equal(hits[0]!.wins, true);
});

test("findCommand with an explicit extension only looks for that name", () => {
  const fs = makeFs({
    platform: "win32",
    dirs: ["C:\\bin"],
    files: ["C:\\bin\\tool.exe", "C:\\bin\\tool.cmd"],
    env: { PATH: "C:\\bin" },
  });
  const { hits } = findCommand("tool.cmd", buildEntries(fs), fs);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.path, "C:\\bin\\tool.cmd");
});

test("findCommand matches case-insensitively on win32", () => {
  const fs = makeFs({
    platform: "win32",
    dirs: ["C:\\bin"],
    files: ["C:\\bin\\Node.EXE"],
    env: { PATH: "C:\\bin" },
  });
  const { hits } = findCommand("node", buildEntries(fs), fs);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.path, "C:\\bin\\Node.EXE");
});

test("findCommand on POSIX finds an extensionless executable", () => {
  const fs = makeFs({ dirs: ["/bin"], files: ["/bin/tool"], env: { PATH: "/bin" } });
  const { hits } = findCommand("tool", buildEntries(fs), fs);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.extension, "");
});

test("findCommand skips non-executable files on POSIX", () => {
  const fs = makeFs({
    dirs: ["/a", "/b"],
    files: ["/a/tool", "/b/tool"],
    nonExecutable: ["/a/tool"],
    env: { PATH: "/a:/b" },
  });
  const { hits } = findCommand("tool", buildEntries(fs), fs);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.path, "/b/tool");
});

test("findCommand skips duplicate PATH directories", () => {
  const fs = makeFs({
    dirs: ["/a", "/b"],
    files: ["/a/tool", "/b/tool"],
    env: { PATH: "/a:/a:/b" },
  });
  const { hits, warnings } = findCommand("tool", buildEntries(fs), fs);
  assert.equal(hits.length, 2);
  assert.ok(warnings.some((warning) => warning.includes("duplicate PATH entry")));
});

test("findCommand returns no hits for a missing command", () => {
  const fs = makeFs({ dirs: ["/bin"], env: { PATH: "/bin" } });
  assert.deepEqual(findCommand("nope", buildEntries(fs), fs).hits, []);
});

test("findCommand warns when a directory cannot be read", () => {
  const fs = makeFs({ dirs: ["/bin"], unreadable: ["/bin"], env: { PATH: "/bin" } });
  const { hits, warnings } = findCommand("tool", buildEntries(fs), fs);
  assert.equal(hits.length, 0);
  assert.ok(warnings.some((warning) => warning.includes("cannot read directory")));
});

test("buildReport groups duplicates and missing entries", () => {
  const fs = makeFs({ dirs: ["/a", "/b"], env: { PATH: "/a:/b:/a:/gone" } });
  const report = buildReport(fs, "tool");
  assert.equal(report.duplicates.length, 1);
  assert.deepEqual(report.duplicates[0]!.indices, [0, 2]);
  assert.equal(report.missing.length, 1);
  assert.equal(report.command, "tool");
});

test("buildReport resolves a command given as a direct path", () => {
  const fs = makeFs({ files: ["/work/tool"], env: { PATH: "" }, cwd: "/work" });
  const report = buildReport(fs, "./tool");
  assert.equal(report.hits.length, 1);
  assert.equal(report.hits[0]!.dirIndex, -1);
});
