import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { User } from '@supabase/supabase-js';
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  FileSpreadsheet,
  LogOut,
  MailCheck,
  PackagePlus,
  RefreshCw,
  ShieldCheck,
  Store,
} from 'lucide-react';
import {
  getAuthRedirectUrl,
  getSupabaseClient,
  isSupabaseConfigured,
  isSupabaseUserEmailVerified,
} from '@/lib/supabase';
import { db } from '@/db/dexie';
import { createBusinessAccount } from '@/services/authAndBusinessService';
import { useAppStore } from '@/stores/appStore';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SelectNative } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import type { Business, BusinessType } from '@/types/domain';
import { toast } from 'sonner';

type AuthStage = 'checking' | 'auth' | 'verify_email' | 'onboarding' | 'store_created';

interface AuthCallbackParams {
  errorDescription: string | null;
  code: string | null;
  tokenHash: string | null;
  type: string | null;
  hasImplicitTokens: boolean;
}

function extractAuthCallbackParams(search: string, hash: string): AuthCallbackParams {
  const searchParams = new URLSearchParams(search);
  const hashParams = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  const getParam = (key: string) => searchParams.get(key) ?? hashParams.get(key);
  const rawError = getParam('error_description') ?? getParam('error');
  return {
    errorDescription: rawError ? rawError.replace(/\+/g, ' ') : null,
    code: searchParams.get('code'),
    tokenHash: searchParams.get('token_hash'),
    type: getParam('type'),
    hasImplicitTokens: Boolean(hashParams.get('access_token') || hashParams.get('refresh_token')),
  };
}

function isUnverifiedEmailError(err: { message?: string; code?: string } | null | undefined): boolean {
  if (!err) return false;
  if (err.code === 'email_not_confirmed') return true;
  return /email not confirmed|confirm your email/i.test(err.message ?? '');
}

async function syncUserMembershipIfExists(
  client: NonNullable<ReturnType<typeof getSupabaseClient>>,
  userId: string,
): Promise<string | null> {
  const { data: memberships } = await client
    .from('business_members')
    .select('business_id')
    .eq('user_id', userId)
    .eq('is_active', true)
    .limit(1);

  const bizId = (memberships?.[0]?.business_id as string | undefined) ?? null;
  if (!bizId) return null;

  const localBiz = await db.businesses.get(bizId);
  if (!localBiz) {
    const { data: bizRow } = await client
      .from('businesses')
      .select('*')
      .eq('id', bizId)
      .maybeSingle();
    if (bizRow) {
      const row = bizRow as Record<string, unknown>;
      const business: Business = {
        id: String(row.id),
        name: String(row.name ?? 'My Store'),
        business_type: (row.business_type as BusinessType) ?? 'KIRANA_RETAIL',
        owner_id: String(row.owner_id ?? userId),
        owner_name: String(row.owner_name ?? 'Store Owner'),
        phone: (row.phone as string | null) ?? null,
        email: (row.email as string | null) ?? null,
        address: (row.address as string | null) ?? null,
        city: (row.city as string | null) ?? null,
        state: (row.state as string | null) ?? null,
        pincode: (row.pincode as string | null) ?? null,
        gstin: (row.gstin as string | null) ?? null,
        is_gst_registered: Boolean(row.is_gst_registered),
        currency: String(row.currency ?? 'INR'),
        default_language: (row.default_language as Business['default_language']) ?? 'en',
        invoice_prefix: String(row.invoice_prefix ?? 'INV'),
        next_invoice_number: Number(row.next_invoice_number ?? 1),
        upi_vpa: (row.upi_vpa as string | null) ?? null,
        default_receipt_width:
          (row.default_receipt_width as Business['default_receipt_width']) ?? '80mm',
        allow_negative_stock: Boolean(row.allow_negative_stock),
        default_tax_inclusive:
          row.default_tax_inclusive === undefined ? true : Boolean(row.default_tax_inclusive),
        created_at: String(row.created_at ?? new Date().toISOString()),
      };
      await db.businesses.put(business);
    }
  }
  return bizId;
}

