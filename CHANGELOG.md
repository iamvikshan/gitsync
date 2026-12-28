# Changelog

All notable changes to this project will be documented in this file.


## [2.0.2](https://github.com/iamvikshan/gitsync/compare/v2.0.1...v2.0.2) (2026-12-28)

### Bug Fixes

* **gitlab:** match GitHub origin visibility, drop CLA workflow, and install prod-only action deps ([#115](https://github.com/iamvikshan/gitsync/issues/115)) ([03eb338](https://github.com/iamvikshan/gitsync/commit/03eb3384343e3ba9790efc53ceb8a54ae39bd0a7))

## [2.0.1](https://github.com/iamvikshan/gitsync/compare/v2.0.0...v2.0.1) (2026-12-18)

### Bug Fixes

* **deps:** update dependency @gitbeaker/rest to v44 ([#94](https://github.com/iamvikshan/gitsync/issues/94)) ([a1139e0](https://github.com/iamvikshan/gitsync/commit/a1139e02f3398c05f31d48b511b98f059ecb816d))

## [2.0.0](https://github.com/iamvikshan/gitsync/compare/v1.1.4...v2.0.0) (2026-12-18)

### ⚠ BREAKING CHANGES

* v2.0.0 introduces breaking changes to sync metadata format, direction/auto-enable behavior, and log output:
  - Sync metadata format (v2): synced issues, PRs, and comments now embed hidden `gitsync:meta` HTML markers and delimited footers. Legacy v1 synced items are auto-migrated in place on first run; ambiguous legacy comment pairs are quarantined instead of duplicated.
  - Direction & auto-enable rules: branches are no longer auto-enabled for issues-only sync (only when pullRequests.enabled is true); comment sync can now run bidirectionally even when entity sync is one-way.
  - Repo initialization & confidential guards: newly created GitLab repos are initialized empty (initializeWithReadme: false); GitLab confidential issues and internal notes are excluded by default (fail-closed).
  - Logging & error reporting: all emoji and ANSI escape codes have been removed from logs, debug groups are gated on ACTIONS_STEP_DEBUG, and fatal errors report through a single top-level core.setFailed boundary.

### Features

* **sync:** decouple bidirectional comment sync from entity sync ([#110](https://github.com/iamvikshan/gitsync/issues/110)) ([eea9494](https://github.com/iamvikshan/gitsync/commit/eea9494ef9e20368b82079c7d6c738f574768f22))

### Bug Fixes

* **sync:** add idempotent sync metadata markers and fix comment sync plumbing ([#109](https://github.com/iamvikshan/gitsync/issues/109)) ([8ab1cfb](https://github.com/iamvikshan/gitsync/commit/8ab1cfb5bbf346458a13a3fd1a33ef8b99d735ee))
* **sync:** resolve direction guards, projectId URLs, and empty GitLab repo init ([#107](https://github.com/iamvikshan/gitsync/issues/107)) ([f2389bc](https://github.com/iamvikshan/gitsync/commit/f2389bc7e8bf4e7bd3a78d7878a6825aaa6a2bd7))

### Documentation

* **blueprint:** add sync hardening and PR stack blueprint ([#106](https://github.com/iamvikshan/gitsync/issues/106)) ([45db370](https://github.com/iamvikshan/gitsync/commit/45db3701e062e0a437249685bf76f59ab0d355ce))

### CI/CD

* configure git author via git config and finalize v2.0.0 release ([#112](https://github.com/iamvikshan/gitsync/issues/112)) ([5d70249](https://github.com/iamvikshan/gitsync/commit/5d70249d90171adcd8a3d546f73f67b60632d0d0))

# 📦 Changelog

All notable changes to this project will be documented in this file.


# [v1.1.4](https://github.com/[secure]/gitsync/compare/v1.1.3...v1.1.4) (2026-12-17)



## [1.1.4](https://github.com/[secure]/gitsync/compare/v1.1.3...v1.1.4) (2026-12-17)

### Bug Fixes

* **deps:** update dependency js-yaml to ^5.4.1 ([#51](https://github.com/[secure]/gitsync/issues/51)) ([9017091](https://github.com/[secure]/gitsync/commit/9017091423d16f3935e4476e46dc6b8ee0e01298))
* **deps:** update dependency js-yaml to ^5.4.2 ([#63](https://github.com/[secure]/gitsync/issues/63)) ([ca8f51d](https://github.com/[secure]/gitsync/commit/ca8f51dbc2a10bf259ad29629c0b4473e3d8a1db))
* **deps:** update dependency js-yaml to ^5.4.3 ([#77](https://github.com/[secure]/gitsync/issues/77)) ([fdf54fa](https://github.com/[secure]/gitsync/commit/fdf54fa363a128bb3ed6de81d33e1123f776c3df))
* **deps:** update dependency js-yaml to ^5.5.0 ([#85](https://github.com/[secure]/gitsync/issues/85)) ([dd3865d](https://github.com/[secure]/gitsync/commit/dd3865d44861969861bfd7e129d697da06160720))
* **deps:** update dependency js-yaml to ^5.5.1 ([#101](https://github.com/[secure]/gitsync/issues/101)) ([ed58ba5](https://github.com/[secure]/gitsync/commit/ed58ba534b7a95d128e3e8501e263e62bf6030cb))
* **deps:** update dependency js-yaml to ^5.6.0 ([#103](https://github.com/[secure]/gitsync/issues/103)) ([7d0fd4e](https://github.com/[secure]/gitsync/commit/7d0fd4ef4357a279a309b75a80a0fb1a3ebff92e))
* **deps:** update dependency zod to ^4.5.2 ([#52](https://github.com/[secure]/gitsync/issues/52)) ([1067df5](https://github.com/[secure]/gitsync/commit/1067df523314727e3cc13f5745f53d74a2585cc3))
* **deps:** update dependency zod to ^4.5.4 ([#53](https://github.com/[secure]/gitsync/issues/53)) ([b34f91e](https://github.com/[secure]/gitsync/commit/b34f91e205d71739fa8fed73ce54ec1ff3fb39a0))
* **deps:** update dependency zod to ^4.6.2 ([#62](https://github.com/[secure]/gitsync/issues/62)) ([3df3976](https://github.com/[secure]/gitsync/commit/3df3976964af4506282fb8db9d881527c91162f3))
* **deps:** update dependency zod to ^4.6.4 ([#64](https://github.com/[secure]/gitsync/issues/64)) ([87c6620](https://github.com/[secure]/gitsync/commit/87c66200128e8a0e5d28ae20d85294ca67ff7c9d))
* **deps:** update dependency zod to ^4.6.5 ([#65](https://github.com/[secure]/gitsync/issues/65)) ([4fddf84](https://github.com/[secure]/gitsync/commit/4fddf8472ecf31042320b198247710bd98222e32))
* **deps:** update dependency zod to ^4.6.6 ([#81](https://github.com/[secure]/gitsync/issues/81)) ([e642f41](https://github.com/[secure]/gitsync/commit/e642f41fa77a237a829b3503bf397d26b2f678b8))
* **deps:** update dependency zod to ^4.6.7 ([#83](https://github.com/[secure]/gitsync/issues/83)) ([fbd6576](https://github.com/[secure]/gitsync/commit/fbd65761b2a84ba0524427920a942df33485ebb7))

# [v1.1.3](https://github.com/[secure]/gitsync/compare/v1.1.2...v1.1.3) (2026-08-18)



## [1.1.3](https://github.com/[secure]/gitsync/compare/v1.1.2...v1.1.3) (2026-08-18)

# [v1.1.2](https://github.com/[secure]/gitsync/compare/v1.1.1...v1.1.2) (2026-08-05)



## [1.1.2](https://github.com/[secure]/gitsync/compare/v1.1.1...v1.1.2) (2026-08-05)

# [v1.1.1](https://github.com/[secure]/gitsync/compare/v1.1.0...v1.1.1) (2026-07-29)



## [1.1.1](https://github.com/[secure]/gitsync/compare/v1.1.0...v1.1.1) (2026-07-29)

# [v1.1.0](https://github.com/iamvikshan/gitsync/compare/v1.0.1...v1.1.0) (2026-05-10)

## [1.1.0](https://github.com/iamvikshan/gitsync/compare/v1.0.1...v1.1.0) (2026-05-10)

### Features

- update package.json with new scripts and dependency versions
  ([10817a8](https://github.com/iamvikshan/gitsync/commit/10817a80c677509f0d0df655b5ba1fd5ff8215db))

# [v1.0.1](https://github.com/iamvikshan/gitsync/compare/v1.0.0...v1.0.1) (2026-03-13)

## [1.0.1](https://github.com/iamvikshan/gitsync/compare/v1.0.0...v1.0.1) (2026-03-13)

### Bug Fixes

- update user configuration from 'advanced-git-sync' to 'gitsync'
  ([ac54285](https://github.com/iamvikshan/gitsync/commit/ac54285bea113f323ac74f0c02f3d5655fc51230))

# v1.0.0 (2026-03-12)

## 1.0.0 (2026-03-12)

### ⚠ BREAKING CHANGES

- enhance release synchronization with detailed analysis and logging
- release v2 and add rimraf as a dependency for improved file deletion

### Features

- add deepmerge dependency and implement config merging functionality
  ([2e7a49a](https://github.com/iamvikshan/gitsync/commit/2e7a49a2876601914673111987d4c1573d3c3ac6))
- Add initial better implementation for GitHub and GitLab synchronization, including configuration
  and utility functions
  ([edc2810](https://github.com/iamvikshan/gitsync/commit/edc28105b0389b7446ee7e4f935f076dc5b2da8a))
- Add initial project structure with configuration and service files
  ([9633449](https://github.com/iamvikshan/gitsync/commit/963344985e1c20bda03503f4a3609a75a78b0b1a))
- enhance release synchronization with detailed analysis and logging
  ([09f9d27](https://github.com/iamvikshan/gitsync/commit/09f9d27f0673fb7857a448ec186e09ea3b784b1f))
- Implement comment synchronization between GitHub and GitLab
  ([cd05a7a](https://github.com/iamvikshan/gitsync/commit/cd05a7a937e6768aeabf65c23348293eb0f437c2))
- Implement repository and tag management for GitHub and GitLab
  ([005e11b](https://github.com/iamvikshan/gitsync/commit/005e11b01960e2fedbc0c0d72a2fc5313cd3a22d))
- release v2 and add rimraf as a dependency for improved file deletion
  ([8f9f5c5](https://github.com/iamvikshan/gitsync/commit/8f9f5c539da33314bbe5b89cccd7210a220aa822))
- simplify configuration by removing user-configurable labels
  ([cf79c57](https://github.com/iamvikshan/gitsync/commit/cf79c57f1c98d5bfe3866d921e9c735ec6c6aaeb))
- Update type exports and remove unused common types; enhance sync functionality for branches, pull
  requests, issues, and releases
  ([b53d628](https://github.com/iamvikshan/gitsync/commit/b53d6281a8fd48167457980bfdd8bb221b4349a3))
- update TypeScript configuration and include tests directory in include path, add GitHub Actions
  workflow for syncing action dependencies with package.json, add comprehensive configuration guide
  for GitHub GitLab Sync Action, create contributing guide for the GitHub GitLab Sync Action, add
  advanced configuration examples for various use cases, provide example configuration for the sync
  action create token setup guide for GitHub and GitLab tokens, establish troubleshooting guide for
  common issues with the sync action, and implemented script to sync action.yml dependencies with
  package.json versions
  ([1fd3cf9](https://github.com/iamvikshan/gitsync/commit/1fd3cf96917d3d0c7f4650405712572b4062bd34))

### Bug Fixes

- [skip ci] improve error handling for GitLab repository path decoding
  ([13617f6](https://github.com/iamvikshan/gitsync/commit/13617f645c25bcd7b8fc4a83bb9286262cc0814d))
- add bidirectional branch sync with intelligent merge logic
  ([14eb2ae](https://github.com/iamvikshan/gitsync/commit/14eb2aecd8e4799af12305f472097cf06a33dae7))
- add bidirectional repository description synchronization between GitHub and GitLab
  ([c72e9f5](https://github.com/iamvikshan/gitsync/commit/c72e9f588fd83b7424ec6ecf4f5632fb8303f7d3))
- add bot branch management and configuration options
  ([acefd60](https://github.com/iamvikshan/gitsync/commit/acefd60543e5ae9fd7802148704881aeb05f00a8))
- Add configuration loading and validation functions; implement permission checks and token
  management, and lots, lots more fixes
  ([a07bf4c](https://github.com/iamvikshan/gitsync/commit/a07bf4cb15707a699478d0c4327a5f6843b03248))
- Add getRepoInfo method to GitLabClient and GitHubClient; update logging messages for consistency
  ([2838bb7](https://github.com/iamvikshan/gitsync/commit/2838bb7644da4b65d29accacc89c4beb46116719))
- add GitLab URL utility functions and refactor error handling
  ([675246b](https://github.com/iamvikshan/gitsync/commit/675246bc2073166de42a14abcc554603192f0b1d))
- add globToRegex utility for branch pattern matching
  ([987fdf2](https://github.com/iamvikshan/gitsync/commit/987fdf24a6a30b7af58921cb2f47b5683e8ddb65))
- add permsHelper for GitHub and GitLab clients; update client initialization and permissions
  validation
  ([36b8abf](https://github.com/iamvikshan/gitsync/commit/36b8abf80c56090751768f519fba3d32526345c0))
- add repository and project creation helpers for GitHub and GitLab
  ([d2edc54](https://github.com/iamvikshan/gitsync/commit/d2edc5427b1101c0f6b5aabeefec8b2661e150ca))
- cleanup [#13](https://github.com/iamvikshan/gitsync/issues/13), update Dependabot configuration
  and remove reviewers; enhance release workflow to use latest Bun version; update package.json for
  repository name and dependency versions; add CLA Assistant workflow
  ([dd03b34](https://github.com/iamvikshan/gitsync/commit/dd03b34cf67369a77d3a04eeeaa08ef5502864bf))
- **deps:** update dependency @actions/github to v7
  ([#31](https://github.com/iamvikshan/gitsync/issues/31))
  ([dc60c3a](https://github.com/iamvikshan/gitsync/commit/dc60c3a9dc15178525b6514551e621abef2c759c))
- **deps:** update dependency @actions/github to v8
  ([#35](https://github.com/iamvikshan/gitsync/issues/35))
  ([072a079](https://github.com/iamvikshan/gitsync/commit/072a079d477a4875a823f62a4c8c35e680e8e758))
- **deps:** update dependency @actions/github to v9
  ([#36](https://github.com/iamvikshan/gitsync/issues/36))
  ([fd2e972](https://github.com/iamvikshan/gitsync/commit/fd2e97295d9bbde29597249d3fe37986bc29b1a0))
- Enhance configuration loading and error handling; improve logging for GitLab and GitHub tokens
  [skip ci]
  ([76ee96c](https://github.com/iamvikshan/gitsync/commit/76ee96cd2f0eaac00112f2a07ce558425c3d29b6))
- Enhance Dependabot configuration and update README for clarity; backup and restore original
  dependencies in action
  ([b9db11d](https://github.com/iamvikshan/gitsync/commit/b9db11dfca21135a080a5a889ab48c7919c2a65b))
- enhance development environment with GitHub CLI and SSH support; update workflows and remove husky
  scripts
  ([232605f](https://github.com/iamvikshan/gitsync/commit/232605f844d1d74c51bee494698774730ea92192))
- Enhance documentation and improve local development setup
  ([101974f](https://github.com/iamvikshan/gitsync/commit/101974f2d1e119b1074a8f0b9257e7235190a071))
- enhance GitLab configuration with optional projectId and improve client initialization
  ([311f331](https://github.com/iamvikshan/gitsync/commit/311f331a6b7f253931d28ca6bf5464ebf9078aef))
- enhance GitLabClient initialization and improve error handling
  ([45afba1](https://github.com/iamvikshan/gitsync/commit/45afba140b91fcb866c226e3c75bac841ce37fd0))
- fix a circular dependency between modules. The client classes and base client were trying to
  import each other. fixed this by restructuring the imports and class hierarchy.
  ([45b457a](https://github.com/iamvikshan/gitsync/commit/45b457a95ce3c72bea9ec657a90ca72df31d70d6))
- Implement default configuration and enhance sync functionality for GitHub and GitLab, fix
  authentication errors
  ([957b79b](https://github.com/iamvikshan/gitsync/commit/957b79b4a4ed9274b9f4aff002c4cc660cbb8dfe))
- implement LabelHelper for label normalization and integration; refactor issue and pull request
  handling
  ([05f9f26](https://github.com/iamvikshan/gitsync/commit/05f9f267b7fbe6d74c2d565cde0a337508d910dc))
- introduce GitHub and GitLab permissions and tags helpers; refactor release and sync
  functionalities
  ([9bc811e](https://github.com/iamvikshan/gitsync/commit/9bc811e9ac137f30fdd1df338018376c81e6b40b))
- migrate scripts from JavaScript to TypeScript; update related workflows and configurations
  ([129d504](https://github.com/iamvikshan/gitsync/commit/129d5042c1fb4c450be96b32e96496766c0eec03))
- multiple correction for syncing projects with a lot of branches (on github & gitlab)
  ([#28](https://github.com/iamvikshan/gitsync/issues/28))
  ([80ce645](https://github.com/iamvikshan/gitsync/commit/80ce645f854575a338173e5e2e824d7ccf60cc69))
- Refactor configuration handling; introduce validation for GitHub and GitLab tokens, and update
  type exports
  ([53d0a41](https://github.com/iamvikshan/gitsync/commit/53d0a417879c88e23f3bce4d36718ddcad4e8cf1))
- Refactor temporary directory creation in GitHub and GitLab branch helpers; streamline tag creation
  in GitLab tag helper
  ([a8b5f8c](https://github.com/iamvikshan/gitsync/commit/a8b5f8cc915a5310b08c1b8339ea3edb2dd7387d))
- remove BaseClient class and update GitHub/GitLab clients to implement IClient directly
  ([25e6789](https://github.com/iamvikshan/gitsync/commit/25e67892a29a2221ea53b08e566d08326fc41f39))
- remove GitLab URL utility functions and enhance GitLabClient initialization
  ([8178b6f](https://github.com/iamvikshan/gitsync/commit/8178b6f9a80c002a402f0824db004fcd07a6dc71))
- Remove lodash dependency and update permission validation methods for GitHub and GitLab clients
  ([1de581a](https://github.com/iamvikshan/gitsync/commit/1de581ac07779273fdb3c7d1796c04ed626d7bca))
- Remove permission helper classes and update README for configuration clarity
  ([c1d14fa](https://github.com/iamvikshan/gitsync/commit/c1d14faa6b4e4307da61f929f1a89ff8b362e553))
- rename branchHelper and issueHelper to gitHubBranches and gitHubIssues; update imports and
  initialization in clientManager
  ([1bf4458](https://github.com/iamvikshan/gitsync/commit/1bf4458a83ea568697002a2404cff7860c1be68e))
- rename config module and restructure repository utility functions
  ([f3e1477](https://github.com/iamvikshan/gitsync/commit/f3e1477dba043f41eae49cf93364b7c76c2e1631))
- resolve GitLab project creation for personal namespaces
  ([a7411cb](https://github.com/iamvikshan/gitsync/commit/a7411cbf38a10b37857100b4f1c0096fe29612f1))
- simplify GitLabClient host URL handling and improve project ID retrieval logic
  ([0437006](https://github.com/iamvikshan/gitsync/commit/04370065023261c5450ad8951b9962e3d4370047))
- Update action input names to uppercase; remove unused files and improve configuration handling
  ([bc77a9d](https://github.com/iamvikshan/gitsync/commit/bc77a9dcc1dc2c91a37ce271cc73ce1b406b6a68))
- update build script and dependencies
  ([dddd6a2](https://github.com/iamvikshan/gitsync/commit/dddd6a23c8b253fdddb38e108ce0e4eafd1b155e))
- update CHANGELOG and README for clarity; remove redundant validation in BaseClient constructor
  ([5e84a63](https://github.com/iamvikshan/gitsync/commit/5e84a63bb49e3ddf562b88abaf8f96611511a666))
- Update configuration loading to prioritize environment variables; enhance error handling and
  logging for GitHub and GitLab tokens
  ([f4d5cd9](https://github.com/iamvikshan/gitsync/commit/f4d5cd95309a853a17fcd7eddf832a2b7e7dcb69))
- Update configuration options in README and improve error logging in config loading
  ([75c63d2](https://github.com/iamvikshan/gitsync/commit/75c63d2a9f034dd9414af77ca93f46bdd04f2086))
- update namespace handling in project creation
  ([e667464](https://github.com/iamvikshan/gitsync/commit/e667464b71a5151e99e96e3971c5512d9ee58995))
- update workflow runners to use ubuntu-latest
  ([f019c92](https://github.com/iamvikshan/gitsync/commit/f019c92e16a30d5431c1fc4ed536061db0c0c33d))

# [v1.5.5](https://github.com/iamvikshan/gitsync/compare/v1.5.4...v1.5.5) (2026-02-17)

## [1.5.5](https://github.com/iamvikshan/gitsync/compare/v1.5.4...v1.5.5) (2026-02-17)

### Bug Fixes

- resolve GitLab project creation for personal namespaces
  ([a7411cb](https://github.com/iamvikshan/gitsync/commit/a7411cbf38a10b37857100b4f1c0096fe29612f1))

# [v1.5.4](https://github.com/iamvikshan/gitsync/compare/v1.5.3...v1.5.4) (2026-01-28)

## [1.5.4](https://github.com/iamvikshan/gitsync/compare/v1.5.3...v1.5.4) (2026-01-28)

### Bug Fixes

- **deps:** update dependency @actions/github to v9
  ([#36](https://github.com/iamvikshan/gitsync/issues/36))
  ([fd2e972](https://github.com/iamvikshan/gitsync/commit/fd2e97295d9bbde29597249d3fe37986bc29b1a0))

# [v1.5.3](https://github.com/iamvikshan/gitsync/compare/v1.5.2...v1.5.3) (2026-01-27)

## [1.5.3](https://github.com/iamvikshan/gitsync/compare/v1.5.2...v1.5.3) (2026-01-27)

### Bug Fixes

- **deps:** update dependency @actions/github to v8
  ([#35](https://github.com/iamvikshan/gitsync/issues/35))
  ([072a079](https://github.com/iamvikshan/gitsync/commit/072a079d477a4875a823f62a4c8c35e680e8e758))

# [v1.5.2](https://github.com/iamvikshan/gitsync/compare/v1.5.1...v1.5.2) (2026-01-15)

## [1.5.2](https://github.com/iamvikshan/gitsync/compare/v1.5.1...v1.5.2) (2026-01-15)

### Bug Fixes

- **deps:** update dependency @actions/github to v7
  ([#31](https://github.com/iamvikshan/gitsync/issues/31))
  ([dc60c3a](https://github.com/iamvikshan/gitsync/commit/dc60c3a9dc15178525b6514551e621abef2c759c))

# [v1.5.1](https://github.com/iamvikshan/gitsync/compare/v1.5.0...v1.5.1) (2026-01-03)

## [1.5.1](https://github.com/iamvikshan/gitsync/compare/v1.5.0...v1.5.1) (2026-01-03)

### Bug Fixes

- [skip ci] improve error handling for GitLab repository path decoding
  ([13617f6](https://github.com/iamvikshan/gitsync/commit/13617f645c25bcd7b8fc4a83bb9286262cc0814d))

# [v1.5.0](https://github.com/iamvikshan/gitsync/compare/v1.4.9...v1.5.0) (2025-12-13)

## [1.5.0](https://github.com/iamvikshan/gitsync/compare/v1.4.9...v1.5.0) (2025-12-13)

### Features

- Implement repository and tag management for GitHub and GitLab
  ([005e11b](https://github.com/iamvikshan/gitsync/commit/005e11b01960e2fedbc0c0d72a2fc5313cd3a22d))

### Bug Fixes

- multiple correction for syncing projects with a lot of branches (on github & gitlab)
  ([#28](https://github.com/iamvikshan/gitsync/issues/28))
  ([80ce645](https://github.com/iamvikshan/gitsync/commit/80ce645f854575a338173e5e2e824d7ccf60cc69))

# [v1.4.10](https://github.com/iamvikshan/gitsync/compare/v1.4.9...v1.4.10) (2025-12-13)

## [1.4.10](https://github.com/iamvikshan/gitsync/compare/v1.4.9...v1.4.10) (2025-12-13)

### Bug Fixes

- multiple correction for syncing projects with a lot of branches (on github & gitlab)
  ([#28](https://github.com/iamvikshan/gitsync/issues/28))
  ([80ce645](https://github.com/iamvikshan/gitsync/commit/80ce645f854575a338173e5e2e824d7ccf60cc69))

# [v1.4.9](https://github.com/iamvikshan/gitsync/compare/v1.4.8...v1.4.9) (2025-11-22)

## [1.4.9](https://github.com/iamvikshan/gitsync/compare/v1.4.8...v1.4.9) (2025-11-22)

### Bug Fixes

- enhance development environment with GitHub CLI and SSH support; update workflows and remove husky
  scripts
  ([232605f](https://github.com/iamvikshan/gitsync/commit/232605f844d1d74c51bee494698774730ea92192))

# [v1.4.8](https://github.com/iamvikshan/gitsync/compare/v1.4.7...v1.4.8) (2025-10-17)

## [1.4.8](https://github.com/iamvikshan/gitsync/compare/v1.4.7...v1.4.8) (2025-10-17)

### Bug Fixes

- migrate scripts from JavaScript to TypeScript; update related workflows and configurations
  ([129d504](https://github.com/iamvikshan/gitsync/commit/129d5042c1fb4c450be96b32e96496766c0eec03))

# [v1.4.7](https://github.com/iamvikshan/gitsync/compare/v1.4.6...v1.4.7) (2025-09-29)

## [1.4.7](https://github.com/iamvikshan/gitsync/compare/v1.4.6...v1.4.7) (2025-09-29)

### Bug Fixes

- update build script and dependencies
  ([dddd6a2](https://github.com/iamvikshan/gitsync/commit/dddd6a23c8b253fdddb38e108ce0e4eafd1b155e))

# [v1.4.6](https://github.com/iamvikshan/gitsync/compare/v1.4.5...v1.4.6) (2025-09-23)

## [1.4.6](https://github.com/iamvikshan/gitsync/compare/v1.4.5...v1.4.6) (2025-09-23)

### Bug Fixes

- update workflow runners to use ubuntu-latest
  ([f019c92](https://github.com/iamvikshan/gitsync/commit/f019c92e16a30d5431c1fc4ed536061db0c0c33d))

# [v1.4.5](https://github.com/iamvikshan/gitsync/compare/v1.4.4...v1.4.5) (2025-09-01)

## [1.4.5](https://github.com/iamvikshan/gitsync/compare/v1.4.4...v1.4.5) (2025-09-01)

### Bug Fixes

- add bidirectional repository description synchronization between GitHub and GitLab
  ([c72e9f5](https://github.com/iamvikshan/gitsync/commit/c72e9f588fd83b7424ec6ecf4f5632fb8303f7d3))

# [v1.4.4](https://github.com/iamvikshan/gitsync/compare/v1.4.3...v1.4.4) (2025-08-22)

## [1.4.4](https://github.com/iamvikshan/gitsync/compare/v1.4.3...v1.4.4) (2025-08-22)

### Bug Fixes

- update namespace handling in project creation
  ([e667464](https://github.com/iamvikshan/gitsync/commit/e667464b71a5151e99e96e3971c5512d9ee58995))

# [v1.4.3](https://github.com/iamvikshan/gitsync/compare/v1.4.2...v1.4.3) (2025-08-22)

## [1.4.3](https://github.com/iamvikshan/gitsync/compare/v1.4.2...v1.4.3) (2025-08-22)

### Bug Fixes

- add repository and project creation helpers for GitHub and GitLab
  ([d2edc54](https://github.com/iamvikshan/gitsync/commit/d2edc5427b1101c0f6b5aabeefec8b2661e150ca))

# [v1.4.2](https://github.com/iamvikshan/gitsync/compare/v1.4.1...v1.4.2) (2025-08-21)

## [1.4.2](https://github.com/iamvikshan/gitsync/compare/v1.4.1...v1.4.2) (2025-08-21)

### Bug Fixes

- add bot branch management and configuration options
  ([acefd60](https://github.com/iamvikshan/gitsync/commit/acefd60543e5ae9fd7802148704881aeb05f00a8))

# [v1.4.1](https://github.com/iamvikshan/gitsync/compare/v1.4.0...v1.4.1) (2025-08-20)

## [1.4.1](https://github.com/iamvikshan/gitsync/compare/v1.4.0...v1.4.1) (2025-08-20)

### Bug Fixes

- add bidirectional branch sync with intelligent merge logic
  ([14eb2ae](https://github.com/iamvikshan/gitsync/commit/14eb2aecd8e4799af12305f472097cf06a33dae7))

# [v1.4.0](https://github.com/iamvikshan/gitsync/compare/v1.3.0...v1.4.0) (2025-08-05)

## [1.4.0](https://github.com/iamvikshan/gitsync/compare/v1.3.0...v1.4.0) (2025-08-05)

### Features

- simplify configuration by removing user-configurable labels
  ([cf79c57](https://github.com/iamvikshan/gitsync/commit/cf79c57f1c98d5bfe3866d921e9c735ec6c6aaeb))

# [v1.3.0](https://github.com/iamvikshan/gitsync/compare/v1.2.3...v1.3.0) (2025-08-04)

## [1.3.0](https://github.com/iamvikshan/gitsync/compare/v1.2.3...v1.3.0) (2025-08-04)

### ⚠ BREAKING CHANGES

- enhance release synchronization with detailed analysis and logging

### Features

- enhance release synchronization with detailed analysis and logging
  ([09f9d27](https://github.com/iamvikshan/gitsync/commit/09f9d27f0673fb7857a448ec186e09ea3b784b1f))
- Implement comment synchronization between GitHub and GitLab
  ([cd05a7a](https://github.com/iamvikshan/gitsync/commit/cd05a7a937e6768aeabf65c23348293eb0f437c2))

# [v1.2.3](https://github.com/iamvikshan/gitsync/compare/v1.2.2...v1.2.3) (2025-08-03)

## [1.2.3](https://github.com/iamvikshan/gitsync/compare/v1.2.2...v1.2.3) (2025-08-03)

### Bug Fixes

- Enhance documentation and improve local development setup
  ([101974f](https://github.com/iamvikshan/gitsync/commit/101974f2d1e119b1074a8f0b9257e7235190a071))

# [v1.2.2](https://github.com/iamvikshan/gitsync/compare/v1.2.1...v1.2.2) (2025-08-03)

## [1.2.2](https://github.com/iamvikshan/gitsync/compare/v1.2.1...v1.2.2) (2025-08-03)

### Bug Fixes

- Refactor temporary directory creation in GitHub and GitLab branch helpers; streamline tag creation
  in GitLab tag helper
  ([a8b5f8c](https://github.com/iamvikshan/gitsync/commit/a8b5f8cc915a5310b08c1b8339ea3edb2dd7387d))

# [v1.2.1](https://github.com/iamvikshan/gitsync/compare/v1.2.0...v1.2.1) (2025-08-03)

## [1.2.1](https://github.com/iamvikshan/gitsync/compare/v1.2.0...v1.2.1) (2025-08-03)

### Bug Fixes

- add globToRegex utility for branch pattern matching
  ([987fdf2](https://github.com/iamvikshan/gitsync/commit/987fdf24a6a30b7af58921cb2f47b5683e8ddb65))

# [v1.2.0](https://github.com/iamvikshan/gitsync/compare/v1.1.6...v1.2.0) (2025-08-01)

## [1.2.0](https://github.com/iamvikshan/gitsync/compare/v1.1.6...v1.2.0) (2025-08-01)

### Features

- update TypeScript configuration and include tests directory in include path, add GitHub Actions
  workflow for syncing action dependencies with package.json, add comprehensive configuration guide
  for GitHub GitLab Sync Action, create contributing guide for the GitHub GitLab Sync Action, add
  advanced configuration examples for various use cases, provide example configuration for the sync
  action create token setup guide for GitHub and GitLab tokens, establish troubleshooting guide for
  common issues with the sync action, and implemented script to sync action.yml dependencies with
  package.json versions
  ([1fd3cf9](https://github.com/iamvikshan/gitsync/commit/1fd3cf96917d3d0c7f4650405712572b4062bd34))

# [v1.1.6](https://github.com/iamvikshan/gitsync/compare/v1.1.5...v1.1.6) (2025-07-30)

## [1.1.6](https://github.com/iamvikshan/gitsync/compare/v1.1.5...v1.1.6) (2025-07-30)

### ⚠ BREAKING CHANGES

- release v2 and add rimraf as a dependency for improved file deletion

### Features

- release v2 and add rimraf as a dependency for improved file deletion
  ([8f9f5c5](https://github.com/iamvikshan/gitsync/commit/8f9f5c539da33314bbe5b89cccd7210a220aa822))

### Bug Fixes

- cleanup [#13](https://github.com/iamvikshan/gitsync/issues/13), update Dependabot configuration
  and remove reviewers; enhance release workflow to use latest Bun version; update package.json for
  repository name and dependency versions; add CLA Assistant workflow
  ([dd03b34](https://github.com/iamvikshan/gitsync/commit/dd03b34cf67369a77d3a04eeeaa08ef5502864bf))

# [v1.1.5](https://github.com/iamvikshan/gitsync/compare/v1.1.4...v1.1.5) (2024-12-07)

## [1.1.5](https://github.com/iamvikshan/gitsync/compare/v1.1.4...v1.1.5) (2024-12-07)

### Bug Fixes

- implement LabelHelper for label normalization and integration; refactor issue and pull request
  handling
  ([05f9f26](https://github.com/iamvikshan/gitsync/commit/05f9f267b7fbe6d74c2d565cde0a337508d910dc))
- introduce GitHub and GitLab permissions and tags helpers; refactor release and sync
  functionalities
  ([9bc811e](https://github.com/iamvikshan/gitsync/commit/9bc811e9ac137f30fdd1df338018376c81e6b40b))

# [v1.1.4](https://github.com/iamvikshan/gitsync/compare/v1.1.3...v1.1.4) (2024-12-06)

## [1.1.4](https://github.com/iamvikshan/gitsync/compare/v1.1.3...v1.1.4) (2024-12-06)

### Bug Fixes

- rename branchHelper and issueHelper to gitHubBranches and gitHubIssues; update imports and
  initialization in clientManager
  ([1bf4458](https://github.com/iamvikshan/gitsync/commit/1bf4458a83ea568697002a2404cff7860c1be68e))

# [v1.1.3](https://github.com/iamvikshan/gitsync/compare/v1.1.2...v1.1.3) (2024-12-03)

## [1.1.3](https://github.com/iamvikshan/gitsync/compare/v1.1.2...v1.1.3) (2024-12-03)

### Bug Fixes

- add permsHelper for GitHub and GitLab clients; update client initialization and permissions
  validation
  ([36b8abf](https://github.com/iamvikshan/gitsync/commit/36b8abf80c56090751768f519fba3d32526345c0))

# [v1.1.2](https://github.com/iamvikshan/gitsync/compare/v1.1.1...v1.1.2) (2024-12-03)

## [1.1.2](https://github.com/iamvikshan/gitsync/compare/v1.1.1...v1.1.2) (2024-12-03)

### Bug Fixes

- remove BaseClient class and update GitHub/GitLab clients to implement IClient directly
  ([25e6789](https://github.com/iamvikshan/gitsync/commit/25e67892a29a2221ea53b08e566d08326fc41f39))

# [v1.1.1](https://github.com/iamvikshan/gitsync/compare/v1.1.0...v1.1.1) (2024-12-03)

## [1.1.1](https://github.com/iamvikshan/gitsync/compare/v1.1.0...v1.1.1) (2024-12-03)

### Bug Fixes

- update CHANGELOG and README for clarity; remove redundant validation in BaseClient constructor
  ([5e84a63](https://github.com/iamvikshan/gitsync/commit/5e84a63bb49e3ddf562b88abaf8f96611511a666))

# [v1.1.0](https://github.com/iamvikshan/gitsync/compare/v1.0.11...v1.1.0) (2024-12-03)

## [1.1.0](https://github.com/iamvikshan/gitsync/compare/v1.0.11...v1.1.0) (2024-12-03)

### Features

- add deepmerge dependency and implement config merging functionality
  ([2e7a49a](https://github.com/iamvikshan/gitsync/commit/2e7a49a2876601914673111987d4c1573d3c3ac6))

# [v1.0.11](https://github.com/iamvikshan/gitsync/compare/v1.0.10...v1.0.11) (2024-12-03)

## [1.0.11](https://github.com/iamvikshan/gitsync/compare/v1.0.10...v1.0.11) (2024-12-03)

### Bug Fixes

- simplify GitLabClient host URL handling and improve project ID retrieval logic
  ([0437006](https://github.com/iamvikshan/gitsync/commit/04370065023261c5450ad8951b9962e3d4370047))

# [v1.0.10](https://github.com/iamvikshan/gitsync/compare/v1.0.9...v1.0.10) (2024-12-03)

## [1.0.10](https://github.com/iamvikshan/gitsync/compare/v1.0.9...v1.0.10) (2024-12-03)

### Bug Fixes

- enhance GitLab configuration with optional projectId and improve client initialization
  ([311f331](https://github.com/iamvikshan/gitsync/commit/311f331a6b7f253931d28ca6bf5464ebf9078aef))

# [v1.0.9](https://github.com/iamvikshan/gitsync/compare/v1.0.8...v1.0.9) (2024-12-02)

## [1.0.9](https://github.com/iamvikshan/gitsync/compare/v1.0.8...v1.0.9) (2024-12-02)

### Bug Fixes

- enhance GitLabClient initialization and improve error handling
  ([45afba1](https://github.com/iamvikshan/gitsync/commit/45afba140b91fcb866c226e3c75bac841ce37fd0))

# [v1.0.8](https://github.com/iamvikshan/gitsync/compare/v1.0.7...v1.0.8) (2024-12-02)

## [1.0.8](https://github.com/iamvikshan/gitsync/compare/v1.0.7...v1.0.8) (2024-12-02)

### Bug Fixes

- remove GitLab URL utility functions and enhance GitLabClient initialization
  ([8178b6f](https://github.com/iamvikshan/gitsync/commit/8178b6f9a80c002a402f0824db004fcd07a6dc71))

# [v1.0.7](https://github.com/iamvikshan/gitsync/compare/v1.0.6...v1.0.7) (2024-12-02)

## [1.0.7](https://github.com/iamvikshan/gitsync/compare/v1.0.6...v1.0.7) (2024-12-02)

### Bug Fixes

- add GitLab URL utility functions and refactor error handling
  ([675246b](https://github.com/iamvikshan/gitsync/commit/675246bc2073166de42a14abcc554603192f0b1d))

# [v1.0.6](https://github.com/iamvikshan/gitsync/compare/v1.0.5...v1.0.6) (2024-12-02)

## [1.0.6](https://github.com/iamvikshan/gitsync/compare/v1.0.5...v1.0.6) (2024-12-02)

### Bug Fixes

- rename config module and restructure repository utility functions
  ([f3e1477](https://github.com/iamvikshan/gitsync/commit/f3e1477dba043f41eae49cf93364b7c76c2e1631))

# [v1.0.5](https://github.com/iamvikshan/gitsync/compare/v1.0.4...v1.0.5) (2024-12-01)

## [1.0.5](https://github.com/iamvikshan/gitsync/compare/v1.0.4...v1.0.5) (2024-12-01)

### Bug Fixes

- fix a circular dependency between modules. The client classes and base client were trying to
  import each other. fixed this by restructuring the imports and class hierarchy.
  ([45b457a](https://github.com/iamvikshan/gitsync/commit/45b457a95ce3c72bea9ec657a90ca72df31d70d6))

# [v1.0.4](https://github.com/iamvikshan/gitsync/compare/v1.0.3...v1.0.4) (2024-12-01)

## [1.0.4](https://github.com/iamvikshan/gitsync/compare/v1.0.3...v1.0.4) (2024-12-01)

### Bug Fixes

- Remove permission helper classes and update README for configuration clarity
  ([c1d14fa](https://github.com/iamvikshan/gitsync/commit/c1d14faa6b4e4307da61f929f1a89ff8b362e553))

# [v1.0.3](https://github.com/iamvikshan/gitsync/compare/v1.0.2...v1.0.3) (2024-12-01)

## [1.0.3](https://github.com/iamvikshan/gitsync/compare/v1.0.2...v1.0.3) (2024-12-01)

### Bug Fixes

- Remove lodash dependency and update permission validation methods for GitHub and GitLab clients
  ([1de581a](https://github.com/iamvikshan/gitsync/commit/1de581ac07779273fdb3c7d1796c04ed626d7bca))

# [v1.0.2](https://github.com/iamvikshan/gitsync/compare/v1.0.1...v1.0.2) (2024-12-01)

## [1.0.2](https://github.com/iamvikshan/gitsync/compare/v1.0.1...v1.0.2) (2024-12-01)

### Bug Fixes

- Add configuration loading and validation functions; implement permission checks and token
  management, and lots, lots more fixes
  ([a07bf4c](https://github.com/iamvikshan/gitsync/commit/a07bf4cb15707a699478d0c4327a5f6843b03248))

# [v1.0.1](https://github.com/iamvikshan/gitsync/compare/v1.0.0...v1.0.1) (2024-11-29)

## [1.0.1](https://github.com/iamvikshan/gitsync/compare/v1.0.0...v1.0.1) (2024-11-29)

### Bug Fixes

- Add getRepoInfo method to GitLabClient and GitHubClient; update logging messages for consistency
  ([2838bb7](https://github.com/iamvikshan/gitsync/commit/2838bb7644da4b65d29accacc89c4beb46116719))

# v1.0.0 (2024-11-29)

## 1.0.0 (2024-11-29)

### Features

- Add initial better implementation for GitHub and GitLab synchronization, including configuration
  and utility functions
  ([edc2810](https://github.com/iamvikshan/gitsync/commit/edc28105b0389b7446ee7e4f935f076dc5b2da8a))
- Add initial project structure with configuration and service files
  ([9633449](https://github.com/iamvikshan/gitsync/commit/963344985e1c20bda03503f4a3609a75a78b0b1a))
- Update type exports and remove unused common types; enhance sync functionality for branches, pull
  requests, issues, and releases
  ([b53d628](https://github.com/iamvikshan/gitsync/commit/b53d6281a8fd48167457980bfdd8bb221b4349a3))

### Bug Fixes

- Enhance configuration loading and error handling; improve logging for GitLab and GitHub tokens
  [skip ci]
  ([76ee96c](https://github.com/iamvikshan/gitsync/commit/76ee96cd2f0eaac00112f2a07ce558425c3d29b6))
- Enhance Dependabot configuration and update README for clarity; backup and restore original
  dependencies in action
  ([b9db11d](https://github.com/iamvikshan/gitsync/commit/b9db11dfca21135a080a5a889ab48c7919c2a65b))
- Implement default configuration and enhance sync functionality for GitHub and GitLab, fix
  authentication errors
  ([957b79b](https://github.com/iamvikshan/gitsync/commit/957b79b4a4ed9274b9f4aff002c4cc660cbb8dfe))
- Refactor configuration handling; introduce validation for GitHub and GitLab tokens, and update
  type exports
  ([53d0a41](https://github.com/iamvikshan/gitsync/commit/53d0a417879c88e23f3bce4d36718ddcad4e8cf1))
- Update action input names to uppercase; remove unused files and improve configuration handling
  ([bc77a9d](https://github.com/iamvikshan/gitsync/commit/bc77a9dcc1dc2c91a37ce271cc73ce1b406b6a68))
- Update configuration loading to prioritize environment variables; enhance error handling and
  logging for GitHub and GitLab tokens
  ([f4d5cd9](https://github.com/iamvikshan/gitsync/commit/f4d5cd95309a853a17fcd7eddf832a2b7e7dcb69))
- Update configuration options in README and improve error logging in config loading
  ([75c63d2](https://github.com/iamvikshan/gitsync/commit/75c63d2a9f034dd9414af77ca93f46bdd04f2086))
