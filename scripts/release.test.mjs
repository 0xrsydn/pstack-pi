import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cutChangelog, main, nextVersion, prepareRelease, releaseNotes, UsageError, verifyRelease } from "./release.mjs";

const CHANGELOG = `# Changelog

Intro.

## Unreleased

### Added

- New thing.

\`\`\`text
## not a heading
\`\`\`

## 0.17.1

### Changed

- Old thing.
`;

function fixture(t, { version = "0.17.1", changelog = CHANGELOG } = {}) {
	const root = mkdtempSync(join(tmpdir(), "release-test-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const json = (v) => `${JSON.stringify(v, null, "\t")}\n`;
	writeFileSync(join(root, "package.json"), json({ name: "@x/pkg", version, type: "module" }));
	writeFileSync(join(root, "package-lock.json"), json({ name: "@x/pkg", version, lockfileVersion: 3, packages: { "": { name: "@x/pkg", version } } }));
	writeFileSync(join(root, "CHANGELOG.md"), changelog);
	return root;
}

test("nextVersion bumps each part and validates explicit versions", () => {
	assert.equal(nextVersion("0.17.1", "patch"), "0.17.2");
	assert.equal(nextVersion("0.17.1", "minor"), "0.18.0");
	assert.equal(nextVersion("0.17.1", "major"), "1.0.0");
	assert.equal(nextVersion("0.17.1", "0.20.0"), "0.20.0");
	for (const bad of ["0.17.1", "0.17.0", "0.18", "v0.18.0", "0.18.0-rc.1", "01.0.0"]) {
		assert.throws(() => nextVersion("0.17.1", bad), UsageError, bad);
	}
});

test("cutChangelog renames Unreleased and ignores headings inside code fences", () => {
	const cut = cutChangelog(CHANGELOG, "0.18.0");
	assert.match(cut, /\n## 0\.18\.0\n\n### Added\n\n- New thing\./);
	assert.doesNotMatch(cut, /## Unreleased/);
	assert.match(releaseNotes(cut, "0.18.0"), /## not a heading\n```$/);
	assert.equal(releaseNotes(cut, "0.17.1"), "### Changed\n\n- Old thing.");
});

test("cutChangelog refuses a missing or empty Unreleased section and a duplicate version", () => {
	assert.throws(() => cutChangelog(CHANGELOG.replace("## Unreleased", "## Next"), "0.18.0"), /no "## Unreleased" entries/);
	assert.throws(() => cutChangelog("# C\n\n## Unreleased\n\n## 0.17.1\n\n- x\n", "0.18.0"), /no "## Unreleased" entries/);
	assert.throws(() => cutChangelog(CHANGELOG, "0.17.1"), /already has/);
});

test("prepareRelease updates every version field and verify passes", (t) => {
	const root = fixture(t);
	assert.deepEqual(prepareRelease(root, "minor"), { previous: "0.17.1", version: "0.18.0" });
	const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
	assert.equal(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version, "0.18.0");
	assert.equal(lock.version, "0.18.0");
	assert.equal(lock.packages[""].version, "0.18.0");
	assert.match(readFileSync(join(root, "package.json"), "utf8"), /^\{\n\t"name"/);
	assert.deepEqual(verifyRelease(root, { tag: "v0.18.0" }).problems, []);
});

test("prepareRelease writes nothing when the changelog is not ready", (t) => {
	const root = fixture(t, { changelog: "# C\n\n## 0.17.1\n\n- x\n" });
	const before = readFileSync(join(root, "package.json"), "utf8");
	assert.throws(() => prepareRelease(root, "patch"), UsageError);
	assert.equal(readFileSync(join(root, "package.json"), "utf8"), before);
});

test("verifyRelease reports a lock mismatch, a missing section, and a wrong tag", (t) => {
	const root = fixture(t, { version: "0.18.0" });
	const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
	lock.packages[""].version = "0.17.1";
	writeFileSync(join(root, "package-lock.json"), JSON.stringify(lock));
	const { problems } = verifyRelease(root, { tag: "v0.17.1" });
	assert.equal(problems.length, 3);
	assert.match(problems.join("\n"), /packages\[""\]\.version 0\.17\.1/);
	assert.match(problems.join("\n"), /no "## 0\.18\.0" section/);
	assert.match(problems.join("\n"), /tag v0\.17\.1 does not match/);
});

test("notes prints the current version's section", (t) => {
	const root = fixture(t);
	let out = "";
	assert.equal(main(["notes", "--root", root], { stdout: { write: (s) => (out += s) } }), 0);
	assert.equal(out, "### Changed\n\n- Old thing.\n");
});