export function AuthAndOnboardingPage() {
  const navigate = useNavigate();
  const supabaseConfigured = isSupabaseConfigured();
  const { setActiveBusiness } = useAppStore();

  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signup');
  const [stage, setStage] = useState<AuthStage>(supabaseConfigured ? 'checking' : 'onboarding');
  const stageRef = useRef<AuthStage>(stage);
  stageRef.current = stage;

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [checkingVerification, setCheckingVerification] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [verificationError, setVerificationError] = useState<string | null>(null);
  const [emailJustVerified, setEmailJustVerified] = useState(false);

  // Business Onboarding Form
  const [businessName, setBusinessName] = useState('');
  const [businessType, setBusinessType] = useState<BusinessType>('KIRANA_RETAIL');
  const [ownerName, setOwnerName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [stateName, setStateName] = useState('');
  const [isGstRegistered, setIsGstRegistered] = useState(false);
  const [gstin, setGstin] = useState('');
  const [defaultLanguage, setDefaultLanguage] = useState<'en' | 'hi' | 'en-hi'>('en-hi');
  const [upiVpa, setUpiVpa] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [createdBusinessId, setCreatedBusinessId] = useState<string | null>(null);

  const applyAuthenticatedUser = useCallback(
    async (user: User, options?: { markVerifiedBanner?: boolean }) => {
      const client = getSupabaseClient();
      if (!client) return;

      if (!isSupabaseUserEmailVerified(user)) {
        setPendingEmail(user.email ?? '');
        setStage('verify_email');
        return;
      }

      const existingBizId = await syncUserMembershipIfExists(client, user.id);
      if (existingBizId) {
        setPassword('');
        setActiveBusiness(existingBizId);
        navigate('/dashboard', { replace: true });
        return;
      }

      if (user.email) setEmail(user.email);
      const fullName = user.user_metadata?.full_name;
      if (typeof fullName === 'string' && fullName.trim()) {
        setOwnerName((prev) => prev || fullName.trim());
      }
      setPassword('');
      setPendingEmail(null);
      setVerificationError(null);
      if (options?.markVerifiedBanner) {
        setEmailJustVerified(true);
      }
      setStage('onboarding');
    },
    [navigate, setActiveBusiness],
  );

  // Countdown timer for resending verification emails
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  // Handle verification redirects (?token_hash=, ?code=, #access_token=, errors) and active sessions
  useEffect(() => {
    if (!supabaseConfigured) return;
    const client = getSupabaseClient();
    if (!client) {
      setStage('auth');
      return;
    }

    let cancelled = false;
    const callback = extractAuthCallbackParams(window.location.search, window.location.hash);
    const cameFromVerification = Boolean(
      callback.tokenHash ||
        callback.code ||
        callback.hasImplicitTokens ||
        callback.type === 'signup' ||
        callback.type === 'email',
    );

    const clearUrlAuthParams = () => {
      if (window.location.search || window.location.hash) {
        window.history.replaceState(window.history.state, document.title, window.location.pathname);
      }
    };

    const {
      data: { subscription },
    } = client.auth.onAuthStateChange((event, session) => {
      if (cancelled) return;
      if (
        (event === 'SIGNED_IN' || event === 'USER_UPDATED') &&
        session?.user &&
        (stageRef.current === 'checking' ||
          stageRef.current === 'auth' ||
          stageRef.current === 'verify_email')
      ) {
        void applyAuthenticatedUser(session.user, {
          markVerifiedBanner: cameFromVerification || stageRef.current === 'verify_email',
        });
      }
    });

    async function bootstrapAuth(supabaseClient: NonNullable<typeof client>) {
      try {
        if (callback.errorDescription) {
          clearUrlAuthParams();
          if (!cancelled) {
            setVerificationError(callback.errorDescription);
            toast.error(callback.errorDescription);
            setAuthMode('signin');
            setStage('auth');
          }
          return;
        }

        if (callback.tokenHash) {
          const otpType =
            callback.type === 'email' || callback.type === 'magiclink' || callback.type === 'signup'
              ? callback.type
              : 'signup';
          const { data: otpData, error: otpError } = await supabaseClient.auth.verifyOtp({
            token_hash: callback.tokenHash,
            type: otpType,
          });
          clearUrlAuthParams();
          if (otpError) {
            if (!cancelled) {
              setVerificationError(otpError.message);
              toast.error(otpError.message);
              setAuthMode('signin');
              setStage('auth');
            }
            return;
          }
          if (otpData.user && !cancelled) {
            toast.success('Email verified! Set up your store below to get started.');
            await applyAuthenticatedUser(otpData.user, { markVerifiedBanner: true });
            return;
          }
        }

        // Wait for detectSessionInUrl / session initialization before checking PKCE code or user
        const { data: sessionData } = await supabaseClient.auth.getSession();

        if (!sessionData.session && callback.code) {
          const { data: exchangeData, error: exchangeError } =
            await supabaseClient.auth.exchangeCodeForSession(callback.code);
          clearUrlAuthParams();
          if (exchangeError) {
            if (!cancelled) {
              const msg = /code verifier/i.test(exchangeError.message)
                ? 'Verification opened in a different browser. Please sign in below if your email is verified.'
                : exchangeError.message;
              setVerificationError(msg);
              setAuthMode('signin');
              setStage('auth');
            }
            return;
          }
          if (exchangeData.user && !cancelled) {
            toast.success('Email verified! Set up your store below to get started.');
            await applyAuthenticatedUser(exchangeData.user, { markVerifiedBanner: true });
            return;
          }
        }

        const { data: userData } = await supabaseClient.auth.getUser();
        const activeUser = userData.user ?? sessionData.session?.user ?? null;
        if (activeUser && !cancelled) {
          if (cameFromVerification && isSupabaseUserEmailVerified(activeUser)) {
            clearUrlAuthParams();
            toast.success('Email verified! Set up your store below to get started.');
          }
          await applyAuthenticatedUser(activeUser, { markVerifiedBanner: cameFromVerification });
          return;
        }

        if (!cancelled) {
          setStage('auth');
        }
      } catch (err) {
        if (!cancelled) {
          setVerificationError(err instanceof Error ? err.message : 'Unable to verify session.');
          setStage('auth');
        }
      }
    }

    void bootstrapAuth(client);

    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, [supabaseConfigured, applyAuthenticatedUser]);

  async function handleSupabaseAuth(e: React.FormEvent) {
    e.preventDefault();
    const client = getSupabaseClient();
    if (!client) return;

    const trimmedEmail = email.trim().toLowerCase();
    setAuthBusy(true);
    setVerificationError(null);

    try {
      if (authMode === 'signup') {
        const emailRedirectTo = getAuthRedirectUrl('/auth');
        const { data, error } = await client.auth.signUp({
          email: trimmedEmail,
          password,
          options: {
            emailRedirectTo,
            data: { full_name: ownerName.trim() || trimmedEmail.split('@')[0] },
          },
        });
        if (error) throw error;

        // Supabase returns empty identities when an already-verified email signs up again
        if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
          setAuthMode('signin');
          setVerificationError(
            'An account with this email already exists. Please sign in or check your inbox for the confirmation link.',
          );
          toast.info('Account already exists. Please sign in.');
          return;
        }

        if (data.session && isSupabaseUserEmailVerified(data.user)) {
          await applyAuthenticatedUser(data.user!, { markVerifiedBanner: true });
          return;
        }

        setPendingEmail(trimmedEmail);
        setEmail(trimmedEmail);
        setStage('verify_email');
        toast.success('Verification email sent! Confirm your email before setting up your store.');
      } else {
        const { data, error } = await client.auth.signInWithPassword({
          email: trimmedEmail,
          password,
        });
        if (error) {
          if (isUnverifiedEmailError(error)) {
            setPendingEmail(trimmedEmail);
            setEmail(trimmedEmail);
            setVerificationError(
              'Please verify your email address before setting up your store. Check your inbox or resend the link below.',
            );
            setStage('verify_email');
            return;
          }
          throw error;
        }

        if (data.user) {
          if (!isSupabaseUserEmailVerified(data.user)) {
            setPendingEmail(trimmedEmail);
            setEmail(trimmedEmail);
            setVerificationError('Please verify your email address before continuing.');
            setStage('verify_email');
            return;
          }
          await applyAuthenticatedUser(data.user);
        }
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleResendVerification() {
    const client = getSupabaseClient();
    const targetEmail = (pendingEmail || email).trim().toLowerCase();
    if (!client || !targetEmail) return;

    setResending(true);
    setVerificationError(null);
    try {
      const { error } = await client.auth.resend({
        type: 'signup',
        email: targetEmail,
        options: {
          emailRedirectTo: getAuthRedirectUrl('/auth'),
        },
      });
      if (error) throw error;
      setResendCooldown(60);
      toast.success(`Verification link resent to ${targetEmail}. Please check your inbox and spam folder.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not resend verification email.');
    } finally {
      setResending(false);
    }
  }

  async function handleCheckVerificationStatus() {
    const client = getSupabaseClient();
    const targetEmail = (pendingEmail || email).trim().toLowerCase();
    if (!client) return;

    setCheckingVerification(true);
    setVerificationError(null);
    try {
      const { data: userData } = await client.auth.getUser();
      if (userData.user && isSupabaseUserEmailVerified(userData.user)) {
        toast.success('Email verified! Set up your store below.');
        await applyAuthenticatedUser(userData.user, { markVerifiedBanner: true });
        return;
      }

      if (targetEmail && password) {
        const { data: signInData, error: signInErr } = await client.auth.signInWithPassword({
          email: targetEmail,
          password,
        });
        if (!signInErr && signInData.user && isSupabaseUserEmailVerified(signInData.user)) {
          toast.success('Email verified! Set up your store below.');
          await applyAuthenticatedUser(signInData.user, { markVerifiedBanner: true });
          return;
        }
        if (signInErr && !isUnverifiedEmailError(signInErr)) {
          throw signInErr;
        }
      }

      const msg = password
        ? 'Your email is not verified yet. Open the confirmation link in your email inbox first, or resend it below.'
        : 'Verification not detected in this browser yet. Click the link in your email, or sign in once confirmed.';
      setVerificationError(msg);
      toast.info('Waiting for email verification.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to check verification status.');
    } finally {
      setCheckingVerification(false);
    }
  }

  async function handleSignOut() {
    const client = getSupabaseClient();
    await client?.auth.signOut();
    setActiveBusiness(null);
    setPendingEmail(null);
    setCreatedBusinessId(null);
    setPassword('');
    setVerificationError(null);
    setSetupError(null);
    setEmailJustVerified(false);
    setAuthMode('signin');
    setStage('auth');
  }

  async function handleCreateBusiness(e: React.FormEvent) {
    e.preventDefault();
    if (businessName.trim().length < 2) {
      toast.error('Please enter your business name.');
      return;
    }
    if (isGstRegistered && gstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin.toUpperCase())) {
      toast.error('GSTIN format appears invalid (expected 15-character GSTIN).');
      return;
    }

    setSubmitting(true);
    setSetupError(null);
    try {
      const res = await createBusinessAccount({
        businessName,
        businessType,
        ownerName: ownerName || 'Store Owner',
        phone,
        email,
        address,
        city,
        state: stateName,
        isGstRegistered,
        gstin,
        currency: 'INR',
        defaultLanguage,
        upiVpa,
      });
      setActiveBusiness(res.business.id, res.storeId);
      setCreatedBusinessId(res.business.id);
      setStage('store_created');
      toast.success(`${res.business.name} is ready!`);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to create business.';
      setSetupError(message);
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-4 sm:p-8">
      <div className="max-w-2xl w-full space-y-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <img src="/icons/icon.svg" alt="KhataScan" className="h-10 w-10 rounded-lg" />
            <div>
              <h1 className="text-xl font-bold tracking-tight text-slate-900">KhataScan</h1>
              <p className="text-xs font-semibold text-teal-700">SCAN. VERIFY. SELL.</p>
            </div>
          </div>
          {!supabaseConfigured && (
            <Badge variant="info">Local Device Workspace</Badge>
          )}
        </div>

        {!supabaseConfigured && (
          <div className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-xs text-sky-900 space-y-1">
            <p className="font-semibold">Zero-Cost Local Device Mode Active</p>
            <p>
              Supabase credentials (<code className="font-mono">VITE_SUPABASE_URL</code>,{' '}
              <code className="font-mono">VITE_SUPABASE_ANON_KEY</code>) are not configured yet. You
              can onboard locally and use offline OCR invoice scanning, Excel import, and POS billing
              immediately; connect your free Supabase project anytime to enable multi-device cloud sync
              and Super Admin controls.
            </p>
          </div>
        )}

        {stage === 'checking' ? (
          <Card>
            <CardContent className="py-10 flex flex-col items-center justify-center gap-3 text-center">
              <RefreshCw className="h-6 w-6 animate-spin text-teal-700" />
              <div className="text-sm font-medium text-slate-800">
                Checking account and email verification status...
              </div>
            </CardContent>
          </Card>
        ) : stage === 'auth' ? (
          <Card>
            <CardHeader>
              <CardTitle>{authMode === 'signup' ? 'Create Your Account' : 'Sign In to KhataScan'}</CardTitle>
              <CardDescription>
                {authMode === 'signup'
                  ? 'Register with your email, verify your address, and then set up your store.'
                  : 'Sign in with your verified email address to open your store or finish setup.'}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {verificationError && (
                <div className="mb-4 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-900">
                  <AlertCircle className="h-4 w-4 shrink-0 text-amber-700 mt-0.5" />
                  <span>{verificationError}</span>
                </div>
              )}
              <form onSubmit={handleSupabaseAuth} className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="auth-email">Email Address</Label>
                  <Input
                    id="auth-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="owner@mykirana.in"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="auth-password">Password</Label>
                  <Input
                    id="auth-password"
                    type="password"
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Minimum 6 characters"
                  />
                </div>
                {setupError && (
                  <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-900">
                    <AlertCircle className="h-4 w-4 shrink-0 text-red-700 mt-0.5" />
                    <span>{setupError}</span>
                  </div>
                )}

                <div className="flex items-center justify-between pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setVerificationError(null);
                      setAuthMode((m) => (m === 'signin' ? 'signup' : 'signin'));
                    }}
                    className="text-xs font-semibold text-teal-700 hover:underline"
                  >
                    {authMode === 'signup'
                      ? 'Already registered? Sign in'
                      : 'Need a store account? Create one'}
                  </button>
                  <Button type="submit" disabled={authBusy}>
                    {authBusy
                      ? 'Please wait...'
                      : authMode === 'signup'
                        ? 'Create Account'
                        : 'Sign In'}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>
        ) : stage === 'verify_email' ? (
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2 text-teal-700">
                <MailCheck className="h-5 w-5" />
                <CardTitle>Verify Your Email Address</CardTitle>
              </div>
              <CardDescription>
                One quick step before you create your store and start billing.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="rounded-lg border border-teal-200 bg-teal-50/70 p-4 text-sm text-slate-800 space-y-2">
                <p>
                  We sent a verification link to{' '}
                  <span className="font-semibold text-slate-900">{pendingEmail || email}</span>.
                </p>
                <p className="text-xs text-slate-600">
                  Open the link in your email inbox (check Spam or Promotions if you do not see it).
                  Once verified, you will proceed automatically to create your store.
                </p>
              </div>

              {verificationError && (
                <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-900">
                  <AlertCircle className="h-4 w-4 shrink-0 text-amber-700 mt-0.5" />
                  <span>{verificationError}</span>
                </div>
              )}

              <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
                <Button
                  type="button"
                  onClick={handleCheckVerificationStatus}
                  disabled={checkingVerification}
                  className="sm:flex-1"
                >
                  {checkingVerification ? 'Checking Verification...' : "I've Verified — Continue"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleResendVerification}
                  disabled={resending || resendCooldown > 0}
                >
                  {resending
                    ? 'Sending...'
                    : resendCooldown > 0
                      ? `Resend Email (${resendCooldown}s)`
                      : 'Resend Verification Email'}
                </Button>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setVerificationError(null);
                    setAuthMode('signin');
                    setStage('auth');
                  }}
                  className="font-semibold text-teal-700 hover:underline"
                >
                  Back to Sign In
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPendingEmail(null);
                    setVerificationError(null);
                    setAuthMode('signup');
                    setStage('auth');
                  }}
                  className="text-slate-500 hover:text-slate-800 hover:underline"
                >
                  Use a different email
                </button>
              </div>
            </CardContent>
          </Card>
        ) : stage === 'store_created' || createdBusinessId ? (
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2 text-emerald-700">
                <CheckCircle2 className="h-5 w-5" />
                <CardTitle>Store Setup Complete — Start Adding Stock</CardTitle>
              </div>
              <CardDescription>
                Choose how you want to initialize your inventory right now. You can combine all three anytime.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <button
                  type="button"
                  onClick={() => navigate('/scan-invoice')}
                  className="flex flex-col items-start gap-2 rounded-lg border border-teal-200 bg-teal-50/70 p-4 text-left hover:bg-teal-100/70 transition-colors"
                >
                  <Camera className="h-6 w-6 text-teal-700" />
                  <div className="font-bold text-sm text-slate-900">Scan Purchase Bill</div>
                  <p className="text-xs text-slate-600">
                    Photograph a supplier invoice and extract products locally on your device.
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/inventory?tab=import')}
                  className="flex flex-col items-start gap-2 rounded-lg border border-slate-200 bg-white p-4 text-left hover:bg-slate-50 transition-colors"
                >
                  <FileSpreadsheet className="h-6 w-6 text-amber-600" />
                  <div className="font-bold text-sm text-slate-900">Import Excel / CSV</div>
                  <p className="text-xs text-slate-600">
                    Upload your existing XLSX or CSV product list and opening stock balances.
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/inventory?action=new')}
                  className="flex flex-col items-start gap-2 rounded-lg border border-slate-200 bg-white p-4 text-left hover:bg-slate-50 transition-colors"
                >
                  <PackagePlus className="h-6 w-6 text-slate-700" />
                  <div className="font-bold text-sm text-slate-900">Add Product Manually</div>
                  <p className="text-xs text-slate-600">
                    Create your first product SKU with barcode, GST rate, and selling price.
                  </p>
                </button>
              </div>
              <div className="flex justify-end">
                <Button type="button" variant="outline" onClick={() => navigate('/dashboard')}>
                  Go to Dashboard
                </Button>
              </div>
            </CardContent>
          </Card>
        ) : (
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Store className="h-5 w-5 text-teal-700" />
                  <CardTitle>Set Up Your Business</CardTitle>
                </div>
                {supabaseConfigured && (
                  <button
                    type="button"
                    onClick={handleSignOut}
                    className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-900"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    Sign out
                  </button>
                )}
              </div>
              <CardDescription>
                Only business name is required to start. GSTIN, address, and UPI ID can be updated anytime in Settings.
              </CardDescription>
              {supabaseConfigured && emailJustVerified && (
                <div className="mt-2 flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
                  <span>
                    Email verified ({email}). Create your store profile below to start using KhataScan.
                  </span>
                </div>
              )}
            </CardHeader>
            <CardContent>
              <form onSubmit={handleCreateBusiness} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="biz-name">Business / Shop Name *</Label>
                    <Input
                      id="biz-name"
                      required
                      value={businessName}
                      onChange={(e) => setBusinessName(e.target.value)}
                      placeholder="e.g., Shree Ganesh Supermart"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="biz-type">Business Type</Label>
                    <SelectNative
                      id="biz-type"
                      value={businessType}
                      onChange={(e) => setBusinessType(e.target.value as BusinessType)}
                    >
                      <option value="KIRANA_RETAIL">Kirana / Grocery Store</option>
                      <option value="SUPERMARKET">Supermarket / Mini-Mart</option>
                      <option value="WHOLESALE">Wholesaler / Distributor</option>
                      <option value="PHARMACY">Medical / Pharmacy</option>
                      <option value="GENERAL_STORE">General Store</option>
                      <option value="ELECTRONICS">Electronics / Hardware</option>
                      <option value="OTHER">Other Retail</option>
                    </SelectNative>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="owner-name">Owner Name</Label>
                    <Input
                      id="owner-name"
                      value={ownerName}
                      onChange={(e) => setOwnerName(e.target.value)}
                      placeholder="e.g., Rajesh Sharma"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="biz-phone">Phone / WhatsApp</Label>
                    <Input
                      id="biz-phone"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="98XXXXXXXX"
                    />
                  </div>
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="biz-addr">Shop Address (Optional)</Label>
                    <Input
                      id="biz-addr"
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                      placeholder="Shop No, Market Road"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="biz-city">City</Label>
                    <Input id="biz-city" value={city} onChange={(e) => setCity(e.target.value)} placeholder="Pune" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="biz-state">State</Label>
                    <Input
                      id="biz-state"
                      value={stateName}
                      onChange={(e) => setStateName(e.target.value)}
                      placeholder="Maharashtra"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="biz-lang">OCR & UI Language Preference</Label>
                    <SelectNative
                      id="biz-lang"
                      value={defaultLanguage}
                      onChange={(e) => setDefaultLanguage(e.target.value as 'en' | 'hi' | 'en-hi')}
                    >
                      <option value="en-hi">English + Hindi (Bilingual Bills)</option>
                      <option value="en">English Only</option>
                      <option value="hi">Hindi Only</option>
                    </SelectNative>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="biz-upi">Merchant UPI ID (Optional, for POS QR)</Label>
                    <Input
                      id="biz-upi"
                      value={upiVpa}
                      onChange={(e) => setUpiVpa(e.target.value)}
                      placeholder="store@upi"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5">
                  <div>
                    <div className="text-sm font-semibold text-slate-800">GST Registered Business</div>
                    <div className="text-xs text-slate-500">
                      Enable GST tax invoice breakdowns & GSTIN validation
                    </div>
                  </div>
                  <Switch checked={isGstRegistered} onCheckedChange={setIsGstRegistered} />
                </div>

                {isGstRegistered && (
                  <div className="space-y-1.5">
                    <Label htmlFor="biz-gstin">GSTIN (15-character)</Label>
                    <Input
                      id="biz-gstin"
                      value={gstin}
                      onChange={(e) => setGstin(e.target.value.toUpperCase())}
                      placeholder="27ABCDE1234F1Z5"
                      className="font-mono uppercase"
                      maxLength={15}
                    />
                  </div>
                )}

                {setupError && (
                  <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-900">
                    <AlertCircle className="h-4 w-4 shrink-0 text-red-700 mt-0.5" />
                    <span>{setupError}</span>
                  </div>
                )}

                <div className="flex items-center justify-between pt-2">
                  <div className="flex items-center gap-1.5 text-xs text-slate-500">
                    <ShieldCheck className="h-4 w-4 text-teal-700" />
                    <span>Invoice photos never leave your device</span>
                  </div>
                  <Button type="submit" size="lg" disabled={submitting}>
                    {submitting ? 'Creating Store...' : 'Launch My Store'}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
