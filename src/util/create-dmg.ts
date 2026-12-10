import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	copyFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {
	basename, dirname, extname, join,
} from 'node:path';
import {execa} from 'execa';
import {
	dmgAppCenterX,
	dmgAppsFolderCenterX,
	dmgIconCenterY,
	dmgWindowHeight,
} from '../constants.js';

export type Point = {
	x: number;
	y: number;
};

export type CreateDmgOptions = {
	target: string;
	title: string;
	appPath: string;
	background?: string;
	signingIdentity?: string;
	windowWidth?: number;
	windowHeight?: number;
	iconSize?: number;
	appPosition?: Point;
	appsFolderPosition?: Point;
};

const defaultWindowWidth = 640;
const defaultIconSize = 128;

const escapeAppleScriptString = (value: string): string =>
	value.replaceAll('\\', '\\\\').replaceAll('"', String.raw`\"`);

export const buildFinderAppleScript = ({
	volumeName,
	appName,
	windowWidth,
	windowHeight,
	iconSize,
	appPosition,
	appsFolderPosition,
	backgroundFileName,
}: {
	volumeName: string;
	appName: string;
	windowWidth: number;
	windowHeight: number;
	iconSize: number;
	appPosition: Point;
	appsFolderPosition: Point;
	backgroundFileName?: string;
}): string => {
	const escapedVolume = escapeAppleScriptString(volumeName);
	const escapedApp = escapeAppleScriptString(appName);
	const backgroundLine = backgroundFileName
		? `\t\tset background picture of viewOptions to file ".background:${escapeAppleScriptString(backgroundFileName)}"\n`
		: '';

	return `tell application "Finder"
	tell disk "${escapedVolume}"
		open
		set current view of container window to icon view
		set toolbar visible of container window to false
		set statusbar visible of container window to false
		set the bounds of container window to {100, 100, ${100 + windowWidth}, ${100 + windowHeight}}
		set viewOptions to the icon view options of container window
		set arrangement of viewOptions to not arranged
		set icon size of viewOptions to ${iconSize}
${backgroundLine}\t\tset position of item "${escapedApp}" of container window to {${appPosition.x}, ${appPosition.y}}
		set position of item "Applications" of container window to {${appsFolderPosition.x}, ${appsFolderPosition.y}}
		update without registering applications
		delay 1
		close
	end tell
end tell`;
};

export const parseAttachedDevice = (attachOutput: string): {device: string; mountPoint: string} => {
	for (const line of attachOutput.split('\n')) {
		const match = /^(\/dev\/\S+)\s+.*?\s+(\/Volumes\/.+)$/.exec(line.trim());
		if (match?.[1] && match[2]) {
			return {
				device: match[1],
				mountPoint: match[2].trim(),
			};
		}
	}

	throw new Error(`Could not determine mounted volume from hdiutil attach output:\n${attachOutput}`);
};

const prepareBackground = async (backgroundPath: string, backgroundDir: string): Promise<string> => {
	mkdirSync(backgroundDir, {recursive: true});
	const extension = extname(backgroundPath);
	const stem = basename(backgroundPath, extension);
	const retinaPath = join(dirname(backgroundPath), `${stem}@2x${extension}`);

	if (existsSync(retinaPath)) {
		const combinedFileName = 'background.tiff';
		const combinedPath = join(backgroundDir, combinedFileName);
		await execa('tiffutil', ['-cathidpicheck', backgroundPath, retinaPath, '-out', combinedPath]);
		return combinedFileName;
	}

	const copiedFileName = `background${extension}`;
	copyFileSync(backgroundPath, join(backgroundDir, copiedFileName));
	return copiedFileName;
};

const sleep = async (ms: number): Promise<void> =>
	new Promise(resolve => {
		setTimeout(resolve, ms);
	});

const runHdiutilCreateWithRetry = async (args: string[], maxAttempts = 3): Promise<void> => {
	for (let attempt = 1; attempt <= maxAttempts; attempt++) {
		try {
			// eslint-disable-next-line no-await-in-loop
			await execa('hdiutil', ['create', ...args]);
			return;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (attempt === maxAttempts || !message.includes('Resource busy')) {
				throw error;
			}

			// eslint-disable-next-line no-await-in-loop
			await sleep(1000 * attempt);
		}
	}
};

const detachVolume = async (device: string): Promise<void> => {
	try {
		await execa('hdiutil', ['detach', '-quiet', device]);
	} catch {
		await execa('hdiutil', ['detach', '-quiet', device, '-force']);
	}
};

export const createDmg = async ({
	target,
	title,
	appPath,
	background,
	signingIdentity,
	windowWidth = defaultWindowWidth,
	windowHeight = dmgWindowHeight,
	iconSize = defaultIconSize,
	appPosition = {x: dmgAppCenterX, y: dmgIconCenterY},
	appsFolderPosition = {x: dmgAppsFolderCenterX, y: dmgIconCenterY},
}: CreateDmgOptions): Promise<void> => {
	if (!existsSync(appPath)) {
		throw new Error(`App bundle not found at ${appPath}`);
	}

	if (background && !existsSync(background)) {
		throw new Error(`DMG background not found at ${background}`);
	}

	const workDir = mkdtempSync(join(tmpdir(), 'distribute-create-dmg-'));
	const stageDir = join(workDir, 'stage');
	const rwDmgPath = join(workDir, 'temp.dmg');
	const appName = basename(appPath);
	let attachedDevice: string | undefined;

	try {
		mkdirSync(stageDir, {recursive: true});

		// Use cp -R to preserve bundle symlinks, permissions, and code signatures
		await execa('cp', ['-R', appPath, join(stageDir, appName)]);
		symlinkSync('/Applications', join(stageDir, 'Applications'));

		const backgroundFileName = background
			? await prepareBackground(background, join(stageDir, '.background'))
			: undefined;

		await runHdiutilCreateWithRetry([
			'-quiet',
			'-srcfolder',
			stageDir,
			'-volname',
			title,
			'-fs',
			'HFS+',
			'-fsargs',
			'-c c=64,a=16,e=16',
			'-format',
			'UDRW',
			'-ov',
			rwDmgPath,
		]);

		const {stdout: attachOutput} = await execa('hdiutil', [
			'attach',
			'-readwrite',
			'-noverify',
			'-noautoopen',
			rwDmgPath,
		]);
		const {device, mountPoint} = parseAttachedDevice(attachOutput);
		attachedDevice = device;

		const volumeName = basename(mountPoint);
		const script = buildFinderAppleScript({
			volumeName,
			appName,
			windowWidth,
			windowHeight,
			iconSize,
			appPosition,
			appsFolderPosition,
			backgroundFileName,
		});
		await execa('osascript', ['-e', script]);

		await detachVolume(device);
		attachedDevice = undefined;

		rmSync(target, {force: true});
		await execa('hdiutil', [
			'convert',
			'-quiet',
			rwDmgPath,
			'-format',
			'UDZO',
			'-imagekey',
			'zlib-level=9',
			'-o',
			target,
		]);

		if (signingIdentity) {
			await execa('codesign', ['--force', '--sign', signingIdentity, '--timestamp', target]);
		}
	} finally {
		if (attachedDevice) {
			try {
				await detachVolume(attachedDevice);
			} catch {
				// Best-effort cleanup
			}
		}

		rmSync(workDir, {recursive: true, force: true});
	}
};
