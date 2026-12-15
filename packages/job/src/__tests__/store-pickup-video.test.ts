import { access, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pickupOpening, renderPickupCompilation, renderStorePickupVideo, PICKUP_VIDEO_CREDIT } from '../lib/store-pickup-video.js';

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

test('opening counts only matched stores and highlights the biggest gap from 10,000 yen in JST', () => {
  const cards = input.cards.map((c, i) => ({ ...c, name: 'card ' + i, details: 'PSA10', comparedStores: i + 1 }));
  cards[1].reference = cards[1].price - 9999;
  expect(pickupOpening(cards, input.checkedAt)).toEqual({date:'2026-12-11', minStores:1, maxStores:2});
  cards[1].reference--;
  expect(pickupOpening(cards, input.checkedAt)?.highlight).toEqual({
    name:'card 1', details:'PSA10', price:66000, reference:56000, stores:2,
  });
  expect(pickupOpening([{...cards[0], comparedStores:0}], input.checkedAt)).toBeUndefined();
  expect(pickupOpening([{...cards[0], price:cards[0].reference}], input.checkedAt)).toBeUndefined();
});

test('writes the page highlight without sorting the video or splitting the name at spaces', async () => {
  const cards = input.cards.map((card, i) => ({
    ...card, name: i ? '誕生 25th BOX' : 'PSA10', details: i ? 'BOX' : 'PSA10',
    comparedStores: i + 2, reference: i ? 51000 : 64000,
  }));
  encode.mockImplementation((_python, [_renderer, dir], _options, callback) => {
    (async () => {
      const page = JSON.parse(await readFile(join(dir, 'page.json'), 'utf8'));
      expect(page.opening).toEqual({
        date: '2026-12-11', minStores: 2, maxStores: 3,
        highlight: { name: '誕生 25th BOX', details: 'BOX', price: 66000, reference: 51000, stores: 3 },
      });
      expect(page.cards).toEqual([{price:77000, reference:64000}, {price:66000, reference:51000}]);
      await writeFile(join(dir, 'video.mp4'), 'mp4');
    })().then(() => callback(null, ''), callback);
  });
  await renderStorePickupVideo({ ...input, cards });
});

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

test('compiles the edited membership and amounts in stable ascending order with the last tied maximum on the cover', async () => {
  const cards = [
    { id: 'retained', price: 80000, reference: 75000, image: Buffer.from('first') },
    { id: 'added', price: 5000, reference: 4000, image: Buffer.from('second'), cardBack: input.cardBack },
    { id: 'adjusted', price: 80000, reference: 62000, image: Buffer.from('third') },
  ];
  encode.mockImplementation((_python, [script, first, date, target], _options, callback) => {
    (async () => {
      if (script.endsWith('cover.py')) {
        expect(await readFile(first)).toEqual(cards[2].image);
        expect(date).toBe('2026-12-10');
        await writeFile(target, 'cover');
      } else {
        const page = JSON.parse(await readFile(join(first,'page.json'),'utf8'));
        expect(page).toEqual({ mode:'compilation', checkedTime:'00:05', credit:PICKUP_VIDEO_CREDIT,
          cards:[cards[1],cards[0],cards[2]].map(({price,reference})=>({price,reference})) });
        expect(await readFile(join(first,'0.back.img'))).toEqual(input.cardBack);
        await expect(access(join(first,'1.back.img'))).rejects.toMatchObject({code:'ENOENT'});
        await writeFile(join(first,'video.mp4'),'video');
      }
    })().then(()=>callback(null,''),callback);
  });
  const out = await renderPickupCompilation(cards,input.checkedAt,'2026-12-10');
  expect(out).toEqual({video:Buffer.from('video'),cover:Buffer.from('cover'),cardIds:['added','retained','adjusted'],
    highestCardId:'adjusted',highestPrice:80000});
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
