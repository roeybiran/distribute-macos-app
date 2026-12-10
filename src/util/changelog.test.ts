import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
	afterEach, beforeEach, describe, expect, it,
} from 'vitest';
import {parseChangelog, validateChangelogForVersion} from './changelog.js';

describe('changelog util', () => {
	let temporaryDir: string;

	beforeEach(() => {
		temporaryDir = mkdtempSync(join(tmpdir(), 'distribute-changelog-test-'));
	});

	afterEach(() => {
		rmSync(temporaryDir, {recursive: true, force: true});
	});

	it('parses dated headings, legacy Date: lines, and skips ???/Unreleased', () => {
		const entries = parseChangelog(`# Changelog

## ??? - ???

- Draft

## Unreleased

- WIP

## 1.23 - 2026-12-10

- New feature

## 1.22

Date: 2026-07-26

- Bug fix
`);

		expect(entries).toEqual([
			{version: '1.23', date: '2026-12-10', body: '- New feature'},
			{version: '1.22', date: '2026-07-26', body: '- Bug fix'},
		]);
	});

	it('validates a dated non-empty section matching marketingVersion', () => {
		const changelogPath = join(temporaryDir, 'CHANGELOG.md');
		writeFileSync(changelogPath, '## 1.23 - 2026-12-10\n\n- Added feature\n');
		expect(() => {
			validateChangelogForVersion(changelogPath, '1.23');
		}).not.toThrow();
	});

	it('throws when marketingVersion is missing from CHANGELOG.md', () => {
		const changelogPath = join(temporaryDir, 'CHANGELOG.md');
		writeFileSync(changelogPath, '## 1.22 - 2026-07-26\n\n- Old\n');
		expect(() => {
			validateChangelogForVersion(changelogPath, '1.23');
		}).toThrow(/missing a "## 1\.23 - YYYY-MM-DD" section/);
	});

	it('throws when marketingVersion has Unreleased instead of a YYYY-MM-DD date', () => {
		const changelogPath = join(temporaryDir, 'CHANGELOG.md');
		writeFileSync(changelogPath, '## 1.23 - Unreleased\n\n- New\n');
		expect(() => {
			validateChangelogForVersion(changelogPath, '1.23');
		}).toThrow(/must include a YYYY-MM-DD release date/);
	});

	it('throws when marketingVersion section body is empty', () => {
		const changelogPath = join(temporaryDir, 'CHANGELOG.md');
		writeFileSync(changelogPath, '## 1.23 - 2026-12-10\n\n## 1.22 - 2026-07-26\n\n- Old\n');
		expect(() => {
			validateChangelogForVersion(changelogPath, '1.23');
		}).toThrow(/cannot be empty/);
	});
});
