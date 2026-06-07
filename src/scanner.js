import fs from "node:fs";
import path from "node:path";

export const BASELINE_DOCKERIGNORE = `# dependency directories
node_modules
vendor
.venv

# build/test output
dist
build
coverage
.cache
tmp

# version control and local tooling
.git
.github
.idea
.vscode

# local secrets and credentials
.env
.env.*
!.env.example
*.pem
*.key
id_rsa
id_ed25519
.npmrc
.pypirc
`;

const NOISE_TARGETS = [
  { path: ".git", rule: "DIG002", message: "Ignore .git to keep history out of Docker build contexts." },
  { path: "node_modules", rule: "DIG002", message: "Ignore node_modules to reduce Docker build context size." },
  { path: "dist", rule: "DIG002", message: "Ignore dist when local build output exists." },
  { path: "build", rule: "DIG002", message: "Ignore build when local build output exists." },
  { path: "coverage", rule: "DIG002", message: "Ignore coverage when local test output exists." },
  { path: ".venv", rule: "DIG002", message: "Ignore .venv to keep local Python dependencies out of the build context." },
  { path: "vendor", rule: "DIG002", message: "Ignore vendor when vendored dependencies are not required in the context." },
];

const SECRET_TARGETS = [
  { path: ".env", message: "Ignore .env so local secrets are not sent in the Docker build context." },
  { path: ".env.local", message: "Ignore .env.local so local secrets are not sent in the Docker build context." },
  { path: ".npmrc", message: "Ignore .npmrc so package registry tokens are not sent in the Docker build context." },
  { path: ".pypirc", message: "Ignore .pypirc so package registry tokens are not sent in the Docker build context." },
  { path: "id_rsa", message: "Ignore id_rsa so private keys are not sent in the Docker build context." },
  { path: "id_ed25519", message: "Ignore id_ed25519 so private keys are not sent in the Docker build context." },
];

const DIRECT_SECRET_RE = /(^|[/\\])(\.env(\.|$)|\.npmrc$|\.pypirc$|id_rsa$|id_ed25519$|[^/\\]+\.(pem|key)$)/i;

export async function scanProject(rootDir) {
  const root = path.resolve(rootDir);
  const dockerfiles = await findDockerfiles(root);
  const findings = [];

  for (const dockerfile of dockerfiles) {
    const dockerfileText = await fs.promises.readFile(dockerfile, "utf8");
    const dockerfileLines = dockerfileText.split(/\r?\n/);
    const broadCopyLines = findBroadContextCopies(dockerfileLines);
    const directSecretCopies = findDirectSecretCopies(dockerfileLines);
    const ignorePath = await findIgnoreFile(root, dockerfile);
    const ignore = ignorePath ? await readIgnore(ignorePath) : null;

    if (broadCopyLines.length > 0 && !ignore) {
      findings.push(makeFinding({
        ruleId: "DIG001",
        severity: "error",
        filePath: dockerfile,
        root,
        line: broadCopyLines[0],
        message: "Dockerfile copies the build context, but no applicable .dockerignore file was found.",
      }));
    }

    if (ignore) {
      for (const target of [...SECRET_TARGETS, ...NOISE_TARGETS]) {
        const absoluteTarget = path.join(root, target.path);
        if (!(await exists(absoluteTarget))) continue;
        if (isIgnored(target.path, ignore.rules)) continue;

        findings.push(makeFinding({
          ruleId: target.rule ?? "DIG003",
          severity: target.rule ? "warning" : "error",
          filePath: ignore.path,
          root,
          line: 1,
          message: target.message,
        }));
      }
    }

    for (const direct of directSecretCopies) {
      findings.push(makeFinding({
        ruleId: "DIG004",
        severity: "error",
        filePath: dockerfile,
        root,
        line: direct.line,
        message: `Dockerfile directly copies a sensitive path: ${direct.source}.`,
      }));
    }
  }

  return { root, dockerfiles, findings };
}

export function formatText(result) {
  if (result.findings.length === 0) return "dockerignore-guard: no findings";
  return result.findings
    .map((finding) => `${finding.file}:${finding.line}: ${finding.severity.toUpperCase()} ${finding.ruleId} ${finding.message}`)
    .join("\n");
}

export function formatSarif(result) {
  const rules = new Map();
  for (const finding of result.findings) {
    rules.set(finding.ruleId, {
      id: finding.ruleId,
      shortDescription: { text: ruleTitle(finding.ruleId) },
      defaultConfiguration: { level: finding.severity === "error" ? "error" : "warning" },
    });
  }

  return {
    version: "2.1.0",
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    runs: [{
      tool: {
        driver: {
          name: "dockerignore-guard",
          informationUri: "https://www.npmjs.com/package/@agentlaunchopsai/dockerignore-guard",
          rules: [...rules.values()],
        },
      },
      results: result.findings.map((finding) => ({
        ruleId: finding.ruleId,
        level: finding.severity === "error" ? "error" : "warning",
        message: { text: finding.message },
        locations: [{
          physicalLocation: {
            artifactLocation: { uri: finding.file },
            region: { startLine: finding.line },
          },
        }],
      })),
    }],
  };
}

