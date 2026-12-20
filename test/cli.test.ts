import { test } from "node:test";
import assert from "node:assert/strict";
import { main } from "../src/main.ts";
import type { PathFs } from "../src/path.ts";

function makeFs(dirs: string[], files: string[], pathValue: string): PathFs {
  return {
    platform: "linux",
    env: { PATH: pathValue, PATHEXT: ".COM;.EXE;.BAT;.CMD" },
    cwd: "/work",
    delimiter: ":",
    kind(path) {
      if (dirs.includes(path)) return "dir";
      if (files.includes(path)) return "file";
      return "missing";
    },
    isExecutable(path) {
      return files.includes(path);
    },
    readdir(path) {
      return files
        .filter((file) => file.slice(0, file.lastIndexOf("/")) === path)
        .map((file) => file.slice(file.lastIndexOf("/") + 1));
    },
    realpath(path) {
      return path;
    },
  };
}

function capture(): { out: string[]; err: string[]; io: { stdout: (t: string) => void; stderr: (t: string) => void } } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      stdout: (text) => out.push(text),
      stderr: (text) => err.push(text),
    },
  };
}

test("cli text output shows the winning executable", async () => {
  const fs = makeFs(["/a", "/b"], ["/a/tool", "/b/tool"], "/a:/b");
  const { io, out } = capture();
  const code = await main(["tool"], fs, io);
  assert.equal(code, 0);
  assert.match(out.join(""), /command: tool/);
  assert.match(out.join(""), /winner {2} \/a\/tool/);
  assert.match(out.join(""), /shadowed \/b\/tool/);
});

test("cli --json emits the full report", async () => {
  const fs = makeFs(["/a"], ["/a/tool"], "/a");
  const { io, out } = capture();
  await main(["tool", "--json"], fs, io);
  const report = JSON.parse(out.join(""));
  assert.equal(report.command, "tool");
  assert.equal(report.hits.length, 1);
  assert.equal(report.hits[0].wins, true);
});

test("cli --json without a command reports PATH entries", async () => {
  const fs = makeFs(["/a", "/b"], [], "/a:/gone:/a");
  const { io, out } = capture();
  const code = await main(["--json"], fs, io);
  assert.equal(code, 0);
  const report = JSON.parse(out.join(""));
  assert.equal(report.entries.length, 3);
  assert.equal(report.duplicates.length, 1);
  assert.equal(report.missing.length, 1);
});

test("cli exits 1 when the command is not found", async () => {
  const fs = makeFs(["/a"], [], "/a");
  const { io, out } = capture();
  const code = await main(["nope"], fs, io);
  assert.equal(code, 1);
  assert.match(out.join(""), /no executable found/);
});

test("cli exits 0 when the command is found", async () => {
  const fs = makeFs(["/a"], ["/a/tool"], "/a");
  const { io } = capture();
  assert.equal(await main(["tool"], fs, io), 0);
});

test("cli exits 2 for an unknown option", async () => {
  const fs = makeFs([], [], "");
  const { io, err } = capture();
  assert.equal(await main(["--wat"], fs, io), 2);
  assert.match(err.join(""), /unknown option/);
});

test("cli exits 2 for two commands", async () => {
  const fs = makeFs([], [], "");
  const { io, err } = capture();
  assert.equal(await main(["node", "npm"], fs, io), 2);
  assert.match(err.join(""), /only one command/);
});

test("cli --dupes prints only duplicate and missing entries", async () => {
  const fs = makeFs(["/a"], [], "/a:/gone:/a");
  const { io, out } = capture();
  assert.equal(await main(["--dupes"], fs, io), 0);
  const text = out.join("");
  assert.match(text, /1 duplicate, 1 missing directory/);
  assert.match(text, /duplicate\s+\/a\s+\(entries 0, 2\)/);
  assert.match(text, /missing\s+\/gone\s+\(entry 1\)/);
  assert.ok(!text.includes("version managers"));
  assert.ok(!text.includes("PATH inspection"));
});

test("cli --dupes on a clean PATH says so", async () => {
  const fs = makeFs(["/a"], [], "/a");
  const { io, out } = capture();
  await main(["--dupes"], fs, io);
  assert.equal(out.join("").trim(), "pathdebug --dupes: PATH looks clean (1 entry)");
});

