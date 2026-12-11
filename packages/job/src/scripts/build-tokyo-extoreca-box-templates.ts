/** Build Tokyo's five dedicated 強化BOX layouts for each franchise. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { FRANCHISES, FRANCHISE_STORAGE_SLUG } from '@haraka/shared';

const title = { left: 201, top: 164, width: 838, height: 109 };
const originalTitleSha256 = 'db287878bdebf9d657c572d2f2b98d455b26ed7d53e745bb9c7a1e27875921b6';

async function main() {
  const [smallLayouts, originalLayouts, output] = process.argv.slice(2);
  if (!smallLayouts || !originalLayouts || !output
    || [smallLayouts, originalLayouts].some(directory => resolve(output) === resolve(directory))) {
    throw new Error('Usage: build-tokyo-extoreca-box-templates <BOX artwork directory> <original store artwork directory> <output directory>');
  }
  const heading = await readFile(join(__dirname, '../../assets/tokyo-box/extoreca-title.png'));
  const headerSize = await sharp(heading).metadata();
  assert(headerSize.width === title.width && headerSize.height === title.height, 'Unexpected 強化BOX title dimensions');
  for (const franchise of FRANCHISES) {
    const folder = FRANCHISE_STORAGE_SLUG[franchise];
    const destination = join(output, folder);
    await mkdir(destination, { recursive: true });
    for (const size of [1, 4, 6, 9, 30]) {
      const file = size === 30 ? join(originalLayouts, folder, 'BOX.png') : join(smallLayouts, folder, size + '.png');
      const png = sharp(await readFile(file));
      const meta = await png.metadata();
      assert(meta.width === 1240 && meta.height === 1760, 'Unexpected Tokyo BOX canvas: ' + file);
      // An updated design must be reviewed before reusing a title strip made for this design.
      const nativeTitle = await png.clone().extract(title).removeAlpha().raw().toBuffer();
      assert.equal(createHash('sha256').update(nativeTitle).digest('hex'), originalTitleSha256, 'Unexpected original BOX title: ' + file);
      await png.composite([{ input: heading, left: title.left, top: title.top }]).png().toFile(join(destination, size + '.png'));
    }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
