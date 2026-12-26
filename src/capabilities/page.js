/**
 * One page of a long list, sized to an answer. An answer over the MCP budget (mcp/envelope.js) loses
 * rows from its end, and a caller paging by a fixed size would then skip them; so a page here holds
 * only the rows that fit, and `next` is the offset where it stopped, null after the last row.
 */
// Under the 12 KB an answer may be, with room for what stands beside the rows.
const ROWS_BYTES = 9000;

/** `row` without its null fields. Pure. */
export const lean = (row) => Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null && v !== undefined));

/** The first of `rows` (which start at `offset` of `total`) that fit: { items, next }. At least one row is sent. Pure. */
export function fitRows(rows, { offset, limit, total }) {
  const items = [];
  let bytes = 0;
  for (const row of rows.slice(0, limit)) {
    bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
    if (items.length && bytes > ROWS_BYTES) break;
    items.push(row);
  }
  const next = offset + items.length;
  return { items, next: next < total ? next : null };
}
