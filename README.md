# actions

Shared GitHub Actions composite actions and reusable workflows for `spudossity`.

## Pinned IaC Toolchain Defaults

| Tool | Version |
| --- | --- |
| OpenTofu | `1.13.12` |
| Terragrunt | `1.2.4` |
| TFLint | `0.66.0` |
| Trivy | `0.77.0` |

## Composite Actions

### `actions/setup-iac`

Installs pinned OpenTofu, Terragrunt, TFLint, and Trivy binaries onto `PATH` and sets `TG_TF_PATH=tofu`.

Each downloaded release archive or binary is verified against its official release SHA256 checksum file, and version inputs must be `MAJOR.MINOR.PATCH`.

The reusable workflows reference `spudossity/actions/actions/setup-iac@main`: a `uses:` ref cannot take `${{ inputs.* }}`, and a local `./actions/setup-iac` path would resolve against the caller repository under `workflow_call`. Pin this reference to a release tag or SHA once `v1` is cut.

```yaml
- uses: spudossity/actions/actions/setup-iac@main
```

## Reusable Workflows

### `.github/workflows/tofu-verify.yml`

Offline PR verification (`contents: read`, no cloud secrets): runs `tofu fmt`, `terragrunt hcl fmt`, `terragrunt hcl validate`, per-module `tofu init -backend=false && tofu validate && tofu test`, `tflint --recursive`, and `trivy config`.

```yaml
jobs:
  verify:
    permissions:
      contents: read
    uses: spudossity/actions/.github/workflows/tofu-verify.yml@main
```

### `.github/workflows/tofu-deploy.yml`

Azure OIDC `plan` / `apply` (`contents: read`, `id-token: write`, serialized per `environment`). Preflights Azure OIDC secrets and remote state inputs: unconfigured `plan` emits a notice and exits 0 (`result=skipped-unconfigured`); unconfigured `apply` fails fast.

```yaml
jobs:
  deploy:
    permissions:
      contents: read
      id-token: write
    uses: spudossity/actions/.github/workflows/tofu-deploy.yml@main
    with:
      environment: dev
      working-directory: live/dev
      action: plan
    secrets: inherit
```

Use `secrets: inherit` to let the callee job's `environment: ${{ inputs.environment }}` resolve environment-scoped `AZURE_*` secrets. The `state-*` inputs are optional: when omitted, the `deploy` job falls back to the environment's `vars.TF_STATE_RESOURCE_GROUP`, `vars.TF_STATE_STORAGE_ACCOUNT`, and `vars.TF_STATE_CONTAINER` (container defaults to `tfstate`). Callers may still pass the state inputs explicitly.
