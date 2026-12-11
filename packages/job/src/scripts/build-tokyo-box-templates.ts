/** Build BOX artwork from the five existing Tokyo template directories (BOX.png, 1/4/6/9.png). */
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { FRANCHISE_STORAGE_SLUG, FRANCHISES } from '@haraka/shared';
import { detectLayoutFromBuffer } from '../lib/layout-detector.js';

const border = 4;

async function loadArtwork(file: string) {
  const png = await readFile(file);
  const grid = await detectLayoutFromBuffer(png);
  assert(grid.imgWidth === 1240 && grid.imgHeight === 1760, 'Unexpected Tokyo canvas: ' + file);
  const pixels = await sharp(png).removeAlpha().raw().toBuffer();
  return {grid, pixels};
}

async function build(source: string, destination: string) {
  const {grid: original, pixels} = await loadArtwork(join(source, 'BOX.png'));
  assert.equal(original.totalSlots, 30);
  const sheets = await Promise.all([1, 4, 6, 9].map(async size => {
    const sheet = await loadArtwork(join(source, size + '.png'));
    assert.equal(sheet.grid.totalSlots, size);
    return sheet;
  }));
  const width = original.imgWidth;
  const background = Buffer.from(pixels);
  // Restore the old price bands from the same coordinates of an unprinted
  // sheet. The BOX title, franchise logo, date area and footer stay intact.
  for (const [first] of original.rows) {
    const top = first.minY - border - 2;
    const end = first.maxY + first.height + border * 2 + 3;
    const donor = sheets.find(sheet => sheet.grid.rows.every(([cell]) =>
      cell.minY - border - 2 >= end || cell.maxY + border + 2 < top));
    assert(donor, 'No clean background for BOX row at ' + top);
    donor.pixels.copy(background, top * width * 3, top * width * 3, end * width * 3);
  }
  const black = Buffer.from([0, 0, 0]), yellow = Buffer.from([255, 252, 0]), white = Buffer.from([255, 255, 255]);
  await mkdir(destination, {recursive: true});
  for (const {grid} of sheets) {
    const out = Buffer.from(background);
    function fill(x: number, y: number, w: number, h: number, color: Buffer) {
      assert(x >= 0 && y >= 0 && x + w <= width && y + h <= original.imgHeight);
      for (let row = y; row < y + h; row++) out.fill(color, (row * width + x) * 3, (row * width + x + w) * 3);
    }
    for (const row of grid.rows) {
      const lowY = row[0].minY, h = grid.layoutConfig.priceBoxHeight, highY = lowY - h - border;
      for (const {minX, width: w} of row) {
        fill(minX - border, highY - border, w + 2 * border, 2 * h + 3 * border, black);
        fill(minX, highY, w, h, yellow);
        fill(minX, lowY, w, h, white);
      }
    }
    await sharp(out, {raw: {width, height: original.imgHeight, channels: 3}}).png()
      .toFile(join(destination, grid.totalSlots + '.png'));
  }
}

async function main() {
  const [source, destination] = process.argv.slice(2);
  if (!source || !destination || source === destination) throw Error('Usage: build-tokyo-box-templates <original store artwork directory> <output directory>');
  for (const franchise of FRANCHISES) {
    const folder = FRANCHISE_STORAGE_SLUG[franchise];
    await build(join(source, folder), join(destination, folder));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
