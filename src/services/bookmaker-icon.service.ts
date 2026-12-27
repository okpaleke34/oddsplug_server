import crypto from 'crypto';
import BookmakerIcon from '../infrastructure/mongodb/models/bookmaker-icon.model';

// Saved in the bookmaker's "icon" field. Always the live API: the local server writes to the same database,
// so the live API is the one that serves the picture.
export const ICON_BASE_URL = 'https://api.oddsplug.com/v1/users/bookmaker-icons/';
export const ICON_MAX_BYTES = 50 * 1024;
export const ICON_SIZE = 32;
const HASH_FILE = /^([a-f0-9]{64})\.png$/;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const IEND = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]); // empty IEND chunk with its CRC

export class IconError extends Error {}

export const iconUrl = (hash: string) => `${ICON_BASE_URL}${hash}.png`;
/** The hash of an uploaded icon's address, or null when it is not one. */
export const uploadedIconHash = (url: unknown) => {
  if (typeof url !== 'string' || !url.startsWith(ICON_BASE_URL)) return null;
  return HASH_FILE.exec(url.slice(ICON_BASE_URL.length))?.[1] ?? null;
};

/** Only the browser's result is accepted: really a PNG, exactly 32x32, at most 50 KB. Nothing is decoded. */
export function checkIconPng(bytes: Buffer) {
  if (bytes.length === 0) throw new IconError('The picture is empty');
  if (bytes.length > ICON_MAX_BYTES) throw new IconError(`The picture is ${Math.ceil(bytes.length / 1024)} KB; at most 50 KB`);
  if (bytes.length < 8 + 25 + 12 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) throw new IconError('This is not a PNG picture');
  // the first chunk must be IHDR (length 13): width and height are its first 8 bytes
  if (bytes.readUInt32BE(8) !== 13 || bytes.toString('latin1', 12, 16) !== 'IHDR') throw new IconError('This is not a valid PNG picture');
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width !== ICON_SIZE || height !== ICON_SIZE) throw new IconError(`The picture is ${width}x${height}; it must be exactly 32x32`);
  if (!bytes.subarray(bytes.length - 12).equals(IEND)) throw new IconError('This PNG picture is incomplete');
}

/** Save an icon sent as base64. The same picture twice is one record with the same address. */
export async function saveIcon(base64: unknown, uploadedBy?: string) {
  if (typeof base64 !== 'string' || !base64) throw new IconError('No picture was sent');
  const clean = base64.replace(/^data:image\/png;base64,/, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) throw new IconError('The picture could not be read');
  const bytes = Buffer.from(clean, 'base64');
  checkIconPng(bytes);
  const hash = crypto.createHash('sha256').update(bytes).digest('hex');
  // upsert on _id: two containers saving the same picture at once still make one record
  await BookmakerIcon.updateOne(
    { _id: hash },
    { $setOnInsert: { data: bytes, size: bytes.length, uploadedBy: uploadedBy ?? '', createdAt: new Date() } },
    { upsert: true }
  ).catch((error: any) => {
    if (error?.code !== 11000) throw error; // the other one won: the picture is saved
  });
  return { hash, url: iconUrl(hash), size: bytes.length };
}

/** The bytes of an icon by its file name ("<hash>.png"), or null. */
export async function iconFile(file: unknown) {
  const hash = typeof file === 'string' ? HASH_FILE.exec(file)?.[1] : undefined;
  if (!hash) return null;
  const found: any = await BookmakerIcon.findById(hash).lean();
  return found?.data ? Buffer.from(found.data.buffer ?? found.data) : null;
}

export const iconExists = async (hash: string) => !!(await BookmakerIcon.exists({ _id: hash }));
