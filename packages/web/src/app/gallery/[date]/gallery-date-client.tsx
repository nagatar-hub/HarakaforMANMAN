'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { FranchiseTabs } from '@/components/franchise-tabs';
import { ImageModal } from '@/components/image-modal';
import { PickupCompilationPanel } from './pickup-compilation';
import { PickupSummary } from './pickup-summary';
import { PageDetailModal } from './page-detail-modal';
import { GalleryTabs } from '../gallery-tabs';
import { fetchImagesAsFiles, shareFiles, downloadFilesAsZip, isShareSupported, latestRunImages, galleryDownloadList } from '@/lib/download-images';
import type { DownloadableImage } from '@/lib/download-images';
import { FRANCHISE_JA as SHARED_FRANCHISE_JA, formatPickupCopy } from '@haraka/shared';
import { pickupGalleryPages, type PickupEdition, type GalleryImage as PageImage } from '@/lib/gallery-store-pickups';

const FRANCHISE_JA: Readonly<Record<string, string>> = SHARED_FRANCHISE_JA;

function formatTime(iso: string) {
  return new Date(iso).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export default function GalleryDateClient({ date, enableStorePickups }: { date: string; enableStorePickups: boolean }) {
  const [images, setImages] = useState<PageImage[]>([]);
  const [pickupPages, setPickupPages] = useState<PageImage[]>([]);
  const [pickupOnly, setPickupOnly] = useState(false);
  const [copyStatus, setCopyStatus] = useState('');
  const [reload, setReload] = useState(0);
  const [pickupEditions, setPickupEditions] = useState<Record<string,PickupEdition>>({});
  const [refreshRun, setRefreshRun] = useState<string | null>(null);
  const reloadEdition = useCallback((runId: string) => {
    setRefreshRun(runId);
    setReload(n => n + 1);
  }, []);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('all');
  const [kindFilter, setKindFilter] = useState<'store' | 'postal'>('store');
  const [modalIndex, setModalIndex] = useState<number | null>(null);
  const [collapsedRuns, setCollapsedRuns] = useState<Set<string>>(new Set());
  const [detailPageId, setDetailPageId] = useState<string | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [downloading, setDownloading] = useState(false);
  const [dlProgress, setDlProgress] = useState({ current: 0, total: 0 });
  const [readyFiles, setReadyFiles] = useState<File[] | null>(null);
  const [readyZipName, setReadyZipName] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let pickupTimer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      setLoading(true);
      setPickupPages([]);
      setPickupEditions({});
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8080';
      try {
        const res = await fetch(`${apiUrl}/api/gallery/images?date=${date}`, { signal });
        if (res.ok) {
          const data: PageImage[] = await res.json();
          if (signal.aborted) return;
          setImages(data);
          setLoading(false);

          // 最新run以外を折りたたむ
          const runIds = [...new Set(data.map(d => d.run_id))];
          if (runIds.length > 1) {
            // run_started_at降順で最初のrun_idが最新
            const sorted = [...new Map(data.map(d => [d.run_id, d.run_started_at]))].sort((a, b) => b[1].localeCompare(a[1]));
            const oldRuns = new Set(sorted.slice(1).map(s => s[0]));
            setCollapsedRuns(oldRuns);
          }
          if (enableStorePickups) {
            const storeRuns = new Map(data.filter(img => img.kind === 'store').map(img => [img.run_id, img]));
            async function readEdition(source: PageImage) {
              try {
                const query = new URLSearchParams({ date, runId: source.run_id });
                const res = await fetch(`${apiUrl}/api/gallery/store-pickups?${query}`, { signal, cache: 'no-store' });
                const edition: PickupEdition | null = res.ok ? await res.json() : null;
                if (!edition || edition.runId !== source.run_id || edition.date !== date) return null;
                return { edition, pages: pickupGalleryPages(edition,date,source,apiUrl) };
              } catch { return null; }
            }
            const editions = await Promise.all([...storeRuns.values()].map(readEdition));
            if (!signal.aborted) {
              const published = editions.filter(entry=>entry !== null);
              setPickupPages(published.flatMap(entry=>entry.pages));
              setPickupEditions(Object.fromEntries(published.map(entry=>[entry.edition.runId,entry.edition])));
              const source = refreshRun ? storeRuns.get(refreshRun) : undefined;
              if (source && !published.some(entry => entry.edition.runId === source.run_id)) {
                // A store-page edit finishes before its replacement pickup edition is published.
                const poll = async () => {
                  const next = await readEdition(source);
                  if (signal.aborted) return;
                  if (!next) { pickupTimer = setTimeout(poll, 10_000); return; }
                  setPickupPages(prev => [...prev.filter(page=>page.run_id !== source.run_id), ...next.pages]);
                  setPickupEditions(prev => ({ ...prev, [source.run_id]: next.edition }));
                };
                pickupTimer = setTimeout(poll, 5000);
              }
            }
          }
        }
      } catch {
        // ignore
      }
      if (!signal.aborted) setLoading(false);
    }
    load();
    return () => { controller.abort(); clearTimeout(pickupTimer); };
  }, [date, enableStorePickups, reload, refreshRun]);

  const hasPelekaPostal = images.some(image => image.is_peleka_postal);
  const showPickups = pickupPages.length > 0 && (!hasPelekaPostal || kindFilter === 'store');
  const allPages = [...pickupPages, ...images];
  const displayed = pickupOnly && showPickups ? pickupPages : allPages;
  const kindFiltered = !hasPelekaPostal ? displayed : displayed.filter(image => kindFilter === 'postal'
    ? image.is_peleka_postal : image.kind === 'store');
  const filtered = filter === 'all'
    ? kindFiltered
    : kindFiltered.filter((img) => img.franchise === filter);
  const latestImages = latestRunImages(images, kindFiltered);
  const latestFiltered = filter === 'all'
    ? latestImages
    : latestImages.filter((img) => img.franchise === filter);

  // run_id単位でグループ化（最新順）
  const runGroups = (() => {
    const map = new Map<string, { started_at: string; pages: PageImage[] }>();
    for (const img of filtered) {
      if (!map.has(img.run_id)) {
        map.set(img.run_id, { started_at: img.run_started_at, pages: [] });
      }
      map.get(img.run_id)!.pages.push(img);
    }
    return [...map.entries()].sort((a, b) => b[1].started_at.localeCompare(a[1].started_at));
  })();

  const hasMultipleRuns = runGroups.length > 1;

  function toggleRun(runId: string) {
    setCollapsedRuns(prev => {
      const next = new Set(prev);
      if (next.has(runId)) next.delete(runId);
      else next.add(runId);
      return next;
    });
  }

  // 全filtered画像のフラット配列（モーダル用）— 描画順と一致させる
  const allFiltered = runGroups.flatMap(([, group]) => {
    const franchiseGroups = new Map<string, PageImage[]>();
    for (const img of group.pages) {
      const list = franchiseGroups.get(img.franchise) || [];
      list.push(img);
      franchiseGroups.set(img.franchise, list);
    }
    return Array.from(franchiseGroups.values()).flat();
  });
  const indexById = new Map(allFiltered.map((p, i) => [p.id, i]));
  const latestPickupPages = latestRunImages(images, pickupPages);
  const selectedPages = allFiltered.filter(p => selectedIds.has(p.id));

  async function copyPickups(pages: PageImage[]) {
    try {
      await navigator.clipboard.writeText(formatPickupCopy(pages.flatMap(p => p.pickup ? [p.pickup] : [])));
      setCopyStatus(`${pages.length}枚分をコピーしました`);
    } catch {
      setCopyStatus('一覧をコピーできませんでした。もう一度お試しください。');
    }
  }

  function resetSelection() {
    setSelectMode(false);
    setSelectedIds(new Set());
    setCopyStatus('');
  }

  function buildDownloadList(pages: PageImage[]): DownloadableImage[] {
    return galleryDownloadList(pages.map(page => ({ ...page, isPelekaPostal: page.is_peleka_postal })));
  }

  async function handleBulkDownload() {
    const list = buildDownloadList(latestFiltered);
    if (list.length === 0) return;
    setDownloading(true);
    setDlProgress({ current: 0, total: list.length });
    const files = await fetchImagesAsFiles(list, (cur, total) => setDlProgress({ current: cur, total }));
    if (files.length === 0) { setDownloading(false); return; }
    // Web Share対応 → 「共有する」ボタン表示待ち
    if (isShareSupported()) {
      setReadyFiles(files);
      setReadyZipName(`haraka_${date}.zip`);
      return; // overlayで共有/ZIPボタン表示
    }
    // 非対応 → 直接ZIP
    await downloadFilesAsZip(files, `haraka_${date}.zip`);
    setDownloading(false);
  }

  async function handleSelectedDownload() {
    const list = buildDownloadList(selectedPages);
    if (list.length === 0) return;
    setDownloading(true);
    setDlProgress({ current: 0, total: list.length });
    const files = await fetchImagesAsFiles(list, (cur, total) => setDlProgress({ current: cur, total }));
    if (files.length === 0) { setDownloading(false); return; }
    if (isShareSupported()) {
      setReadyFiles(files);
      setReadyZipName(`haraka_${date}_selected.zip`);
      return;
    }
    await downloadFilesAsZip(files, `haraka_${date}_selected.zip`);
    setDownloading(false);
    setSelectMode(false);
    setSelectedIds(new Set());
  }

  async function handleShare() {
    if (!readyFiles) return;
    const shared = await shareFiles(readyFiles);
    if (!shared) {
      // 共有失敗 → ZIPフォールバック
      await downloadFilesAsZip(readyFiles, readyZipName);
    }
    setReadyFiles(null);
    setDownloading(false);
    setSelectMode(false);
    setSelectedIds(new Set());
  }

  async function handleZipFallback() {
    if (!readyFiles) return;
    await downloadFilesAsZip(readyFiles, readyZipName);
    setReadyFiles(null);
    setDownloading(false);
    setSelectMode(false);
    setSelectedIds(new Set());
  }

  function handleDlCancel() {
    setReadyFiles(null);
    setDownloading(false);
  }

  function toggleSelect(id: string) {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div>
      {/* Download progress / share overlay */}
      {downloading && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-sm">
          <div className="bg-card-bg border border-border-card rounded-2xl shadow-2xl p-8 w-80">
            {readyFiles ? (
              <>
                <p className="text-sm font-semibold text-text-primary mb-1">準備完了！</p>
                <p className="text-xs text-text-secondary mb-4">{readyFiles.length}枚の画像</p>
                <div className="space-y-2">
                  <button
                    onClick={handleShare}
                    className="w-full py-2.5 rounded-xl text-sm font-semibold bg-text-primary text-white hover:opacity-90 transition-opacity"
                  >
                    共有する（写真に保存）
                  </button>
                  <button
                    onClick={handleZipFallback}
                    className="w-full py-2.5 rounded-xl text-sm font-medium border border-border-card text-text-secondary hover:bg-warm-100 transition-colors"
                  >
                    ZIPでダウンロード
                  </button>
                  <button
                    onClick={handleDlCancel}
                    className="w-full py-2 rounded-xl text-xs text-text-secondary hover:text-text-primary transition-colors"
                  >
                    キャンセル
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="text-sm font-semibold text-text-primary mb-3">画像を準備中...</p>
                <div className="w-full bg-warm-100 rounded-full h-2 overflow-hidden mb-2">
                  <div
                    className="bg-text-primary h-2 rounded-full transition-all duration-300"
                    style={{ width: `${dlProgress.total > 0 ? Math.round((dlProgress.current / dlProgress.total) * 100) : 0}%` }}
                  />
                </div>
                <p className="text-xs text-text-secondary text-right">{dlProgress.current}/{dlProgress.total}</p>
              </>
            )}
          </div>
        </div>
      )}

      <div className="mb-8">
        <div>
          <Link href="/gallery" className="text-sm text-text-secondary hover:text-text-primary transition-colors mb-1 inline-block">&larr; ギャラリー</Link>
          <h1 className="page-title text-2xl sm:text-4xl text-text-primary">{date}</h1>
        </div>
      </div>
      <div className="mb-8"><GalleryTabs active="standard" /></div>
      {hasPelekaPostal && (
        <div role="group" aria-label="買取区分" className="flex border-b border-border-card mb-6">
          {([['store', '店頭買取'], ['postal', '郵送買取']] as const).map(([value, label]) => (
            <button key={value} aria-pressed={kindFilter === value} disabled={downloading}
              onClick={() => {
                if (kindFilter === value) return;
                setKindFilter(value);
                setPickupOnly(false);
                resetSelection();
                setModalIndex(null);
                setDetailPageId(null);
              }}
              className={`flex-1 sm:flex-none px-8 py-3 text-base font-bold border-b-2 transition-colors disabled:opacity-40 ${kindFilter === value ? 'border-text-primary text-text-primary' : 'border-transparent text-text-secondary hover:bg-warm-100'}`}>
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="mb-8">
        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          <FranchiseTabs active={filter} onChange={setFilter} />
          {!selectMode ? (
            <>
              <button
                onClick={handleBulkDownload}
                disabled={downloading || latestFiltered.length === 0}
                className="px-4 py-2 rounded-full text-sm font-semibold border border-border-card text-text-primary hover:bg-warm-100 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {hasPelekaPostal ? `${kindFilter === 'store' ? '店頭' : '郵送'}を一括DL` : '一括DL'}
              </button>
              <button
                onClick={() => { setSelectMode(true); setSelectedIds(new Set()); }}
                disabled={downloading || allFiltered.length === 0}
                className="px-4 py-2 rounded-full text-sm font-semibold border border-border-card text-text-primary hover:bg-warm-100 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {hasPelekaPostal ? `${kindFilter === 'store' ? '店頭' : '郵送'}を選択DL` : '選択DL'}
              </button>
            </>
          ) : (
            <>
              <button
                onClick={handleSelectedDownload}
                disabled={downloading || selectedPages.length === 0}
                className="px-4 py-2 rounded-full text-sm font-semibold bg-text-primary text-white hover:bg-warm-800 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                ダウンロード ({selectedPages.length}件)
              </button>
              {selectedPages.length > 0 && selectedPages.every(page => page.pickup) && (
                <button onClick={() => copyPickups(selectedPages)} className="px-4 py-2 rounded-full text-sm font-semibold border border-border-card hover:bg-warm-100">一覧コピー</button>
              )}
              <button
                onClick={() => { setSelectMode(false); setSelectedIds(new Set()); }}
                className="px-4 py-2 rounded-full text-sm border border-border-card text-text-secondary hover:bg-warm-50 transition-colors"
              >
                キャンセル
              </button>
            </>
          )}
        </div>
        {showPickups && <div className="mt-3 flex flex-wrap items-center gap-2">
          <button aria-pressed={pickupOnly} disabled={downloading}
            onClick={() => { setPickupOnly(!pickupOnly); resetSelection(); }}
            className="rounded-full border border-border-card px-4 py-2 text-sm font-semibold hover:bg-warm-100">
            {pickupOnly ? '店頭表をすべて見る' : '店頭ピックアップだけを見る'}
          </button>
          {latestPickupPages[0]?.pickup && <a href={latestPickupPages[0].pickup.editionUrl + '/pickup.zip?media=all'} download
            className="rounded-full border border-border-card px-4 py-2 text-sm font-semibold hover:bg-warm-100">
            ピックアップを一括ダウンロード
          </a>}
          {pickupOnly && !selectMode && latestFiltered.length > 0 && <button onClick={() => copyPickups(latestFiltered)}
            className="rounded-full border border-border-card px-4 py-2 text-sm font-semibold hover:bg-warm-100">
            {filter === 'all' ? '全タイトルを一括コピー' : 'このタイトルを一括コピー'}
          </button>}
          {copyStatus && <span role="status" className="text-sm text-text-secondary">{copyStatus}</span>}
        </div>}
      </div>

      {loading ? (
        <p className="text-text-secondary">読み込み中...</p>
      ) : filtered.length === 0 ? (
        <p className="text-text-secondary">画像がありません</p>
      ) : (
        <>
          {runGroups.map(([runId, group], runIdx) => {
            const isCollapsed = collapsedRuns.has(runId);
            // franchise別にグループ化
            const franchiseGroups = new Map<string, PageImage[]>();
            for (const img of group.pages) {
              const list = franchiseGroups.get(img.franchise) || [];
              list.push(img);
              franchiseGroups.set(img.franchise, list);
            }

            return (
              <div key={runId} className="mb-10">
                {/* Run header（複数実行がある場合のみ表示） */}
                {hasMultipleRuns && (
                  <button
                    onClick={() => toggleRun(runId)}
                    className="flex items-center gap-3 mb-5 group"
                  >
                    <span className="text-sm text-text-secondary">
                      {isCollapsed ? '▶' : '▼'}
                    </span>
                    <span className="text-base font-semibold text-text-primary">
                      {formatTime(group.started_at)} の実行
                    </span>
                    <span className="text-sm text-text-secondary">
                      ({group.pages.length}ページ)
                    </span>
                    {runIdx === 0 && (
                      <span className="text-xs px-2 py-0.5 rounded-full bg-[#f3faf0] text-[#2d5a2f] border border-[#bfd4b8]">最新</span>
                    )}
                  </button>
                )}

                {!isCollapsed && enableStorePickups && refreshRun === runId && !pickupEditions[runId] && kindFilter === 'store' &&
                  <p role="status" className="mb-4 text-sm text-text-secondary">編集後のピックアップ表を確認しています…</p>}
                {!isCollapsed && showPickups && !!pickupEditions[runId]?.pages.length && <PickupCompilationPanel
                  key={pickupEditions[runId].editionId} initial={pickupEditions[runId]}
                  apiUrl={process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8080'} onEditionChange={reloadEdition} />}
                {!isCollapsed && showPickups && !selectMode && !!pickupEditions[runId]?.summaryPages?.length &&
                  <PickupSummary key={pickupEditions[runId].editionId + '/summary'} edition={pickupEditions[runId]}
                    apiUrl={process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8080'} filter={filter} />}
                {!isCollapsed && Array.from(franchiseGroups.entries()).map(([franchise, pages]) => (
                    <div key={`${runId}-${franchise}`} className="mb-12">
                      <h2 className="text-2xl font-bold text-text-primary mb-5">
                        {FRANCHISE_JA[franchise] || franchise}
                        <span className="text-base text-text-secondary font-normal ml-3">{pages.length}ページ</span>
                      </h2>
                      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-6">
                        {pages.map((page) => {
                          const label = page.page_label || `page-${page.page_index}`;
                          return (
                          <div key={page.id} className={`bg-card-bg border rounded-xl overflow-hidden hover:scale-[1.03] transition-all duration-300 relative ${selectMode && selectedIds.has(page.id) ? 'border-text-primary ring-2 ring-text-primary/30' : 'border-border-card'}`}>
                            {selectMode && (
                              <button
                                onClick={() => toggleSelect(page.id)}
                                className="absolute top-2 left-2 z-10 w-6 h-6 rounded-md border-2 flex items-center justify-center transition-colors bg-white/80 backdrop-blur-sm"
                                style={{ borderColor: selectedIds.has(page.id) ? 'var(--color-text-primary)' : '#ccc' }}
                              >
                                {selectedIds.has(page.id) && <span className="text-text-primary text-sm font-bold">✓</span>}
                              </button>
                            )}
                            <button
                              onClick={() => selectMode ? toggleSelect(page.id) : setModalIndex(indexById.get(page.id) ?? 0)}
                              className="w-full text-left"
                            >
                              {page.image_url && (
                                <Image
                                  src={`${page.image_url}?v=${Date.parse(page.run_started_at)}`}
                                  alt={page.page_label || ''}
                                  unoptimized={!!page.pickup}
                                  width={1080}
                                  height={1920}
                                  sizes="(max-width: 768px) 50vw, (max-width: 1024px) 33vw, 25vw"
                                  className="w-full h-auto"
                                  loading="lazy"
                                />
                              )}
                            </button>
                            <div className="px-4 py-3 flex items-center justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <p className="text-base font-semibold text-text-primary break-words" title={label}>{label}</p>
                                <p className="text-sm text-text-secondary mt-0.5">{page.card_ids.length}枚</p>
                              </div>
                              {!label.includes('高額ASK買取表') && <button
                                onClick={(e) => { e.stopPropagation(); setDetailPageId(page.id); }}
                                className="flex-shrink-0 whitespace-nowrap text-xs px-3 py-1.5 rounded-lg border border-border-card text-text-secondary hover:bg-warm-100 hover:text-text-primary transition-colors"
                                title="データ詳細"
                              >
                                詳細
                              </button>}
                            </div>
                          </div>
                          );
                        })}
                      </div>
                    </div>
                ))}
              </div>
            );
          })}
        </>
      )}

      {modalIndex !== null && (
        <ImageModal
          images={allFiltered}
          currentIndex={modalIndex}
          onClose={() => setModalIndex(null)}
          onNavigate={setModalIndex}
        />
      )}

      {detailPageId && (
        <PageDetailModal
          key={detailPageId}
          pageId={detailPageId}
          pickupPage={pickupPages.find(p => p.id === detailPageId)}
          onClose={() => setDetailPageId(null)}
          onRegenerated={() => {
            // 再生成後に画像一覧をリロード
            const source = images.find(page => page.id === detailPageId);
            if (enableStorePickups && source?.kind === 'store') reloadEdition(source.run_id);
            else setReload(n => n + 1);
          }}
        />
      )}
    </div>
  );
}
