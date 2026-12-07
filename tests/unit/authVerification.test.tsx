// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://khatascan-inventory-pos.vercel.app/auth" }
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const authMocks = vi.hoisted(() => ({
  configured: true,
  signUp: vi.fn(),
  signInWithPassword: vi.fn(),
  resend: vi.fn(),
  getSession: vi.fn(),
  getUser: vi.fn(),
  verifyOtp: vi.fn(),
  exchangeCodeForSession: vi.fn(),
  signOut: vi.fn(),
  onAuthStateChange: vi.fn(),
  from: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('@/lib/supabase', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/supabase')>();
  return {
    ...actual,
    isSupabaseConfigured: () => authMocks.configured,
    getSupabaseClient: () =>
      authMocks.configured
        ? {
            auth: {
              signUp: authMocks.signUp,
              signInWithPassword: authMocks.signInWithPassword,
              resend: authMocks.resend,
              getSession: authMocks.getSession,
              getUser: authMocks.getUser,
              verifyOtp: authMocks.verifyOtp,
              exchangeCodeForSession: authMocks.exchangeCodeForSession,
              signOut: authMocks.signOut,
              onAuthStateChange: authMocks.onAuthStateChange,
            },
            from: authMocks.from,
            rpc: authMocks.rpc,
          }
        : null,
  };
});

import { getAuthRedirectUrl, isSupabaseUserEmailVerified } from '@/lib/supabase';
import { App } from '@/App';
import { AuthAndOnboardingPage } from '@/pages/AuthAndOnboardingPage';
import { createBusinessAccount } from '@/services/authAndBusinessService';
import { useAppStore } from '@/stores/appStore';

function mockMembershipQuery(memberships: Array<{ business_id: string }>, businessRow?: Record<string, unknown>) {
  authMocks.from.mockImplementation((table: string) => {
    if (table === 'business_members') {
      return {
        select: () => ({
          eq: () => ({
            eq: () => ({
              limit: async () => ({ data: memberships, error: null }),
            }),
          }),
        }),
      };
    }
    return {
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: businessRow ?? null, error: null }),
        }),
      }),
    };
  });
}

