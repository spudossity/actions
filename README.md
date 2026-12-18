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
      state-resource-group: ${{ vars.TF_STATE_RESOURCE_GROUP }}
      state-storage-account: ${{ vars.TF_STATE_STORAGE_ACCOUNT }}
      state-container: ${{ vars.TF_STATE_CONTAINER || 'tfstate' }}
    secrets:
      AZURE_CLIENT_ID: ${{ secrets.AZURE_CLIENT_ID }}
      AZURE_TENANT_ID: ${{ secrets.AZURE_TENANT_ID }}
      AZURE_SUBSCRIPTION_ID: ${{ secrets.AZURE_SUBSCRIPTION_ID }}
```
