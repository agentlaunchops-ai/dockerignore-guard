#!/usr/bin/env node
import { BASELINE_DOCKERIGNORE, formatSarif, formatText, scanProject } from "./scanner.js";

const args = process.argv.slice(2);

try {
  if (args.includes("--help") || args.includes("-h")) {
    printHelp();
    process.exit(0);
  }

  if (args.includes("--init")) {
    process.stdout.write(BASELINE_DOCKERIGNORE);
    process.exit(0);
  }

  const json = args.includes("--json");
  const sarif = args.includes("--sarif");
  const noFail = args.includes("--no-fail");
  const target = args.find((arg) => !arg.startsWith("-")) ?? ".";

  if (json && sarif) {
    throw new Error("Use only one output format: --json or --sarif.");
  }

  const result = await scanProject(target);
  if (sarif) {
    process.stdout.write(`${JSON.stringify(formatSarif(result), null, 2)}\n`);
  } else if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatText(result)}\n`);
  }

  process.exit(result.findings.length > 0 && !noFail ? 1 : 0);
} catch (error) {
  process.stderr.write(`dockerignore-guard: ${error.message}\n`);
  process.exit(2);
}

function printHelp() {
  process.stdout.write(`dockerignore-guard

Usage:
  dockerignore-guard [path] [--json|--sarif] [--no-fail]
  dockerignore-guard --init

Scans Dockerfiles and applicable .dockerignore files for build-context risks.
Use --no-fail to report findings while exiting 0 for advisory CI jobs.
Use --init to print a conservative .dockerignore baseline.
Exits 0 when clean and 1 when findings are present.
`);
}
