# actions

Shared GitHub Actions composite actions and reusable workflows for `spudossity`.

## Pinned IaC Toolchain Defaults

| Tool | Version |
| --- | --- |
| OpenTofu | `1.13.12` |
| Terragrunt | `1.2.4` |
| TFLint | `0.66.0` |
| Trivy | `0.77.0` (via `aquasecurity/trivy-action`) |

## Pinned Third-Party Actions

| Action | Version | Commit |
| --- | --- | --- |
| `actions/checkout` | `v7.0.1` | `3d3c42e5aac5ba805825da76410c181273ba90b1` |
| `azure/login` | `v3.1.0` | `a641126d1b8aa4d1fa005f4f92df94a3a4c4c906` |
| `opentofu/setup-opentofu` | `v2.0.2` | `a1320f892987e89d278cc92dc5adc984fb93aca4` |
| `terraform-linters/setup-tflint` | `v6.3.2` | `6ffdbaa3be476b3431f7275c26966ef32ff60337` |
| `aquasecurity/trivy-action` | `v0.36.0` | `ed142fd0673e97e23eac54620cfb913e5ce36c25` |
| `reviewdog/action-actionlint` | `v1.85.2` | `baca625080939c679f32b67cc19d618524b0adc2` |

Terragrunt is installed by downloading the release binary and checking it against the release `SHA256SUMS`. `gruntwork-io/terragrunt-action` is not used: it installs through mise, and when the caller repository has a `mise.toml` or `.mise.toml` at its root it ignores `tg_version` and installs whatever that file lists. No other popular, maintained Terragrunt installer action exists.

## Composite Actions

### `actions/setup-iac`

Installs pinned OpenTofu (`opentofu/setup-opentofu`), TFLint (`terraform-linters/setup-tflint`), and Terragrunt onto `PATH` and sets `TG_TF_PATH=tofu`. Trivy is not installed here; `tofu-verify.yml` runs `aquasecurity/trivy-action` directly.

Version inputs must be `MAJOR.MINOR.PATCH` (optional leading `v`). OpenTofu is installed with `tofu_wrapper: false` and is checked against the release `SHA256SUMS` by `setup-opentofu`. The Terragrunt binary is checked against its release `SHA256SUMS`.

The reusable workflows reference `spudossity/actions/actions/setup-iac` pinned to a full 40-character commit SHA: a `uses:` ref cannot take `${{ inputs.* }}`, and a local `./actions/setup-iac` path would resolve against the caller repository under `workflow_call`. Bump that SHA whenever `setup-iac` changes.

```yaml
- uses: spudossity/actions/actions/setup-iac@<commit-sha> # setup-iac
```

## Reusable Workflows

### `.github/workflows/tofu-verify.yml`

Offline PR verification (`contents: read`, no cloud secrets): runs `tofu fmt`, `terragrunt hcl fmt`, `terragrunt hcl validate`, per-module `tofu init -backend=false && tofu validate && tofu test`, `tflint --recursive`, and a Trivy config scan (`aquasecurity/trivy-action`, `scan-type: config`, `trivy-version` default `0.77.0`, fails on `trivy-severity`, default `HIGH,CRITICAL`).

```yaml
jobs:
  verify:
    permissions:
      contents: read
    uses: spudossity/actions/.github/workflows/tofu-verify.yml@<commit-sha> # spudossity/actions
```

### `.github/workflows/tofu-deploy.yml`

Azure OIDC `plan` / `apply` / `destroy` (`contents: read`, `id-token: write`, serialized per `environment`). Preflights Azure OIDC secrets and remote state inputs: unconfigured `plan` emits a notice and exits 0 (`result=skipped-unconfigured`); unconfigured `apply` or `destroy` fails fast. `unit` (a relative path inside `working-directory`, e.g. `container-registry`) limits `plan` or `apply` to that one unit and is required for `destroy`, which runs `terragrunt destroy` only in that unit, never `run --all destroy`. `destroy` fails fast if `unit` is empty; any non-empty `unit` fails fast if it is absolute, contains `..`, or has no `terragrunt.hcl`. `apply` saves the plan into a temporary directory under `$RUNNER_TEMP` and then applies that saved plan instead of re-planning; the directory is removed when the step exits. With `unit`, it runs `plan -out` and then `apply <plan file>` in that unit; without `unit`, it runs `terragrunt run --all plan --out-dir` and then `terragrunt run --all apply --out-dir`. The saved plan is created and applied within the same `apply` job, so `apply` avoids re-planning without uploading sensitive plan files as workflow artifacts; it is not the plan from an earlier `plan` run. A multi-unit `run --all apply` with saved plans needs upstream dependency outputs to already exist in state, because a saved plan made with `mock_outputs` would apply the mock values. Bootstrap new upstream units with `unit` first, then run the full-stack `apply`.

