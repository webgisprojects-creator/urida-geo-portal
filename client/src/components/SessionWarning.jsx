import { useEffect, useState } from "react";
import "./SessionWarning.css";

export const REASON_KEY = "urida:signOutReason";

const REASONS = {
  inactivated: "You were signed out because there was no activity.",
  session_limit_evicted: "You were signed out because this account signed in on another device.",
  revoked_by_admin: "An administrator signed you out.",
  session_expired: "Your session ended. Please sign in again.",
  token_reused: "You were signed out for security: an old copy of your sign-in was used. Please sign in again.",
};

export const signOutMessage = (reason) => REASONS[reason] || null;

const clock = (ms) => {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/* Shown once on the sign-in page after a sign-out the user did not choose. */
export function SignOutNotice() {
  const [message, setMessage] = useState(null);
  useEffect(() => {
    const found = signOutMessage(window.sessionStorage.getItem(REASON_KEY));
    if (found) setMessage(found);
    window.sessionStorage.removeItem(REASON_KEY);
  }, []);

  if (!message) return null;
  return (
    <div className="session-warning" role="status">
      <p>{message}</p>
      <button type="button" onClick={() => setMessage(null)}>Close</button>
    </div>
  );
}

/* warning: null, or { type: "idle" | "ending", left: milliseconds } */
export default function SessionWarning({ warning }) {
  const [closed, setClosed] = useState(false);
  const type = warning?.type;
  useEffect(() => setClosed(false), [type]);

  if (!warning || (closed && type === "ending")) return null;

  return (
    <div className="session-warning" role="alertdialog" aria-labelledby="session-warning-title">
      <div>
        <strong id="session-warning-title">
          {type === "idle" ? "You will be signed out soon" : "Your session is ending"}
        </strong>
        <p>
          {type === "idle"
            ? "No activity detected. Move the mouse or choose Stay signed in."
            : "Save your work now. You will need to sign in again."}{" "}
          <span className="session-warning-time">Time left: {clock(warning.left)}</span>
        </p>
      </div>
      {/* Pressing either button is itself activity, which the timer picks up. */}
      <button type="button" onClick={() => setClosed(true)}>
        {type === "idle" ? "Stay signed in" : "Close"}
      </button>
    </div>
  );
}
