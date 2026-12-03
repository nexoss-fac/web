import { DENTAL_STUDY_MAX_BYTES, type DentalStudyMime } from '../../src/domain/dentalStudies.ts';

const pngMagic = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const maxImageDimension = 20_000;
const maxImagePixels = 100_000_000;

function dimensionsAllowed(width: number, height: number): boolean {
  return width > 0 && height > 0 && width <= maxImageDimension && height <= maxImageDimension
    && width * height <= maxImagePixels;
}

function isPng(data: Buffer): boolean {
  if (data.length < 57 || !data.subarray(0, 8).equals(pngMagic)) return false;
  if (data.readUInt32BE(8) !== 13 || data.toString('ascii', 12, 16) !== 'IHDR'
    || !dimensionsAllowed(data.readUInt32BE(16), data.readUInt32BE(20))) return false;
  let seenData = false;
  let cursor = 33;
  while (cursor + 12 <= data.length) {
    const len = data.readUInt32BE(cursor);
    const end = cursor + 12 + len;
    if (end > data.length) return false;
    const kind = data.toString('ascii', cursor + 4, cursor + 8);
    if (kind === 'IDAT' && len > 0) seenData = true;
    if (kind === 'IEND') return seenData && len === 0 && end === data.length;
    cursor = end;
  }
  return false;
}

function isJpeg(data: Buffer): boolean {
  if (data.length < 24 || data[0] !== 0xff || data[1] !== 0xd8
    || data[data.length - 2] !== 0xff || data[data.length - 1] !== 0xd9) return false;
  let cursor = 2;
  let foundFrame = false;
  while (cursor + 3 < data.length) {
    if (data[cursor++] !== 0xff) return false;
    while (data[cursor] === 0xff) cursor += 1;
    if (cursor + 2 >= data.length) return false;
    const marker = data[cursor++];
    const len = data.readUInt16BE(cursor);
    if (len < 2 || cursor + len > data.length - 2) return false;
    // Recognize a real SOF segment before SOS and bound decoded dimensions.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (len < 8 || !dimensionsAllowed(data.readUInt16BE(cursor + 5), data.readUInt16BE(cursor + 3))) return false;
      foundFrame = true;
    }
    if (marker === 0xda) return foundFrame && len >= 8 && cursor + len < data.length - 2;
    cursor += len;
  }
  return false;
}

function isPdf(data: Buffer): boolean {
  if (!/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(data.toString('latin1', 0, 12))) return false;
  const suffix = data.toString('latin1', Math.max(0, data.length - 4_096));
  const trailer = /startxref\s+(\d{1,10})\s+%%EOF[\x00\t\n\f\r ]*$/.exec(suffix);
  if (!trailer) return false;
  const xrefOffset = Number(trailer[1]);
  return xrefOffset > 0 && xrefOffset < data.length;
}

/** File type comes from bounded bytes, never the client name or claimed MIME.
 * This is structural validation, not sanitization or interpretation.
 * PDFs are served as downloads only; the application never renders them.
 */
export function sniffDentalStudyFile(data: unknown, maxBytes = DENTAL_STUDY_MAX_BYTES): DentalStudyMime | null {
  if (!Buffer.isBuffer(data) || data.length === 0 || data.length > maxBytes) return null;
  if (isJpeg(data)) return 'image/jpeg';
  if (isPng(data)) return 'image/png';
  if (isPdf(data)) return 'application/pdf';
  return null;
}
