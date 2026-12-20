import {Buffer} from 'node:buffer';
import {execFileSync} from 'node:child_process';
import {
	mkdirSync, mkdtempSync, rmSync, writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import process from 'node:process';
import {describe, expect, it} from 'vitest';
import {parseAttachedDevice} from './create-dmg.js';
import {buildDmgDsStore, createMacAliasV2} from './ds-store.js';

const extractPlistBlobs = (raw: Uint8Array): Record<string, Uint8Array> => {
	const dsStore = Buffer.from(raw);
	const result: Record<string, Uint8Array> = {};
	let searchFrom = 0;
	while (searchFrom < dsStore.length) {
		const index = dsStore.indexOf(Buffer.from('bplist00', 'ascii'), searchFrom);
		if (index === -1) {
			break;
		}

		const tag = dsStore.subarray(index - 12, index - 8).toString('ascii');
		const length = dsStore.readUInt32BE(index - 4);
		result[tag] = dsStore.subarray(index, index + length);
		searchFrom = index + length;
	}

	return result;
};

describe('create-dmg helpers', () => {
	it('parses device and mount point from hdiutil attach output', () => {
		const output = [
			'/dev/disk6          \tGUID_partition_scheme          \t',
			'/dev/disk6s1        \tApple_HFS                      \t/Volumes/Finbar 1',
		].join('\n');

		expect(parseAttachedDevice(output)).toEqual({
			device: '/dev/disk6s1',
			mountPoint: '/Volumes/Finbar 1',
		});
	});

	it('throws when hdiutil attach output has no mounted volume', () => {
		expect(() => parseAttachedDevice('/dev/disk6 GUID_partition_scheme')).toThrow(/Could not determine mounted volume/);
	});

	it('builds a valid Alias v2 record for a background file', () => {
		const workDir = mkdtempSync(join(tmpdir(), 'alias-test-'));
		try {
			mkdirSync(join(workDir, '.background'));
			writeFileSync(join(workDir, '.background', 'background.tiff'), Buffer.from('test'));

			const alias = Buffer.from(createMacAliasV2({
				volumePath: workDir,
				volumeName: 'Finbar',
				relativePath: '.background/background.tiff',
			}));

			expect(alias.length).toBeGreaterThanOrEqual(150);
			expect(alias.readUInt16BE(4)).toBe(alias.length);
			expect(alias.readUInt16BE(6)).toBe(2);
			expect(alias.subarray(42, 44).toString('ascii')).toBe('H+');
			expect(alias.includes(Buffer.from('Finbar:.background:background.tiff', 'utf8'))).toBe(true);
		} finally {
			rmSync(workDir, {recursive: true, force: true});
		}
	});

	it('builds .DS_Store with custom background, window bounds, and icon size', () => {
		const workDir = mkdtempSync(join(tmpdir(), 'dsstore-test-'));
		try {
			mkdirSync(join(workDir, '.background'));
			writeFileSync(join(workDir, '.background', 'background.tiff'), Buffer.from('test'));

			const dsStore = Buffer.from(buildDmgDsStore({
				mountPoint: workDir,
				volumeName: 'Finbar',
				appName: 'Finbar.app',
				windowWidth: 640,
				windowHeight: 480,
				iconSize: 128,
				appPosition: {x: 192, y: 240},
				appsFolderPosition: {x: 448, y: 240},
				backgroundFileName: 'background.tiff',
			}));

			expect(dsStore.subarray(4, 8).toString('ascii')).toBe('Bud1');

			const blobs = extractPlistBlobs(dsStore);
			expect(Buffer.from(blobs.bwsp).includes(Buffer.from('{{100, 100}, {640, 480}}', 'ascii'))).toBe(true);
			expect(Buffer.from(blobs.icvp).includes(Buffer.from('backgroundImageAlias', 'ascii'))).toBe(true);
			expect(Buffer.from(blobs.icvp).includes(Buffer.from('Finbar:.background:background.tiff', 'utf8'))).toBe(true);

			if (process.platform === 'darwin') {
				const bwspXml = execFileSync('plutil', ['-convert', 'xml1', '-o', '-', '-'], {
					input: blobs.bwsp,
					encoding: 'utf8',
				});
				const icvpXml = execFileSync('plutil', ['-convert', 'xml1', '-o', '-', '-'], {
					input: blobs.icvp,
					encoding: 'utf8',
				});
				expect(bwspXml).toContain('<key>WindowBounds</key>\n\t<string>{{100, 100}, {640, 480}}</string>');
				expect(bwspXml).toContain('<key>ShowToolbar</key>\n\t<false/>');
				expect(bwspXml).toContain('<key>ShowSidebar</key>\n\t<false/>');
				expect(icvpXml).toContain('<key>backgroundType</key>\n\t<integer>2</integer>');
				expect(icvpXml).toContain('<key>iconSize</key>\n\t<real>128</real>');
				expect(icvpXml).toContain('<key>backgroundImageAlias</key>\n\t<data>');
			}
		} finally {
			rmSync(workDir, {recursive: true, force: true});
		}
	});

	it('omits backgroundImageAlias when no background is provided', () => {
		const workDir = mkdtempSync(join(tmpdir(), 'dsstore-nobg-test-'));
		try {
			const dsStore = buildDmgDsStore({
				mountPoint: workDir,
				volumeName: 'Finbar',
				appName: 'Finbar.app',
				windowWidth: 640,
				windowHeight: 480,
				iconSize: 128,
				appPosition: {x: 192, y: 240},
				appsFolderPosition: {x: 448, y: 240},
			});

			const blobs = extractPlistBlobs(dsStore);
			expect(Buffer.from(blobs.icvp).includes(Buffer.from('backgroundImageAlias', 'ascii'))).toBe(false);

			if (process.platform === 'darwin') {
				const icvpXml = execFileSync('plutil', ['-convert', 'xml1', '-o', '-', '-'], {
					input: blobs.icvp,
					encoding: 'utf8',
				});
				expect(icvpXml).toContain('<key>backgroundType</key>\n\t<integer>0</integer>');
				expect(icvpXml).not.toContain('<key>backgroundImageAlias</key>');
				expect(icvpXml).toContain('<key>iconSize</key>\n\t<real>128</real>');
			}
		} finally {
			rmSync(workDir, {recursive: true, force: true});
		}
	});
});
