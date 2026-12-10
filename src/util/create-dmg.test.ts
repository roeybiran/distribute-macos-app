import {describe, expect, it} from 'vitest';
import {buildFinderAppleScript, parseAttachedDevice} from './create-dmg.js';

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

	it('builds Finder AppleScript with background and icon positions', () => {
		const script = buildFinderAppleScript({
			volumeName: 'Finbar',
			appName: 'Finbar.app',
			windowWidth: 640,
			windowHeight: 480,
			iconSize: 128,
			appPosition: {x: 192, y: 240},
			appsFolderPosition: {x: 448, y: 240},
			backgroundFileName: 'background.tiff',
		});

		expect(script).toContain('tell disk "Finbar"');
		expect(script).toContain('set the bounds of container window to {100, 100, 740, 580}');
		expect(script).toContain('set icon size of viewOptions to 128');
		expect(script).toContain('set background picture of viewOptions to file ".background:background.tiff"');
		expect(script).toContain('set position of item "Finbar.app" of container window to {192, 240}');
		expect(script).toContain('set position of item "Applications" of container window to {448, 240}');
	});

	it('omits background picture line when no background is provided', () => {
		const script = buildFinderAppleScript({
			volumeName: 'Finbar',
			appName: 'Finbar.app',
			windowWidth: 640,
			windowHeight: 480,
			iconSize: 128,
			appPosition: {x: 192, y: 240},
			appsFolderPosition: {x: 448, y: 240},
		});

		expect(script).not.toContain('background picture');
	});
});
