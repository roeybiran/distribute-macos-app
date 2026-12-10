/* eslint-disable @typescript-eslint/naming-convention */
import {createHash} from 'node:crypto';
import {
	existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
	DeleteObjectsCommand,
	GetObjectCommand,
	HeadBucketCommand,
	ListObjectsV2Command,
	PutObjectCommand,
	type S3Client,
} from '@aws-sdk/client-s3';
import {
	afterEach, beforeEach, describe, expect, it, vi,
} from 'vitest';
import {
	checkS3Access, getS3CacheDir, publishToS3, pullFromS3, type S3Config,
} from './s3.js';

const encoder = new TextEncoder();

const toBytes = (content: string): Uint8Array => encoder.encode(content);

const md5 = (content: string | Uint8Array): string =>
	createHash('md5').update(content).digest('hex');

describe('s3 util', () => {
	let temporaryDir: string;
	const config: S3Config = {
		bucket: 'finbar-releases',
		endpoint: 'https://account123.r2.cloudflarestorage.com',
	};

	beforeEach(() => {
		temporaryDir = mkdtempSync(join(tmpdir(), 'distribute-s3-test-'));
	});

	afterEach(() => {
		rmSync(temporaryDir, {recursive: true, force: true});
		vi.restoreAllMocks();
	});

	it('builds a deterministic cache directory for bucket and optional prefix', () => {
		const rootCache = getS3CacheDir(config);
		const prefixedCache = getS3CacheDir({...config, prefix: '/finbar/'});
		expect(rootCache).toMatch(/\.cache\/distribute-macos-app\/finbar-releases$/);
		expect(prefixedCache).toMatch(/\.cache\/distribute-macos-app\/finbar-releases\/finbar$/);
	});

	it('checks bucket access via HeadBucketCommand', async () => {
		const send = vi.fn().mockResolvedValue({});
		await checkS3Access(config, {send} as unknown as S3Client);
		expect(send).toHaveBeenCalledTimes(1);
		expect(send.mock.calls[0]?.[0]).toBeInstanceOf(HeadBucketCommand);
	});

	it('pulls missing and changed files, skips matching ETags, and prunes stale local files', async () => {
		const existingContent = 'same-dmg-bytes';
		writeFileSync(join(temporaryDir, 'Finbar 1.21.dmg'), existingContent);
		writeFileSync(join(temporaryDir, 'stale.dmg'), 'should-be-removed');
		writeFileSync(join(temporaryDir, '.DS_Store'), 'keep-ignored');

		const newAppcast = '<rss>appcast</rss>';
		const send = vi.fn().mockImplementation(async (command: unknown) => {
			if (command instanceof ListObjectsV2Command) {
				return {
					IsTruncated: false,
					Contents: [
						{
							Key: 'Finbar 1.21.dmg',
							Size: toBytes(existingContent).byteLength,
							ETag: `"${md5(existingContent)}"`,
						},
						{
							Key: 'appcast.xml',
							Size: toBytes(newAppcast).byteLength,
							ETag: `"${md5(newAppcast)}"`,
						},
					],
				};
			}

			if (command instanceof GetObjectCommand) {
				expect(command.input.Key).toBe('appcast.xml');
				return {
					Body: {
						transformToByteArray: async () => toBytes(newAppcast),
					},
				};
			}

			throw new Error(`Unexpected command: ${String(command)}`);
		});

		await pullFromS3({
			config,
			localDir: temporaryDir,
			client: {send} as unknown as S3Client,
		});

		expect(readFileSync(join(temporaryDir, 'appcast.xml'), 'utf8')).toBe(newAppcast);
		expect(existsSync(join(temporaryDir, 'Finbar 1.21.dmg'))).toBe(true);
		expect(existsSync(join(temporaryDir, 'stale.dmg'))).toBe(false);
		expect(existsSync(join(temporaryDir, '.DS_Store'))).toBe(true);
		// Only 1 ListObjectsV2Command + 1 GetObjectCommand (skipped matching Finbar 1.21.dmg)
		expect(send).toHaveBeenCalledTimes(2);
	});

	it('publishes in atomic order: artifacts first, release-notes.json & appcast.xml last, then deletes pruned remote keys', async () => {
		const unchangedDmg = 'dmg-1.22';
		writeFileSync(join(temporaryDir, 'Finbar 1.22.dmg'), unchangedDmg);
		writeFileSync(join(temporaryDir, 'Finbar 1.23.dmg'), 'dmg-1.23');
		writeFileSync(join(temporaryDir, 'Finbar 1.23.html'), '<p>notes</p>');
		mkdirSync(join(temporaryDir, 'old_updates'), {recursive: true});
		writeFileSync(join(temporaryDir, 'old_updates', 'Finbar 1.10.dmg'), 'old-dmg');
		writeFileSync(join(temporaryDir, 'release-notes.json'), '[]\n');
		writeFileSync(join(temporaryDir, 'appcast.xml'), '<rss/>');

		const operations: string[] = [];
		const putMetadata = new Map<string, {cacheControl?: string; contentType?: string}>();

		const send = vi.fn().mockImplementation(async (command: unknown) => {
			if (command instanceof ListObjectsV2Command) {
				return {
					IsTruncated: false,
					Contents: [
						{
							Key: 'Finbar 1.22.dmg',
							Size: toBytes(unchangedDmg).byteLength,
							ETag: `"${md5(unchangedDmg)}"`,
						},
						{
							Key: 'Finbar 1.10.dmg',
							Size: 7,
							ETag: '"deadbeef"',
						},
					],
				};
			}

			if (command instanceof PutObjectCommand) {
				const key = command.input.Key ?? '';
				operations.push(`put:${key}`);
				putMetadata.set(key, {
					cacheControl: command.input.CacheControl,
					contentType: command.input.ContentType,
				});
				return {};
			}

			if (command instanceof DeleteObjectsCommand) {
				for (const object of command.input.Delete?.Objects ?? []) {
					operations.push(`delete:${object.Key ?? ''}`);
				}

				return {};
			}

			throw new Error(`Unexpected command: ${String(command)}`);
		});

		await publishToS3({
			config,
			localDir: temporaryDir,
			client: {send} as unknown as S3Client,
		});

		// Unchanged Finbar 1.22.dmg must be skipped
		expect(operations).not.toContain('put:Finbar 1.22.dmg');

		const dmgIndex = operations.indexOf('put:Finbar 1.23.dmg');
		const htmlIndex = operations.indexOf('put:Finbar 1.23.html');
		const oldMovedIndex = operations.indexOf('put:old_updates/Finbar 1.10.dmg');
		const notesIndex = operations.indexOf('put:release-notes.json');
		const appcastIndex = operations.indexOf('put:appcast.xml');
		const deleteOldIndex = operations.indexOf('delete:Finbar 1.10.dmg');

		// Phase 1 (artifacts) before Phase 2 (release-notes.json then appcast.xml) before Phase 3 (deletes)
		expect(dmgIndex).toBeGreaterThanOrEqual(0);
		expect(htmlIndex).toBeGreaterThanOrEqual(0);
		expect(oldMovedIndex).toBeGreaterThanOrEqual(0);
		expect(Math.max(dmgIndex, htmlIndex, oldMovedIndex)).toBeLessThan(notesIndex);
		expect(notesIndex).toBeLessThan(appcastIndex);
		expect(appcastIndex).toBeLessThan(deleteOldIndex);

		expect(putMetadata.get('Finbar 1.23.dmg')).toEqual({
			cacheControl: 'public, max-age=31536000, immutable',
			contentType: 'application/octet-stream',
		});
		expect(putMetadata.get('Finbar 1.23.html')).toEqual({
			cacheControl: 'public, max-age=31536000, immutable',
			contentType: 'text/html; charset=utf-8',
		});
		expect(putMetadata.get('release-notes.json')).toEqual({
			cacheControl: 'public, max-age=300',
			contentType: 'application/json; charset=utf-8',
		});
		expect(putMetadata.get('appcast.xml')).toEqual({
			cacheControl: 'public, max-age=300',
			contentType: 'application/xml; charset=utf-8',
		});
	});
});
