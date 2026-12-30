/** Retry only transient transport failures on standalone, read-only database queries.
 * Never wrap writes, whole HTTP handlers, transactions or schema initialization. */
const TRANSPORT_CODES = new Set([
  'ERR_HTTP2_STREAM_ERROR', 'ERR_HTTP2_GOAWAY_SESSION', 'ERR_HTTP2_INVALID_SESSION',
  'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT',
]);

export function isTransientDatabaseReadError(error: unknown): boolean {
  const visited = new Set<unknown>();
  const remaining = [error];
  // NeonDbError may expose sourceError; Undici and Node usually use cause.
  while (remaining.length && visited.size < 12) {
    const item = remaining.pop();
    if (!item || typeof item !== 'object' || visited.has(item)) continue;
    visited.add(item);
    const info = item as { code?: string; name?: string; message?: string; cause?: unknown; sourceError?: unknown };
    if (info.code && TRANSPORT_CODES.has(info.code)) return true;
    if (info.name === 'TypeError' && info.message === 'terminated') return true;
    remaining.push(info.cause, info.sourceError);
  }
  return false;
}

type Pause = (ms: number) => Promise<void>;
const wait: Pause = (ms) => new Promise(resolve => setTimeout(resolve, ms));

export async function retryDatabaseRead<T>(
  read: () => PromiseLike<T>,
  pause: Pause = wait,
): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (!isTransientDatabaseReadError(error)) throw error;
    // A single retry: avoid an unbounded storm if the transport remains unavailable.
    await pause(250);
    return await read();
  }
}

type Rows = Record<string, any>[];
type ReadRows = () => PromiseLike<Rows>;
type StoreReads = {
  products: ReadRows;
  sales: ReadRows;
  expenses: ReadRows;
  reconciliations: ReadRows;
  closures: ReadRows;
  layaways: ReadRows;
  manualMovements: ReadRows;
};

/** The inventory's inline photos and expense attachments can be large.
 * Keep their reads separate, without reissuing established reads on error. */
export async function loadInventoryStoreRows(
  reads: StoreReads,
  omitCatalog: boolean,
  pause: Pause = wait,
) {
  const products = omitCatalog ? [] : await retryDatabaseRead(reads.products, pause);
  const expenses = await retryDatabaseRead(reads.expenses, pause);
  const [sales, reconciliations, closures, layaways, manualMovements] = await Promise.all([
    retryDatabaseRead(reads.sales, pause),
    retryDatabaseRead(reads.reconciliations, pause),
    retryDatabaseRead(reads.closures, pause),
    retryDatabaseRead(reads.layaways, pause),
    retryDatabaseRead(reads.manualMovements, pause),
  ]);
  return { products, sales, expenses, reconciliations, closures, layaways, manualMovements };
}
