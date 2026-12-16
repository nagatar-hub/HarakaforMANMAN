import type { PickupCopyBlock } from '@haraka/shared';

export type GalleryImage = {
  id: string;
  run_id: string;
  franchise: string;
  page_index: number;
  page_label: string | null;
  kind: 'store' | 'postal';
  display_name: string | null;
  is_peleka_postal: boolean;
  card_ids: string[];
  image_url: string | null;
  run_started_at: string;
  pickup?: PickupCopyBlock & { editionUrl: string; video?: { url: string; credit?: string } };
};

type PublishedPickup = PickupCopyBlock & {
  franchise: string;
  grade: string;
  pageTitle?: string;
  file: string;
  videoFile?: string;
  videoCredit?: string;
  ids: string[];
};

export type PickupEdition = {
  compilationStatus?: 'queued' | 'running' | 'failed' | 'ready';
  tiktok?: { videoFile: string; coverFile: string; videoCredit: string; cardIds: string[] };
  editionId: string;
  date: string;
  runId: string;
  checkedAt: string;
  note?: string;
  pages: PublishedPickup[];
  summaryPages?: { file:string; franchise:string; grade:string; ids:string[] }[];
};

export function pickupGalleryPages(
  edition: PickupEdition | null, date: string, source: GalleryImage, apiUrl: string,
): GalleryImage[] {
  if (!edition?.editionId || edition.date !== date || edition.runId !== source.run_id) return [];
  const editionUrl = apiUrl + '/api/gallery/store-pickups/' + encodeURIComponent(edition.editionId);
  return edition.pages.map((page, index) => ({
    id: 'pickup/' + edition.editionId + '/' + index,
    run_id: source.run_id, run_started_at: source.run_started_at,
    franchise: page.franchise, page_index: index, kind: 'store', is_peleka_postal: false,
    page_label: '店頭ピックアップ ' + (page.pageTitle ?? page.grade + ' ' + (index + 1)),
    display_name: page.file, image_url: editionUrl + '/' + encodeURIComponent(page.file),
    card_ids: page.ids,
    pickup: { editionUrl, heading: page.heading, lines: page.lines,
      video: page.videoFile ? { url: editionUrl + '/' + encodeURIComponent(page.videoFile), credit: page.videoCredit } : undefined,
      note: page.note ?? edition.note, checkedAt: page.checkedAt ?? edition.checkedAt },
  }));
}
