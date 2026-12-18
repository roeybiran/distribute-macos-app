import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import {join, basename} from 'node:path';
import {execa} from 'execa';
import MarkdownIt from 'markdown-it';
import {parseChangelog} from '../util/changelog.js';
import {green} from '../util/colors.js';
import {type BuildSettings} from '../util/get-build-settings.js';
import {resolveAppcastToolPath} from '../util/preflight.js';
import {validateAppcast} from '../util/validate-appcast.js';

type ReleaseNote = {
	body: string;
	date: string;
	version: string;
};

export const sparkle = async ({
	dmgPath,
	srcDir,
	outDir,
	buildSettings,
	fullReleaseNotesUrl,
	appHomepage,
	sparkleAccount,
}: {
	srcDir: string;
	outDir: string;
	buildSettings: BuildSettings;
	dmgPath: string;
	fullReleaseNotesUrl?: string | undefined;
	appHomepage?: string | undefined;
	sparkleAccount?: string | undefined;
}) => {
	const changelogPath = join(srcDir, 'CHANGELOG.md');

	mkdirSync(outDir, {recursive: true});

	const dmgName = basename(dmgPath);
	const targetDmgPath = join(outDir, dmgName);
	const changelogMarkdown = readFileSync(changelogPath, 'utf8');
	const entries = parseChangelog(changelogMarkdown);
	const markdownIt = new MarkdownIt({html: true});
	const releaseNotes: ReleaseNote[] = [];
	const temporaryHtmlPaths: string[] = [];

	for (const entry of entries) {
		const releaseNotesPath = join(outDir, `${buildSettings.PRODUCT_NAME} ${entry.version}.html`);
		writeFileSync(releaseNotesPath, markdownIt.render(entry.body));
		temporaryHtmlPaths.push(releaseNotesPath);

		if (entry.date) {
			releaseNotes.push({
				body: entry.body,
				date: entry.date,
				version: entry.version,
			});
		}
	}

	writeFileSync(join(outDir, 'release-notes.json'), `${JSON.stringify(releaseNotes, null, 2)}\n`);

	green(`Copying DMG to ${targetDmgPath}...`);
	copyFileSync(dmgPath, targetDmgPath);

	green('Generating Appcast.xml...');
	const appcastTool = resolveAppcastToolPath(buildSettings);

	const args: string[] = [];
	if (fullReleaseNotesUrl) {
		args.push('--full-release-notes-url', fullReleaseNotesUrl);
	}

	if (appHomepage) {
		args.push('--link', appHomepage);
	}

	if (sparkleAccount) {
		args.push('--account', sparkleAccount);
	}

	args.push('--auto-prune-update-files', outDir);

	try {
		await execa(appcastTool, args);
	} finally {
		// Remove temporary HTML release notes after generate_appcast embeds them in appcast.xml
		const htmlPrefix = `${buildSettings.PRODUCT_NAME} `;
		for (const htmlPath of temporaryHtmlPaths) {
			rmSync(htmlPath, {force: true});
		}

		if (existsSync(outDir)) {
			for (const fileName of readdirSync(outDir)) {
				if (fileName.startsWith(htmlPrefix) && fileName.endsWith('.html')) {
					rmSync(join(outDir, fileName), {force: true});
				}
			}
		}
	}

	const appcastPath = join(outDir, 'appcast.xml');
	if (existsSync(appcastPath)) {
		validateAppcast(appcastPath);
	}
};
