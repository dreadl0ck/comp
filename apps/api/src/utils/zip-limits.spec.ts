import AdmZip from 'adm-zip';
import { assertXlsxDecompressionWithinLimit } from './load-xlsx';
import { assertDocxWithinLimit } from './zip-limits';

/** A zip of `size` zero bytes; `claimed` overwrites the size it declares. */
function archive(size: number, claimed?: number): Buffer {
  const zip = new AdmZip();
  zip.addFile('word/document.xml', Buffer.alloc(size));
  const data = zip.toBuffer();
  if (claimed !== undefined) {
    data.writeUInt32LE(claimed, 22);
    data.writeUInt32LE(claimed, data.indexOf('PK\x01\x02') + 24);
  }
  return data;
}

describe('unpacked size limits', () => {
  it('accepts files below the limit', () => {
    expect(() => assertDocxWithinLimit(archive(1000), 1000)).not.toThrow();
    expect(() =>
      assertXlsxDecompressionWithinLimit(archive(1000), 1000),
    ).not.toThrow();
  });

  it('measures the real size when the archive declares a smaller one', () => {
    const bomb = archive(50_000, 10);

    expect(() => assertDocxWithinLimit(bomb, 1000)).toThrow('too large');
    expect(() => assertXlsxDecompressionWithinLimit(bomb, 1000)).toThrow(
      'safety limit',
    );
  });

  it('refuses a Word file that is no archive', () => {
    expect(() => assertDocxWithinLimit(Buffer.from('no zip'))).toThrow(
      'could not be read',
    );
  });
});
