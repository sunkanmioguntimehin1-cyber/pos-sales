"use client";

import { useState } from "react";
import Link from "next/link";
import { useForgotPassword } from "@/lib/hooks";
import { IconMail, IconCheck } from "@/components/ui/Icons";

export default function ForgotPasswordPage() {
  const forgotPassword = useForgotPassword();
  const [email, setEmail] = useState("");
  const [formError, setFormError] = useState("");
  const [submittedEmail, setSubmittedEmail] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");

    const normalizedEmail = email.trim();
    if (!normalizedEmail) {
      setFormError("Please enter your email address");
      return;
    }

    try {
      await forgotPassword.mutateAsync({ email: normalizedEmail });
      setSubmittedEmail(normalizedEmail);
    } catch {
      // Axios interceptor surfaces the error toast.
    }
  };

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

        <h1 className="text-[26px] font-bold tracking-tight">Forgot your password?</h1>
        <p className="mt-1.5 text-[13.5px] text-muted">
          Enter your email address and we&apos;ll send you a link to reset your password.
        </p>

        {submittedEmail ? (
          <div className="mt-8 space-y-5">
            <div
              className="rounded-xl border px-4 py-4 text-[13px]"
              style={{
                backgroundColor: "color-mix(in srgb, var(--primary) 6%, transparent)",
                borderColor: "color-mix(in srgb, var(--primary) 20%, transparent)",
                color: "var(--text)",
              }}
            >
              <div className="flex items-start gap-3">
                <span
                  className="mt-0.5 flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full"
                  style={{ backgroundColor: "color-mix(in srgb, var(--primary) 14%, transparent)", color: "var(--primary)" }}
                >
                  <IconCheck size={13} />
                </span>
                <div>
                  <p className="font-medium">Check your email</p>
                  <p className="mt-1 text-muted">
                    If an account exists for <span className="font-medium text-[var(--text)]">{submittedEmail}</span>, a reset link has been sent.
                    The link expires in 1 hour.
                  </p>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setSubmittedEmail(null)}
                className="btn btn-secondary"
              >
                Use a different email
              </button>
              <Link href="/login" className="btn btn-primary">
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
              <label htmlFor="email" className="form-label">Email address</label>
              <div className="relative">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-subtle">
                  <IconMail size={15} />
                </span>
                <input
                  id="email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="input h-11 pl-10"
                  placeholder="you@example.com"
                  autoComplete="email"
                  autoFocus
                />
              </div>
            </div>

            <button type="submit" disabled={forgotPassword.isPending} className="btn btn-primary btn-lg mt-2 w-full">
              {forgotPassword.isPending ? (
                <>
                  <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                  Sending reset link…
                </>
              ) : (
                "Send reset link"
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
