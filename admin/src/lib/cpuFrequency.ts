export function formatCpuFrequency(frequencyMHz: number | null | undefined): string {
  if (frequencyMHz === null || frequencyMHz === undefined || !Number.isFinite(frequencyMHz) || frequencyMHz <= 0) {
    return '-';
  }
  return frequencyMHz >= 1000
    ? `${(frequencyMHz / 1000).toFixed(2)} GHz`
    : `${Math.round(frequencyMHz)} MHz`;
}
