'use client';

import { useState } from 'react';

export function PickupMediaPreview({ imageUrl, label, video }: {
  imageUrl: string;
  label: string;
  video: { url: string; credit?: string };
}) {
  const [media, setMedia] = useState<'image' | 'video'>('image');
  const [videoError, setVideoError] = useState(false);
  const isVideo = media === 'video';

  return <section aria-label="買取表プレビュー" className="order-last min-w-0 sm:order-first sm:w-64 sm:shrink-0">
    <div className="mb-2 flex gap-1 rounded-lg bg-warm-100 p-1">
      {(['image', 'video'] as const).map(mode => <button key={mode} type="button" aria-pressed={media === mode}
        onClick={() => { setMedia(mode); setVideoError(false); }}
        className={`flex-1 rounded-md px-3 py-1 text-sm font-semibold ${media === mode ? 'bg-white text-text-primary shadow-sm' : 'text-text-secondary'}`}>
        {mode === 'image' ? '画像' : '動画'}
      </button>)}
    </div>
    {isVideo
      ? <video controls playsInline preload="metadata" poster={imageUrl} src={video.url} aria-label={label}
          className="mx-auto max-h-[54vh] w-full rounded-xl bg-black object-contain" onError={() => setVideoError(true)} />
      : <img src={imageUrl} alt={label}
          className="mx-auto max-h-[54vh] max-w-full rounded-xl border border-border-card object-contain sm:max-h-none sm:w-full" />}
    <a download href={(isVideo ? video.url : imageUrl) + '?download=1'}
      className="mt-2 block rounded-lg border border-border-card px-3 py-2 text-center text-sm font-semibold text-text-primary hover:bg-warm-100">
      {isVideo ? '動画を保存' : '画像を保存'}
    </a>
    {isVideo && video.credit && <p className="mt-2 text-xs text-text-secondary">{video.credit}</p>}
    {isVideo && videoError && <p role="alert" className="mt-2 text-sm text-red-700">動画を読み込めませんでした。</p>}
  </section>;
}
