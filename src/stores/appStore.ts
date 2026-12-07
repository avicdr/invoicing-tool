import { create } from 'zustand';
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware';
import type { BusinessEntitlement, PaymentMethod } from '@/types/domain';
import type { ConnectivitySyncBannerState } from '@/services/syncEngine';

const noopMemoryStorage: StateStorage = {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
};

export interface PosCartItem {
  lineId: string;
  product_id: string | null;
  item_name: string;
  hsn_code: string | null;
  quantity: number;
  unit: string;
  unit_price: number;
  original_price: number;
  discount_amount: number;
  tax_rate: number;
  available_stock: number | null;
}

export interface PosDraftCart {
  cartId: string;
  label: string;
  customer_id: string | null;
  customer_name: string | null;
  is_tax_inclusive: boolean;
  bill_discount_amount: number;
  items: PosCartItem[];
  payments: Array<{
    payment_method: PaymentMethod;
    amount: number;
    reference_no?: string;
    upi_confirmed_manually?: boolean;
  }>;
  updated_at: string;
}

function createEmptyCart(label = 'Bill #1'): PosDraftCart {
  return {
    cartId: `cart-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    label,
    customer_id: null,
    customer_name: null,
    is_tax_inclusive: true,
    bill_discount_amount: 0,
    items: [],
    payments: [],
    updated_at: new Date().toISOString(),
  };
}

interface AppState {
  activeBusinessId: string | null;
  activeStoreId: string | null;
  entitlement: BusinessEntitlement | null;
  syncState: ConnectivitySyncBannerState;
  pendingSyncCount: number;
  conflictCount: number;
  draftCarts: PosDraftCart[];
  activeCartId: string;

  setActiveBusiness: (businessId: string | null, storeId?: string | null) => void;
  setEntitlement: (entitlement: BusinessEntitlement | null) => void;
  setSyncIndicators: (state: ConnectivitySyncBannerState, pending: number, conflicts: number) => void;

  // POS cart actions (zero invoice image data ever stored here)
  addCartTab: (label?: string) => void;
  switchCartTab: (cartId: string) => void;
  updateActiveCart: (updater: (cart: PosDraftCart) => PosDraftCart) => void;
  clearActiveCart: () => void;
  removeCartTab: (cartId: string) => void;
}

const initialCart = createEmptyCart('Bill #1');

export const useAppStore = create<AppState>()(
  persist(
    (set) => ({
      activeBusinessId: null,
      activeStoreId: null,
      entitlement: null,
      syncState: typeof navigator !== 'undefined' && !navigator.onLine ? 'OFFLINE' : 'ONLINE',
      pendingSyncCount: 0,
      conflictCount: 0,
      draftCarts: [initialCart],
      activeCartId: initialCart.cartId,

      setActiveBusiness: (activeBusinessId, activeStoreId = null) =>
        set((state) => ({
          activeBusinessId,
          activeStoreId: activeStoreId ?? state.activeStoreId,
        })),

      setEntitlement: (entitlement) => set({ entitlement }),

      setSyncIndicators: (syncState, pendingSyncCount, conflictCount) =>
        set({ syncState, pendingSyncCount, conflictCount }),

      addCartTab: (label) =>
        set((state) => {
          const next = createEmptyCart(label ?? `Bill #${state.draftCarts.length + 1}`);
          return {
            draftCarts: [...state.draftCarts, next],
            activeCartId: next.cartId,
          };
        }),

      switchCartTab: (activeCartId) => set({ activeCartId }),

      updateActiveCart: (updater) =>
        set((state) => ({
          draftCarts: state.draftCarts.map((c) =>
            c.cartId === state.activeCartId
              ? { ...updater(c), updated_at: new Date().toISOString() }
              : c,
          ),
        })),

      clearActiveCart: () =>
        set((state) => {
          const fresh = createEmptyCart('Bill #1');
          const remaining = state.draftCarts.filter((c) => c.cartId !== state.activeCartId);
          if (remaining.length === 0) {
            return { draftCarts: [fresh], activeCartId: fresh.cartId };
          }
          return { draftCarts: remaining, activeCartId: remaining[0].cartId };
        }),

      removeCartTab: (cartId) =>
        set((state) => {
          const remaining = state.draftCarts.filter((c) => c.cartId !== cartId);
          if (remaining.length === 0) {
            const fresh = createEmptyCart('Bill #1');
            return { draftCarts: [fresh], activeCartId: fresh.cartId };
          }
          const nextActive =
            state.activeCartId === cartId ? remaining[0].cartId : state.activeCartId;
          return { draftCarts: remaining, activeCartId: nextActive };
        }),
    }),
    {
      name: 'khatascan-app-state-v1',
      storage: createJSONStorage(() =>
        typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function'
          ? window.localStorage
          : noopMemoryStorage,
      ),
      partialize: (state) => ({
        activeBusinessId: state.activeBusinessId,
        activeStoreId: state.activeStoreId,
        draftCarts: state.draftCarts,
        activeCartId: state.activeCartId,
      }),
    },
  ),
);
