import {readFileSync} from 'node:fs';

export type ChangelogEntry = {
	body: string;
	date?: string;
	version: string;
};

const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/;

export const parseChangelog = (changelogMarkdown: string): ChangelogEntry[] => {
	const releaseHeadingMatches = [...changelogMarkdown.matchAll(/^##\s+(.+)\s*$/gm)]
		.filter(match => match[1].trim().length > 0);

	const entries: ChangelogEntry[] = [];

	for (const [index, match] of releaseHeadingMatches.entries()) {
		const heading = match[1].trim();
		const headingParts = /^(?<version>.+?)(?:\s+-\s+(?<date>.+))?$/.exec(heading);
		const version = headingParts?.groups?.version.trim() ?? heading;
		const endIndex = releaseHeadingMatches[index + 1]?.index ?? changelogMarkdown.length;
		const rawSection = changelogMarkdown.slice(match.index + match[0].length, endIndex);
		const rawDate = headingParts?.groups?.date?.trim()
			?? /^\s*Date:\s*(.+)\s*$/m.exec(rawSection)?.[1].trim();
		const date = rawDate && isoDatePattern.test(rawDate) ? rawDate : undefined;
		const body = rawSection
			.replace(/^\s*Date:\s*.+\s*$/m, '')
			.trim();

		if (version === '???' || version.toLowerCase() === 'unreleased') {
			continue;
		}

		entries.push({body, date, version});
	}

	return entries;
};

export const validateChangelogForVersion = (changelogPath: string, marketingVersion: string): void => {
	const markdown = readFileSync(changelogPath, 'utf8');
	const entries = parseChangelog(markdown);
	const matchingEntry = entries.find(entry => entry.version === marketingVersion);

	if (!matchingEntry) {
		throw new Error(`CHANGELOG.md is missing a "## ${marketingVersion} - YYYY-MM-DD" section.`);
	}

	if (!matchingEntry.date) {
		throw new Error(`CHANGELOG.md section for ${marketingVersion} must include a YYYY-MM-DD release date (not "Unreleased" or "???").`);
	}

	if (!matchingEntry.body) {
		throw new Error(`CHANGELOG.md section for ${marketingVersion} cannot be empty.`);
	}
};
