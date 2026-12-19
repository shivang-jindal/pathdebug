/**
 * PATH inspection: split, normalize, dedupe, classify and resolve commands.
 *
 * All platform behaviour (separator, case sensitivity, PATHEXT) comes from the
 * injected PathFs, so the same code runs on win32 and POSIX in tests.
 */

export type EntryKind = "normal" | "empty" | "relative" | "node-modules" | "version-manager";

export interface PathFs {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  cwd: string;
  delimiter: string;
  kind(path: string): "file" | "dir" | "other" | "missing";
  isExecutable(path: string): boolean;
  readdir(path: string): string[];
  realpath(path: string): string | null;
}

export interface PathEntryReport {
  index: number;
  raw: string;
  resolved: string;
  exists: boolean;
  kind: EntryKind;
  manager: string | null;
  duplicateOf: number | null;
}

export interface CommandHit {
  path: string;
  dirIndex: number;
  extension: string;
  rank: number;
  wins: boolean;
  shadowedBy: number | null;
}

export interface ManagerReport {
  name: string;
  evidence: string;
  entryIndex: number | null;
}

export interface PathReport {
  platform: NodeJS.Platform;
  delimiter: string;
  pathValue: string;
  entries: PathEntryReport[];
  duplicates: Array<{ resolved: string; indices: number[] }>;
  missing: Array<{ index: number; path: string }>;
  managers: ManagerReport[];
  command: string | null;
  hits: CommandHit[];
  warnings: string[];
}

interface ManagerPattern {
  name: string;
  pattern: RegExp;
  envKeys: string[];
}

const MANAGER_PATTERNS: ManagerPattern[] = [
  { name: "nvm", pattern: /[\\/]\.nvm[\\/]|[\\/]nvm[\\/]|nvm-windows/i, envKeys: ["NVM_HOME", "NVM_SYMLINK"] },
  { name: "fnm", pattern: /[\\/]\.fnm[\\/]|fnm_multishells|[\\/]fnm[\\/]/i, envKeys: ["FNM_DIR", "FNM_MULTISHELL_PATH"] },
  { name: "volta", pattern: /[\\/]\.volta[\\/]|[\\/]volta[\\/]/i, envKeys: ["VOLTA_HOME"] },
  { name: "pyenv", pattern: /[\\/]\.pyenv[\\/]|pyenv-win|[\\/]pyenv[\\/]/i, envKeys: ["PYENV_ROOT", "PYENV"] },
  { name: "asdf", pattern: /[\\/]\.asdf[\\/]/i, envKeys: ["ASDF_DATA_DIR", "ASDF_DIR"] },
  { name: "mise", pattern: /[\\/]mise[\\/](shims|installs)/i, envKeys: ["MISE_DATA_DIR"] },
  { name: "scoop", pattern: /[\\/]scoop[\\/]shims/i, envKeys: ["SCOOP"] },
  { name: "chocolatey", pattern: /[\\/]chocolatey[\\/]bin/i, envKeys: ["ChocolateyInstall"] },
  { name: "conda", pattern: /[\\/](anaconda3|miniconda3|conda)[\\/]/i, envKeys: ["CONDA_PREFIX"] },
  { name: "bun", pattern: /[\\/]\.bun[\\/]/i, envKeys: ["BUN_INSTALL"] },
  { name: "deno", pattern: /[\\/]\.deno[\\/]bin/i, envKeys: ["DENO_INSTALL"] },
  { name: "pnpm", pattern: /[\\/]pnpm[\\/]/i, envKeys: ["PNPM_HOME"] },
  { name: "nodist", pattern: /[\\/]nodist[\\/]/i, envKeys: ["NODIST_PREFIX"] },
  { name: "rbenv", pattern: /[\\/]\.rbenv[\\/]/i, envKeys: ["RBENV_ROOT"] },
];

export function pathSeparator(platform: NodeJS.Platform): string {
  return platform === "win32" ? "\\" : "/";
}

export function joinPath(dir: string, name: string, platform: NodeJS.Platform): string {
  const sep = pathSeparator(platform);
  if (dir === "") return name;
  if (dir.endsWith(sep)) return `${dir}${name}`;
  return `${dir}${sep}${name}`;
}

function baseName(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return path.slice(cut + 1);
}

/** Split a PATH value, keeping empty entries because they are meaningful. */
export function splitPathList(value: string, delimiter: string): string[] {
  return value.split(delimiter);
}

function stripQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function isAbsolute(entry: string, platform: NodeJS.Platform): boolean {
  if (platform === "win32") return /^[a-zA-Z]:[\\/]/.test(entry) || entry.startsWith("\\\\");
  return entry.startsWith("/");
}

