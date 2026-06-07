# Dockerignore Guard

Dockerignore Guard scans Docker build contexts for missing `.dockerignore`
protections that can send slow, sensitive, or noisy files into Docker builds.

It runs locally and does not send project contents to any service.

## What It Checks

- Dockerfiles that use broad `COPY .` or `ADD .` without a `.dockerignore`
- Missing ignores for present high-noise paths such as `.git`, `node_modules`,
  `dist`, `coverage`, `.venv`, and `vendor`
- Missing ignores for present sensitive files such as `.env`, `.npmrc`,
  `.pypirc`, and private-key filenames
- Dockerfiles that directly copy sensitive files into the image
- Dockerfile-specific ignore files, such as `build.Dockerfile.dockerignore`

## Install

```sh
npm install -g @agentlaunchopsai/dockerignore-guard
```

Local development:

```sh
npm install
npm test
node src/cli.js .
```

## Usage

```sh
dockerignore-guard .
dockerignore-guard . --json
dockerignore-guard . --sarif
dockerignore-guard . --no-fail
dockerignore-guard --init
npx @agentlaunchopsai/dockerignore-guard .
```

The CLI exits with `0` when no findings are present, `1` when findings are
present, and `2` for runtime errors. Use `--no-fail` when a CI job should report
findings without failing the build.

`--init` prints a conservative `.dockerignore` baseline:

```sh
dockerignore-guard --init > .dockerignore
```

GitHub code scanning example:

```yaml
name: dockerignore-guard

on:
  pull_request:
  push:
    branches: [main]

jobs:
  scan-docker-context:
    runs-on: ubuntu-latest
    permissions:
      security-events: write
      contents: read
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@v4
      - run: npx -y @agentlaunchopsai/dockerignore-guard . --sarif --no-fail > dockerignore-guard.sarif
      - uses: github/codeql-action/upload-sarif@v3
        with:
          sarif_file: dockerignore-guard.sarif

```

## License

MIT
