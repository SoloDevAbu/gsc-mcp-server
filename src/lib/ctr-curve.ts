/**
 * Approximate organic CTR by position (web, blended desktop/mobile).
 * Index 0 = position 1. Override via GSC_CTR_CURVE="28,15,11,...".
 */
const DEFAULT_CURVE = [
  28, 15, 11, 8, 6, 5, 4, 3.2, 2.8, 2.5, 1.9, 1.6, 1.4, 1.2, 1.0, 0.9, 0.8, 0.7, 0.6, 0.5,
];

function curve(): number[] {
  const env = process.env.GSC_CTR_CURVE;
  if (!env) return DEFAULT_CURVE;
  const parsed = env.split(",").map(Number).filter((n) => Number.isFinite(n));
  return parsed.length ? parsed : DEFAULT_CURVE;
}

/** Expected CTR in percent for a (possibly fractional) average position. */
export function expectedCtrPercent(position: number): number {
  const c = curve();
  if (position <= 1) return c[0];
  if (position >= c.length) return c[c.length - 1];
  const lo = Math.floor(position);
  const frac = position - lo;
  return c[lo - 1] + (c[lo] - c[lo - 1]) * frac;
}