function collapseDots(path: string, platform: NodeJS.Platform): string {
  if (platform === "win32") {
    const drive = /^([a-zA-Z]:)[\\/]/.exec(path);
    const unc = /^(\\\\[^\\/]+[\\/][^\\/]+)[\\/]/.exec(path);
    let prefix = "";
    let rest = path;
    if (drive) {
      prefix = `${drive[1]}\\`;
      rest = path.slice(drive[0].length);
    } else if (unc) {
      prefix = `${unc[1]}\\`;
      rest = path.slice(unc[0].length);
    }
    const stack: string[] = [];
    for (const part of rest.split(/[\\/]+/)) {
      if (part === "" || part === ".") continue;
      if (part === "..") {
        if (stack.length > 0) stack.pop();
      } else {
        stack.push(part);
      }
    }
    return prefix + stack.join("\\");
  }
  const absolute = path.startsWith("/");
  const stack: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (stack.length > 0) stack.pop();
    } else {
      stack.push(part);
    }
  }
  return `${absolute ? "/" : ""}${stack.join("/")}`;
}

function trimTrailingSeparator(entry: string, platform: NodeJS.Platform): string {
  const sep = pathSeparator(platform);
  let out = entry;
  while (out.length > 1 && out.endsWith(sep)) {
    if (/^[a-zA-Z]:[\\/]$/.test(out)) break;
    out = out.slice(0, -1);
  }
  return out;
}

