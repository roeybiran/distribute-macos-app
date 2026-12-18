import {execa} from 'execa';

const defaultSparkleAccount = 'ed25519';

export const checkSparklePrivateKey = async (account?: string): Promise<void> => {
	const resolvedAccount = account ?? defaultSparkleAccount;

	try {
		await execa('security', [
			'find-generic-password',
			'-l',
			'Private key for signing Sparkle updates',
			'-a',
			resolvedAccount,
		]);
	} catch {
		const accountFlag = account ? ` --account ${account}` : '';
		throw new Error(`Sparkle private key not found for account "${resolvedAccount}". Run \`generate_keys${accountFlag} -f PRIVATE_KEY_PATH\` to add an existing key to your keychain.`);
	}
};
