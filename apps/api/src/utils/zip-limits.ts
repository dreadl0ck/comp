import AdmZip from 'adm-zip';
import { constants, inflateRawSync } from 'node:zlib';

const STORED = 0;
const DEFLATED = 8;

function inflatedSize(compressed: Buffer, maxOutputLength: number): number {
  try {
    return inflateRawSync(compressed, {
      maxOutputLength,
      finishFlush: constants.Z_SYNC_FLUSH,
    }).length;
  } catch (error) {
    if ((error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') {
      throw new RangeError('Archive is too large');
    }
    throw error;
  }
}

/**
 * Total size the entries really expand to. Sizes in the archive's own directory
 * are the uploader's claim, so every entry is inflated, never past the limit.
 * Throws a RangeError when the limit is reached.
 */
export function measureZipContents(
  entries: AdmZip.IZipEntry[],
  limitBytes: number,
): number {
  let total = 0;
  for (const entry of entries) {
    const compressed = entry.getCompressedData();
    const { method } = entry.header;
    if (method === STORED) {
      total += compressed.length;
    } else if (method === DEFLATED) {
      total += inflatedSize(compressed, Math.max(1, limitBytes - total + 1));
    } else {
      throw new Error('Unsupported compression in archive');
    }
    if (total > limitBytes) throw new RangeError('Archive is too large');
  }
  return total;
}

const MAX_DOCX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;

/** Call before handing a .docx to mammoth, which inflates it without a limit. */
export function assertDocxWithinLimit(
  data: Buffer,
  limitBytes: number = MAX_DOCX_UNCOMPRESSED_BYTES,
): void {
  try {
    measureZipContents(new AdmZip(data).getEntries(), limitBytes);
  } catch (error) {
    throw new Error(
      error instanceof RangeError
        ? 'The Word document is too large once unpacked.'
        : 'The Word document could not be read. Save it again and retry.',
    );
  }
}
