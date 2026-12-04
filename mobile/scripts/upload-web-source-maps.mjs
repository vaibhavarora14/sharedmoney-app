import { spawnSync } from "node:child_process";
import { readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const mobileDir = path.resolve(scriptDir, "..");
const outputDir = path.resolve(mobileDir, "../web/dist/app");

function findSourceMaps(directory) {
  let files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files = files.concat(findSourceMaps(entryPath));
    } else if (entry.isFile() && entry.name.endsWith(".map")) {
      files.push(entryPath);
    }
  }
  return files;
}

function removeSourceMaps() {
  try {
    for (const file of findSourceMaps(outputDir)) rmSync(file, { force: true });
  } catch {
    // Output may not exist yet; the export command reports that separately.
  }
}

function runCli(args) {
  const result = spawnSync(
    "npx",
    ["--yes", "--package=@posthog/cli", "posthog-cli", ...args],
    { cwd: mobileDir, env: process.env, stdio: "inherit" },
  );
  return result.status === 0;
}

const apiKey = process.env.POSTHOG_CLI_API_KEY?.trim();
const projectId = process.env.POSTHOG_CLI_PROJECT_ID?.trim();
if (!apiKey || !projectId) {
  console.log(
    "[PostHog] Web source-map upload skipped; POSTHOG_CLI_API_KEY and POSTHOG_CLI_PROJECT_ID are not both configured.",
  );
  removeSourceMaps();
  process.exit(0);
}

let sourceMaps = [];
try {
  sourceMaps = findSourceMaps(outputDir);
} catch {
  console.warn("[PostHog] Web source-map upload skipped; Expo output was not found.");
  process.exit(0);
}

if (sourceMaps.length === 0) {
  console.log("[PostHog] Web source-map upload skipped; Expo emitted no .map files.");
  process.exit(0);
}

try {
  const injected = runCli([
    "sourcemap",
    "inject",
    "--directory",
    outputDir,
  ]);
  const uploaded = injected && runCli([
    "sourcemap",
    "upload",
    "--directory",
    outputDir,
    "--release-name",
    "sharedmoney-web",
  ]);
  if (uploaded) {
    console.log("[PostHog] Uploaded Expo web source maps.");
  } else {
    console.warn("[PostHog] Web source-map upload failed; continuing the Vercel build.");
  }
} catch {
  console.warn("[PostHog] Web source-map upload failed; continuing the Vercel build.");
} finally {
  removeSourceMaps();
}
