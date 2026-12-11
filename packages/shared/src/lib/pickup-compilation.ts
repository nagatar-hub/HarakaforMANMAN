export type PickupCompilation = {
  videoFile: string;
  coverFile: string;
  videoCredit: string;
  cardIds: string[];
  highestCardId: string;
  highestPrice: number;
};

export const COMPILATION_LEASE_MS = 70 * 60_000;

export function compilationInProgress(status: string | null, startedAt: string | null) {
  return (status === 'queued' || status === 'running') &&
    !!startedAt && Date.now() - Date.parse(startedAt) < COMPILATION_LEASE_MS;
}
