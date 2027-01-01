# Changelog

## [0.9.0](https://github.com/spudossity/actions/compare/v0.8.0...v0.9.0) (2027-01-01)


### Features

* **claude:** lift restrictions for same-repo PRs from listed bots ([#72](https://github.com/spudossity/actions/issues/72)) ([12913f8](https://github.com/spudossity/actions/commit/12913f8989829e49eab6aea92c56ecc646b1db6e)), refs [#71](https://github.com/spudossity/actions/issues/71)

## [0.8.0](https://github.com/spudossity/actions/compare/v0.7.1...v0.8.0) (2027-01-01)


### Features

* **claude:** add optional extra tools and npm ignore-scripts inputs ([#68](https://github.com/spudossity/actions/issues/68)) ([c07e73f](https://github.com/spudossity/actions/commit/c07e73f8a09ce40df11da7109cb60b85632e663e))

## [0.7.1](https://github.com/spudossity/actions/compare/v0.7.0...v0.7.1) (2026-12-31)


### Bug Fixes

* **ci-handback:** use the injected getOctokit in the post step ([#61](https://github.com/spudossity/actions/issues/61)) ([d510ae5](https://github.com/spudossity/actions/commit/d510ae5536150c241f011027368dc09a78c33d7c))

## [0.7.0](https://github.com/spudossity/actions/compare/v0.6.3...v0.7.0) (2026-12-31)


### Features

* reusable CI failure handback workflow ([#58](https://github.com/spudossity/actions/issues/58)) ([55fc6d6](https://github.com/spudossity/actions/commit/55fc6d61e52c64fc665608b92cca4de517a9adc7))

## [0.6.3](https://github.com/spudossity/actions/compare/v0.6.2...v0.6.3) (2026-12-30)


### Bug Fixes

* **claude:** drop dependency-steward bot from claude.yml allowlists ([#54](https://github.com/spudossity/actions/issues/54)) ([38589a5](https://github.com/spudossity/actions/commit/38589a5b1c4ad910fe480e9b21ef7dc60110ee14)), refs [#49](https://github.com/spudossity/actions/issues/49)
* **claude:** drop gh api from allowedTools, allow read-only gh subcommands ([#52](https://github.com/spudossity/actions/issues/52)) ([8fe18f9](https://github.com/spudossity/actions/commit/8fe18f90967ff913338b0455e1f51dc8a8a7be47))

## [0.6.2](https://github.com/spudossity/actions/compare/v0.6.1...v0.6.2) (2026-12-24)


### Bug Fixes

* **release:** open release-please PRs with the release App token ([#44](https://github.com/spudossity/actions/issues/44)) ([cfc2193](https://github.com/spudossity/actions/commit/cfc2193feb43a13bc7ca555b0131012fb7df17ea)), refs [#25](https://github.com/spudossity/actions/issues/25)

## [0.6.1](https://github.com/spudossity/actions/compare/v0.6.0...v0.6.1) (2026-12-23)


### Bug Fixes

* **otel:** pass github.token to the dash0 export step ([#41](https://github.com/spudossity/actions/issues/41)) ([323db87](https://github.com/spudossity/actions/commit/323db8717bdc600924b15b1a749b1eb6632f46b4)), refs [#26](https://github.com/spudossity/actions/issues/26)

## [0.6.0](https://github.com/spudossity/actions/compare/v0.5.2...v0.6.0) (2026-12-23)


### Features

* **otel:** add reusable workflow to export Actions run traces over OTLP ([#38](https://github.com/spudossity/actions/issues/38)) ([aab1add](https://github.com/spudossity/actions/commit/aab1add8dfdcab7f61828e6331a4fa90cb9d5c84)), refs [#26](https://github.com/spudossity/actions/issues/26)

## [0.5.2](https://github.com/spudossity/actions/compare/v0.5.1...v0.5.2) (2026-12-23)


### Bug Fixes

* **claude:** allow cross-repo reads, PR creation, and test runners ([#36](https://github.com/spudossity/actions/issues/36)) ([eba7f0f](https://github.com/spudossity/actions/commit/eba7f0fc16de1b2bdd69ff0d72a64afcb73e6a73)), refs [#35](https://github.com/spudossity/actions/issues/35)

## [0.5.1](https://github.com/spudossity/actions/compare/v0.5.0...v0.5.1) (2026-12-23)


### Bug Fixes

* **claude:** allowlist event actions in the job gate and update stale permission comment ([#31](https://github.com/spudossity/actions/issues/31)) ([5c116b9](https://github.com/spudossity/actions/commit/5c116b98f170e8eaefa7b1a3074019ac294c1434))

## [0.5.0](https://github.com/spudossity/actions/compare/v0.4.0...v0.5.0) (2026-12-23)


### Features

* **claude:** add reusable Claude workflow with write access ([#28](https://github.com/spudossity/actions/issues/28)) ([a5c997f](https://github.com/spudossity/actions/commit/a5c997f2fdc30495010524fe68f656810fb2d1bd)), refs [#27](https://github.com/spudossity/actions/issues/27)

## [0.4.0](https://github.com/spudossity/actions/compare/v0.3.0...v0.4.0) (2026-12-22)


### Features

* save and apply plan artifact with optional unit support ([#15](https://github.com/spudossity/actions/issues/15)) ([8db2079](https://github.com/spudossity/actions/commit/8db2079acf6e08aab7768d64cb38c5a9555fdcbf))


### Bug Fixes

* **renovate:** use git-tags datasource for aquasecurity/trivy-action ([#24](https://github.com/spudossity/actions/issues/24)) ([57783ae](https://github.com/spudossity/actions/commit/57783ae44a1b8eb30aa6e6ab39878853bf925efb))

## [0.3.0](https://github.com/spudossity/actions/compare/v0.2.0...v0.3.0) (2026-12-21)


### Features

* add single-unit destroy action to tofu-deploy ([#9](https://github.com/spudossity/actions/issues/9)) ([d12091b](https://github.com/spudossity/actions/commit/d12091bd10160a706b753d0f2d13757f535d5216))

## [0.2.0](https://github.com/spudossity/actions/compare/v0.1.0...v0.2.0) (2026-12-18)


### Features

* **release:** add reusable release-please SemVer workflow ([#6](https://github.com/spudossity/actions/issues/6)) ([3381613](https://github.com/spudossity/actions/commit/3381613f48051028dca89267a8d66f28f3220679))
