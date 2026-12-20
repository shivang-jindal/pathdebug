import type { CommandHit, PathEntryReport, PathFs, PathReport } from "./path.ts";
import { buildReport } from "./path.ts";

export interface CliIO {
  stdout(text: string): void;
  stderr(text: string): void;
}

export interface ParsedArgs {
  command: string | null;
  json: boolean;
  quiet: boolean;
  verbose: boolean;
  dupes: boolean;
  help: boolean;
  version: boolean;
}

export const HELP = `pathdebug - find out why the wrong version of a command runs

Usage:
  pathdebug [command] [--json | --quiet | --verbose]
  pathdebug --dupes [--json]

Without a command it audits PATH: duplicate entries, directories that do
not exist, ordering, and version managers (nvm, fnm, volta, pyenv, ...).

With a command it lists every executable found on PATH for that command in
the order the OS would try them, which one wins, and which ones are
shadowed. On Windows it honours PATHEXT (.COM/.EXE/.BAT/.CMD/...).

--dupes prints only the entries that are duplicated or point at a directory
that no longer exists - the two things that actually break command lookup.

Options:
  --dupes        Print only duplicate and missing PATH entries.
  --json         Print a machine-readable report (with --dupes: only
                 platform, delimiter, duplicates and missing).
  --quiet, -q    Print one line: the winning executable, or a PATH summary.
  --verbose      Add the raw PATH value, raw entries, and per-hit extension,
                 rank and shadowing details to the text report.
  -h, --help     Show this help.
  -v, --version  Show the version.

Exit codes:
  0  PATH inspected, or the command was found
  1  the command was not found on PATH
  2  invalid usage
`;

export const VERSION = "0.1.0";

export class UsageError extends Error {}

export function parseArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = { command: null, json: false, quiet: false, verbose: false, dupes: false, help: false, version: false };
  for (const arg of argv) {
    if (arg === "--json") parsed.json = true;
    else if (arg === "--quiet" || arg === "-q") parsed.quiet = true;
    else if (arg === "--verbose") parsed.verbose = true;
    else if (arg === "--dupes") parsed.dupes = true;
    else if (arg === "-h" || arg === "--help") parsed.help = true;
    else if (arg === "-v" || arg === "--version") parsed.version = true;
    else if (arg.startsWith("-")) throw new UsageError(`unknown option: ${arg}`);
    else if (parsed.command === null) parsed.command = arg;
    else throw new UsageError(`only one command can be resolved at a time (got "${parsed.command}" and "${arg}")`);
  }
  if (parsed.quiet && parsed.verbose) throw new UsageError("--quiet and --verbose cannot be combined");
  if (parsed.json && parsed.quiet) throw new UsageError("--json and --quiet cannot be combined");
  if (parsed.json && parsed.verbose) throw new UsageError("--json and --verbose cannot be combined");
  if (parsed.dupes && parsed.quiet) throw new UsageError("--dupes and --quiet cannot be combined");
  if (parsed.dupes && parsed.verbose) throw new UsageError("--dupes and --verbose cannot be combined");
  if (parsed.dupes && parsed.command !== null) throw new UsageError(`--dupes audits PATH; it does not take a command (got "${parsed.command}")`);
  return parsed;
}

function renderEntries(entries: PathEntryReport[], verbose: boolean): string[] {
  const lines: string[] = [];
  const width = String(entries.length - 1).length;
  for (const entry of entries) {
    const flags: string[] = [];
    flags.push(entry.exists ? "ok" : "missing");
    if (entry.kind !== "normal") flags.push(entry.kind);
    if (entry.manager) flags.push(`manager:${entry.manager}`);
    if (entry.duplicateOf !== null) flags.push(`duplicate of ${entry.duplicateOf}`);
    if (verbose && entry.raw !== entry.resolved) flags.push(`raw: ${entry.raw === "" ? "(empty)" : entry.raw}`);
    lines.push(`  ${String(entry.index).padStart(width)}  ${entry.resolved}  [${flags.join(", ")}]`);
  }
  return lines;
}

function renderHits(hits: CommandHit[], verbose: boolean): string[] {
  const lines: string[] = [];
  if (hits.length === 0) {
    lines.push("  no executable found");
    return lines;
  }
  for (const hit of hits) {
    const label = hit.wins ? "winner  " : "shadowed";
    const where = hit.dirIndex === -1 ? "direct path" : `PATH entry ${hit.dirIndex}`;
    lines.push(`  ${label} ${hit.path}  (${where})`);
    if (verbose) {
      const shadowedBy = hit.shadowedBy === null ? "" : `  shadowed by ${hits[hit.shadowedBy]?.path ?? "?"}`;
      lines.push(`           extension ${hit.extension || "(none)"}  rank ${hit.rank}${shadowedBy}`);
    }
  }
  return lines;
}

