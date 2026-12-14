/**
 * The openings of a bound book, as page numbers (SS-94): page 1 alone on the
 * right, then left and right pairs, and a last even page alone on the left.
 * The page order itself is `planInterior` (packages/book-layout), as in print.
 */
export function openings(total: number): readonly (readonly [number | null, number | null])[] {
  if (!Number.isInteger(total) || total < 0) throw new Error("Total pages must be a whole number");
  if (total === 0) return [];
  const result: (readonly [number | null, number | null])[] = [[null, 1]];
  for (let left = 2; left <= total; left += 2) result.push([left, left + 1 <= total ? left + 1 : null]);
  return result;
}
