import {Buffer} from 'node:buffer';
import {statSync} from 'node:fs';
import {basename, dirname, join} from 'node:path';

export type Point = {
	x: number;
	y: number;
};

export type DsStoreRecord =
	| {filename: string; type: string; dataType: 'blob'; value: Uint8Array}
	| {filename: string; type: string; dataType: 'long'; value: number}
	| {filename: string; type: string; dataType: 'type'; value: string};

type PlistReal = {real: number};
type PlistValue = boolean | number | string | Uint8Array | PlistReal | Record<string, unknown>;

const plistReal = (real: number): PlistReal => ({real});

const macEpochOffsetSeconds = 2_082_844_800;
const uint32Modulus = 0x1_00_00_00_00;

const toUint32 = (value: number): number => {
	const truncated = Math.floor(value);
	return ((truncated % uint32Modulus) + uint32Modulus) % uint32Modulus;
};

const toMacTimestamp = (dateMilliseconds: number): number =>
	toUint32(Math.floor(dateMilliseconds / 1000) + macEpochOffsetSeconds);

const encodeUtf16Be = (value: string): Uint8Array => {
	const buffer = Buffer.alloc(value.length * 2);
	for (let index = 0; index < value.length; index++) {
		buffer.writeUInt16BE(value.codePointAt(index) ?? 0, index * 2);
	}

	return buffer;
};

const encodePascalString = (value: string, totalBytes: number): Uint8Array => {
	const raw = Buffer.from(value, 'utf8');
	const length = Math.min(raw.length, totalBytes - 1);
	const buffer = Buffer.alloc(totalBytes, 0);
	buffer.writeUInt8(length, 0);
	raw.copy(buffer, 1, 0, length);
	return buffer;
};

const makeAliasTag = (tagId: number, payload: Uint8Array): Uint8Array => {
	const paddedLength = payload.length + (payload.length % 2);
	const buffer = Buffer.alloc(4 + paddedLength, 0);
	buffer.writeInt16BE(tagId, 0);
	buffer.writeUInt16BE(payload.length, 2);
	buffer.set(payload, 4);
	return buffer;
};

const makeUnicodeTag = (tagId: number, value: string): Uint8Array => {
	const utf16 = encodeUtf16Be(value);
	const payload = Buffer.alloc(2 + utf16.length);
	payload.writeUInt16BE(value.length, 0);
	payload.set(utf16, 2);
	return makeAliasTag(tagId, payload);
};

export const createMacAliasV2 = ({
	volumePath,
	volumeName,
	relativePath,
}: {
	volumePath: string;
	volumeName: string;
	relativePath: string;
}): Uint8Array => {
	const fullPath = join(volumePath, relativePath);
	const parentDirectory = dirname(fullPath);
	const fileName = basename(fullPath);
	const parentName = basename(parentDirectory);

	const volumeStat = statSync(volumePath);
	const parentStat = statSync(parentDirectory);
	const fileStat = statSync(fullPath);

	const volumeCreation = toMacTimestamp(volumeStat.birthtimeMs || volumeStat.ctimeMs);
	const fileCreation = toMacTimestamp(fileStat.birthtimeMs || fileStat.ctimeMs);

	const parentCnid = toUint32(Number(parentStat.ino));
	const targetCnid = toUint32(Number(fileStat.ino));

	const carbonPath = `${volumeName}:${relativePath.replaceAll('/', ':')}`;
	const cnidBuffer = Buffer.alloc(4);
	cnidBuffer.writeUInt32BE(parentCnid, 0);

	const tags = [
		makeAliasTag(0, Buffer.from(parentName, 'utf8')),
		makeAliasTag(1, cnidBuffer),
		makeAliasTag(2, Buffer.from(carbonPath, 'utf8')),
		makeUnicodeTag(14, fileName),
		makeUnicodeTag(15, volumeName),
		makeAliasTag(18, Buffer.from(relativePath, 'utf8')),
		makeAliasTag(19, Buffer.from(`/Volumes/${volumeName}`, 'utf8')),
		Buffer.from([0xFF, 0xFF, 0x00, 0x00]),
	];

	const tagsBuffer = Buffer.concat(tags);
	const totalSize = 150 + tagsBuffer.length;

	const header = Buffer.alloc(150, 0);
	header.writeUInt16BE(totalSize, 4);
	header.writeUInt16BE(2, 6);
	header.writeUInt16BE(0, 8);
	header.set(encodePascalString(volumeName, 28), 10);
	header.writeUInt32BE(volumeCreation, 38);
	header.write('H+', 42, 2, 'ascii');
	header.writeUInt16BE(5, 44);
	header.writeUInt32BE(parentCnid, 46);
	header.set(encodePascalString(fileName, 64), 50);
	header.writeUInt32BE(targetCnid, 114);
	header.writeUInt32BE(fileCreation, 118);
	header.writeInt16BE(-1, 130);
	header.writeInt16BE(-1, 132);
	header.writeUInt32BE(0x00_00_0D_02, 134);

	return Buffer.concat([header, tagsBuffer]);
};