/** Turn one raw PATH entry into an absolute, separator-normalized path. */
export function normalizeEntry(raw: string, platform: NodeJS.Platform, cwd: string): string {
  let entry = stripQuotes(raw);
  if (platform === "win32") entry = entry.replace(/\//g, "\\");
  if (platform === "win32" && /^[a-zA-Z]:$/.test(entry)) entry = `${entry}\\`;
  if (entry === "") entry = cwd;
  else if (!isAbsolute(entry, platform)) entry = joinPath(cwd, entry, platform);
  entry = collapseDots(entry, platform);
  if (entry === "") entry = platform === "win32" ? "\\" : "/";
  return trimTrailingSeparator(entry, platform);
}

export function dedupeKey(resolved: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function detectManagerForPath(
  resolved: string,
  env: Record<string, string | undefined>,
): { name: string; evidence: string } | null {
  const normalized = resolved.replace(/\//g, "\\");
  for (const candidate of MANAGER_PATTERNS) {
    if (candidate.pattern.test(normalized)) {
      return { name: candidate.name, evidence: resolved };
    }
    for (const key of candidate.envKeys) {
      const value = env[key];
      if (value && normalized.toLowerCase().startsWith(value.replace(/\//g, "\\").toLowerCase())) {
        return { name: candidate.name, evidence: `${resolved} (matches $${key})` };
      }
    }
  }
  return null;
}

function classify(
  raw: string,
  resolved: string,
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
): { kind: EntryKind; manager: string | null } {
  const manager = detectManagerForPath(resolved, env);
  if (manager) return { kind: "version-manager", manager: manager.name };
  if (raw.trim() === "") return { kind: "empty", manager: null };
  if (/[\\/]node_modules[\\/]\.bin([\\/]|$)/i.test(resolved)) return { kind: "node-modules", manager: null };
  if (!isAbsolute(stripQuotes(raw), platform)) return { kind: "relative", manager: null };
  return { kind: "normal", manager: null };
}

export function buildEntries(fs: PathFs): PathEntryReport[] {
  const rawEntries = splitPathList(fs.env.PATH ?? "", fs.delimiter);
  const seen = new Map<string, number>();
  return rawEntries.map((raw, index) => {
    const resolved = normalizeEntry(raw, fs.platform, fs.cwd);
    const key = dedupeKey(resolved, fs.platform);
    const first = seen.get(key);
    if (first === undefined) seen.set(key, index);
    const { kind, manager } = classify(raw, resolved, fs.env, fs.platform);
    return {
      index,
      raw,
      resolved,
      exists: fs.kind(resolved) === "dir",
      kind,
      manager,
      duplicateOf: first === undefined ? null : first,
    };
  });
}

function extensionOf(name: string): string {
  const base = baseName(name);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot).toLowerCase() : "";
}

function pathextList(fs: PathFs): string[] {
  const value = fs.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD";
  return value
    .split(";")
    .map((ext) => ext.trim().toLowerCase())
    .filter((ext) => ext.startsWith(".") && ext.length > 1);
}

function candidateNames(command: string, fs: PathFs): Array<{ name: string; extension: string }> {
  if (fs.platform !== "win32") return [{ name: command, extension: extensionOf(command) }];
  if (extensionOf(command) !== "") return [{ name: command, extension: extensionOf(command) }];
  const out: Array<{ name: string; extension: string }> = [];
  for (const ext of pathextList(fs)) out.push({ name: command + ext, extension: ext });
  return out;
}

function isExecutableFile(path: string, fs: PathFs): boolean {
  if (fs.kind(path) !== "file") return false;
  if (fs.platform === "win32") {
    return pathextList(fs).includes(extensionOf(path));
  }
  return fs.isExecutable(path);
}

/** Every executable for `command` on PATH, in the order the OS would try them. */
export function findCommand(
  command: string,
  entries: PathEntryReport[],
  fs: PathFs,
): { hits: CommandHit[]; warnings: string[] } {
  const warnings: string[] = [];
  const hits: CommandHit[] = [];
  const seenDirs = new Set<number>();
  const candidates = candidateNames(command, fs);
  const caseInsensitive = fs.platform === "win32";

  for (const entry of entries) {
    if (!entry.exists) continue;
    if (entry.duplicateOf !== null) {
      if (!seenDirs.has(entry.duplicateOf)) {
        seenDirs.add(entry.duplicateOf);
        warnings.push(`duplicate PATH entry ${entry.resolved} (index ${entry.index}) skipped for command lookup`);
      }
      continue;
    }
    let listing: string[];
    try {
      listing = fs.readdir(entry.resolved);
    } catch {
      warnings.push(`cannot read directory ${entry.resolved}`);
      continue;
    }
    const byName = new Map<string, string>();
    for (const name of listing) {
      const key = caseInsensitive ? name.toLowerCase() : name;
      if (!byName.has(key)) byName.set(key, name);
    }
    for (const candidate of candidates) {
      const key = caseInsensitive ? candidate.name.toLowerCase() : candidate.name;
      const actual = byName.get(key);
      if (actual === undefined) continue;
      const full = joinPath(entry.resolved, actual, fs.platform);
      if (!isExecutableFile(full, fs)) continue;
      hits.push({
        path: full,
        dirIndex: entry.index,
        extension: candidate.extension,
        rank: hits.length,
        wins: hits.length === 0,
        shadowedBy: hits.length === 0 ? null : 0,
      });
    }
  }
  return { hits, warnings };
}

/** Resolve a command that contains a path separator directly instead of via PATH. */
export function findDirect(
  command: string,
  fs: PathFs,
): CommandHit[] {
  const candidate = isAbsolute(command, fs.platform)
    ? trimTrailingSeparator(command.replace(/\//g, pathSeparator(fs.platform)), fs.platform)
    : normalizeEntry(command, fs.platform, fs.cwd);
  if (!isExecutableFile(candidate, fs)) return [];
  return [{ path: candidate, dirIndex: -1, extension: extensionOf(candidate), rank: 0, wins: true, shadowedBy: null }];
}

export function collectManagers(entries: PathEntryReport[], env: Record<string, string | undefined>): ManagerReport[] {
  const managers: ManagerReport[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!entry.manager) continue;
    const key = `${entry.manager}:${entry.index}`;
    if (seen.has(key)) continue;
    seen.add(key);
    managers.push({ name: entry.manager, evidence: entry.resolved, entryIndex: entry.index });
  }
  for (const pattern of MANAGER_PATTERNS) {
    if (managers.some((manager) => manager.name === pattern.name)) continue;
    for (const key of pattern.envKeys) {
      const value = env[key];
      if (value) {
        managers.push({ name: pattern.name, evidence: `$${key}=${value} (not on PATH)`, entryIndex: null });
        break;
      }
    }
  }
  return managers;
}

export function buildReport(fs: PathFs, command: string | null): PathReport {
  const entries = buildEntries(fs);
  const duplicatesMap = new Map<string, number[]>();
  for (const entry of entries) {
    const key = dedupeKey(entry.resolved, fs.platform);
    const list = duplicatesMap.get(key) ?? [];
    list.push(entry.index);
    duplicatesMap.set(key, list);
  }
  const duplicates = [...duplicatesMap.entries()]
    .filter(([, indices]) => indices.length > 1)
    .map(([, indices]) => ({ resolved: entries[indices[0]!]!.resolved, indices }));
  const missing = entries.filter((entry) => !entry.exists).map((entry) => ({ index: entry.index, path: entry.resolved }));
  const managers = collectManagers(entries, fs.env);

  let hits: CommandHit[] = [];
  let warnings: string[] = [];
  if (command !== null) {
    if (/[\\/]/.test(command)) {
      hits = findDirect(command, fs);
      if (hits.length === 0) warnings.push(`no executable file at ${normalizeEntry(command, fs.platform, fs.cwd)}`);
    } else {
      const found = findCommand(command, entries, fs);
      hits = found.hits;
      warnings = found.warnings;
    }
  }

  return {
    platform: fs.platform,
    delimiter: fs.delimiter,
    pathValue: fs.env.PATH ?? "",
    entries,
    duplicates,
    missing,
    managers,
    command,
    hits,
    warnings,
  };
}
