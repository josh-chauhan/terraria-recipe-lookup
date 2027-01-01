"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

export type User = { email: string };

type Props = {
  google: boolean;
  notice: string;
  onClose: () => void;
  onSignedIn: (user: User) => void;
};

export default function SignInDialog({ google, notice, onClose, onSignedIn }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [creating, setCreating] = useState(false);
  const [message, setMessage] = useState(notice);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    dialogRef.current?.showModal();
  }, []);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSubmitting(true);
    setMessage("");
    try {
      const res = await fetch(creating ? "/api/auth/signup" : "/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: form.get("email"), password: form.get("password") }),
      });
      const body = await res.json();
      if (res.ok) {
        onSignedIn(body.user);
        return;
      }
      setMessage(body.error);
    } catch (error) {
      console.error("Sign-in failed", error);
      setMessage("Couldn’t reach the server. Please try again.");
    }
    setSubmitting(false);
  };

  return (
    <dialog ref={dialogRef} className="sign-in-dialog" aria-labelledby="sign-in-title" onClose={onClose}>
      <h2 id="sign-in-title">{creating ? "Create Account" : "Sign In"}</h2>
      {google && (
        <>
          <a className="account-button" href="/api/auth/google">Continue with Google</a>
          <p className="muted">or use your email</p>
        </>
      )}
      <form onSubmit={submit}>
        <label htmlFor="account-email">Email</label>
        <input id="account-email" name="email" type="email" autoComplete="username" maxLength={254} required />
        <label htmlFor="account-password">Password</label>
        <input
          id="account-password"
          name="password"
          type="password"
          autoComplete={creating ? "new-password" : "current-password"}
          minLength={creating ? 10 : undefined}
          maxLength={256}
          aria-describedby={creating ? "password-hint" : undefined}
          required
        />
        {creating && <p id="password-hint" className="muted">At least 10 characters.</p>}
        <p className="sign-in-message" role="alert">{message}</p>
        <button className="account-button" type="submit" disabled={submitting}>
          {submitting ? "Please wait…" : creating ? "Create Account" : "Sign In"}
        </button>
      </form>
      <div className="sign-in-footer">
        <button
          className="ingredient-lookup"
          type="button"
          onClick={() => {
            setCreating(!creating);
            setMessage("");
          }}
        >
          {creating ? "I already have an account" : "Create an account"}
        </button>
        <button className="ingredient-lookup" type="button" onClick={() => dialogRef.current?.close()}>
          Cancel
        </button>
      </div>
    </dialog>
  );
}
