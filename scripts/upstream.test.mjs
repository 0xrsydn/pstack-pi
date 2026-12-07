import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { applyDrift, applyPlan, checkTree, computeDrift, computePlan, main, readConfig, renderDrift, UsageError } from "./upstream.mjs";

const GIT_ENV = {
	...process.env,
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_AUTHOR_NAME: "t",
	GIT_AUTHOR_EMAIL: "t@example.com",
	GIT_COMMITTER_NAME: "t",
	GIT_COMMITTER_EMAIL: "t@example.com",
};

function git(cwd, ...args) {
	const result = spawnSync("git", args, { cwd, encoding: "utf8", env: GIT_ENV });
	assert.equal(result.status, 0, result.stderr);
	return result.stdout.trim();
}

function put(root, files) {
	for (const [path, content] of Object.entries(files)) {
		const abs = join(root, path);
		if (content === null) {
			rmSync(abs);
			continue;
		}
		mkdirSync(dirname(abs), { recursive: true });
		writeFileSync(abs, content);
	}
}

const lines = (...xs) => `${xs.join("\n")}\n`;

const BASE = {
	"pstack/skills/a/SKILL.md": lines("a1", "a2"),
	"pstack/skills/b/SKILL.md": lines("b1", "b2", "b3", "b4", "b5"),
	"pstack/skills/c/SKILL.md": lines("c1", "c2"),
	"pstack/skills/d/ref.md": lines("d"),
	"pstack/skills/e/ref.md": lines("e"),
	"pstack/skills/f/SKILL.md": lines("f"),
	"pstack/skills/g/SKILL.md": lines("g"),
	"pstack/skills/skip/x.md": lines("skip"),
	"pstack/docs/guide.md": lines("guide"),
};

const TARGET = {
	"pstack/skills/a/SKILL.md": lines("a1", "a2 upstream"),
	"pstack/skills/b/SKILL.md": lines("b1", "b2", "b3", "b4", "b5 upstream"),
	"pstack/skills/c/SKILL.md": lines("c1 upstream", "c2"),
	"pstack/skills/d/ref.md": null,
	"pstack/skills/e/ref.md": null,
	"pstack/skills/f/SKILL.md": lines("f upstream"),
	"pstack/skills/g/SKILL.md": lines("g upstream"),
	"pstack/skills/new/SKILL.md": lines("new"),
	"pstack/agents/x.md": lines("x upstream"),
	"pstack/skills/skip/x.md": lines("skip upstream"),
	"pstack/docs/guide.md": lines("guide upstream"),
};

const LOCAL = {
	"skills/a/SKILL.md": BASE["pstack/skills/a/SKILL.md"],
	"skills/b/SKILL.md": lines("b1 pi", "b2", "b3", "b4", "b5"),
	"skills/c/SKILL.md": lines("c1 pi", "c2"),
	"skills/d/ref.md": BASE["pstack/skills/d/ref.md"],
	"skills/e/ref.md": lines("e pi"),
	"skills/g/SKILL.md": TARGET["pstack/skills/g/SKILL.md"],
	"skills/skip/x.md": BASE["pstack/skills/skip/x.md"],
	"agents/x.md": lines("x pi"),
};

