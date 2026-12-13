import { spawnSync } from "node:child_process";

// Keep this list explicit: even some files without a built-ui suffix launch Chromium.
const files = [
  "packaging/cloudflare/worker.test.mjs",
  "ui/e2e/capture-validation.test.mjs",
  "ui/e2e/scoped-quality.test.mjs",
  "ui/e2e/signals-key-contract.test.mjs",
  "ui/e2e/warm-dashboard.test.mjs",
  // Fixture-only route tests stub chromium.launch and stop before rendering.
  "ui/e2e/metadata-preflight.test.mjs",
  "ui/e2e/warm-preparation.test.mjs",
];

const result = spawnSync(process.execPath, ["--test", "--test-concurrency=1", ...files], {
  cwd: new URL("../", import.meta.url),
  stdio: "inherit",
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;