const encodePlistInt = (value: number): Uint8Array => {
	if (value >= 0 && value <= 0xFF) {
		const buffer = Buffer.alloc(2);
		buffer.writeUInt8(0x10, 0);
		buffer.writeUInt8(value, 1);
		return buffer;
	}

	if (value >= 0 && value <= 0xFF_FF) {
		const buffer = Buffer.alloc(3);
		buffer.writeUInt8(0x11, 0);
		buffer.writeUInt16BE(value, 1);
		return buffer;
	}

	if (value >= 0 && value <= 0xFF_FF_FF_FF) {
		const buffer = Buffer.alloc(5);
		buffer.writeUInt8(0x12, 0);
		buffer.writeUInt32BE(value, 1);
		return buffer;
	}

	const buffer = Buffer.alloc(9);
	buffer.writeUInt8(0x13, 0);
	buffer.writeBigInt64BE(BigInt(value), 1);
	return buffer;
};

const encodePlistHeader = (typeNibble: number, count: number): Uint8Array => {
	if (count < 15) {
		return Buffer.from([(typeNibble * 16) + count]);
	}

	return Buffer.concat([Buffer.from([(typeNibble * 16) + 15]), encodePlistInt(count)]);
};

const isAscii = (value: string): boolean => {
	for (let index = 0; index < value.length; index++) {
		if ((value.codePointAt(index) ?? 0) > 0x7F) {
			return false;
		}
	}

	return true;
};

const isPlistReal = (value: PlistValue): value is PlistReal =>
	typeof value === 'object'
	&& value !== null
	&& !(value instanceof Uint8Array)
	&& 'real' in value
	&& typeof value.real === 'number'
	&& Object.keys(value).length === 1;

const writeUintBe = (buffer: Uint8Array, value: number, offset: number, byteLength: number): void => {
	const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
	if (byteLength === 1) {
		view.setUint8(offset, value);
	} else if (byteLength === 2) {
		view.setUint16(offset, value, false);
	} else {
		view.setUint32(offset, value, false);
	}
};

