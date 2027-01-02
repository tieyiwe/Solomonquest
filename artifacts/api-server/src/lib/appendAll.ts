/**
 * out.push(...rows) passes every row as an argument: past about 125,000
 * rows Node answers "Maximum call stack size exceeded". A school reaches
 * that in a year or two of attendance, and the at-risk list and the whole
 * parent digest stopped with it. Lists read from the database are added
 * with this instead, however long they are.
 */
export function appendAll<T>(out: T[], rows: readonly T[] | null | undefined): T[] {
  if (!rows) return out;
  for (let i = 0; i < rows.length; i++) out.push(rows[i]);
  return out;
}
