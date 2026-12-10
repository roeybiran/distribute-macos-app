/* eslint-disable @typescript-eslint/naming-convention */
import {createHash} from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import {homedir} from 'node:os';
import {
	dirname, extname, join, posix, relative, sep,
} from 'node:path';
import process from 'node:process';
import {
	DeleteObjectsCommand,
	GetObjectCommand,
	HeadBucketCommand,
	ListObjectsV2Command,
	PutObjectCommand,
	S3Client,
	type _Object as S3Object,
} from '@aws-sdk/client-s3';
import {green} from './colors.js';

export type S3Config = {
	bucket: string;
	endpoint: string;
	prefix?: string;
	region?: string;
};

const metadataFiles = new Set(['appcast.xml', 'release-notes.json']);

const normalizePrefix = (prefix?: string): string => {
	if (!prefix) {
		return '';
	}

	const trimmed = prefix.replaceAll(/^\/+|\/+$/g, '');
	return trimmed ? `${trimmed}/` : '';
};

const toPosixPath = (filePath: string): string =>
	filePath.split(sep).join(posix.sep);

const computeMd5 = (bytes: Uint8Array): string =>
	createHash('md5').update(bytes).digest('hex');

const stripEtagQuotes = (etag?: string): string | undefined =>
	etag?.replaceAll('"', '').trim();

const isSinglePartMd5Etag = (etag?: string): etag is string =>
	Boolean(etag && /^[a-f\d]{32}$/i.test(etag));

const isLocalFileMatchingRemote = (filePath: string, remote: S3Object): boolean => {
	if (!existsSync(filePath)) {
		return false;
	}

	const stats = statSync(filePath);
	if (remote.Size !== undefined && stats.size !== remote.Size) {
		return false;
	}

	const etag = stripEtagQuotes(remote.ETag);
	if (isSinglePartMd5Etag(etag)) {
		const localMd5 = computeMd5(readFileSync(filePath));
		return localMd5.toLowerCase() === etag.toLowerCase();
	}

	return remote.Size !== undefined && stats.size === remote.Size;
};

const getContentType = (filePath: string): string => {
	switch (extname(filePath).toLowerCase()) {
		case '.html': {
			return 'text/html; charset=utf-8';
		}

		case '.xml': {
			return 'application/xml; charset=utf-8';
		}

		case '.json': {
			return 'application/json; charset=utf-8';
		}

		default: {
			return 'application/octet-stream';
		}
	}
};

const getCacheControl = (relativePath: string): string =>
	metadataFiles.has(relativePath)
		? 'public, max-age=300'
		: 'public, max-age=31536000, immutable';

const walkLocalFiles = (rootDir: string, currentDir = rootDir): string[] => {
	if (!existsSync(currentDir)) {
		return [];
	}

	const results: string[] = [];
	for (const entry of readdirSync(currentDir, {withFileTypes: true})) {
		if (entry.name === '.DS_Store') {
			continue;
		}

		const fullPath = join(currentDir, entry.name);
		if (entry.isDirectory()) {
			results.push(...walkLocalFiles(rootDir, fullPath));
		} else if (entry.isFile()) {
			results.push(toPosixPath(relative(rootDir, fullPath)));
		}
	}

	return results.sort();
};

const removeEmptyDirs = (rootDir: string, currentDir = rootDir): void => {
	if (!existsSync(currentDir)) {
		return;
	}

	for (const entry of readdirSync(currentDir, {withFileTypes: true})) {
		if (entry.isDirectory()) {
			const childDir = join(currentDir, entry.name);
			removeEmptyDirs(rootDir, childDir);
			if (readdirSync(childDir).length === 0) {
				rmSync(childDir, {recursive: true, force: true});
			}
		}
	}
};

const listAllRemoteObjects = async (client: S3Client, config: S3Config): Promise<Map<string, S3Object>> => {
	const prefix = normalizePrefix(config.prefix);
	const objects = new Map<string, S3Object>();
	let continuationToken: string | undefined;

	do {
		// eslint-disable-next-line no-await-in-loop
		const response = await client.send(new ListObjectsV2Command({
			Bucket: config.bucket,
			Prefix: prefix || undefined,
			ContinuationToken: continuationToken,
		}));

		for (const object of response.Contents ?? []) {
			if (!object.Key || object.Key.endsWith('/')) {
				continue;
			}

			const relativeKey = prefix && object.Key.startsWith(prefix)
				? object.Key.slice(prefix.length)
				: object.Key;
			if (!relativeKey || relativeKey.endsWith('/') || relativeKey.endsWith('.DS_Store')) {
				continue;
			}

			objects.set(relativeKey, object);
		}

		continuationToken = response.IsTruncated ? response.NextContinuationToken : undefined;
	} while (continuationToken);

	return objects;
};

export const createS3Client = (config: S3Config): S3Client => {
	const accessKeyId = process.env.AWS_ACCESS_KEY_ID?.trim();
	const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY?.trim();

	if (!accessKeyId || !secretAccessKey) {
		throw new Error('AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY environment variables are required when --s3-bucket is provided.');
	}

	return new S3Client({
		region: config.region ?? process.env.AWS_REGION ?? 'auto',
		endpoint: config.endpoint,
		forcePathStyle: true,
		credentials: {
			accessKeyId,
			secretAccessKey,
		},
	});
};