export const encodeBinaryPlist = (root: Record<string, unknown>): Uint8Array => {
	const nodes: PlistValue[] = [];
	const collect = (value: PlistValue): number => {
		const index = nodes.length;
		nodes.push(value);
		if (
			typeof value === 'object'
			&& value !== null
			&& !(value instanceof Uint8Array)
			&& !isPlistReal(value)
		) {
			for (const [key, entryValue] of Object.entries(value)) {
				if (entryValue !== undefined) {
					collect(key);
					collect(entryValue as PlistValue);
				}
			}
		}

		return index;
	};

	collect(root);

	const objectRefSize = nodes.length < 256 ? 1 : 2;
	const encodedObjects: Uint8Array[] = Array.from({length: nodes.length});

	const serializeAt = (index: number): number => {
		const value = nodes[index];
		if (typeof value === 'boolean') {
			encodedObjects[index] = Buffer.from([value ? 0x09 : 0x08]);
			return index + 1;
		}

		if (typeof value === 'number') {
			if (Number.isInteger(value)) {
				encodedObjects[index] = encodePlistInt(value);
			} else {
				const buffer = Buffer.alloc(9);
				buffer.writeUInt8(0x23, 0);
				buffer.writeDoubleBE(value, 1);
				encodedObjects[index] = buffer;
			}

			return index + 1;
		}

		if (isPlistReal(value)) {
			const buffer = Buffer.alloc(9);
			buffer.writeUInt8(0x23, 0);
			buffer.writeDoubleBE(value.real, 1);
			encodedObjects[index] = buffer;
			return index + 1;
		}

		if (typeof value === 'string') {
			encodedObjects[index] = isAscii(value)
				? Buffer.concat([encodePlistHeader(5, value.length), Buffer.from(value, 'ascii')])
				: Buffer.concat([encodePlistHeader(6, value.length), encodeUtf16Be(value)]);
			return index + 1;
		}

		if (value instanceof Uint8Array) {
			encodedObjects[index] = Buffer.concat([encodePlistHeader(4, value.length), value]);
			return index + 1;
		}

		const entries = Object.entries(value).filter(([, entryValue]) => entryValue !== undefined);
		const keyRefs: number[] = [];
		const valueRefs: number[] = [];
		let cursor = index + 1;
		for (const _entry of entries) {
			keyRefs.push(cursor);
			cursor = serializeAt(cursor);
			valueRefs.push(cursor);
			cursor = serializeAt(cursor);
		}

		const header = encodePlistHeader(0xD, entries.length);
		const refsBuffer = Buffer.alloc(entries.length * 2 * objectRefSize);
		let refOffset = 0;
		for (const keyRef of keyRefs) {
			writeUintBe(refsBuffer, keyRef, refOffset, objectRefSize);
			refOffset += objectRefSize;
		}

		for (const valueRef of valueRefs) {
			writeUintBe(refsBuffer, valueRef, refOffset, objectRefSize);
			refOffset += objectRefSize;
		}

		encodedObjects[index] = Buffer.concat([header, refsBuffer]);
		return cursor;
	};

	serializeAt(0);

	const magic = Buffer.from('bplist00', 'ascii');
	const offsets: number[] = [];
	let currentOffset = magic.length;
	for (const encoded of encodedObjects) {
		offsets.push(currentOffset);
		currentOffset += encoded.length;
	}

	const offsetTableOffset = currentOffset;
	const offsetIntSize = offsetTableOffset < 256 ? 1 : (offsetTableOffset < 65_536 ? 2 : 4);
	const offsetTable = Buffer.alloc(offsets.length * offsetIntSize);
	for (const [index, offset] of offsets.entries()) {
		writeUintBe(offsetTable, offset, index * offsetIntSize, offsetIntSize);
	}

	const trailer = Buffer.alloc(32, 0);
	trailer.writeUInt8(offsetIntSize, 6);
	trailer.writeUInt8(objectRefSize, 7);
	trailer.writeBigUInt64BE(BigInt(nodes.length), 8);
	trailer.writeBigUInt64BE(0n, 16);
	trailer.writeBigUInt64BE(BigInt(offsetTableOffset), 24);

	return Buffer.concat([magic, ...encodedObjects, offsetTable, trailer]);
};

