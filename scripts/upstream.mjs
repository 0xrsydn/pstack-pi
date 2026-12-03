#!/usr/bin/env node
// Tracks the Cursor pstack upstream. See README "Upstream tracking".
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const CONFIG_FILE = "upstream.json";
const MAX_BUFFER = 256 * 1024 * 1024;
const REGULAR_MODES = new Set(["100644", "100755"]);

export class UsageError extends Error {}

function run(cmd, args, { cwd, encoding = "utf8", allowFail = false } = {}) {
	const result = spawnSync(cmd, args, { cwd, encoding, maxBuffer: MAX_BUFFER });
	if (result.error) throw result.error;
	if (result.status !== 0 && !allowFail) {
		const stderr = Buffer.isBuffer(result.stderr) ? result.stderr.toString() : result.stderr;
		throw new Error(`${cmd} ${args.join(" ")} exited ${result.status}: ${stderr.trim()}`);
	}
	return result;
}

const git = (cwd, args, options) => run("git", args, { cwd, ...options });

export function readConfig(root) {
	const file = join(root, CONFIG_FILE);
	let raw;
	try {
		raw = JSON.parse(readFileSync(file, "utf8"));
	} catch (error) {
		throw new UsageError(`cannot read ${file}: ${error.message}`);
	}
	const { repo, path, commit, mapped, excluded = [] } = raw ?? {};
	const relativePath = (p) => typeof p === "string" && p !== "" && !p.startsWith("/") && !p.split("/").includes("..");
	if (typeof repo !== "string" || repo === "") throw new UsageError(`${CONFIG_FILE}: "repo" must be a non-empty string`);
	if (!relativePath(path) || path.endsWith("/")) throw new UsageError(`${CONFIG_FILE}: "path" must be a relative directory without a trailing slash`);
	if (typeof commit !== "string" || !/^[0-9a-f]{40}$/.test(commit)) throw new UsageError(`${CONFIG_FILE}: "commit" must be a full 40-character commit ID`);
	if (!Array.isArray(mapped) || mapped.length === 0 || !mapped.every((p) => relativePath(p) && p.endsWith("/"))) {
		throw new UsageError(`${CONFIG_FILE}: "mapped" must list relative directories that end with "/"`);
	}
	if (!Array.isArray(excluded) || !excluded.every(relativePath)) {
		throw new UsageError(`${CONFIG_FILE}: "excluded" must list relative paths; end a directory with "/"`);
	}
	return { repo, path, commit, mapped, excluded };
}

export function writeConfigCommit(root, commit) {
	const file = join(root, CONFIG_FILE);
	const raw = JSON.parse(readFileSync(file, "utf8"));
	raw.commit = commit;
	writeFileSync(file, `${JSON.stringify(raw, null, "\t")}\n`);
}

/** Clones or refreshes a bare, blobless copy of the upstream repository. */
export function ensureUpstream(repo, cacheDir) {
	if (existsSync(cacheDir)) {
		const url = git(cacheDir, ["config", "--get", "remote.origin.url"], { allowFail: true }).stdout.trim();
		if (url !== repo) throw new UsageError(`cache ${cacheDir} tracks ${url || "no remote"}, not ${repo}. Delete it or pass --cache.`);
		git(cacheDir, ["fetch", "--quiet", "--prune", "origin", "+refs/heads/*:refs/heads/*"]);
		return;
	}
	mkdirSync(dirname(cacheDir), { recursive: true });
	git(undefined, ["clone", "--quiet", "--bare", "--filter=blob:none", repo, cacheDir]);
}

function resolveCommit(cacheDir, ref) {
	const result = git(cacheDir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { allowFail: true });
	if (result.status !== 0) throw new UsageError(`upstream has no commit "${ref}"`);
	return result.stdout.trim();
}

function treeEntry(cacheDir, commit, path) {
	const out = git(cacheDir, ["ls-tree", "-z", commit, "--", path]).stdout;
	if (out === "") return null;
	const [meta, name] = out.split("\0")[0].split("\t");
	const [mode, type, oid] = meta.split(" ");
	if (name !== path) return null;
	return { mode, type, oid };
}

function readBlob(cacheDir, oid) {
	return git(cacheDir, ["cat-file", "blob", oid], { encoding: "buffer" }).stdout;
}

function readLocal(root, path) {
	const abs = localPath(root, path);
	try {
		return statSync(abs).isFile() ? readFileSync(abs) : null;
	} catch {
		return null;
	}
}