describe('Email verification flow & auth redirect URLs', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    authMocks.configured = true;
    useAppStore.getState().setActiveBusiness(null);
    window.history.replaceState({}, '', '/auth');

    authMocks.onAuthStateChange.mockReturnValue({
      data: { subscription: { unsubscribe: vi.fn() } },
    });
    authMocks.getSession.mockResolvedValue({ data: { session: null }, error: null });
    authMocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    authMocks.signOut.mockResolvedValue({ error: null });
    mockMembershipQuery([]);
  });

  it('builds auth redirect URLs against the active app origin rather than localhost:3000', () => {
    expect(getAuthRedirectUrl('/auth')).toBe('https://khatascan-inventory-pos.vercel.app/auth');
    expect(getAuthRedirectUrl('auth')).toBe('https://khatascan-inventory-pos.vercel.app/auth');
    expect(isSupabaseUserEmailVerified(null)).toBe(false);
    expect(isSupabaseUserEmailVerified({ email_confirmed_at: null })).toBe(false);
    expect(isSupabaseUserEmailVerified({ email_confirmed_at: '2026-12-03T10:00:00Z' })).toBe(true);
  });

  it('prompts user to verify email after registration and blocks store creation until verified', async () => {
    authMocks.signUp.mockResolvedValue({
      data: {
        user: {
          id: 'user-1',
          email: 'owner@mykirana.in',
          email_confirmed_at: null,
          identities: [{ id: 'ident-1' }],
        },
        session: null,
      },
      error: null,
    });
    authMocks.resend.mockResolvedValue({ data: {}, error: null });

    render(
      <MemoryRouter initialEntries={['/auth']}>
        <AuthAndOnboardingPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Create Your Account')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('Email Address'), {
      target: { value: 'owner@mykirana.in' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'StrongPass123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Account' }));

    await waitFor(() => {
      expect(screen.getByText('Verify Your Email Address')).toBeInTheDocument();
    });

    expect(authMocks.signUp).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'owner@mykirana.in',
        options: expect.objectContaining({
          emailRedirectTo: 'https://khatascan-inventory-pos.vercel.app/auth',
        }),
      }),
    );
    expect(screen.getByText('owner@mykirana.in')).toBeInTheDocument();
    expect(screen.queryByText('Set Up Your Business')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Resend Verification Email' }));
    await waitFor(() => {
      expect(authMocks.resend).toHaveBeenCalledWith({
        type: 'signup',
        email: 'owner@mykirana.in',
        options: {
          emailRedirectTo: 'https://khatascan-inventory-pos.vercel.app/auth',
        },
      });
    });
  });

  it('routes unverified sign-in attempts back to email verification prompt', async () => {
    authMocks.signInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: { message: 'Email not confirmed', code: 'email_not_confirmed' },
    });

    render(
      <MemoryRouter initialEntries={['/auth']}>
        <AuthAndOnboardingPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Create Your Account')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Already registered\? Sign in/i }));
    fireEvent.change(screen.getByLabelText('Email Address'), {
      target: { value: 'unverified@mykirana.in' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'StrongPass123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

    await waitFor(() => {
      expect(screen.getByText('Verify Your Email Address')).toBeInTheDocument();
    });
    expect(screen.queryByText('Set Up Your Business')).not.toBeInTheDocument();
  });

  it('unlocks store creation after email verification redirect and navigates to dashboard if store already exists', async () => {
    window.history.replaceState({}, '', '/auth#access_token=abc&refresh_token=def&type=signup');
    const verifiedUser = {
      id: 'user-verified-1',
      email: 'verified@mykirana.in',
      email_confirmed_at: '2026-12-03T11:00:00Z',
      user_metadata: { full_name: 'Ramesh Kirana' },
    };
    authMocks.getSession.mockResolvedValue({
      data: { session: { user: verifiedUser } },
      error: null,
    });
    authMocks.getUser.mockResolvedValue({
      data: { user: verifiedUser },
      error: null,
    });
    mockMembershipQuery([]);

    const { unmount } = render(
      <MemoryRouter initialEntries={['/auth']}>
        <AuthAndOnboardingPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Set Up Your Business')).toBeInTheDocument();
    });
    expect(screen.getByText(/Email verified \(verified@mykirana\.in\)/i)).toBeInTheDocument();
    expect((screen.getByLabelText('Owner Name') as HTMLInputElement).value).toBe('Ramesh Kirana');
    unmount();

    // Returning verified user who already has a store routes straight to /dashboard
    mockMembershipQuery([{ business_id: 'biz-existing-1' }], {
      id: 'biz-existing-1',
      name: 'Verified Mart',
      business_type: 'KIRANA_RETAIL',
      owner_id: 'user-verified-1',
      owner_name: 'Ramesh Kirana',
      currency: 'INR',
      default_language: 'en',
      invoice_prefix: 'INV',
      next_invoice_number: 1,
      default_receipt_width: '80mm',
      allow_negative_stock: false,
      default_tax_inclusive: true,
      is_gst_registered: false,
      created_at: '2026-12-03T11:00:00Z',
    });

    render(
      <MemoryRouter initialEntries={['/auth']}>
        <Routes>
          <Route path="/auth" element={<AuthAndOnboardingPage />} />
          <Route path="/dashboard" element={<div>Dashboard Ready</div>} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Dashboard Ready')).toBeInTheDocument();
    });
  });

  it('rejects createBusinessAccount in Supabase mode when email is not confirmed', async () => {
    authMocks.getUser.mockResolvedValue({
      data: {
        user: {
          id: 'user-unconfirmed',
          email: 'pending@mykirana.in',
          email_confirmed_at: null,
        },
      },
      error: null,
    });

    await expect(
      createBusinessAccount({
        businessName: 'Test Store',
        businessType: 'KIRANA_RETAIL',
        ownerName: 'Test Owner',
        isGstRegistered: false,
        currency: 'INR',
        defaultLanguage: 'en',
      }),
    ).rejects.toThrow(/verify your email/i);
  });

  it('preserves verification token_hash parameters when Supabase falls back to root / URL', async () => {
    window.history.replaceState({}, '', '/?token_hash=otp-token-999&type=signup');
    const verifiedUser = {
      id: 'user-root-fallback',
      email: 'rootverify@mykirana.in',
      email_confirmed_at: '2026-12-03T11:30:00Z',
      user_metadata: { full_name: 'Suresh Kirana' },
    };
    authMocks.verifyOtp.mockResolvedValue({
      data: { user: verifiedUser, session: { user: verifiedUser } },
      error: null,
    });
    mockMembershipQuery([]);

    render(<App />);

    await waitFor(() => {
      expect(authMocks.verifyOtp).toHaveBeenCalledWith({
        token_hash: 'otp-token-999',
        type: 'signup',
      });
    });

    await waitFor(() => {
      expect(screen.getByText('Set Up Your Business')).toBeInTheDocument();
    });
    expect(window.location.pathname).toBe('/auth');
    expect(window.location.search).toBe('');
  });

  it('turns missing create_business_with_owner schema cache RPC into an actionable setup error', async () => {
    authMocks.getUser.mockResolvedValue({
      data: {
        user: {
          id: 'user-verified-no-migrations',
          email: 'owner@mykirana.in',
          email_confirmed_at: '2026-12-03T12:00:00Z',
        },
      },
      error: null,
    });
    authMocks.rpc.mockResolvedValue({
      data: null,
      error: {
        message: 'Could not find the function public.create_business_with_owner(p_payload) in the schema cache',
        code: 'PGRST202',
      },
    });

    await expect(
      createBusinessAccount({
        businessName: 'Shree Kirana',
        businessType: 'KIRANA_RETAIL',
        ownerName: 'Mahesh',
        isGstRegistered: false,
        currency: 'INR',
        defaultLanguage: 'en',
      }),
    ).rejects.toThrow(/supabase\/full_setup\.sql/i);
  });
});