```yaml
jobs:
  deploy:
    permissions:
      contents: read
      id-token: write
    uses: spudossity/actions/.github/workflows/tofu-deploy.yml@<commit-sha> # spudossity/actions
    with:
      environment: dev
      working-directory: live/dev
      action: plan
    secrets: inherit
```

Use `secrets: inherit` to let the callee job's `environment: ${{ inputs.environment }}` resolve environment-scoped `AZURE_*` secrets. The `state-*` inputs are optional: when omitted, the `deploy` job falls back to the environment's `vars.TF_STATE_RESOURCE_GROUP`, `vars.TF_STATE_STORAGE_ACCOUNT`, and `vars.TF_STATE_CONTAINER` (container defaults to `tfstate`). Callers may still pass the state inputs explicitly.

### `.github/workflows/claude.yml`

Replies to `@claude` mentions with `anthropics/claude-code-action` (`v1.0.298`). The job keeps the pilot's author gate, fork skip, and 15-minute timeout, and it has no `concurrency:` block, so burst mentions are not dropped. The job runs only when the mention comes from an OWNER, MEMBER, or COLLABORATOR, or from one of the seven allowlisted `spudossity-*[bot]` actors. Fork pull requests are skipped. The gate reads `github.event` and `github.actor` from the caller, so callers must not add their own gate.

The `Determine pull request trust` step passes `restrict_untrusted_prs: false` to claude-code-action only for a pull request event (an `issue_comment` on a pull request, a review or review comment, or `pull_request`) whose head and base repositories are the current repository and whose author is one of those same seven bots. For an `issue_comment` on a pull request, the step reads the pull request through the REST API. Plain issues, other authors, forks, API errors and missing fields keep `restrict_untrusted_prs: true`.

The caller owns the triggers and must use the same four events as the pilot. The called job requests `contents: write`, `pull-requests: write`, `issues: write`, and `id-token: write`. A called workflow cannot get more than the caller grants, so the caller job must grant at least those four. Pass `CLAUDE_CODE_OAUTH_TOKEN` explicitly under `secrets:`. It is required.

Optional inputs, passed under the caller job's `with:`:

| Input | Type | Default | Effect |
| --- | --- | --- | --- |
| `extra_allowed_tools` | string | `""` | Comma-separated tool permissions appended to the default `--allowedTools` list, which grants read access to `gh` issues, pull requests, and workflow runs. An empty value leaves the default list unchanged. Before the Claude step, the workflow fails unless the value contains only letters A-Z and a-z, digits, and `_ ( ) , : * . /`, spaces, or hyphens; two consecutive hyphens are rejected. |
| `npm_ignore_scripts` | boolean | `false` | When `true`, a preceding step writes `npm_config_ignore_scripts=true` to `$GITHUB_ENV`, which the Claude step inherits. When `false`, that step is skipped and the variable is not set, so npm keeps the caller's own configuration, such as `.npmrc`. |

```yaml
name: Claude

on:
  issue_comment:
    types: [created]
  pull_request_review_comment:
    types: [created]
  pull_request_review:
    types: [submitted]
  issues:
    types: [opened]

permissions: {}

jobs:
  claude:
    permissions:
      contents: write
      pull-requests: write
      issues: write
      id-token: write
    uses: spudossity/actions/.github/workflows/claude.yml@<commit-sha>  # vX.Y.Z
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
```

### `.github/workflows/otel-export.yml`

Exports a completed workflow run (workflow, jobs, steps, durations, and conclusion) as an OpenTelemetry trace over OTLP, using `dash0hq/otel-cicd-action` (`v4.2.0`). Callers trigger it with `workflow_run` after a run completes, so the trace includes the run's final conclusion and the exporter can't change that run's result. The called job uses `actions: read` and `contents: read`, checks out no code, and times out after 5 minutes. If `OTLP_ENDPOINT` or `OTLP_HEADERS` is missing, it warns and skips the export. A failed export does not fail the exporter run.

The caller lists every workflow `name:` in its repo except `OTel Export` itself, and passes `run-id` and both secrets explicitly. `OTLP_ENDPOINT` and `OTLP_HEADERS` are org secrets limited to the repos that have this caller.

