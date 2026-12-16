'use client';

import { useState } from 'react';
import Image from 'next/image';
import { FRANCHISE_JA } from '@haraka/shared';
import { ImageModal } from '@/components/image-modal';
import type { PickupEdition } from '@/lib/gallery-store-pickups';

const names: Readonly<Record<string,string>> = FRANCHISE_JA;

export function PickupSummary({edition, apiUrl, filter}: {edition:PickupEdition; apiUrl:string; filter:string}) {
  const [preview,setPreview] = useState<number|null>(null);
  const root = apiUrl + '/api/gallery/store-pickups/' + encodeURIComponent(edition.editionId) + '/';
  const pages = (edition.summaryPages ?? []).filter(p => filter === 'all' || p.franchise === filter);
  if (!pages.length) return null;
  const images = pages.map((page,index) => ({
    id:page.file, franchise:page.franchise, card_ids:page.ids, run_started_at:edition.checkedAt,
    image_url:root + encodeURIComponent(page.file),
    page_label:(names[page.franchise] ?? page.franchise) + ' ' + page.grade + ' まとめ ' + (index+1),
  }));
  return <section className="mb-8 rounded-xl border border-border-card bg-card-bg p-4" aria-label="ピックアップ20点まとめ">
    <div className="mb-4 flex flex-wrap items-center gap-3">
      <h2 className="text-lg font-bold text-text-primary">ピックアップ20点まとめ</h2>
      <span className="text-sm text-text-secondary">{pages.reduce((n,p)=>n+p.ids.length,0)}商品・{pages.length}枚</span>
      <a className="ml-auto rounded-lg border border-border-card px-3 py-2 text-sm font-semibold hover:bg-warm-100"
        href={root + 'summary.zip'} download>全タイトルのまとめ表を一括ダウンロード</a>
    </div>
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-6">
      {images.map((image,i) => <div key={image.id} className="text-sm">
        <button className="block w-full text-left" onClick={()=>setPreview(i)}>
          <Image unoptimized src={image.image_url} width={1240} height={1890} alt={image.page_label}
            className="mb-2 h-auto w-full rounded-md" />
          {image.page_label}（{image.card_ids.length}点）
        </button>
        <a className="inline-block py-2 font-semibold underline" href={image.image_url+'?download=1'} download>画像を保存</a>
      </div>)}
    </div>
    {preview !== null && images[preview] && <ImageModal images={images} currentIndex={preview}
      onClose={()=>setPreview(null)} onNavigate={setPreview} />}
  </section>;
}
