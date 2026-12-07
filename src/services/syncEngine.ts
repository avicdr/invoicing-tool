import { db, getDeviceId } from '@/db/dexie';
import { getSupabaseClient, isSupabaseConfigured } from '@/lib/supabase';
import { generateUuid } from '@/lib/utils';
import type { SyncOperationType, SyncQueueOperation, SyncStatus } from '@/types/domain';

export type ConnectivitySyncBannerState =
  | 'ONLINE'
  | 'OFFLINE'
  | 'SYNCHRONIZING'
  | 'PENDING_SYNC'
  | 'SYNC_FAILED'
  | 'CONFLICT_REVIEW';

const OPERATION_TO_RPC: Record<SyncOperationType, string | null> = {
  APPROVE_PURCHASE_INVOICE: 'approve_purchase_invoice',
  COMPLETE_SALE: 'complete_sale',
  ADJUST_STOCK: 'adjust_stock',
  RECORD_SUPPLIER_PAYMENT: 'record_supplier_payment',
  RECORD_CUSTOMER_PAYMENT: 'record_customer_payment',
  UPSERT_PRODUCT: null,
  CREATE_EXPENSE: null,
};

/**
 * Enqueues a structured mutation into IndexedDB with a UUID idempotency key.
 * NEVER stores invoice images or binary blobs.
 */
export async function enqueueSyncOperation(
  businessId: string,
  operationType: SyncOperationType,
  payload: Record<string, unknown>,
  operationId = generateUuid(),
): Promise<SyncQueueOperation> {
  const op: SyncQueueOperation = {
    operation_id: operationId,
    business_id: businessId,
    device_id: getDeviceId(),
    operation_type: operationType,
    payload: { ...payload, idempotency_key: operationId, device_id: getDeviceId() },
    created_at: new Date().toISOString(),
    retry_count: 0,
    last_error: null,
    conflict_reason: null,
    sync_status: 'PENDING',
  };
  await db.sync_queue.put(op);
  return op;
}

function isPermanentConflictError(message: string): boolean {
  return (
    message.includes('INSUFFICIENT_STOCK') ||
    message.includes('DUPLICATE_INVOICE') ||
    message.includes('PRICE_OVERRIDE_FORBIDDEN') ||
    message.includes('SUBSCRIPTION_') ||
    message.includes('BUSINESS_SUSPENDED') ||
    message.includes('USER_SUSPENDED') ||
    message.includes('SCAN_QUOTA_EXCEEDED') ||
    message.includes('FORBIDDEN_ROLE') ||
    message.includes('PAYMENT_MISMATCH')
  );
}

export interface SyncBatchSummary {
  processed: number;
  synced: number;
  failed: number;
  conflicts: number;
  quotaBlocked: boolean;
}

/**
 * Replays pending IndexedDB operations to Supabase PostgreSQL in chronological order.
 * Uses UUID idempotency keys so retries never duplicate sales or stock adjustments.
 * Detects multi-device stock conflicts and flags them explicitly for user review.
 */
export async function processSyncQueue(businessId: string): Promise<SyncBatchSummary> {
  const summary: SyncBatchSummary = {
    processed: 0,
    synced: 0,
    failed: 0,
    conflicts: 0,
    quotaBlocked: false,
  };

  if (!isSupabaseConfigured()) {
    return summary;
  }
  const client = getSupabaseClient();
  if (!client) return summary;
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return summary;
  }

  const pendingOps = await db.sync_queue
    .where('business_id')
    .equals(businessId)
    .filter((item) => item.sync_status === 'PENDING' || item.sync_status === 'FAILED')
    .sortBy('created_at');

  for (const op of pendingOps) {
    summary.processed += 1;
    await db.sync_queue.update(op.operation_id, { sync_status: 'SYNCHRONIZING' });

    try {
      const rpcName = OPERATION_TO_RPC[op.operation_type];
      if (rpcName) {
        const { data, error } = await client.rpc(rpcName, { p_payload: op.payload });
        if (error) {
          throw new Error(error.message);
        }

        // Reconcile provisional offline sale receipt ID into canonical server invoice_number
        if (op.operation_type === 'COMPLETE_SALE' && data && typeof data === 'object') {
          const serverRes = data as { invoice_number?: string; sale_id?: string };
          const localSaleId = op.payload.local_sale_id as string | undefined;
          if (localSaleId && serverRes.invoice_number) {
            await db.sales.update(localSaleId, {
              invoice_number: serverRes.invoice_number,
              is_synced_to_server: true,
            });
          }
        }
      } else if (op.operation_type === 'UPSERT_PRODUCT') {
        const { error } = await client.from('products').upsert(op.payload);
        if (error) throw new Error(error.message);
      } else if (op.operation_type === 'CREATE_EXPENSE') {
        const { error } = await client.from('expenses').insert(op.payload);
        if (error) throw new Error(error.message);
      }

      await db.sync_queue.update(op.operation_id, {
        sync_status: 'SYNCED',
        last_error: null,
        conflict_reason: null,
      });
      summary.synced += 1;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown sync error';
      if (isPermanentConflictError(msg)) {
        const isQuota = msg.includes('SCAN_QUOTA_EXCEEDED') || msg.includes('SUBSCRIPTION_');
        if (isQuota) summary.quotaBlocked = true;
        await db.sync_queue.update(op.operation_id, {
          sync_status: 'CONFLICT',
          retry_count: op.retry_count + 1,
          last_error: msg,
          conflict_reason: msg,
        });
        summary.conflicts += 1;
      } else {
        await db.sync_queue.update(op.operation_id, {
          sync_status: 'FAILED',
          retry_count: op.retry_count + 1,
          last_error: msg,
        });
        summary.failed += 1;
      }
    }
  }

  return summary;
}

export async function resolveConflictOperation(
  operationId: string,
  resolution: 'RETRY' | 'DISCARD_AFTER_REVIEW',
): Promise<void> {
  if (resolution === 'RETRY') {
    await db.sync_queue.update(operationId, {
      sync_status: 'PENDING',
      conflict_reason: null,
      last_error: null,
    });
  } else {
    await db.sync_queue.delete(operationId);
  }
}

export async function computeBannerSyncState(
  businessId: string | null,
  isOnline: boolean,
  isSynchronizing: boolean,
): Promise<{ state: ConnectivitySyncBannerState; counts: Record<SyncStatus, number> }> {
  const counts: Record<SyncStatus, number> = {
    PENDING: 0,
    SYNCHRONIZING: 0,
    SYNCED: 0,
    FAILED: 0,
    CONFLICT: 0,
  };

  if (businessId) {
    const ops = await db.sync_queue.where('business_id').equals(businessId).toArray();
    for (const op of ops) {
      counts[op.sync_status] = (counts[op.sync_status] ?? 0) + 1;
    }
  }

  if (counts.CONFLICT > 0) return { state: 'CONFLICT_REVIEW', counts };
  if (isSynchronizing || counts.SYNCHRONIZING > 0) return { state: 'SYNCHRONIZING', counts };
  if (!isOnline) return { state: 'OFFLINE', counts };
  if (counts.FAILED > 0) return { state: 'SYNC_FAILED', counts };
  if (counts.PENDING > 0) return { state: 'PENDING_SYNC', counts };
  return { state: 'ONLINE', counts };
}
