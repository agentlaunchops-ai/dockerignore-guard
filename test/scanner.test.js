import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { formatSarif, scanProject } from "../src/scanner.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const fixture = (name) => path.join(root, "test", "fixtures", name);
const cli = path.join(root, "src", "cli.js");

test("clean project has no findings", async () => {
  const result = await scanProject(fixture("clean"));
  assert.equal(result.findings.length, 0);
});

test("broad context copy without dockerignore is reported", async () => {
  const result = await scanProject(fixture("missing"));
  assert.deepEqual(result.findings.map((finding) => finding.ruleId), ["DIG001"]);
  assert.equal(result.findings[0].file, "Dockerfile");
  assert.equal(result.findings[0].line, 3);
});

test("present noisy and sensitive files must be ignored", async () => {
  const result = await scanProject(fixture("weak"));
  const ruleIds = result.findings.map((finding) => finding.ruleId).sort();
  assert.deepEqual(ruleIds, ["DIG002", "DIG003", "DIG003"]);
  assert(result.findings.some((finding) => finding.message.includes("node_modules")));
  assert(result.findings.some((finding) => finding.message.includes(".env")));
  assert(result.findings.some((finding) => finding.message.includes(".npmrc")));
});

test("direct secret copies are reported even when ignored from context", async () => {
  const result = await scanProject(fixture("secrets"));
  assert.deepEqual(result.findings.map((finding) => finding.ruleId), ["DIG004", "DIG004"]);
  assert(result.findings.some((finding) => finding.message.includes(".env")));
  assert(result.findings.some((finding) => finding.message.includes("id_rsa")));
});

test("Dockerfile-specific ignore file takes precedence", async () => {
  const result = await scanProject(fixture("specific"));
  assert.equal(result.findings.length, 0);
});

test("sarif output includes rules and locations", async () => {
  const result = await scanProject(fixture("missing"));
  const sarif = formatSarif(result);
  assert.equal(sarif.version, "2.1.0");
  assert.equal(sarif.runs[0].tool.driver.rules[0].id, "DIG001");
  assert.equal(sarif.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri, "Dockerfile");
});

test("cli exits 0 when clean and 1 when findings exist", async () => {
  const clean = await runCli([fixture("clean")]);
  assert.equal(clean.code, 0);
  assert.match(clean.stdout, /no findings/);

  const missing = await runCli([fixture("missing")]);
  assert.equal(missing.code, 1);
  assert.match(missing.stdout, /DIG001/);
});

test("cli --no-fail reports findings while exiting 0", async () => {
  const result = await runCli([fixture("missing"), "--no-fail"]);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /DIG001/);
});

test("cli can emit json and sarif", async () => {
  const json = await runCli([fixture("missing"), "--json"]);
  assert.equal(JSON.parse(json.stdout).findings[0].ruleId, "DIG001");

  const sarif = await runCli([fixture("missing"), "--sarif", "--no-fail"]);
  assert.equal(JSON.parse(sarif.stdout).runs[0].results[0].ruleId, "DIG001");
});

test("cli --init prints baseline dockerignore", async () => {
  const result = await runCli(["--init"]);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /node_modules/);
  assert.match(result.stdout, /\.env/);
});

function runCli(args) {
  return new Promise((resolve) => {
    execFile(process.execPath, [cli, ...args], (error, stdout, stderr) => {
      resolve({ code: error?.code ?? 0, stdout, stderr });
    });
  });
}
