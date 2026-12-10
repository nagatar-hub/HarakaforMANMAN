export type PickupCopyBlock = { heading?: string; lines: string[]; note?: string; checkedAt?: string };

const tokyoTime = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo', month: 'long', day: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function referenceTime(block: PickupCopyBlock): string | undefined {
  const time = Date.parse(block.checkedAt ?? '');
  if (Number.isFinite(time)) {
    const parts = Object.fromEntries(tokyoTime.formatToParts(time).map(p => [p.type, p.value]));
    return `${parts.month}月${parts.day}日 ${parts.hour}:${parts.minute}`;
  }
  // Older pages store their check time only in the published note.
  return block.note?.match(/参考価格は(\d{1,2}月\d{1,2}日 \d{1,2}:\d{2})時点/)?.[1];
}

export function formatPickupCopy(blocks: PickupCopyBlock[]): string {
  const lines: string[] = [];
  const times = new Set<string>();
  for (const block of blocks) {
    lines.push(...block.lines);
    const time = referenceTime(block);
    if (time) times.add(time);
  }
  if (lines.length && times.size) lines.push(`（参考価格は${[...times].join('、')}時点の買取チェッカー調べ。）`);
  return lines.join('\n');
}
