import {
	beforeEach, describe, expect, it, vi,
} from 'vitest';
import {type BuildSettings} from '../util/get-build-settings.js';

vi.mock('node:fs', () => ({
	copyFileSync: vi.fn(),
	existsSync: vi.fn().mockReturnValue(false),
	mkdirSync: vi.fn(),
	readdirSync: vi.fn().mockReturnValue([]),
	readFileSync: vi.fn(),
	rmSync: vi.fn(),
	writeFileSync: vi.fn(),
}));

vi.mock('execa', () => ({
	execa: vi.fn().mockResolvedValue({}),
}));

const {
	copyFileSync,
	readFileSync,
	rmSync,
	writeFileSync,
} = await import('node:fs');
const {execa} = await import('execa');
const {sparkle} = await import('./sparkle.js');

describe('sparkle', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('writes each changelog version to same-basename HTML release notes and full-history JSON', async () => {
		vi.mocked(readFileSync).mockReturnValue(`# Changelog

## ??? - ???

- Draft note

## 1.0 - 2026-05-02

- Added feature
- Use <kbd>Page Up</kbd>

## 0.9

Date: 2026-04-01

- Previous feature
`);
		const buildSettings = Object.fromEntries([
			['BUILD_DIR', '/tmp/project/.build/Build/Products'],
			['CODE_SIGN_IDENTITY', ''],
			['CODE_SIGN_STYLE', ''],
			['CURRENT_PROJECT_VERSION', '1'],
			['DEVELOPMENT_TEAM', ''],
			['MARKETING_VERSION', '1.0'],
			['PRODUCT_NAME', 'DUMMY'],
		]) as BuildSettings;

		await sparkle({
			srcDir: '/tmp/project',
			outDir: '/tmp/releases',
			dmgPath: '/tmp/releases/DUMMY 1.0.dmg',
			buildSettings,
		});

		expect(vi.mocked(writeFileSync)).toHaveBeenCalledWith(
			'/tmp/releases/DUMMY 1.0.html',
			'<ul>\n<li>Added feature</li>\n<li>Use <kbd>Page Up</kbd></li>\n</ul>\n',
		);
		expect(vi.mocked(writeFileSync)).toHaveBeenCalledWith(
			'/tmp/releases/DUMMY 0.9.html',
			'<ul>\n<li>Previous feature</li>\n</ul>\n',
		);
		expect(vi.mocked(writeFileSync)).toHaveBeenCalledWith(
			'/tmp/releases/release-notes.json',
			`${JSON.stringify([
				{
					body: '- Added feature\n- Use <kbd>Page Up</kbd>',
					date: '2026-05-02',
					version: '1.0',
				},
				{
					body: '- Previous feature',
					date: '2026-04-01',
					version: '0.9',
				},
			], null, 2)}\n`,
		);
		expect(vi.mocked(writeFileSync)).not.toHaveBeenCalledWith(
			'/tmp/releases/DUMMY ???.html',
			expect.any(String),
		);
		expect(vi.mocked(copyFileSync)).toHaveBeenCalledWith(
			'/tmp/releases/DUMMY 1.0.dmg',
			'/tmp/releases/DUMMY 1.0.dmg',
		);
		expect(vi.mocked(execa)).toHaveBeenCalledWith(
			'/tmp/project/.build/SourcePackages/artifacts/sparkle/Sparkle/bin/generate_appcast',
			['--auto-prune-update-files', '/tmp/releases'],
		);
		expect(vi.mocked(rmSync)).toHaveBeenCalledWith('/tmp/releases/DUMMY 1.0.html', {force: true});
		expect(vi.mocked(rmSync)).toHaveBeenCalledWith('/tmp/releases/DUMMY 0.9.html', {force: true});
	});

	it('passes --account to generate_appcast when sparkleAccount is provided', async () => {
		vi.mocked(readFileSync).mockReturnValue('# Changelog\n\n## 1.0 - 2026-05-02\n\n- Added feature\n');
		const buildSettings = Object.fromEntries([
			['BUILD_DIR', '/tmp/project/.build/Build/Products'],
			['CODE_SIGN_IDENTITY', ''],
			['CODE_SIGN_STYLE', ''],
			['CURRENT_PROJECT_VERSION', '1'],
			['DEVELOPMENT_TEAM', ''],
			['MARKETING_VERSION', '1.0'],
			['PRODUCT_NAME', 'DUMMY'],
		]) as BuildSettings;

		await sparkle({
			srcDir: '/tmp/project',
			outDir: '/tmp/releases',
			dmgPath: '/tmp/releases/DUMMY 1.0.dmg',
			buildSettings,
			sparkleAccount: 'syphon',
		});

		expect(vi.mocked(execa)).toHaveBeenCalledWith(
			'/tmp/project/.build/SourcePackages/artifacts/sparkle/Sparkle/bin/generate_appcast',
			['--account', 'syphon', '--auto-prune-update-files', '/tmp/releases'],
		);
	});
});
