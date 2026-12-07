import { db } from '@/db/dexie';
import { getSupabaseClient, isSupabaseConfigured, isSupabaseUserEmailVerified } from '@/lib/supabase';
import { generateUuid } from '@/lib/utils';
import {
  createDefaultLocalDeviceEntitlement,
  resolveBusinessEntitlements,
} from '@/services/entitlementService';
import type { Business, BusinessType } from '@/types/domain';

export interface OnboardingBusinessInput {
  businessName: string;
  businessType: BusinessType;
  ownerName: string;
  phone?: string;
  email?: string;
  address?: string;
  city?: string;
  state?: string;
  pincode?: string;
  gstin?: string;
  isGstRegistered: boolean;
  currency: string;
  defaultLanguage: 'en' | 'hi' | 'en-hi';
  upiVpa?: string;
}

export async function getActiveSessionUser(): Promise<{
  id: string;
  email: string | null;
  fullName: string | null;
  emailVerified: boolean;
} | null> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) return null;
  const { data } = await client.auth.getUser();
  if (!data.user) return null;
  return {
    id: data.user.id,
    email: data.user.email ?? null,
    fullName: (data.user.user_metadata?.full_name as string | undefined) ?? null,
    emailVerified: isSupabaseUserEmailVerified(data.user),
  };
}

export async function createBusinessAccount(input: OnboardingBusinessInput): Promise<{
  business: Business;
  storeId: string;
}> {
  const client = getSupabaseClient();
  const now = new Date().toISOString();

  if (client && isSupabaseConfigured()) {
    const { data: userData } = await client.auth.getUser();
    if (!userData.user) {
      throw new Error('Please sign in before creating a business.');
    }
    if (!isSupabaseUserEmailVerified(userData.user)) {
      throw new Error('Please verify your email address before creating a store.');
    }
    const { data, error } = await client.rpc('create_business_with_owner', {
      p_payload: {
        name: input.businessName,
        business_type: input.businessType,
        owner_name: input.ownerName,
        phone: input.phone ?? '',
        email: input.email ?? userData.user.email ?? '',
        address: input.address ?? '',
        city: input.city ?? '',
        state: input.state ?? '',
        pincode: input.pincode ?? '',
        gstin: input.isGstRegistered ? (input.gstin ?? '').toUpperCase() : '',
        is_gst_registered: input.isGstRegistered,
        currency: input.currency || 'INR',
        default_language: input.defaultLanguage || 'en',
        upi_vpa: input.upiVpa ?? '',
      },
    });
    if (error) {
      if (/create_business_with_owner|schema cache|PGRST202/i.test(error.message)) {
        throw new Error(
          'Supabase database setup is incomplete: run supabase/full_setup.sql (or migrations 0001–0006) in your Supabase Dashboard SQL Editor to install create_business_with_owner and reload the schema cache.',
        );
      }
      if (/AUTH_OR_ACCOUNT_INVALID/i.test(error.message)) {
        throw new Error('Your user account is unavailable or suspended. Please contact support.');
      }
      throw new Error(error.message);
    }
    const res = data as { business_id: string; store_id: string };
    const business: Business = {
      id: res.business_id,
      name: input.businessName.trim(),
      business_type: input.businessType,
      owner_id: userData.user.id,
      owner_name: input.ownerName,
      phone: input.phone || null,
      email: input.email || userData.user.email || null,
      address: input.address || null,
      city: input.city || null,
      state: input.state || null,
      pincode: input.pincode || null,
      gstin: input.isGstRegistered && input.gstin ? input.gstin.toUpperCase() : null,
      is_gst_registered: input.isGstRegistered,
      currency: input.currency || 'INR',
      default_language: input.defaultLanguage,
      invoice_prefix: 'INV',
      next_invoice_number: 1,
      upi_vpa: input.upiVpa || null,
      default_receipt_width: '80mm',
      allow_negative_stock: false,
      default_tax_inclusive: true,
      created_at: now,
    };
    await db.businesses.put(business);
    await resolveBusinessEntitlements(business.id);
    return { business, storeId: res.store_id };
  }

  // Local-device IndexedDB mode when Supabase environment variables are not configured yet
  const businessId = generateUuid();
  const storeId = `store-${businessId.slice(0, 8)}`;
  const business: Business = {
    id: businessId,
    name: input.businessName.trim(),
    business_type: input.businessType,
    owner_id: 'local-owner',
    owner_name: input.ownerName.trim(),
    phone: input.phone?.trim() || null,
    email: input.email?.trim() || null,
    address: input.address?.trim() || null,
    city: input.city?.trim() || null,
    state: input.state?.trim() || null,
    pincode: input.pincode?.trim() || null,
    gstin: input.isGstRegistered && input.gstin ? input.gstin.trim().toUpperCase() : null,
    is_gst_registered: input.isGstRegistered,
    currency: input.currency || 'INR',
    default_language: input.defaultLanguage || 'en',
    invoice_prefix: 'INV',
    next_invoice_number: 1,
    upi_vpa: input.upiVpa?.trim() || null,
    default_receipt_width: '80mm',
    allow_negative_stock: false,
    default_tax_inclusive: true,
    created_at: now,
  };

  await db.businesses.put(business);
  await db.entitlements_cache.put(createDefaultLocalDeviceEntitlement(businessId));
  return { business, storeId };
}
