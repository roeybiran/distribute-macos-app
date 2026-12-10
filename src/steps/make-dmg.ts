import {join, dirname, resolve} from 'node:path';
import {existsSync} from 'node:fs';
import {execa} from 'execa';
import {getSigningIdentity} from '../util/get-signing-identity.js';
import {checkNotaryCredentials} from '../util/check-notary-credentials.js';
import {green} from '../util/colors.js';
import {createDmg} from '../util/create-dmg.js';

export const dmg = async ({
	exportedAppPath,
	productName,
	marketingVersion,
	keychainProfile,
	developmentTeam,
	dmgBackground,
	skipCodeSigning,
	skipNotarization,
	skipSuccessLog,
}: {
	exportedAppPath: string;
	productName: string;
	marketingVersion: string;
	keychainProfile?: string;
	developmentTeam?: string;
	dmgBackground?: string;
	skipCodeSigning?: boolean;
	skipNotarization?: boolean;
	skipSuccessLog?: boolean;
}) => {
	const resolvedKeychainProfile = skipNotarization ? undefined : keychainProfile;

	if (!resolvedKeychainProfile && !skipNotarization) {
		throw new Error('keychainProfile is required unless skipNotarization is enabled.');
	}

	if (resolvedKeychainProfile) {
		await checkNotaryCredentials(resolvedKeychainProfile);
	}

	const identity = (skipCodeSigning ?? false) || !developmentTeam
		? undefined
		: await getSigningIdentity(developmentTeam);

	const outputDir = dirname(exportedAppPath);
	const dmgPath = join(outputDir, `${productName} ${marketingVersion}.dmg`);

	green('Creating and code signing DMG...');

	const resolvedBackgroundPath = dmgBackground ? resolve(dmgBackground) : undefined;
	if (resolvedBackgroundPath && !existsSync(resolvedBackgroundPath)) {
		throw new Error(`DMG background not found at ${resolvedBackgroundPath}`);
	}

	await createDmg({
		target: dmgPath,
		title: productName,
		appPath: exportedAppPath,
		background: resolvedBackgroundPath,
		signingIdentity: identity,
	});

	if (!skipNotarization) {
		try {
			await execa`xcrun stapler validate -q ${dmgPath}`;
		} catch {
			green('Notarizing DMG...');
			await execa`xcrun notarytool submit ${dmgPath} --keychain-profile=${resolvedKeychainProfile!} --wait`;
			green('Stapling DMG with notarization ticket...');
			await execa`xcrun stapler staple ${dmgPath}`;
		}
	}

	if (!skipSuccessLog) {
		green('DMG created:');
		green(dmgPath);
	}

	return {dmgPath};
};
