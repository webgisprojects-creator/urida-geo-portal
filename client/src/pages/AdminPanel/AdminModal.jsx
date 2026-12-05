import React, { useEffect, useRef } from "react";

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

// Shared dialog for the admin panel. Moves focus inside, keeps Tab inside,
// closes on Escape, and gives focus back to the button that opened it.
export default function AdminModal({ title, onClose, closeOnOverlay = true, focusKey, variant, children }) {
  const dialogRef = useRef(null);
  const openerRef = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    openerRef.current = document.activeElement;
    return () => {
      const el = openerRef.current;
      if (el && typeof el.focus === "function" && document.contains(el)) el.focus();
    };
  }, []);

  // Runs on open, and again when the content swaps (focusKey changes).
  useEffect(() => {
    const items = dialogRef.current?.querySelectorAll(FOCUSABLE) || [];
    // Skip the "x" button so typing can start straight away.
    const first = Array.from(items).find((el) => !el.classList.contains("admin-modal-close")) || items[0];
    (first || dialogRef.current)?.focus();
  }, [focusKey]);

  const onKeyDown = (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onCloseRef.current();
      return;
    }
    if (e.key !== "Tab") return;
    const items = Array.from(dialogRef.current?.querySelectorAll(FOCUSABLE) || []);
    if (items.length === 0) {
      e.preventDefault();
      return;
    }
    const firstEl = items[0];
    const lastEl = items[items.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === firstEl || !dialogRef.current.contains(active))) {
      e.preventDefault();
      lastEl.focus();
    } else if (!e.shiftKey && (active === lastEl || !dialogRef.current.contains(active))) {
      e.preventDefault();
      firstEl.focus();
    }
  };

  return (
    <div className={`admin-modal-overlay ${variant === "drawer" ? "is-drawer" : ""}`} onClick={closeOnOverlay ? onClose : undefined}>
      <div
        ref={dialogRef}
        className={`admin-modal ${variant === "drawer" ? "admin-drawer" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="admin-modal-header">
          <h2>{title}</h2>
          <button type="button" className="admin-modal-close" aria-label="Close dialog" onClick={onClose}>
            ×
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