```yaml
name: OTel Export

on:
  workflow_run:
    workflows: ["CI"]  # every workflow name in this repo except OTel Export
    types: [completed]

permissions: {}

jobs:
  export:
    if: github.event.workflow_run.event != 'pull_request_target' && github.event.workflow_run.head_repository.full_name == github.repository
    permissions:
      actions: read
      contents: read
    uses: spudossity/actions/.github/workflows/otel-export.yml@<commit-sha>  # vX.Y.Z
    with:
      run-id: ${{ github.event.workflow_run.id }}
    secrets:
      OTLP_ENDPOINT: ${{ secrets.OTLP_ENDPOINT }}
      OTLP_HEADERS: ${{ secrets.OTLP_HEADERS }}
```

### `.github/workflows/ci-handback.yml`

Posts one comment on an open same-repo `claude/*` pull request when a watched PR CI workflow finishes and any watched run on the pull request's current head SHA concluded `failure`. The comment asks the builder persona to fix the branch and includes a table of failed jobs plus redacted log excerpts. Design: [ci-failure-handback.md](https://github.com/spudossity/docs/blob/main/architecture/designs/ci-failure-handback.md).

The called job uses `actions: read`, `contents: read`, and `pull-requests: read`. It checks out this repository at `job.workflow_sha` to load `scripts/ci-handback.js`, and never checks out pull request code. It decides eligibility, waits until every watched run on the SHA has completed, and dedupes with hidden markers in pull request comments. Only then does it mint a `spudossity-release` App token limited to `permission-pull-requests: write` and post. At most 3 handbacks are posted per pull request; the next failure posts one cap notice to `@spudossity-lead-engineer`, and later failures post nothing.

The caller owns the `workflow_run` trigger and the per-pull-request concurrency group, and passes `run-id`, `workflows` (a JSON array of the watched workflow names), and both release App secrets explicitly. The caller does not filter on the run conclusion.

```yaml
name: CI Handback

on:
  workflow_run:
    workflows: ["ci", "build-push"]  # this repo's PR CI workflow names
    types: [completed]

permissions: {}

concurrency:
  group: ci-handback-pr-${{ github.event.workflow_run.head_branch }}
  cancel-in-progress: false

jobs:
  handback:
    if: github.event.workflow_run.event == 'pull_request' && github.event.workflow_run.head_repository.full_name == github.repository && startsWith(github.event.workflow_run.head_branch, 'claude/')
    permissions:
      actions: read
      contents: read
      pull-requests: read
    uses: spudossity/actions/.github/workflows/ci-handback.yml@<commit-sha>  # vX.Y.Z
    with:
      run-id: ${{ github.event.workflow_run.id }}
      workflows: '["ci", "build-push"]'
    secrets:
      RELEASE_APP_ID: ${{ secrets.RELEASE_APP_ID }}
      RELEASE_APP_PRIVATE_KEY: ${{ secrets.RELEASE_APP_PRIVATE_KEY }}
```

Unit tests: `node --test scripts/*.test.js`.

### `.github/workflows/release.yml`

SemVer releases with `googleapis/release-please-action` (`v5.0.3`). Pushes to `main` open or update one rolling Release PR (`CHANGELOG.md` + `.release-please-manifest.json`). Nothing auto-merges: the `vX.Y.Z` tag and GitHub Release are created only after the Release PR is merged.

Each caller repo needs `release-please-config.json` (set `bootstrap-sha` to the commit of its current release) and `.release-please-manifest.json` (its current version), plus a thin caller:

```yaml
name: Release

on:
  push:
    branches:
      - main
  workflow_dispatch:

permissions:
  contents: write
  pull-requests: write

jobs:
  release:
    uses: spudossity/actions/.github/workflows/release.yml@<commit-sha> # spudossity/actions
```

Inputs `config-file`, `manifest-file`, and `target-branch` are optional (defaults `release-please-config.json`, `.release-please-manifest.json`, `main`). Outputs: `release_created`, `tag_name`, `sha`. Pass an optional `token` secret to override `GITHUB_TOKEN`.

This repo calls the workflow from `.github/workflows/release-repo.yml` via `./.github/workflows/release.yml`.

Prerequisite: enable **Settings -> Actions -> General -> Workflow permissions -> "Allow GitHub Actions to create and approve pull requests"** for the repo or org.

## Conventional Commits

Commits on `main` must use [Conventional Commits](https://www.conventionalcommits.org/) prefixes so release-please computes the right bump:

| Prefix | Bump |
| --- | --- |
| `fix:` | patch |
| `feat:` | minor |
| `feat!:` or `BREAKING CHANGE:` | minor while `0.x`, major from `1.0.0` |