export function renderText(report: PathReport, options: { verbose?: boolean } = {}): string {
  const verbose = options.verbose ?? false;
  const lines: string[] = [];
  lines.push(`pathdebug: PATH inspection (${report.platform}, delimiter "${report.delimiter}")`);
  if (verbose) lines.push(`  PATH=${report.pathValue}`);
  lines.push(`  ${report.entries.length} entries`);
  lines.push(...renderEntries(report.entries, verbose));
  if (report.duplicates.length > 0) {
    lines.push("duplicates");
    for (const duplicate of report.duplicates) {
      lines.push(`  ${duplicate.resolved}  (entries ${duplicate.indices.join(", ")})`);
    }
  }
  if (report.missing.length > 0) {
    lines.push("missing directories");
    for (const missing of report.missing) lines.push(`  entry ${missing.index}: ${missing.path}`);
  }
  if (report.managers.length > 0) {
    lines.push("version managers");
    for (const manager of report.managers) {
      const where = manager.entryIndex === null ? "not on PATH" : `entry ${manager.entryIndex}`;
      lines.push(`  ${manager.name.padEnd(10)} ${manager.evidence}  (${where})`);
    }
  }
  if (report.command !== null) {
    lines.push(`command: ${report.command}`);
    lines.push(...renderHits(report.hits, verbose));
  }
  if (report.warnings.length > 0) {
    lines.push("warnings");
    for (const warning of report.warnings) lines.push(`  - ${warning}`);
  }
  return lines.join("\n");
}

/** One line, meant for scripts: the winner, or a short PATH health summary. */
export function renderQuiet(report: PathReport): string {
  if (report.command !== null) {
    const winner = report.hits.find((hit) => hit.wins);
    return winner ? winner.path : `${report.command}: not found on PATH`;
  }
  const counts: string[] = [];
  if (report.duplicates.length > 0) counts.push(`${report.duplicates.length} duplicate${report.duplicates.length === 1 ? "" : "s"}`);
  if (report.missing.length > 0) counts.push(`${report.missing.length} missing director${report.missing.length === 1 ? "y" : "ies"}`);
  if (counts.length === 0) return `PATH looks clean (${report.entries.length} entries)`;
  return `PATH problems: ${counts.join(", ")}`;
}

/** Only the entries that are duplicated or gone - the ones that break lookup. */
export function renderDupes(report: PathReport): string {
  const duplicates = report.duplicates.length;
  const missing = report.missing.length;
  if (duplicates === 0 && missing === 0) {
    const count = report.entries.length;
    return `pathdebug --dupes: PATH looks clean (${count} entr${count === 1 ? "y" : "ies"})`;
  }

  const counts: string[] = [];
  if (duplicates > 0) counts.push(`${duplicates} duplicate${duplicates === 1 ? "" : "s"}`);
  if (missing > 0) counts.push(`${missing} missing director${missing === 1 ? "y" : "ies"}`);
  const lines = [`pathdebug --dupes: ${counts.join(", ")}`];
  for (const duplicate of report.duplicates) {
    lines.push(`  duplicate  ${duplicate.resolved}  (entries ${duplicate.indices.join(", ")})`);
  }
  for (const item of report.missing) lines.push(`  missing    ${item.path}  (entry ${item.index})`);
  return lines.join("\n");
}

export function renderDupesJson(report: PathReport): string {
  return JSON.stringify(
    { platform: report.platform, delimiter: report.delimiter, duplicates: report.duplicates, missing: report.missing },
    null,
    2,
  );
}

export async function main(argv: string[], fs: PathFs, io: CliIO): Promise<number> {
  let args: ParsedArgs;
  try {
    args = parseArgs(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      io.stderr(`pathdebug: ${error.message}\nTry --help for usage.`);
      return 2;
    }
    throw error;
  }
  if (args.help) {
    io.stdout(HELP);
    return 0;
  }
  if (args.version) {
    io.stdout(`${VERSION}\n`);
    return 0;
  }
  const report = buildReport(fs, args.command);
  if (args.json) {
    io.stdout(`${args.dupes ? renderDupesJson(report) : JSON.stringify(report, null, 2)}\n`);
  } else if (args.dupes) {
    io.stdout(`${renderDupes(report)}\n`);
  } else if (args.quiet) {
    io.stdout(`${renderQuiet(report)}\n`);
  } else {
    io.stdout(`${renderText(report, { verbose: args.verbose })}\n`);
  }
  if (report.command !== null && report.hits.length === 0) return 1;
  return 0;
}
