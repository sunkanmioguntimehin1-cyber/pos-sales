"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import toast from "react-hot-toast";
import { useResetPassword, useVerifyResetToken } from "@/lib/hooks";
import { IconLock, IconEye } from "@/components/ui/Icons";

function ResetPasswordForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get("token");

  const verify = useVerifyResetToken(token);
  const resetPassword = useResetPassword();

  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [formError, setFormError] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");

    if (!token) {
      setFormError("This reset link is missing a token. Please request a new one.");
      return;
    }
    if (!password || !confirmPassword) {
      setFormError("Please fill in all fields");
      return;
    }
    if (password.length < 6) {
      setFormError("Password must be at least 6 characters");
      return;
    }
    if (password !== confirmPassword) {
      setFormError("Passwords do not match");
      return;
    }

    try {
      await resetPassword.mutateAsync({ token, password });
      toast.success("Password reset successfully. You can now sign in.");
      router.replace("/login");
    } catch {
      // Axios interceptor surfaces the error toast.
    }
  };

  const invalidLink = !token || verify.isError || verify.data?.valid === false;
  const isVerifying = Boolean(token) && verify.isLoading;

  return (
    <div className="flex min-h-screen items-center justify-center px-6 py-12" style={{ backgroundColor: "var(--bg)" }}>
      <div className="animate-fade-up w-full max-w-[420px]">
        <div
          className="mb-6 flex h-12 w-12 items-center justify-center rounded-2xl"
          style={{ background: "linear-gradient(135deg, var(--primary), var(--accent))" }}
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.1" strokeLinecap="round">
            <rect x="2" y="3" width="20" height="14" rx="2" />
            <path d="M8 21h8M12 17v4M6 9h.01M9 9h6" />
          </svg>
        </div>

        <h1 className="text-[26px] font-bold tracking-tight">Set a new password</h1>
        <p className="mt-1.5 text-[13.5px] text-muted">
          Choose a new password for your account. It must be at least 6 characters.
        </p>

        {isVerifying ? (
          <div className="mt-8 flex items-center gap-3 text-[13px] text-muted">
            <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" style={{ color: "var(--primary)" }}>
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
            </svg>
            Checking reset link…
          </div>
        ) : invalidLink ? (
          <div className="mt-8 space-y-5">
            <div
              className="rounded-xl border px-4 py-4 text-[13px]"
              style={{
                backgroundColor: "var(--danger-soft)",
                borderColor: "color-mix(in srgb, var(--danger) 30%, transparent)",
                color: "var(--danger)",
              }}
            >
              <p className="font-medium">This reset link is invalid or has expired.</p>
              <p className="mt-1 opacity-90">
                Reset links expire after 1 hour and can only be used once. Request a new link to continue.
              </p>
            </div>
            <div className="flex items-center gap-3">
              <Link href="/forgot-password" className="btn btn-primary">
                Request a new link
              </Link>
              <Link href="/login" className="btn btn-secondary">
                Back to sign in
              </Link>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-8 space-y-4">
            {formError && (
              <div
                className="animate-fade-in rounded-xl border px-4 py-3 text-[13px]"
                style={{
                  backgroundColor: "var(--danger-soft)",
                  borderColor: "color-mix(in srgb, var(--danger) 30%, transparent)",
                  color: "var(--danger)",
                }}
              >
                {formError}
              </div>
            )}

            <div>
              <label htmlFor="password" className="form-label">New password</label>
              <div className="relative">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-subtle">
                  <IconLock size={15} />
                </span>
                <input
                  id="password"
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="input h-11 pl-10 pr-10"
                  placeholder="Enter a new password"
                  autoComplete="new-password"
                  autoFocus
                  minLength={6}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-subtle transition-colors hover:text-[var(--text)]"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  <IconEye size={15} />
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="confirmPassword" className="form-label">Confirm new password</label>
              <div className="relative">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-subtle">
                  <IconLock size={15} />
                </span>
                <input
                  id="confirmPassword"
                  type={showConfirmPassword ? "text" : "password"}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="input h-11 pl-10 pr-10"
                  placeholder="Re-enter your new password"
                  autoComplete="new-password"
                  minLength={6}
                />
                <button
                  type="button"
                  onClick={() => setShowConfirmPassword((v) => !v)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-subtle transition-colors hover:text-[var(--text)]"
                  aria-label={showConfirmPassword ? "Hide password" : "Show password"}
                >
                  <IconEye size={15} />
                </button>
              </div>
            </div>

            <button type="submit" disabled={resetPassword.isPending} className="btn btn-primary btn-lg mt-2 w-full">
              {resetPassword.isPending ? (
                <>
                  <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                  Resetting password…
                </>
              ) : (
                "Reset password"
              )}
            </button>

            <p className="pt-2 text-center text-[13px] text-muted">
              Remembered your password?{" "}
              <Link href="/login" className="font-semibold" style={{ color: "var(--primary)" }}>
                Sign in
              </Link>
            </p>
          </form>
        )}
      </div>
    </div>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center px-6 py-12" style={{ backgroundColor: "var(--bg)" }}>
          <div className="text-[13px] text-muted">Loading…</div>
        </div>
      }
    >
      <ResetPasswordForm />
    </Suspense>
  );
}
