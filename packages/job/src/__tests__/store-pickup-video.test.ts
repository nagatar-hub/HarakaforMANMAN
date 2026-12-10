import { access, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { renderStorePickupVideo, PICKUP_VIDEO_CREDIT } from '../lib/store-pickup-video.js';

jest.mock('node:child_process', () => ({ execFile: jest.fn() }));
const encode: jest.Mock = require('node:child_process').execFile;
const input = {
  sheet: Buffer.from('printed sheet'),
  cardBack: Buffer.from('layout back'),
  cards: [
    { image: Buffer.from('first'), price: 77000, reference: 76800 },
    { image: Buffer.from('second'), price: 66000, reference: 65999 },
  ],
  checkedAt: '2026-12-10T15:05:01Z',
};

beforeEach(() => encode.mockReset());

test('passes the current sheet, back, price pairs in page order and JST clock to the renderer', async () => {
  let directory = '';
  encode.mockImplementation((_python, [_renderer, dir], _options, callback) => {
    directory = dir;
    (async () => {
      expect(await readFile(join(dir, 'sheet.png'))).toEqual(input.sheet);
      expect(await readFile(join(dir, 'back.img'))).toEqual(input.cardBack);
      expect(await readFile(join(dir, '0.img'))).toEqual(input.cards[0].image);
      expect(await readFile(join(dir, '1.img'))).toEqual(input.cards[1].image);
      expect(JSON.parse(await readFile(join(dir, 'page.json'), 'utf8'))).toEqual({
        checkedTime: '00:05', credit: PICKUP_VIDEO_CREDIT,
        cards: [{ price: 77000, reference: 76800 }, { price: 66000, reference: 65999 }],
      });
      await writeFile(join(dir, 'video.mp4'), 'finished MP4');
    })().then(() => callback(null, ''), callback);
  });
  expect(await renderStorePickupVideo(input)).toEqual(Buffer.from('finished MP4'));
  await expect(access(directory)).rejects.toMatchObject({ code: 'ENOENT' });
});

test('cleans incomplete files when encoding fails and passes through the failure', async () => {
  let directory = '';
  encode.mockImplementation((_python, [_renderer, dir], _options, callback) => {
    directory = dir;
    callback(new Error('encoder failed'));
  });
  await expect(renderStorePickupVideo(input)).rejects.toThrow('encoder failed');
  await expect(access(directory)).rejects.toMatchObject({ code: 'ENOENT' });
});

test('rejects unsafe or missing amounts before launching an encoder', async () => {
  for (const invalid of [NaN, 1.5, 0, Number.MAX_SAFE_INTEGER + 1]) {
    const card = { ...input.cards[0], reference: invalid };
    await expect(renderStorePickupVideo({ ...input, cards: [card] })).rejects.toThrow('価格');
  }
  expect(encode).not.toHaveBeenCalled();
});
