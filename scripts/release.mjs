#!/usr/bin/env node
// Version, changelog, and release-note helpers. See README "Release workflow".
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export class UsageError extends Error {}

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const UNRELEASED = "Unreleased";

export function parseVersion(version) {
	const match = SEMVER.exec(version);
	if (!match) throw new UsageError(`"${version}" is not a MAJOR.MINOR.PATCH version`);
	return match.slice(1).map(Number);
}

function compare(a, b) {
	const [x, y] = [parseVersion(a), parseVersion(b)];
	for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
	return 0;
}

/** Returns the next version for a bump kind, or validates an explicit version. */
export function nextVersion(current, bump) {
	const [major, minor, patch] = parseVersion(current);
	if (bump === "major") return `${major + 1}.0.0`;
	if (bump === "minor") return `${major}.${minor + 1}.0`;
	if (bump === "patch") return `${major}.${minor}.${patch + 1}`;
	parseVersion(bump);
	if (compare(bump, current) <= 0) throw new UsageError(`${bump} is not greater than the current version ${current}`);
	return bump;
}

/** Splits a changelog into a preamble and `## ` sections. Fenced code does not start a section. */
export function parseChangelog(text) {
	const lines = text.split("\n");
	const sections = [];
	let fenced = false;
	let preambleEnd = lines.length;
	for (let i = 0; i < lines.length; i++) {
		if (/^(```|~~~)/.test(lines[i])) fenced = !fenced;
		if (fenced || !lines[i].startsWith("## ")) continue;
		if (sections.length === 0) preambleEnd = i;
		else sections.at(-1).end = i;
		sections.push({ title: lines[i].slice(3).trim(), start: i, end: lines.length });
	}
	return { lines, preambleEnd, sections };
}

const body = (parsed, section) => parsed.lines.slice(section.start + 1, section.end).join("\n").trim();

export function releaseNotes(text, version) {
	const parsed = parseChangelog(text);
	const section = parsed.sections.find((s) => s.title === version);
	if (!section) throw new UsageError(`CHANGELOG.md has no "## ${version}" section`);
	const notes = body(parsed, section);
	if (notes === "") throw new UsageError(`CHANGELOG.md section "## ${version}" is empty`);
	return notes;
}

/** Renames the non-empty Unreleased section to the new version. */
export function cutChangelog(text, version) {
	const parsed = parseChangelog(text);
	if (parsed.sections.some((s) => s.title === version)) throw new UsageError(`CHANGELOG.md already has "## ${version}"`);
	const unreleased = parsed.sections.find((s) => s.title === UNRELEASED);
	if (!unreleased || body(parsed, unreleased) === "") {
		throw new UsageError(`CHANGELOG.md has no "## ${UNRELEASED}" entries. Add them before a release.`);
	}
	const lines = [...parsed.lines];
	lines[unreleased.start] = `## ${version}`;
	return lines.join("\n");
}

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, "\t")}\n`);

export function readVersions(root) {
	const pkg = readJson(join(root, "package.json"));
	const lock = readJson(join(root, "package-lock.json"));
	return { name: pkg.name, pkg: pkg.version, lock: lock.version, lockRoot: lock.packages?.[""]?.version };
}

/** Bumps package.json, both root fields in package-lock.json, and the changelog heading. */
export function prepareRelease(root, bump) {
	const { pkg: current } = readVersions(root);
	const version = nextVersion(current, bump);
	const changelogFile = join(root, "CHANGELOG.md");
	const changelog = cutChangelog(readFileSync(changelogFile, "utf8"), version);
	const pkgFile = join(root, "package.json");
	const lockFile = join(root, "package-lock.json");
	const pkg = readJson(pkgFile);
	const lock = readJson(lockFile);
	pkg.version = version;
	lock.version = version;
	if (lock.packages?.[""]) lock.packages[""].version = version;
	writeJson(pkgFile, pkg);
	writeJson(lockFile, lock);
	writeFileSync(changelogFile, changelog);
	return { previous: current, version };
}

/** Lists every inconsistency between versions, changelog, and an optional tag. */
export function verifyRelease(root, { tag } = {}) {
	const problems = [];
	const v = readVersions(root);
	if (!SEMVER.test(v.pkg ?? "")) problems.push(`package.json version "${v.pkg}" is not MAJOR.MINOR.PATCH`);
	if (v.lock !== v.pkg) problems.push(`package-lock.json version ${v.lock} does not match package.json ${v.pkg}`);
	if (v.lockRoot !== v.pkg) problems.push(`package-lock.json packages[""].version ${v.lockRoot} does not match package.json ${v.pkg}`);
	try {
		releaseNotes(readFileSync(join(root, "CHANGELOG.md"), "utf8"), v.pkg);
	} catch (error) {
		if (!(error instanceof UsageError)) throw error;
		problems.push(error.message);
	}
	if (tag !== undefined && tag !== `v${v.pkg}`) problems.push(`tag ${tag} does not match package.json version ${v.pkg}`);
	return { version: v.pkg, problems };
}

const USAGE = `Usage: node scripts/release.mjs <command> [options]

Commands:
  prepare <patch|minor|major|X.Y.Z>  Bump versions and rename "## Unreleased".
  notes [X.Y.Z]                      Print the changelog section (default: package.json version).
  verify [--tag vX.Y.Z]              Check package.json, package-lock.json, CHANGELOG.md, and the tag.

Options:
  --root <dir>   Repository root (default: current directory).`;

export function main(argv, { stdout = process.stdout, stderr = process.stderr } = {}) {
	const { values, positionals } = parseArgs({
		args: argv,
		allowPositionals: true,
		options: {
			root: { type: "string", default: process.cwd() },
			tag: { type: "string" },
			help: { type: "boolean", default: false },
		},
	});
	if (values.help) {
		stdout.write(`${USAGE}\n`);
		return 0;
	}
	const root = resolve(values.root);
	const [command, arg, ...rest] = positionals;
	if (rest.length) throw new UsageError(USAGE);
	if (command === "prepare" && arg) {
		const { previous, version } = prepareRelease(root, arg);
		stdout.write(`${previous} -> ${version}\n`);
		return 0;
	}
	if (command === "notes") {
		const version = arg ?? readVersions(root).pkg;
		stdout.write(`${releaseNotes(readFileSync(join(root, "CHANGELOG.md"), "utf8"), version)}\n`);
		return 0;
	}
	if (command === "verify" && !arg) {
		const { version, problems } = verifyRelease(root, { tag: values.tag });
		for (const p of problems) stderr.write(`release verify: ${p}\n`);
		if (problems.length === 0) stdout.write(`release verify: ${version} is consistent.\n`);
		return problems.length === 0 ? 0 : 1;
	}
	throw new UsageError(USAGE);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		process.exitCode = main(process.argv.slice(2));
	} catch (error) {
		process.stderr.write(`${error instanceof UsageError ? error.message : error.stack}\n`);
		process.exitCode = error instanceof UsageError ? 2 : 1;
	}
}