async function findDockerfiles(root) {
  const out = [];
  async function walk(dir) {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const full = path.join(dir, entry.name);
      const relative = path.relative(root, full).replace(/\\/g, "/");
      if (relative === "test/fixtures" || relative.startsWith("test/fixtures/")) continue;
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && isDockerfileName(entry.name)) {
        out.push(full);
      }
    }
  }
  await walk(root);
  return out.sort();
}

function isDockerfileName(name) {
  return name === "Dockerfile" || name.endsWith(".Dockerfile");
}

async function findIgnoreFile(root, dockerfile) {
  const dockerfileSpecific = path.join(path.dirname(dockerfile), `${path.basename(dockerfile)}.dockerignore`);
  if (await exists(dockerfileSpecific)) return dockerfileSpecific;
  const rootIgnore = path.join(root, ".dockerignore");
  if (await exists(rootIgnore)) return rootIgnore;
  return null;
}

async function readIgnore(ignorePath) {
  const text = await fs.promises.readFile(ignorePath, "utf8");
  return {
    path: ignorePath,
    rules: text.split(/\r?\n/).map(parseIgnoreRule).filter(Boolean),
  };
}

function parseIgnoreRule(line) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;
  const negated = trimmed.startsWith("!");
  const pattern = normalizePattern(negated ? trimmed.slice(1) : trimmed);
  if (!pattern) return null;
  return { pattern, negated };
}

function isIgnored(targetPath, rules) {
  const target = normalizePath(targetPath);
  let ignored = false;
  for (const rule of rules) {
    if (matchesRule(target, rule.pattern)) ignored = !rule.negated;
  }
  return ignored;
}

function matchesRule(target, pattern) {
  if (pattern === target) return true;
  if (pattern === `**/${target}` || pattern === `${target}/**`) return true;
  if (pattern.endsWith("/**") && target.startsWith(pattern.slice(0, -3))) return true;
  if (pattern.startsWith("**/") && target.endsWith(pattern.slice(3))) return true;
  if (pattern.includes("*")) return globToRegExp(pattern).test(target);
  return false;
}

function globToRegExp(pattern) {
  const escaped = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join("[^/]*");
  return new RegExp(`^${escaped}$`);
}

function normalizePattern(pattern) {
  return normalizePath(pattern).replace(/\/+$/, "");
}

function normalizePath(value) {
  return value.replace(/\\/g, "/").replace(/^\/+/, "");
}

function findBroadContextCopies(lines) {
  return lines
    .map((line, index) => ({ line, number: index + 1 }))
    .filter(({ line }) => /^\s*(COPY|ADD)\s+(--[^\s]+\s+)*(\[)?["']?\.(["']?[\],\s]|$)/i.test(stripComment(line)))
    .map(({ number }) => number);
}

function findDirectSecretCopies(lines) {
  const copies = [];
  for (const [index, line] of lines.entries()) {
    const clean = stripComment(line);
    if (!/^\s*(COPY|ADD)\s+/i.test(clean)) continue;
    for (const source of extractCopySources(clean)) {
      if (DIRECT_SECRET_RE.test(source)) copies.push({ line: index + 1, source });
    }
  }
  return copies;
}

function extractCopySources(line) {
  const withoutInstruction = line.replace(/^\s*(COPY|ADD)\s+/i, "").trim();
  if (withoutInstruction.startsWith("[")) {
    try {
      const parsed = JSON.parse(withoutInstruction);
      return Array.isArray(parsed) ? parsed.slice(0, -1).map(String) : [];
    } catch {
      return [];
    }
  }

  const parts = withoutInstruction.split(/\s+/).filter((part) => !part.startsWith("--"));
  return parts.slice(0, -1);
}

function stripComment(line) {
  return line.replace(/\s+#.*$/, "");
}

function makeFinding({ ruleId, severity, filePath, root, line, message }) {
  return {
    ruleId,
    severity,
    file: path.relative(root, filePath).replace(/\\/g, "/"),
    line,
    message,
  };
}

async function exists(filePath) {
  try {
    await fs.promises.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function ruleTitle(ruleId) {
  return {
    DIG001: "Missing .dockerignore",
    DIG002: "Noisy path not ignored",
    DIG003: "Sensitive path not ignored",
    DIG004: "Sensitive path copied",
  }[ruleId] ?? ruleId;
}
