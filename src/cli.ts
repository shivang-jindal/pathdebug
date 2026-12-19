#!/usr/bin/env node
import { accessSync, constants, readdirSync, realpathSync, statSync } from "node:fs";
import { delimiter } from "node:path";
import { main } from "./main.ts";
import type { PathFs } from "./path.ts";

const fs: PathFs = {
  platform: process.platform,
  env: process.env,
  cwd: process.cwd(),
  delimiter,
  kind(path) {
    try {
      const stats = statSync(path);
      if (stats.isDirectory()) return "dir";
      if (stats.isFile()) return "file";
      return "other";
    } catch {
      return "missing";
    }
  },
  isExecutable(path) {
    try {
      accessSync(path, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  },
  readdir(path) {
    return readdirSync(path);
  },
  realpath(path) {
    try {
      return realpathSync(path);
    } catch {
      return null;
    }
  },
};

process.stdout.on("error", (error) => {
  if ((error as NodeJS.ErrnoException).code === "EPIPE") process.exit(0);
  throw error;
});

process.exitCode = await main(process.argv.slice(2), fs, {
  stdout: (text) => {
    process.stdout.write(text);
  },
  stderr: (text) => {
    process.stderr.write(text);
  },
});
