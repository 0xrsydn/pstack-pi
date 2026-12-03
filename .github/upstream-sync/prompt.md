You are syncing pstack-pi with the upstream Cursor pstack plugin. pstack-pi is a Pi-native port. Upstream text is the source of the workflows. The Pi adaptations in this repository are deliberate and must survive the sync.

## State at the start

The workflow already ran `node scripts/upstream.mjs prepare`. The working tree holds its result:

- `.upstream-sync/report.md` lists every changed upstream file by class. Read it first.
- `.upstream-sync/status.json` holds the same data as JSON, including `base` and `target`.
- `.upstream-sync/cache` is a bare clone of upstream. Read any version with `git -C .upstream-sync/cache show <commit>:pstack/<path>`. Compare base and target with `git -C .upstream-sync/cache diff <base> <target> -- pstack/<path>`.
- `upstream.json` already records the target commit. Do not change it.
- `upstream.json` also lists `piOwned` files. The port rewrites those in Pi's terms, so a text comparison would always report them. Never overwrite them.
- Copies, deletions and clean merges are applied. Conflicted files contain diff3 markers: `<<<<<<< pstack-pi`, `||||||| upstream-base`, `=======`, `>>>>>>> upstream`.

Never commit anything under `.upstream-sync/`. It is in `.gitignore`.

## Rules for every change

1. Take the upstream intent. Keep the Pi mechanics. When upstream rewrites or shortens a passage, take the new upstream text, then re-apply the Pi adaptation that the `pstack-pi` side carried.
2. Use the "Cursor-to-Pi mapping" table in `README.md`. In short:
   - `Task` with `subagent_type` becomes `pstack_task` with `agent`. `generalPurpose` becomes `general-purpose`.
   - `run_in_background: true` fan-out becomes one parallel `pstack_task` call with a `tasks[]` array.
   - A model slug such as `grok-4.7-xhigh-fast` or `claude-opus-5-5-high-fast` becomes `role: "<routing role>"`. The extension resolves the model and thinking level. Never put a model slug in a skill.
   - `~/.cursor/rules/pstack-models.mdc` becomes `~/.pi/agent/pstack-models.json`.
   - Cursor transcript paths become Pi session paths under `~/.pi/agent/sessions/`.
   - `AskQuestion` becomes `ask_user_question`. Skill invocation is `/skill:<name>`.
   - Cursor-only commands, such as `/loop`, Cloud Automations, Cursor's built-in babysit skill or `/visualize`, have no Pi equivalent. Rewrite the step with tools Pi has, or drop it and say so in the PR.
3. Resolve every conflict marker. Read both sides and the base. Do not pick one side blindly.
4. "Deleted upstream, edited in Pi" files: upstream usually moved their content inline into a `SKILL.md`. Check that the merged `SKILL.md` now carries the content, including the Pi adaptations from the deleted file. Then delete the file and any reference to it. If the Pi copy holds something the port still needs, keep it and explain why in the PR.
5. "New upstream files" were copied unchanged. Adapt them to Pi, or delete them and add their path to `excluded` in `upstream.json` if they need Cursor-only mechanics.
6. "Clean three-way merges" and "Copied from upstream" can still carry new Cursor-only text. Read their upstream diff and fix it.
7. Do not edit TypeScript under `extensions/`. Upstream model defaults, routing presets and setup changes are design decisions for the maintainer. List them under `Scope` in the PR as follow-up work.
8. Write new or edited prose in plain technical English. Use short sentences, active voice and one term per concept. Use no em dashes.

## Drift, not only the base

`prepare` sees only the upstream commits after the recorded base. A file that fell behind before that base stays behind, and nothing reports it. Catch those with:

1. `npm run upstream:drift`. It compares every shipped file with the target and fails on:
   - `stale`: the Pi copy matches an old upstream version. `node scripts/upstream.mjs drift --apply` copies the target version.
   - `stale-merge`: merging the target changes the Pi copy, so an upstream edit was never applied. `--apply` writes the merge result. Review it.
   - `stale-text`: the Pi copy keeps a line that an older upstream version had and the target does not. Fix these by hand, replacing the line with the target text.
   - `missing`: upstream ships a file the port lacks. Port it, or add its path to `excluded`.
   - `unlisted`: the port ships a file that upstream removed, or a Pi-only file that `piOwned` does not list. Delete it, or list it.
   - `pi-owned-missing`: a `piOwned` path that does not exist. Remove it from the list.
2. For each `stale-conflict`, the tool reports same-line edits without failing. Read the upstream file at the target, then keep the Pi mechanics and take the upstream wording.
3. Re-run `npm run upstream:drift` until it prints that every shipped file matches upstream or differs only by Pi edits.

## Docs

- Update the "Upstream scope" section in `README.md` so it matches what the port now ships and what stays excluded.
- Add an `## Unreleased` section at the top of `CHANGELOG.md`, or extend it, with `Added`, `Changed` and `Removed` entries for this sync. Name the upstream target commit.
- Do not change the package version.

## Verify

Run each command and fix every failure:

1. `npm run check`
2. `npm run upstream:check` (no conflict markers, no Cursor-only mechanics)
3. `npm pack --dry-run`
5. `grep -rn '\.upstream-sync' --include='*.md' skills agents README.md CHANGELOG.md` must print nothing.

## Deliver

1. Create the branch `upstream-sync/<first 7 characters of target>`.
2. Commit with the message `chore(upstream): sync pstack to <first 7 characters of target>`.
3. Push the branch and open a ready-for-review PR against `main` with the same title.
4. Keep the PR body under 60 lines, with these headings in this order: `Why`, `What changed`, `Scope`, `Tradeoffs`, `Verification`. Under `What changed`, give one line per skill or agent, not per file. Under `Scope`, list follow-up work and every dropped Cursor-only step. Under `Verification`, give each command and its result.
5. Post the full `.upstream-sync/report.md` as a PR comment.

Stop after the PR is open. If a verify step still fails after a fix attempt, open the PR anyway and name the failure first in `Verification`.
