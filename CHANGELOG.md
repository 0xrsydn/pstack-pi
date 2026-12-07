# Changelog

Versions identify pstack-pi releases, not upstream Cursor pstack parity. Release tags are immutable.

## Unreleased

Sync with upstream `cursor/plugins` commit `dc596cc050ee187d0a3d67360e764e4c8238f543`.

### Added

- Port the upstream `no-prose` skill. `/skill:no-prose` audits agent-facing prose, replaces enforceable rules with code, types, lints, or tests, and prunes the rest by blinded ablation. The inventory lists Pi's context files, prompts, and skill paths in place of Cursor rules. Replicates run as one parallel `pstack_task` call, and each transcript is the child message list in its result.

### Changed

- The Eval playbook takes upstream's experiment controls: preregistration, a control arm, negative controls, ablation, `k >= 2` trials per cell, deterministic checks before the judge, contamination checks, intention-to-treat totals, and blinded pairs for prose. Candidates keep their own `cwd`, a per-task `thinking` level, and transcripts from the `pstack_task` result.

### Removed

- The `no-prose` clause that keeps judgment calls in path-scoped rules. Pi has no path-scoped rules, so the skill keeps them in on-demand skills.

## 0.19.0

### Added

- Port the upstream `statechart` skill with its scripts and test suite. `/skill:statechart` checks a TLA+ model with TLC or a Lean 4 proof, draws it as Mermaid, marks each rule break or unproven gap, and reports the shortest path to each one.
- Add `flake.nix` for the statechart toolchains. It pins TLC 1.7.4, temurin 25, and Lean 4.34.1 with the checksums from `scripts/lean/toolchain.ts`. `nix run .#statechart` runs the skill, `nix develop` provides the tools, and `nix develop .#statechart` is the lean-free shell that CI uses.
- Add `test:statechart` and a CI job that runs the suite through that lean-free shell.
- Point `create-formal-verification-skill` back at `/statechart` now that the skill ships.

### Changed

- `statechart` leaves the excluded list in `upstream.json`, so the sync and drift checks cover it.
- The statechart display step gives the Mermaid text and the rendered file path, because Pi cannot show an image inline. TLA+ runs keep upstream's `mise` path, and also accept `TLA2TOOLS`, `JAVA`, and `LEAN_SYSROOT`.

## 0.18.0

### Added

- Record the upstream sync base in `upstream.json`. The base is `cursor/plugins` commit `ab1f702ce8e8b6557edb56b09f52cde8bfb83f17` (2026-10-27), the closest match to the shipped files.
- Add `scripts/upstream.mjs` with `status`, `prepare`, and `check` commands, plus tests. `prepare` copies unchanged files, deletes files that upstream removed, and three-way merges files that Pi edited.
- Add a weekly `Upstream sync` workflow. A Pullfrog agent adapts the merged result to Pi and opens a pull request.
- Add CI that runs `npm run check`, `npm run upstream:check`, and `npm pack --dry-run`.
- Add the standard Pullfrog workflow for manual agent runs.
- Add `scripts/release.mjs` with `prepare`, `notes`, and `verify` commands, plus tests. `prepare` bumps `package.json` and `package-lock.json` and renames `## Unreleased` to the new version.
- Add a manual `Release PR` workflow that opens a `release/v<version>` pull request.
- Add a `Release` workflow that runs after a release pull request merges. It creates the annotated tag, the GitHub release with the archive and its SHA-256 file, and the npm publication through trusted publishing. A re-run finishes a partial release.
- Sync skills and agents with upstream `cursor/plugins` commit `ee0b0d82edfc0b352f78943a4703b7866d0f98e6`.
- Add the `reframe` skill. It teaches the expert words for what the user is building.
- Add `skills/poteto-mode/worker.md`. Every `pstack_task` brief starts by pointing the child at it, so the operator's rules reach each child.
- Add an `upstream:drift` check. It compares every shipped file with the recorded upstream commit, finds each file's closest historical upstream version, and fails when a file is behind upstream or when old upstream text survives a Pi edit. CI runs it on every pull request.
- Add `piOwned` to `upstream.json` for the files the port rewrites in Pi's terms, so the drift check and the sync never report or overwrite them.

### Changed

