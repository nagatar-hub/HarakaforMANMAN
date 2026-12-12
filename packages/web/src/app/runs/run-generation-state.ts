export type RunGenerationState = {
  status: string;
  delivery?: { status: 'ready' | 'pending' | 'failed'; reason: string };
  plan_done_at: string | null;
  generate_done_at: string | null;
};

// Publication and the generation lock are independent. Never enable a second
// generation, or hide already published pages, while waiting for a video.
export function deliveryLabel(run: RunGenerationState) {
  const d = run.delivery;
  if (!d) return getRunDisplayStatus(run);
  if (d.status === 'ready') return '買取表・動画完了';
  if (d.status === 'pending') {
    if (d.reason === 'generation') return '同期済み・生成待ち';
    if (d.reason === 'postal') return '郵送表を更新中';
    return d.reason === 'compilation' ? 'まとめ動画を生成中' : 'ピックアップを生成中';
  }
  if (d.reason.startsWith('compilation')) return 'まとめ動画を要確認';
  if (d.reason === 'pickup_video') return '個別動画を要確認';
  if (d.reason.startsWith('pickup') || d.reason === 'edition') return 'ピックアップを要確認';
  if (d.reason === 'postal') return '郵送表を要確認';
  if (d.reason === 'storage') return '公開ファイルを要確認';
  if (d.reason === 'sheets') return 'シート反映を要確認';
  if (d.reason.startsWith('store')) return '店頭表を要確認';
  return '成果物を要確認';
}

export function deliveryStyle(run: RunGenerationState) {
  if (!run.delivery) return getRunDisplayStatus(run);
  if (run.delivery.status === 'pending') return 'running';
  return run.delivery.status === 'ready' ? 'completed' : 'failed';
}

export function isRunActive(run: RunGenerationState): boolean {
  return run.status === 'running' && !run.generate_done_at;
}

export function findEligibleGenerationRun<T extends RunGenerationState>(runs: readonly T[]): T | null {
  const run = runs[0];
  return run && (
    run.status === 'completed'
    && Boolean(run.plan_done_at)
    && !run.generate_done_at
  ) ? run : null;
}

export function getRunDisplayStatus(run: RunGenerationState): string {
  if (run.status === 'running' && run.generate_done_at) return 'completed';
  return run.status;
}

export function getRunPollingInterval(hasActiveRun: boolean): number {
  return hasActiveRun ? 2_000 : 10_000;
}

export function isLaunchPendingGenerateResponse(payload: unknown): boolean {
  return Boolean(
    payload
    && typeof payload === 'object'
    && 'launch_pending' in payload
    && payload.launch_pending === true,
  );
}