const encodeDsStoreRecord = (record: DsStoreRecord): Uint8Array => {
	const nameBuffer = encodeUtf16Be(record.filename);
	const nameLengthBuffer = Buffer.alloc(4);
	nameLengthBuffer.writeUInt32BE(record.filename.length, 0);

	const typeBuffer = Buffer.from(record.type, 'ascii');
	const dataTypeBuffer = Buffer.from(record.dataType, 'ascii');

	let valueBuffer: Uint8Array;
	if (record.dataType === 'blob') {
		const lengthBuffer = Buffer.alloc(4);
		lengthBuffer.writeUInt32BE(record.value.length, 0);
		valueBuffer = Buffer.concat([lengthBuffer, record.value]);
	} else if (record.dataType === 'long') {
		const longBuffer = Buffer.alloc(4);
		longBuffer.writeUInt32BE(toUint32(record.value), 0);
		valueBuffer = longBuffer;
	} else {
		valueBuffer = Buffer.from(record.value, 'ascii');
	}

	return Buffer.concat([nameLengthBuffer, nameBuffer, typeBuffer, dataTypeBuffer, valueBuffer]);
};

export const buildDsStore = (records: DsStoreRecord[]): Uint8Array => {
	const sorted = [...records].sort((a, b) => {
		const aName = a.filename.toLowerCase();
		const bName = b.filename.toLowerCase();
		if (aName !== bName) {
			return aName < bName ? -1 : 1;
		}

		if (a.type !== b.type) {
			return a.type < b.type ? -1 : 1;
		}

		return 0;
	});

	const fileBuffer = Buffer.alloc(4 + 0x28_00, 0);
	fileBuffer.writeUInt32BE(1, 0);

	fileBuffer.write('Bud1', 4, 4, 'ascii');
	fileBuffer.writeUInt32BE(0x20_00, 8);
	fileBuffer.writeUInt32BE(0x08_00, 12);
	fileBuffer.writeUInt32BE(0x20_00, 16);

	const dsdbOffset = 4 + 0x20;
	fileBuffer.writeUInt32BE(2, dsdbOffset);
	fileBuffer.writeUInt32BE(0, dsdbOffset + 4);
	fileBuffer.writeUInt32BE(sorted.length, dsdbOffset + 8);
	fileBuffer.writeUInt32BE(1, dsdbOffset + 12);
	fileBuffer.writeUInt32BE(0x10_00, dsdbOffset + 16);

	const nodeOffset = 4 + 0x10_00;
	fileBuffer.writeUInt32BE(0, nodeOffset);
	fileBuffer.writeUInt32BE(sorted.length, nodeOffset + 4);

	let cursor = nodeOffset + 8;
	for (const record of sorted) {
		const encoded = encodeDsStoreRecord(record);
		if (cursor + encoded.length > nodeOffset + 0x10_00) {
			throw new Error('DS_Store records exceed single 4KB B-tree page');
		}

		fileBuffer.set(encoded, cursor);
		cursor += encoded.length;
	}

	let allocatorCursor = 4 + 0x20_00;
	fileBuffer.writeUInt32BE(3, allocatorCursor);
	allocatorCursor += 4;
	fileBuffer.writeUInt32BE(0, allocatorCursor);
	allocatorCursor += 4;

	fileBuffer.writeUInt32BE(0x20_00 + 11, allocatorCursor);
	fileBuffer.writeUInt32BE(0x00_20 + 5, allocatorCursor + 4);
	fileBuffer.writeUInt32BE(0x10_00 + 12, allocatorCursor + 8);
	allocatorCursor += 256 * 4;

	fileBuffer.writeUInt32BE(1, allocatorCursor);
	allocatorCursor += 4;
	fileBuffer.writeUInt8(4, allocatorCursor);
	allocatorCursor += 1;
	fileBuffer.write('DSDB', allocatorCursor, 4, 'ascii');
	allocatorCursor += 4;
	fileBuffer.writeUInt32BE(1, allocatorCursor);
	allocatorCursor += 4;

	const freeLists = new Map<number, number[]>([
		[6, [0x00_40]],
		[7, [0x00_80]],
		[8, [0x01_00]],
		[9, [0x02_00]],
		[10, [0x04_00]],
		[11, [0x08_00, 0x28_00]],
		[12, [0x30_00]],
	]);

	for (let bucket = 0; bucket < 32; bucket++) {
		const offsets = freeLists.get(bucket) ?? [];
		fileBuffer.writeUInt32BE(offsets.length, allocatorCursor);
		allocatorCursor += 4;
		for (const offset of offsets) {
			fileBuffer.writeUInt32BE(offset, allocatorCursor);
			allocatorCursor += 4;
		}
	}

	return fileBuffer;
};