export const getS3CacheDir = (config: S3Config): string => {
	const sanitize = (value: string): string => value.replaceAll(/[^\w.-]/g, '_');
	const segments = [
		homedir(),
		'.cache',
		'distribute-macos-app',
		sanitize(config.bucket),
	];
	const prefix = normalizePrefix(config.prefix).replace(/\/$/, '');
	if (prefix) {
		segments.push(sanitize(prefix));
	}

	return join(...segments);
};

export const checkS3Access = async (config: S3Config, client = createS3Client(config)): Promise<void> => {
	await client.send(new HeadBucketCommand({Bucket: config.bucket}));
};

export const pullFromS3 = async ({
	config,
	localDir,
	client = createS3Client(config),
}: {
	config: S3Config;
	localDir: string;
	client?: S3Client;
}): Promise<void> => {
	mkdirSync(localDir, {recursive: true});
	green(`Syncing release history from s3://${config.bucket}/${normalizePrefix(config.prefix)}...`);

	const remoteObjects = await listAllRemoteObjects(client, config);
	let downloadedCount = 0;

	for (const [relativeKey, remoteObject] of remoteObjects) {
		const localPath = join(localDir, relativeKey);
		if (isLocalFileMatchingRemote(localPath, remoteObject)) {
			continue;
		}

		// eslint-disable-next-line no-await-in-loop
		const response = await client.send(new GetObjectCommand({
			Bucket: config.bucket,
			Key: remoteObject.Key,
		}));
		if (!response.Body) {
			throw new Error(`S3 returned empty body for key: ${remoteObject.Key}`);
		}

		// eslint-disable-next-line no-await-in-loop
		const bytes = await response.Body.transformToByteArray();
		mkdirSync(dirname(localPath), {recursive: true});
		writeFileSync(localPath, bytes);
		downloadedCount++;
	}

	const localFiles = walkLocalFiles(localDir);
	let removedLocalCount = 0;
	for (const relativePath of localFiles) {
		if (!remoteObjects.has(relativePath)) {
			rmSync(join(localDir, relativePath), {force: true});
			removedLocalCount++;
		}
	}

	removeEmptyDirs(localDir);
	green(`Synced from S3 (${remoteObjects.size} remote files, ${downloadedCount} downloaded, ${removedLocalCount} stale local removed).`);
};

export const publishToS3 = async ({
	config,
	localDir,
	client = createS3Client(config),
}: {
	config: S3Config;
	localDir: string;
	client?: S3Client;
}): Promise<void> => {
	const prefix = normalizePrefix(config.prefix);
	green(`Publishing releases to s3://${config.bucket}/${prefix}...`);

	const remoteObjects = await listAllRemoteObjects(client, config);
	const localFiles = walkLocalFiles(localDir);
	const localFileSet = new Set(localFiles);

	const artifactUploads: string[] = [];
	const metadataUploads: string[] = [];

	for (const relativePath of localFiles) {
		const localPath = join(localDir, relativePath);
		const remoteObject = remoteObjects.get(relativePath);
		if (remoteObject && isLocalFileMatchingRemote(localPath, remoteObject)) {
			continue;
		}

		if (metadataFiles.has(relativePath)) {
			metadataUploads.push(relativePath);
		} else {
			artifactUploads.push(relativePath);
		}
	}

	// Ensure release-notes.json is uploaded before appcast.xml in Phase 2
	metadataUploads.sort((a, b) => {
		if (a === 'appcast.xml') {
			return 1;
		}

		if (b === 'appcast.xml') {
			return -1;
		}

		return a.localeCompare(b);
	});

	const uploadFile = async (relativePath: string): Promise<void> => {
		const localPath = join(localDir, relativePath);
		const key = `${prefix}${relativePath}`;
		const body = readFileSync(localPath);
		await client.send(new PutObjectCommand({
			Bucket: config.bucket,
			Key: key,
			Body: body,
			ContentType: getContentType(relativePath),
			CacheControl: getCacheControl(relativePath),
		}));
	};

	// Phase 1: Upload immutable release artifacts first
	for (const relativePath of artifactUploads) {
		green(`Uploading ${relativePath}...`);
		// eslint-disable-next-line no-await-in-loop
		await uploadFile(relativePath);
	}

	// Phase 2: Upload metadata (release-notes.json, then appcast.xml) last
	for (const relativePath of metadataUploads) {
		green(`Uploading ${relativePath}...`);
		// eslint-disable-next-line no-await-in-loop
		await uploadFile(relativePath);
	}

	// Phase 3: Delete remote keys no longer present locally (1:1 mirror after cutover)
	const keysToDelete: string[] = [];
	for (const [relativeKey, remoteObject] of remoteObjects) {
		if (!localFileSet.has(relativeKey) && remoteObject.Key) {
			keysToDelete.push(remoteObject.Key);
		}
	}

	for (let index = 0; index < keysToDelete.length; index += 1000) {
		const batch = keysToDelete.slice(index, index + 1000);
		// eslint-disable-next-line no-await-in-loop
		await client.send(new DeleteObjectsCommand({
			Bucket: config.bucket,
			Delete: {
				Objects: batch.map(Key => ({Key})),
			},
		}));
	}

	green(`Published to S3 (${artifactUploads.length + metadataUploads.length} uploaded, ${keysToDelete.length} pruned).`);
};
