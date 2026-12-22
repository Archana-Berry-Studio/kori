// Run all engine suites: Node.js, Bun.js and MochiBerry (mbjs).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const suites = [
  { name: "Node.js", cmd: process.execPath, args: ["--test", "tests/node.test.mjs"] },
  { name: "Bun.js", cmd: "bun", args: ["test", "tests/bun.test.mjs"] },
  { name: "MochiBerry (mbjs)", cmd: process.execPath, args: ["tests/mbjs-runner.mjs"] },
];

let failed = 0;
for (const suite of suites) {
  process.stdout.write(`\n== Kori test: ${suite.name} ==\n`);
  const res = spawnSync(suite.cmd, suite.args, {
    cwd: ROOT,
    stdio: "inherit",
    timeout: 180000,
  });
  if (res.error || res.status !== 0) {
    failed++;
    process.stderr.write(`Suite ${suite.name} failed${res.error ? ": " + res.error.message : ""}\n`);
  }
}
if (failed > 0) {
  process.stderr.write(`\nKORI TEST SUMMARY: ${suites.length - failed}/${suites.length} suites passed, ${failed} failed\n`);
  process.exit(1);
}
process.stdout.write(`\nKORI TEST SUMMARY: all ${suites.length} engine suites passed (Node.js, Bun.js, MochiBerry mbjs)\n`);
