export type PickupCompilation = {
  videoFile: string;
  coverFile: string;
  videoCredit: string;
  videoStorage?: { bytes: number; partSize: number };
  cardIds: string[];
  highestCardId: string;
  highestPrice: number;
};

// A part fits within Supabase's standard upload size even on the default storage plan.
export const COMPILATION_PART_BYTES = 4 * 1024 * 1024;
export function compilationPartPath(videoPath: string, index: number) {
  return videoPath + '.parts/' + index;
}

export const COMPILATION_LEASE_MS = 70 * 60_000;

export function compilationInProgress(status: string | null, startedAt: string | null) {
  return (status === 'queued' || status === 'running') &&
    !!startedAt && Date.now() - Date.parse(startedAt) < COMPILATION_LEASE_MS;
}