- `statechart` leaves the excluded list in `upstream.json`, so the sync and drift checks cover it.
- The statechart display step gives the Mermaid text and the rendered file path, because Pi cannot show an image inline.
- CI checks that `package.json`, `package-lock.json`, and `CHANGELOG.md` name the same version.
- Catch up 26 files that fell behind upstream before the recorded base: the principle leaves, `tdd`, `typescript-best-practices`, `blast-radius`, `recall`, `teach`, `figure-it-out`, `no-comments`, `create-verification-skill`, `pause-safely`, `visual-parity`, `authoring-a-skill`, `prototype.md`, `log.sh`, `poteto-agent`, and `interrogate`.
- Take upstream's shorter `interrogate`. Adversaries run arena Phase A and B, and every finding is verified by rerunning its command. Delete the four reference prompts it no longer uses.
- Match upstream by loading `why` and `unslop` only from an explicit call. Drop `paths` from `typescript-best-practices`, which Pi does not read, and keep that skill available to automatic selection.
- Replace `authoring-a-skill`'s reference to a `skill-authoring` skill the port does not ship.
- Load `poteto-agent`'s skill path from the extension, which adds it to the child's system prompt, instead of searching Cursor's plugin cache.
- Releases no longer need a hand-made Git tag or a manual `npm publish`.
- Take the shorter upstream text of `poteto-mode`, its playbooks, the principle leaves, `technical-writing`, `unslop`, `sharpen`, `blast-radius`, `figure-it-out`, `teach`, and `recall`. The Pi mechanics stay: `pstack_task` with `agent` and `role`, one parallel `tasks[]` call for fan-out, and per-task `thinking` in place of model slugs.
- The upstream sync prompt and the README now require `upstream:drift`, so a sync pull request cannot leave a file behind upstream.
- `how` runs one read-only explainer with the `how-explainer` role. `why`, `reflect`, and `architect` are short inline instructions. `architect` defers large designs to `arena`.
- `reflect` edits a copy of a skill in `.pi/skills/` or `~/.pi/agent/skills/`, never the installed package.
- `shipping` lands a verified stack bottom-up through `gh`. `opening-a-pr` uses the `worker.md` PR rules.
- `poteto-agent` is a delegate for playbook steps, not the runner of `/skill:poteto-mode`.
- `comment-sicko` carries the full upstream agent text.
- Eval, session pickup, and show-me-your-work read Pi sessions, not Cursor transcripts.

### Removed

- The Orchestrate playbook and its `orch` scripts, the `check-plan` script, and the reference prompts of `how`, `why`, `reflect`, and `architect`. Upstream removed them.
- The Cursor `/loop`, cloud-agent, and `cursor-team-kit` steps in the playbooks.

## 0.17.1

Registry-only release with the same content as `0.17.0`. The npm registry refused version 0.17.0 as a previously published or staged version, so that number cannot be reused. The `v0.17.0` Git tag and its GitHub release stay as published.

### Changed

- Ignore `dist/`, which holds local `npm pack` archives and checksums.

## 0.17.0

### Added

- Port ten portable upstream skills: `correct`, `sharpen`, `in-your-own-words`, `ketchup`, `benchmark-checklist`, `create-formal-verification-skill`, `maintain-formal-verification-skill`, and three principle leaves (`principle-attack-the-premise`, `principle-explain-the-number`, `principle-test-behavior-not-implementation`).
- Route `benchmark-checklist` and user-requested `ketchup` from poteto-mode, restate the goal on a task's first message, and list the three new principles beside the existing leaves. `correct`, `sharpen`, and `in-your-own-words` stay explicit user commands.
- Adapt `/ketchup` to Pi's terminal: link screenshots and videos instead of embedding them, and replace the `/visualize` reference with text and Mermaid diagrams.
- Point generated formal verification at counterexample traces read in the code's terms, because the port does not include `/statechart`.

### Changed

- Port upstream's `check-plan.mjs` fence handling and its test file. Keep the orch tests in the script test command because this port still ships `scripts/orch/`.
- Port the `watch-pr` pagination, fork-head, and deadline-cap fixes with their tests.
- Port the `worktree-audit.sh` base-ref, stat, and date fixes. Keep the Pi session directory as the transcript source.
- Drop "Must always apply." from the `unslop` description, which contradicted its `disable-model-invocation` setting.

### Removed

- Delete the unused `how` critic prompt and critique rubric references, which upstream removed.

### Fixed

- Exclude vendored `node_modules` from the published package. The `files` entry for `skills` packed about 1000 dependency files.
- Replace automate-me's assumed transcript directory with tested, workspace-scoped Pi session retrieval.
- Report history coverage and retrieval failures before proposing personal rules. Require user confirmation.
- Remove the missing skill-authoring dependency and mandatory Git worktree, commit, and pull-request steps.
- Match structured questions and skill invocation to Pi's interfaces.

## 0.16.0

### Added

- Native `/setup-pstack` using Pi's authenticated model registry and built-in selection dialogs.
- All 17 upstream routing roles, configurable panel lists, and per-task model and thinking overrides.
- `pstack_task` with isolated single, parallel, and chain execution based on Pi's official subagent example.
- Strict routing validation, atomic config writes, and migration from the legacy four-role configuration.
- TypeScript checks and six configuration and setup tests.
- Documentation for model customization, Pi primitives, trust limits, extension loading, and release procedures.

### Changed

- Rename the generic `subagent` tool to `pstack_task` to avoid collisions with other extensions.
- Move the extension entry point from `extensions/subagent/` to `extensions/pstack/`.
- Adapt the bundled workflow skills to exact role IDs and Pi-native delegation.
- Separate model identity from Pi thinking levels. Grok 4.7 and Claude Opus 5.5 are customizable preset recommendations.
- Include child model usage in tool results for Pi session accounting.

### Migration

- Update custom prompts that call the old `subagent` tool to call `pstack_task`.
- Remove manually installed copies of this extension before installing the package.
- Run `/setup-pstack` to review or migrate `~/.pi/agent/pstack-models.json`.
- Restart Pi or run `/reload`. Skill invocation is not required to activate the extension.
- Parent model defaults and personal provider routes remain separate user configuration.

### Known limits

- The port is not fully synchronized with newer upstream skills, including `correct`, `ketchup`, and additional principles.
- Parallel calls accept eight tasks and run four children concurrently.
- Delegation is not a filesystem sandbox, a durable background-job service, or an automatic worktree manager.
- Child processes load their own Pi resources. Parent-only command-line extension paths are not forwarded.
