'use client';

import { useEffect, useRef, useState } from 'react';
import type { PickupEdition } from '@/lib/gallery-store-pickups';

export function PickupCompilationPanel({ initial, apiUrl, onEditionChange }: {
  initial: PickupEdition; apiUrl: string; onEditionChange: (runId: string) => void;
}) {
  const [edition, setEdition] = useState(initial);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(false);
  const downloadOnReady = useRef(false);
  const root = apiUrl + '/api/gallery/store-pickups';
  const fileUrl = (file: string) => root + '/' + edition.editionId + '/' + encodeURIComponent(file);
  const busy = edition.compilationStatus === 'queued' || edition.compilationStatus === 'running';
  useEffect(() => { setEdition(initial); }, [initial]);
  useEffect(() => {
    if (!busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const query = new URLSearchParams({date:initial.date, runId:initial.runId});
        const response = await fetch(root + '?' + query, {signal:controller.signal, cache:'no-store'});
        if (!response.ok) throw Error('生成状況を取得できません。再確認中です。');
        const next: PickupEdition | null = await response.json();
        if (controller.signal.aborted) return;
        if (next?.editionId !== initial.editionId) { onEditionChange(initial.runId); return; }
        setEdition(next);
        setError('');
        if (next.compilationStatus === 'ready' && next.tiktok && downloadOnReady.current) {
          downloadOnReady.current = false;
          const link = document.createElement('a');
          link.href = root+'/'+next.editionId+'/'+encodeURIComponent(next.tiktok.videoFile)+'?download=1';
          link.download = next.tiktok.videoFile;
          document.body.appendChild(link); link.click(); link.remove();
        }
        if (next.compilationStatus !== 'queued' && next.compilationStatus !== 'running') return;
      } catch {
        if (controller.signal.aborted) return;
        setError('生成状況を取得できません。再確認中です。');
      }
      timer = setTimeout(check, 5000);
    }
    timer = setTimeout(check, 2000);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [busy, initial.date, initial.runId, initial.editionId, root, onEditionChange]);

  async function regenerate() {
    setStarting(true); setError('');
    try {
      const response = await fetch('/api/backend/api/gallery/store-pickups/'+edition.editionId+'/compilation', {method:'POST'});
      if (!response.ok) {
        const details = await response.json().catch(() => ({}));
        if (response.status === 409) onEditionChange(edition.runId);
        throw Error(details.error || 'まとめ動画の生成を開始できませんでした。');
      }
      downloadOnReady.current = true;
      setEdition(prev => ({...prev,compilationStatus:'queued'}));
    } catch(e) { setError(e instanceof Error ? e.message : '生成を開始できませんでした。'); }
    finally { setStarting(false); }
  }
  const btn = 'rounded-full border border-border-card px-4 py-2 text-sm font-semibold hover:bg-warm-100 disabled:opacity-60';
  const media = edition.tiktok;
  return <section aria-label="TikTok用まとめ動画" className="mb-5 rounded-xl border border-border-card bg-card-bg p-4">
    <h2 className="mb-2 font-semibold">TikTok用まとめ動画</h2>
    <p className="mb-3 text-sm text-text-secondary">全{edition.pages.reduce((n,p)=>n+p.ids.length,0)}商品を買取価格の安い順に掲載します。編集後は、店頭表を再生成してからご利用ください。</p>
    <div className="flex flex-wrap items-center gap-2">
      {media && <>
        <button className={btn} aria-expanded={preview} onClick={()=>setPreview(!preview)}>{preview ? 'プレビューを閉じる' : 'プレビュー'}</button>
        <a className={btn} href={fileUrl(media.videoFile)+'?download=1'} download>動画をダウンロード</a>
        <a className={btn} href={fileUrl(media.coverFile)+'?download=1'} download>表紙を保存</a>
      </>}
      <button className={btn} onClick={regenerate} disabled={starting || busy}>{starting || busy ? 'まとめ動画を生成中…' : 'まとめ動画を再生成してダウンロード'}</button>
    </div>
    {preview && media && <video aria-label="まとめ動画プレビュー" className="mt-3 max-h-96 max-w-full rounded-lg" controls playsInline preload="metadata"
      poster={fileUrl(media.coverFile)} src={fileUrl(media.videoFile)} />}
    {media && preview && <p className="mt-1 text-xs text-text-secondary">{media.videoCredit}</p>}
    {(error || edition.compilationStatus === 'failed') && <p role="alert" className="mt-2 text-sm text-red-700">{error || 'まとめ動画を生成できませんでした。再生成をお試しください。'}</p>}
  </section>;
}