function localPath(root, path) {
	const abs = resolve(root, path);
	if (!abs.startsWith(resolve(root) + sep)) throw new Error(`path escapes the repository: ${path}`);
	return abs;
}

const sameBytes = (a, b) => (a === null || b === null ? a === b : a.equals(b));
const isBinary = (buf) => buf !== null && buf.subarray(0, 8000).includes(0);

function mergeThree(local, base, upstream) {
	const dir = mkdtempSync(join(tmpdir(), "pstack-upstream-merge-"));
	try {
		const files = [local, base, upstream].map((content, i) => {
			const file = join(dir, String(i));
			writeFileSync(file, content);
			return file;
		});
		const result = run(
			"git",
			["merge-file", "-p", "--diff3", "-L", "pstack-pi", "-L", "upstream-base", "-L", "upstream", ...files],
			{ encoding: "buffer", allowFail: true },
		);
		if (result.status === null || result.status > 127) throw new Error(`git merge-file failed: ${result.stderr.toString().trim()}`);
		return { conflicts: result.status, content: result.stdout };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function mapPath(config, upstreamPath) {
	const path = upstreamPath.slice(config.path.length + 1);
	if (!config.mapped.some((dir) => path.startsWith(dir))) return { path, mapped: false };
	const excluded = config.excluded.some((p) => (p.endsWith("/") ? path.startsWith(p) : path === p));
	return { path, mapped: true, excluded };
}

function classify(cacheDir, root, base, target, change, path) {
	const baseEntry = change === "A" ? null : treeEntry(cacheDir, base, path.upstream);
	const targetEntry = change === "D" ? null : treeEntry(cacheDir, target, path.upstream);
	const entry = { path: path.local, change };
	if ([baseEntry, targetEntry].some((e) => e !== null && !REGULAR_MODES.has(e.mode))) return { ...entry, action: "review-special" };
	const local = readLocal(root, path.local);
	const baseBlob = baseEntry && readBlob(cacheDir, baseEntry.oid);
	const targetBlob = targetEntry && readBlob(cacheDir, targetEntry.oid);
	if (sameBytes(local, targetBlob)) return { ...entry, action: "current" };
	if (change === "A") {
		return local === null
			? { ...entry, action: "add", content: targetBlob, mode: targetEntry.mode }
			: { ...entry, action: "review-add" };
	}
	if (local === null) return { ...entry, action: "removed-in-pi" };
	if (change === "D") return sameBytes(local, baseBlob) ? { ...entry, action: "delete" } : { ...entry, action: "review-delete" };
	if (sameBytes(local, baseBlob)) return { ...entry, action: "copy", content: targetBlob, mode: targetEntry.mode };
	if ([local, baseBlob, targetBlob].some(isBinary)) return { ...entry, action: "review-binary" };
	const merged = mergeThree(local, baseBlob, targetBlob);
	return merged.conflicts === 0
		? { ...entry, action: "merge", content: merged.content }
		: { ...entry, action: "conflict", conflicts: merged.conflicts, content: merged.content };
}

/** Compares the recorded upstream base with a target and classifies every changed file. */
export function computePlan({ root, cacheDir, target: targetRef = "HEAD" }) {
	const config = readConfig(root);
	ensureUpstream(config.repo, cacheDir);
	const base = resolveCommit(cacheDir, config.commit);
	const target = resolveCommit(cacheDir, targetRef);
	if (git(cacheDir, ["merge-base", "--is-ancestor", base, target], { allowFail: true }).status !== 0) {
		throw new UsageError(`recorded base ${base} is not an ancestor of ${target}. Upstream history changed; pick a new base by hand.`);
	}
	const scope = `${config.path}/`;
	const commits = git(cacheDir, ["log", "--format=%H%x09%ad%x09%s", "--date=short", `${base}..${target}`, "--", scope])
		.stdout.split("\n")
		.filter(Boolean)
		.map((line) => {
			const [sha, date, ...subject] = line.split("\t");
			return { sha, date, subject: subject.join("\t") };
		});
	// One full diff makes a blobless clone fetch every needed blob in a single batch.
	git(cacheDir, ["diff", "--no-renames", "--quiet", base, target, "--", scope], { allowFail: true });
	const tokens = git(cacheDir, ["diff", "--no-renames", "--name-status", "-z", base, target, "--", scope]).stdout.split("\0");
	const files = [];
	const unmapped = [];
	for (let i = 0; i + 1 < tokens.length; i += 2) {
		const change = tokens[i] === "T" ? "M" : tokens[i];
		const upstreamPath = tokens[i + 1];
		const mapped = mapPath(config, upstreamPath);
		if (!mapped.mapped) unmapped.push({ path: mapped.path, change });
		else if (mapped.excluded) files.push({ path: mapped.path, change, action: "excluded" });
		else files.push(classify(cacheDir, root, base, target, change, { upstream: upstreamPath, local: mapped.path }));
	}
	return { repo: config.repo, upstreamPath: config.path, cacheDir, base, target, behind: commits.length, commits, files, unmapped };
}

/** Writes the automatic part of a plan into the working tree and moves the recorded base. */
export function applyPlan(plan, root) {
	for (const entry of plan.files) {
		const abs = localPath(root, entry.path);
		if (entry.action === "copy" || entry.action === "add") {
			mkdirSync(dirname(abs), { recursive: true });
			writeFileSync(abs, entry.content);
			chmodSync(abs, entry.mode === "100755" ? 0o755 : 0o644);
		} else if (entry.action === "merge" || entry.action === "conflict") {
			writeFileSync(abs, entry.content);
		} else if (entry.action === "delete") {
			rmSync(abs);
			pruneEmptyDirs(dirname(abs), resolve(root));
		}
	}
	writeConfigCommit(root, plan.target);
}

function pruneEmptyDirs(dir, root) {
	while (dir.startsWith(root + sep) && readdirSync(dir).length === 0) {
		rmdirSync(dir);
		dir = dirname(dir);
	}
}

export function summarize(plan) {
	return {
		...plan,
		files: plan.files.map(({ content, mode, ...rest }) => rest),
	};
}

const SECTIONS = [
	["conflict", "Merge conflicts", "These files contain diff3 conflict markers. Resolve every marker."],
	["review-delete", "Deleted upstream, edited in Pi", "Upstream deleted these files. The Pi copies differ from the upstream base, so they stay in place."],
	["review-add", "Added upstream, different local file", "Upstream added these paths, and a different local file already exists."],
	["review-binary", "Binary files changed on both sides", "The Pi copies stay in place."],
	["review-special", "Symlinks or submodules", "The Pi copies stay in place."],
	["add", "New upstream files", "Copied in unchanged. Adapt them to Pi or exclude them."],
	["merge", "Clean three-way merges", "Applied. Review them for Cursor-only mechanics."],
	["copy", "Copied from upstream", "The Pi copies matched the upstream base."],
	["delete", "Deleted", "The Pi copies matched the upstream base."],
	["removed-in-pi", "Removed in Pi", "Upstream changed these files, but the port does not ship them."],
	["excluded", "Excluded by upstream.json", "Not applied."],
	["current", "Already current", "The Pi copies already match upstream."],
];

export function renderReport(plan, { applied }) {
	const short = (sha) => sha.slice(0, 7);
	const lines = [
		"# Upstream sync report",
		"",
		`- Upstream: ${plan.repo}, directory \`${plan.upstreamPath}/\``,
		`- Base: \`${plan.base}\``,
		`- Target: \`${plan.target}\``,
		`- Upstream commits in scope: ${plan.behind}`,
		`- Upstream cache: \`${plan.cacheDir}\``,
		`- State: ${applied ? "applied to the working tree, and upstream.json records the target" : "plan only, nothing written"}`,
		"",
		"Read a version with `git -C <cache> show <commit>:" + `${plan.upstreamPath}/<path>\`.`,
		"",
		"## Upstream commits",
		"",
		...(plan.commits.length ? plan.commits.map((c) => `- \`${short(c.sha)}\` ${c.date} ${c.subject}`) : ["None."]),
	];
	for (const [action, title, note] of SECTIONS) {
		const entries = plan.files.filter((f) => f.action === action);
		if (entries.length === 0) continue;
		lines.push("", `## ${title} (${entries.length})`, "", note, "");
		for (const f of entries) lines.push(`- \`${f.path}\` (${f.change}${f.conflicts ? `, ${f.conflicts} conflicts` : ""})`);
	}
	if (plan.unmapped.length) {
		lines.push("", `## Outside mapped paths (${plan.unmapped.length})`, "", "Not applied. Port by hand when relevant.", "");
		for (const f of plan.unmapped) lines.push(`- \`${f.path}\` (${f.change})`);
	}
	return `${lines.join("\n")}\n`;
}

export const CURSOR_TERMS = [
	[/~\/\.cursor\b|\.cursor\/rules/, "Cursor config path. Pi uses ~/.pi/agent."],
	[/\bpstack-models\.mdc\b/, "Cursor model rule. Pi uses ~/.pi/agent/pstack-models.json."],
	[/\brun_in_background\b/, "Cursor Task option. Use one parallel pstack_task tasks[] call."],
	[/\bsubagent_type\b/, "Cursor Task option. pstack_task takes agent."],
	[/\bgeneralPurpose\b/, "Cursor agent name. Pi uses general-purpose."],
	[/\bAskQuestion\b/, "Cursor question tool. Pi uses ask_user_question."],
	[/\bTask tool\b/, "Cursor delegation tool. Pi uses pstack_task."],
];
const CONFLICT_MARKER = /^(<<<<<<<|\|\|\|\|\|\|\||>>>>>>>)( |$)/;

function* walk(dir) {
	let entries;
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		if (entry.name === "node_modules" || entry.name === ".git") continue;
		const abs = join(dir, entry.name);
		if (entry.isDirectory()) yield* walk(abs);
		else if (entry.isFile()) yield abs;
	}
}

/** Finds conflict markers in mapped files and Cursor-only mechanics in Markdown. */
export function checkTree(root) {
	const config = readConfig(root);
	const findings = [];
	for (const dir of config.mapped) {
		for (const abs of walk(join(root, dir))) {
			const buf = readFileSync(abs);
			if (isBinary(buf)) continue;
			const file = relative(root, abs);
			const markdown = file.endsWith(".md");
			buf.toString("utf8").split("\n").forEach((line, i) => {
				if (CONFLICT_MARKER.test(line)) findings.push({ file, line: i + 1, reason: "Unresolved merge conflict marker." });
				if (!markdown) return;
				for (const [pattern, reason] of CURSOR_TERMS) {
					if (pattern.test(line)) findings.push({ file, line: i + 1, reason });
				}
			});
		}
	}
	return findings;
}

const USAGE = `Usage: node scripts/upstream.mjs <command> [options]

Commands:
  status    Compare upstream.json's base commit with the upstream target.
  prepare   Apply copies, deletions, and three-way merges; record the target.
  check     Fail on conflict markers or Cursor-only mechanics in mapped files.

Options:
  --root <dir>      Repository root (default: current directory).
  --cache <dir>     Upstream clone cache (default: <tmp>/pstack-pi-upstream).
  --target <ref>    Upstream commit or ref (default: upstream default branch).
  --json            status: print JSON instead of Markdown.
  --report <file>   prepare: write the Markdown report to a file.`;

export function main(argv, { stdout = process.stdout } = {}) {
	const { values, positionals } = parseArgs({
		args: argv,
		allowPositionals: true,
		options: {
			root: { type: "string", default: process.cwd() },
			cache: { type: "string", default: join(tmpdir(), "pstack-pi-upstream") },
			target: { type: "string", default: "HEAD" },
			json: { type: "boolean", default: false },
			report: { type: "string" },
			help: { type: "boolean", default: false },
		},
	});
	const [command] = positionals;
	if (values.help) {
		stdout.write(`${USAGE}\n`);
		return 0;
	}
	if (positionals.length !== 1) throw new UsageError(USAGE);
	const root = resolve(values.root);
	const cacheDir = resolve(values.cache);
	if (command === "check") {
		const findings = checkTree(root);
		for (const f of findings) stdout.write(`${f.file}:${f.line}: ${f.reason}\n`);
		if (findings.length === 0) stdout.write("upstream check: no conflict markers or Cursor-only mechanics.\n");
		return findings.length === 0 ? 0 : 1;
	}
	if (command !== "status" && command !== "prepare") throw new UsageError(USAGE);
	const plan = computePlan({ root, cacheDir, target: values.target });
	if (command === "status") {
		stdout.write(values.json ? `${JSON.stringify(summarize(plan), null, "\t")}\n` : renderReport(plan, { applied: false }));
		return 0;
	}
	if (plan.behind === 0 && plan.base === plan.target) {
		stdout.write("Already at the upstream target. Nothing to prepare.\n");
		return 0;
	}
	applyPlan(plan, root);
	const report = renderReport(plan, { applied: true });
	if (values.report) {
		const file = resolve(values.report);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, report);
		stdout.write(`Wrote ${relative(process.cwd(), file) || file}\n`);
	} else {
		stdout.write(report);
	}
	return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		process.exitCode = main(process.argv.slice(2));
	} catch (error) {
		process.stderr.write(`${error instanceof UsageError ? error.message : error.stack}\n`);
		process.exitCode = error instanceof UsageError ? 2 : 1;
	}
}
