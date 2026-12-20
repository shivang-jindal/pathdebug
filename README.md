# pathdebug

[![CI](https://github.com/shivang-jindal/pathdebug/actions/workflows/ci.yml/badge.svg)](https://github.com/shivang-jindal/pathdebug/actions/workflows/ci.yml)

A zero-dependency PATH inspector for Node 24. It explains why the wrong version of a command runs: duplicate entries, directories that no longer exist, version-manager shims, and every executable that shadows the one you expected.

No build step, no install step, no telemetry: the source is TypeScript that Node 24 runs directly.

## Why

"The wrong version is running" is almost always a PATH problem: an old nvm shim before the system install, a deleted directory, the same folder listed twice, or a `.cmd` shim winning over the `.exe` you meant. `which` prints one line. `pathdebug` prints the whole decision, in order.

## Install

Requires Node.js 24 or newer.

```sh
git clone https://github.com/shivang-jindal/pathdebug.git
cd pathdebug
node src/cli.ts --help
```

Optionally make the command global:

```sh
npm link
pathdebug --help
```

There are no runtime or development dependencies.

## Usage

```sh
pathdebug [command] [--json | --quiet | --verbose]
```

Audit PATH:

```sh
node src/cli.ts
```

Find out which `node` runs and what it shadows:

```sh
node src/cli.ts node
```

Machine-readable output:

```sh
node src/cli.ts node --json
```

Just the winner, for scripts:

```sh
node src/cli.ts node --quiet    # prints the winning path, or "node: not found on PATH"
```

Everything, including the raw PATH value and per-hit ranks:

```sh
node src/cli.ts node --verbose
```

### Options

| Option | Meaning |
| --- | --- |
| `--json` | Print JSON instead of text. |
| `--quiet`, `-q` | One line: the winning executable, or a short PATH summary (duplicates, missing directories). |
| `--verbose` | Text report with the raw `PATH` value, each entry's raw text when it differs from the resolved path, and each hit's extension, rank and shadowing. |
| `-h`, `--help` | Show help. |
| `-v`, `--version` | Show the version. |

`--json`, `--quiet` and `--verbose` are mutually exclusive: each one selects a
different output shape.

### What the report contains

- Every PATH entry in order, normalized (quotes stripped, trailing separators removed, relative entries resolved against the current directory).
- Duplicate entries, with the indices that repeat.
- Directories that do not exist.
- Version managers detected from the path itself or from their environment variables: nvm, fnm, volta, pyenv, asdf, mise, scoop, chocolatey, conda, bun, deno, pnpm, nodist, rbenv. Managers that are installed but not on PATH are listed with `not on PATH`.
- With a command: every executable found for it in priority order, the winner, and the shadowed ones. On Windows the lookup honours `PATHEXT` (`.COM`, `.EXE`, `.BAT`, `.CMD`, ...) and is case-insensitive. On POSIX only executable files with the exact name count.
- If the command contains a path separator (`./tool`, `C:\bin\tool.exe`) it is checked directly instead of through PATH.

Duplicate directories are skipped during command lookup, because the second occurrence can never win.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | PATH inspected, or the command was found |
| `1` | The command was not found on PATH |
| `2` | Invalid usage |

## Limits

- The command lookup reads directory listings; it does not execute anything.
- On Windows, "executable" means "has a `PATHEXT` extension". The OS also has other executable forms (e.g. app execution aliases in `WindowsApps`), which are listed as files but not validated by running them.
- Version-manager detection is pattern based. A directory named `nvm` that is not a version manager will be labelled as one; the detected path is always printed so you can judge it.
- PATH entries containing unexpanded environment variables (`%USERPROFILE%\bin`) are reported as-is; they are not expanded.
- The tool inspects the PATH of the current process. Changes made in another terminal are not visible until you open a new shell.
- Symlinked directories are not resolved to their real location in the report; duplicate detection compares the normalized path text.

## Development

```sh
npm test
node src/cli.ts --help
```

Tests run against an injected in-memory filesystem, so they pass on any platform and need no network. CI runs on Node 24.

## Layout

```
src/path.ts   PATH splitting, normalization, dedupe, classification, command lookup
src/main.ts   argument parsing, text rendering, injectable IO
src/cli.ts    the executable entry point
test/         node:test suites for the core and the CLI
```

## License

MIT. See [LICENSE](LICENSE).