test("cli --dupes --json prints only the focused report", async () => {
  const fs = makeFs(["/a"], [], "/a:/gone:/a");
  const { io, out } = capture();
  await main(["--dupes", "--json"], fs, io);
  const report = JSON.parse(out.join(""));
  assert.deepEqual(Object.keys(report), ["platform", "delimiter", "duplicates", "missing"]);
  assert.equal(report.duplicates.length, 1);
  assert.equal(report.missing.length, 1);
});

test("cli rejects --dupes with a command, --quiet or --verbose", async () => {
  const fs = makeFs([], [], "");
  const { io, err } = capture();
  assert.equal(await main(["--dupes", "node"], fs, io), 2);
  assert.match(err.join(""), /does not take a command/);
  assert.equal(await main(["--dupes", "--quiet"], fs, io), 2);
  assert.match(err.join(""), /cannot be combined/);
  assert.equal(await main(["--dupes", "--verbose"], fs, io), 2);
});

test("cli --help prints usage and exits 0", async () => {
  const fs = makeFs([], [], "");
  const { io, out } = capture();
  assert.equal(await main(["--help"], fs, io), 0);
  assert.match(out.join(""), /Usage:\n {2}pathdebug/);
});

test("cli --version prints the version", async () => {
  const fs = makeFs([], [], "");
  const { io, out } = capture();
  assert.equal(await main(["--version"], fs, io), 0);
  assert.equal(out.join("").trim(), "0.1.0");
});

test("cli text output lists version managers and duplicates", async () => {
  const fs: PathFs = {
    ...makeFs(
      ["/home/u/.nvm/versions/node/v20/bin", "/usr/bin"],
      [],
      "/home/u/.nvm/versions/node/v20/bin:/usr/bin:/usr/bin",
    ),
  };
  const { io, out } = capture();
  await main([], fs, io);
  const text = out.join("");
  assert.match(text, /version managers/);
  assert.match(text, /nvm/);
  assert.match(text, /duplicates/);
});

test("cli --quiet prints only the winning executable", async () => {
  const fs = makeFs(["/a", "/b"], ["/a/tool", "/b/tool"], "/a:/b");
  const { io, out } = capture();
  assert.equal(await main(["tool", "--quiet"], fs, io), 0);
  assert.equal(out.join("").trim(), "/a/tool");
});

test("cli -q without a command prints a PATH summary", async () => {
  const fs = makeFs(["/a", "/b"], [], "/a:/gone:/a");
  const { io, out } = capture();
  await main(["-q"], fs, io);
  assert.equal(out.join("").trim(), "PATH problems: 1 duplicate, 1 missing directory");
});

test("cli --quiet on a clean PATH says so", async () => {
  const fs = makeFs(["/a"], [], "/a");
  const { io, out } = capture();
  await main(["--quiet"], fs, io);
  assert.match(out.join(""), /PATH looks clean \(1 entries\)/);
});

test("cli --quiet reports a missing command and exits 1", async () => {
  const fs = makeFs(["/a"], [], "/a");
  const { io, out } = capture();
  assert.equal(await main(["nope", "-q"], fs, io), 1);
  assert.match(out.join(""), /nope: not found on PATH/);
});

test("cli --verbose adds the raw PATH value and per-hit details", async () => {
  const fs = makeFs(["/a", "/b"], ["/a/tool", "/b/tool"], "/a:/b");
  const { io, out } = capture();
  await main(["tool", "--verbose"], fs, io);
  const text = out.join("");
  assert.match(text, /PATH=\/a:\/b/);
  assert.match(text, /extension \(none\) {2}rank 0/);
  assert.match(text, /shadowed by \/a\/tool/);
});

test("cli --verbose shows a raw entry that differs from its resolved path", async () => {
  const fs = makeFs(["/a"], [], "/a/");
  const { io, out } = capture();
  await main(["--verbose"], fs, io);
  assert.match(out.join(""), /raw: \/a\//);
});

test("cli rejects --quiet or --verbose combined with --json", async () => {
  const fs = makeFs([], [], "");
  const { io, err } = capture();
  assert.equal(await main(["--quiet", "--verbose"], fs, io), 2);
  assert.match(err.join(""), /cannot be combined/);
  assert.equal(await main(["--quiet", "--json"], fs, io), 2);
  assert.equal(await main(["--verbose", "--json"], fs, io), 2);
});
