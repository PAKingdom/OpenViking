export const db = Object.create(null);
export const counts = Object.create(null);
export function report(result) {
  counts[result.reason] = (counts[result.reason] || 0) + 1;
  return result;
}
