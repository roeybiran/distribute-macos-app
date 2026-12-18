import {
	beforeEach, describe, expect, it, vi,
} from 'vitest';
import {execa, type Result} from 'execa';
import {checkSparklePrivateKey} from './check-sparkle-private-key.js';

vi.mock('execa', () => ({execa: vi.fn()}));

describe('checkSparklePrivateKey', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('checks the default ed25519 account when no account is provided', async () => {
		vi.mocked(execa).mockResolvedValue({} as Result);

		await checkSparklePrivateKey();

		expect(vi.mocked(execa)).toHaveBeenCalledWith('security', [
			'find-generic-password',
			'-l',
			'Private key for signing Sparkle updates',
			'-a',
			'ed25519',
		]);
	});

	it('checks the specified account when provided', async () => {
		vi.mocked(execa).mockResolvedValue({} as Result);

		await checkSparklePrivateKey('syphon');

		expect(vi.mocked(execa)).toHaveBeenCalledWith('security', [
			'find-generic-password',
			'-l',
			'Private key for signing Sparkle updates',
			'-a',
			'syphon',
		]);
	});

	it('includes the account flag in the error message when a custom account is missing', async () => {
		vi.mocked(execa).mockRejectedValue(new Error('not found'));

		const expectedMessage = 'Sparkle private key not found for account "syphon". Run `generate_keys --account syphon -f PRIVATE_KEY_PATH` to add an existing key to your keychain.';
		await expect(checkSparklePrivateKey('syphon')).rejects.toThrow(expectedMessage);
	});

	it('omits the account flag in the error message when the default account is missing', async () => {
		vi.mocked(execa).mockRejectedValue(new Error('not found'));

		const expectedMessage = 'Sparkle private key not found for account "ed25519". Run `generate_keys -f PRIVATE_KEY_PATH` to add an existing key to your keychain.';
		await expect(checkSparklePrivateKey()).rejects.toThrow(expectedMessage);
	});
});