function fixture(t) {
	const dir = mkdtempSync(join(tmpdir(), "upstream-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const up = join(dir, "up");
	mkdirSync(up);
	git(up, "init", "-q", "-b", "main");
	put(up, BASE);
	git(up, "add", "-A");
	git(up, "commit", "-q", "-m", "base");
	const base = git(up, "rev-parse", "HEAD");
	put(up, TARGET);
	git(up, "add", "-A");
	git(up, "commit", "-q", "-m", "feat: target");
	const target = git(up, "rev-parse", "HEAD");
	const root = join(dir, "local");
	put(root, LOCAL);
	const config = { repo: up, path: "pstack", commit: base, mapped: ["skills/", "agents/"], excluded: ["skills/skip/"] };
	writeFileSync(join(root, "upstream.json"), `${JSON.stringify(config, null, "\t")}\n`);
	return { root, cacheDir: join(dir, "cache"), base, target, up };
}

const actions = (plan) => Object.fromEntries(plan.files.map((f) => [f.path, f.action]));

test("status classifies every changed upstream file and writes nothing", (t) => {
	const { root, cacheDir, base, target } = fixture(t);
	const plan = computePlan({ root, cacheDir });
	assert.equal(plan.base, base);
	assert.equal(plan.target, target);
	assert.equal(plan.behind, 1);
	assert.equal(plan.commits[0].subject, "feat: target");
	assert.deepEqual(actions(plan), {
		"agents/x.md": "review-add",
		"skills/a/SKILL.md": "copy",
		"skills/b/SKILL.md": "merge",
		"skills/c/SKILL.md": "conflict",
		"skills/d/ref.md": "delete",
		"skills/e/ref.md": "review-delete",
		"skills/f/SKILL.md": "removed-in-pi",
		"skills/g/SKILL.md": "current",
		"skills/new/SKILL.md": "add",
		"skills/skip/x.md": "excluded",
	});
	assert.deepEqual(plan.unmapped, [{ path: "docs/guide.md", change: "M" }]);
	for (const [path, content] of Object.entries(LOCAL)) assert.equal(readFileSync(join(root, path), "utf8"), content);
	assert.equal(readConfig(root).commit, base);
});

test("prepare applies safe changes, keeps edited files, and records the target", (t) => {
	const { root, cacheDir, target } = fixture(t);
	applyPlan(computePlan({ root, cacheDir }), root);
	const read = (p) => readFileSync(join(root, p), "utf8");
	assert.equal(read("skills/a/SKILL.md"), TARGET["pstack/skills/a/SKILL.md"]);
	assert.equal(read("skills/b/SKILL.md"), lines("b1 pi", "b2", "b3", "b4", "b5 upstream"));
	assert.match(read("skills/c/SKILL.md"), /^<<<<<<< pstack-pi\nc1 pi\n\|\|\|\|\|\|\| upstream-base\nc1\n=======\nc1 upstream\n>>>>>>> upstream\n/);
	assert.equal(existsSync(join(root, "skills/d")), false);
	assert.equal(read("skills/e/ref.md"), LOCAL["skills/e/ref.md"]);
	assert.equal(read("skills/new/SKILL.md"), TARGET["pstack/skills/new/SKILL.md"]);
	assert.equal(read("agents/x.md"), LOCAL["agents/x.md"]);
	assert.equal(read("skills/skip/x.md"), LOCAL["skills/skip/x.md"]);
	assert.equal(existsSync(join(root, "skills/f/SKILL.md")), false);
	assert.equal(readConfig(root).commit, target);
	assert.deepEqual(
		checkTree(root).map((f) => `${f.file}:${f.line}`),
		["skills/c/SKILL.md:1", "skills/c/SKILL.md:3", "skills/c/SKILL.md:7"],
	);
});

test("prepare at the target reports nothing to do", (t) => {
	const { root, cacheDir } = fixture(t);
	applyPlan(computePlan({ root, cacheDir }), root);
	let out = "";
	const code = main(["prepare", "--root", root, "--cache", cacheDir], { stdout: { write: (s) => (out += s) } });
	assert.equal(code, 0);
	assert.match(out, /Nothing to prepare/);
});

test("status refreshes an existing cache", (t) => {
	const { root, cacheDir, up } = fixture(t);
	computePlan({ root, cacheDir });
	put(up, { "pstack/skills/a/SKILL.md": lines("a1", "a2 newer") });
	git(up, "commit", "-q", "-am", "newer");
	const plan = computePlan({ root, cacheDir });
	assert.equal(plan.behind, 2);
	assert.equal(plan.target, git(up, "rev-parse", "HEAD"));
});

test("status refuses a base that is not an ancestor of the target", (t) => {
	const { root, cacheDir, base, target } = fixture(t);
	const config = JSON.parse(readFileSync(join(root, "upstream.json"), "utf8"));
	writeFileSync(join(root, "upstream.json"), JSON.stringify({ ...config, commit: target }));
	assert.throws(() => computePlan({ root, cacheDir, target: base }), (e) => e instanceof UsageError && /not an ancestor/.test(e.message));
});

test("readConfig rejects an abbreviated commit and escaping paths", (t) => {
	const { root } = fixture(t);
	const config = JSON.parse(readFileSync(join(root, "upstream.json"), "utf8"));
	for (const bad of [{ commit: "ab1f702" }, { mapped: ["../skills/"] }, { mapped: ["skills"] }, { excluded: ["/etc"] }]) {
		writeFileSync(join(root, "upstream.json"), JSON.stringify({ ...config, ...bad }));
		assert.throws(() => readConfig(root), UsageError, JSON.stringify(bad));
	}
});

test("check flags Cursor-only mechanics in Markdown only", (t) => {
	const { root } = fixture(t);
	put(root, {
		"skills/a/SKILL.md": lines("Read `~/.cursor/rules/pstack-models.mdc`.", "Spawn with `run_in_background: true`."),
		"skills/a/script.ts": lines("const p = '~/.cursor/rules';"),
	});
	const findings = checkTree(root);
	assert.deepEqual(
		findings.map((f) => `${f.file}:${f.line}`),
		["skills/a/SKILL.md:1", "skills/a/SKILL.md:1", "skills/a/SKILL.md:2"],
	);
});

const OLD_LINE = "OLD-UPSTREAM-SENTENCE-THAT-LATER-UPSTREAM-REMOVED";

const DRIFT_BASE = {
	"pstack/skills/a/SKILL.md": lines("a1", "a2"),
	"pstack/skills/b/SKILL.md": lines("b1", "b2", "b3", "b4", "b5"),
	"pstack/skills/c/SKILL.md": lines("c1", "c2"),
	"pstack/skills/gone/SKILL.md": lines("gone"),
	"pstack/skills/old/SKILL.md": lines(OLD_LINE, "a", "b"),
	"pstack/skills/same/SKILL.md": lines("same"),
};

const DRIFT_TARGET = {
	...DRIFT_BASE,
	"pstack/skills/a/SKILL.md": lines("a1", "a2 upstream"),
	"pstack/skills/b/SKILL.md": lines("b1", "b2", "b3", "b4", "b5 upstream"),
	"pstack/skills/c/SKILL.md": lines("c1 upstream", "c2"),
	"pstack/skills/gone/SKILL.md": null,
	"pstack/skills/old/SKILL.md": lines("a", "b"),
	"pstack/skills/new/SKILL.md": lines("new"),
};

const DRIFT_LOCAL = {
	"skills/a/SKILL.md": DRIFT_BASE["pstack/skills/a/SKILL.md"],
	"skills/b/SKILL.md": lines("b1 pi", "b2", "b3", "b4", "b5"),
	"skills/c/SKILL.md": lines("c1 pi", "c2"),
	"skills/gone/SKILL.md": DRIFT_BASE["pstack/skills/gone/SKILL.md"],
	"skills/old/SKILL.md": lines("a", "b", OLD_LINE),
	"skills/same/SKILL.md": lines("same"),
	"skills/mine/SKILL.md": lines("mine"),
	"agents/x.md": lines("x pi"),
};

function driftFixture(t, { piOwned = [] } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "upstream-drift-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const up = join(dir, "up");
	mkdirSync(up);
	git(up, "init", "-q", "-b", "main");
	put(up, DRIFT_BASE);
	git(up, "add", "-A");
	git(up, "commit", "-q", "-m", "base");
	put(up, DRIFT_TARGET);
	git(up, "add", "-A");
	git(up, "commit", "-q", "-m", "target");
	const root = join(dir, "local");
	put(root, DRIFT_LOCAL);
	const config = { repo: up, path: "pstack", commit: git(up, "rev-parse", "HEAD"), mapped: ["skills/", "agents/"], excluded: [], piOwned };
	writeFileSync(join(root, "upstream.json"), `${JSON.stringify(config, null, "\t")}\n`);
	return { root, cacheDir: join(dir, "cache"), up, config };
}

test("drift classifies stale copies, stale edits, conflicts, rot, gaps and Pi-only files", (t) => {
	const { root, cacheDir } = driftFixture(t);
	const drift = computeDrift({ root, cacheDir });
	assert.deepEqual(Object.fromEntries(drift.files.map((f) => [f.path, f.action])), {
		"agents/x.md": "unlisted",
		"skills/a/SKILL.md": "stale",
		"skills/b/SKILL.md": "stale-merge",
		"skills/c/SKILL.md": "adapted",
		"skills/gone/SKILL.md": "unlisted",
		"skills/mine/SKILL.md": "unlisted",
		"skills/new/SKILL.md": "missing",
		"skills/old/SKILL.md": "stale-text",
		"skills/same/SKILL.md": "current",
	});
	const rot = drift.files.find((f) => f.path === "skills/old/SKILL.md");
	assert.deepEqual(rot.staleLines, [OLD_LINE]);
	assert.match(renderDrift(drift), /files need work/);
});

test("drift treats piOwned files as Pi rewrites and copies stale files on --apply", (t) => {
	const { root, cacheDir } = driftFixture(t, { piOwned: ["agents/x.md", "skills/mine/SKILL.md", "skills/gone/SKILL.md"] });
	const drift = computeDrift({ root, cacheDir });
	assert.deepEqual(Object.fromEntries(drift.files.map((f) => [f.path, f.action])), {
		"agents/x.md": "pi-only",
		"skills/a/SKILL.md": "stale",
		"skills/b/SKILL.md": "stale-merge",
		"skills/c/SKILL.md": "adapted",
		"skills/gone/SKILL.md": "pi-only",
		"skills/mine/SKILL.md": "pi-only",
		"skills/new/SKILL.md": "missing",
		"skills/old/SKILL.md": "stale-text",
		"skills/same/SKILL.md": "current",
	});
	applyDrift(drift, root);
	const read = (p) => readFileSync(join(root, p), "utf8");
	assert.equal(read("skills/a/SKILL.md"), DRIFT_TARGET["pstack/skills/a/SKILL.md"]);
	assert.equal(read("skills/b/SKILL.md"), lines("b1 pi", "b2", "b3", "b4", "b5 upstream"));
	assert.equal(read("skills/c/SKILL.md"), DRIFT_LOCAL["skills/c/SKILL.md"]);
	assert.equal(read("skills/old/SKILL.md"), DRIFT_LOCAL["skills/old/SKILL.md"]);
	assert.equal(read("skills/gone/SKILL.md"), DRIFT_LOCAL["skills/gone/SKILL.md"]);
});

test("drift reports a missing piOwned path and a clean tree exits 0", (t) => {
	const { root, cacheDir } = driftFixture(t, { piOwned: ["skills/absent/SKILL.md"] });
	const drift = computeDrift({ root, cacheDir });
	assert.equal(drift.files.find((f) => f.path === "skills/absent/SKILL.md").action, "pi-owned-missing");
	let out = "";
	assert.equal(main(["drift", "--root", root, "--cache", cacheDir], { stdout: { write: (s) => (out += s) } }), 1);
	assert.match(out, /pi-owned-missing|piOwned paths that do not exist/);

	// A tree that agrees with upstream has nothing to report.
	put(root, { "skills/absent/SKILL.md": lines("now present") });
	put(root, { "skills/a/SKILL.md": DRIFT_TARGET["pstack/skills/a/SKILL.md"], "skills/b/SKILL.md": DRIFT_TARGET["pstack/skills/b/SKILL.md"],
		"skills/c/SKILL.md": DRIFT_TARGET["pstack/skills/c/SKILL.md"], "skills/new/SKILL.md": DRIFT_TARGET["pstack/skills/new/SKILL.md"],
		"skills/old/SKILL.md": DRIFT_TARGET["pstack/skills/old/SKILL.md"], "skills/mine/SKILL.md": lines("mine") });
	rmSync(join(root, "skills/gone"), { recursive: true, force: true });
	const config = readConfig(root);
	writeFileSync(join(root, "upstream.json"), JSON.stringify({ ...config, piOwned: ["agents/x.md", "skills/mine/SKILL.md", "skills/absent/SKILL.md"] }));
	out = "";
	assert.equal(main(["drift", "--root", root, "--cache", cacheDir], { stdout: { write: (s) => (out += s) } }), 0);
	assert.match(out, /every shipped file matches upstream or differs only by Pi edits/);
});

test("prepare does not apply files that upstream.json lists as piOwned", (t) => {
	const { root, cacheDir, config } = driftFixture(t, { piOwned: ["skills/a/SKILL.md"] });
	writeFileSync(join(root, "upstream.json"), `${JSON.stringify({ ...config, commit: git(join(root, "..", "up"), "rev-parse", "HEAD~1") }, null, "\t")}\n`);
	const plan = computePlan({ root, cacheDir });
	assert.equal(plan.files.find((f) => f.path === "skills/a/SKILL.md").action, "pi-owned");
	applyPlan(plan, root);
	assert.equal(readFileSync(join(root, "skills/a/SKILL.md"), "utf8"), DRIFT_LOCAL["skills/a/SKILL.md"]);
});

test("an empty or origin-less cache directory is rebuilt instead of failing", (t) => {
	const { root, cacheDir, up } = fixture(t);
	mkdirSync(cacheDir, { recursive: true });
	assert.doesNotThrow(() => computePlan({ root, cacheDir }));
	rmSync(join(cacheDir, "config"), { force: true });
	git(up, "commit", "-q", "--allow-empty", "-m", "again");
	assert.doesNotThrow(() => computePlan({ root, cacheDir }));
});
