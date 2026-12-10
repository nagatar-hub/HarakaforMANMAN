import { pickupGalleryPages, type GalleryImage, type PickupEdition } from '../lib/gallery-store-pickups';

const date = '2026-12-10';
const base = 'https://tokyo.example';
const source: GalleryImage = {
  id: 'store-page', run_id: 'run-new', franchise: 'Pokemon', page_index: 0, kind: 'store',
  run_started_at: '2026-12-10T07:00:00Z', is_peleka_postal: false,
  page_label: 'PSA', display_name: 'PSA.png', card_ids: ['card'], image_url: null,
};
const edition: PickupEdition = {
  editionId: 'published-id', date, runId: 'run-new', checkedAt: '2026-12-10T06:00:00Z',
  pages: [{ franchise: 'Pokemon', grade: 'PSA10', pageTitle: 'PSA', file: 'ポケモン #1.png',
    ids: ['card'], lines: ['掲載行'], checkedAt: '2026-12-10T06:30:00Z' }],
};

test('公開版を元の店頭Runに紐づけ、画像・詳細・コピーをその版に固定する', () => {
  const [page] = pickupGalleryPages(edition, date, source, base);
  expect(page).toMatchObject({ run_id: source.run_id, run_started_at: source.run_started_at,
    card_ids: ['card'], kind: 'store', is_peleka_postal: false, page_label: '店頭ピックアップ PSA',
    image_url: base + '/api/gallery/store-pickups/published-id/' + encodeURIComponent('ポケモン #1.png'),
    pickup: { editionUrl: base + '/api/gallery/store-pickups/published-id', lines: ['掲載行'],
      checkedAt: '2026-12-10T06:30:00Z' } });
  expect(page.pickup?.video).toBeUndefined();
});

test('動画があるページだけ、同じ公開版の再生URLとBGMクレジットを表示する', () => {
  const file = 'ポケモン #1.mp4';
  const credit = 'BGM：Energy Drink／Reo';
  const pages = pickupGalleryPages({ ...edition, pages: [
    { ...edition.pages[0], videoFile: file, videoCredit: credit }, edition.pages[0],
  ] }, date, source, base);
  expect(pages[0].pickup?.video).toEqual({ url: base + '/api/gallery/store-pickups/published-id/' + encodeURIComponent(file), credit });
  expect(pages[1].pickup?.video).toBeUndefined();
});

test('日付違い、Run違い、未公開はそのギャラリーに掲載しない', () => {
  expect(pickupGalleryPages(null, date, source, base)).toEqual([]);
  expect(pickupGalleryPages({ ...edition, date: '2026-12-09' }, date, source, base)).toEqual([]);
  expect(pickupGalleryPages({ ...edition, runId: 'run-old' }, date, source, base)).toEqual([]);
});
