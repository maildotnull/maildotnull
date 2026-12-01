#!/usr/bin/env node
// npx launcher: runs the prebuilt Go binary for this platform.
import { spawnSync } from "node:child_process";
import { binaryPath } from "../index.js";

let binary;
try {
  binary = binaryPath();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

// Ctrl+C reaches the child directly (same process group); just mirror its exit.
const result = spawnSync(binary, process.argv.slice(2), { stdio: "inherit" });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