const makeIconLocationBlob = ({x, y}: Point): Uint8Array => {
	const buffer = Buffer.alloc(16);
	buffer.writeUInt32BE(x, 0);
	buffer.writeUInt32BE(y, 4);
	buffer.writeUInt32BE(0xFF_FF_FF_FF, 8);
	buffer.writeUInt32BE(0xFF_FF_00_00, 12);
	return buffer;
};

export const buildDmgDsStore = ({
	mountPoint,
	volumeName,
	appName,
	windowWidth,
	windowHeight,
	iconSize,
	appPosition,
	appsFolderPosition,
	backgroundFileName,
}: {
	mountPoint: string;
	volumeName: string;
	appName: string;
	windowWidth: number;
	windowHeight: number;
	iconSize: number;
	appPosition: Point;
	appsFolderPosition: Point;
	backgroundFileName?: string;
}): Uint8Array => {
	const backgroundImageAlias = backgroundFileName
		? createMacAliasV2({
			volumePath: mountPoint,
			volumeName,
			relativePath: `.background/${backgroundFileName}`,
		})
		: undefined;

	const bwsp = encodeBinaryPlist({
		// eslint-disable-next-line @typescript-eslint/naming-convention
		ContainerShowSidebar: false,
		// eslint-disable-next-line @typescript-eslint/naming-convention
		ShowPathbar: false,
		// eslint-disable-next-line @typescript-eslint/naming-convention
		ShowSidebar: false,
		// eslint-disable-next-line @typescript-eslint/naming-convention
		ShowStatusBar: false,
		// eslint-disable-next-line @typescript-eslint/naming-convention
		ShowTabView: false,
		// eslint-disable-next-line @typescript-eslint/naming-convention
		ShowToolbar: false,
		// eslint-disable-next-line @typescript-eslint/naming-convention
		SidebarWidth: 0,
		// eslint-disable-next-line @typescript-eslint/naming-convention
		WindowBounds: `{{100, 100}, {${windowWidth}, ${windowHeight}}}`,
	});

	const icvp = encodeBinaryPlist({
		arrangeBy: 'none',
		backgroundColorBlue: plistReal(1),
		backgroundColorGreen: plistReal(1),
		backgroundColorRed: plistReal(1),
		backgroundImageAlias,
		backgroundType: backgroundImageAlias ? 2 : 0,
		gridOffsetX: plistReal(0),
		gridOffsetY: plistReal(0),
		gridSpacing: plistReal(100),
		iconSize: plistReal(iconSize),
		labelOnBottom: true,
		showIconPreview: true,
		showItemInfo: false,
		textSize: plistReal(12),
		viewOptionsVersion: 1,
	});

	return buildDsStore([
		{
			filename: '.', type: 'bwsp', dataType: 'blob', value: bwsp,
		},
		{
			filename: '.', type: 'icvp', dataType: 'blob', value: icvp,
		},
		{
			filename: '.', type: 'vSrn', dataType: 'long', value: 1,
		},
		{
			filename: '.', type: 'vstl', dataType: 'type', value: 'icnv',
		},
		{
			filename: appName, type: 'Iloc', dataType: 'blob', value: makeIconLocationBlob(appPosition),
		},
		{
			filename: 'Applications', type: 'Iloc', dataType: 'blob', value: makeIconLocationBlob(appsFolderPosition),
		},
	]);
};
