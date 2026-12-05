import React, { useState } from "react";
import AdminModal from "./AdminModal";
import { NotReady, Skeleton, StateBox, timeText, useAdminData } from "./adminUi";

function Toggle({ on, onChange, label, disabled }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      className={`switch ${on ? "switch-on" : ""}`}
      onClick={() => onChange(!on)}
    >
      <span className="switch-knob" aria-hidden="true" />
      <span className="switch-text">{on ? "On" : "Off"}</span>
    </button>
  );
}

function Row({ title, help, info, children, risky }) {
  return (
    <div className={`setting-row ${risky ? "setting-risky" : ""}`}>
      <div className="setting-text">
        <strong>{title}</strong>
        <span className="setting-help">{help}</span>
        {info && <span className="muted">Last changed by {info.by}, {timeText(info.at)}</span>}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  );
}

export default function SettingsSection() {
  const [state, reload, setState] = useAdminData("/api/admin/settings");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(null);
  const [message, setMessage] = useState(null);

  const settings = state.data?.settings;
  const save = async (key, value) => {
    setBusy(key);
    setError("");
    try {
      const res = await fetch(`/api/admin/settings/${key}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value }),
      });
      if (!res.ok) throw new Error("bad");
      const data = await res.json();
      setState((s) => ({ ...s, data: { settings: { ...s.data.settings, [key]: data.setting } } }));
      return true;
    } catch {
      setError("The change was not saved. Nothing was changed. Please try again.");
      return false;
    } finally {
      setBusy("");
    }
  };

  if (state.status === "loading" && !settings) return <section className="panel"><h2>Settings</h2><Skeleton rows={5} label="Loading settings..." /></section>;
  if (state.status === "missing") return <section className="panel"><h2>Settings</h2><NotReady what="Settings" /></section>;
  if (!settings) {
    return (
      <section className="panel">
        <h2>Settings</h2>
        <StateBox tone="error" title="Could not load settings" onRetry={reload}>Check your connection and try again.</StateBox>
      </section>
    );
  }
  const banner = settings.maintenance_banner;
  const bannerText = message ?? banner.value.message;
  const cities = settings.city_visibility.value;

  return (
    <section className="panel settings">
      <h2>Settings</h2>
      <p className="muted">Every change is saved in the activity log with your name and the time.</p>
      {error && <div className="admin-error" role="alert">{error}</div>}

      <Row
        risky
        title="Allow new sign-ins"
        help="Turn this off in an emergency. People who are already signed in stay in. Admins can always sign in."
        info={settings.allow_signins}
      >
        <Toggle
          label="Allow new sign-ins"
          on={settings.allow_signins.value}
          disabled={busy === "allow_signins"}
          onChange={(next) => (next ? save("allow_signins", true) : setConfirm("allow_signins"))}
        />
      </Row>

      <Row title="Maintenance banner" help="Shows a notice at the top of the portal for everyone." info={banner}>
        <Toggle
          label="Maintenance banner"
          on={banner.value.on}
          disabled={busy === "maintenance_banner"}
          onChange={(next) => save("maintenance_banner", { ...banner.value, on: next })}
        />
      </Row>
      <div className="setting-sub">
        <label className="field">
          Banner message
          <input value={bannerText} maxLength={160} onChange={(e) => setMessage(e.target.value)} />
        </label>
        <button
          type="button"
          className="secondary-btn"
          disabled={message === null || message === banner.value.message || busy === "maintenance_banner"}
          onClick={async () => {
            if (await save("maintenance_banner", { ...banner.value, message })) setMessage(null);
          }}
        >
          Save message
        </button>
      </div>

      <Row title="Cities shown on the home page" help="Turn a city off to hide it from the home page. Its data is not deleted." info={settings.city_visibility}>
        <span className="muted">{Object.values(cities).filter(Boolean).length} of {Object.keys(cities).length} shown</span>
      </Row>
      <div className="city-grid">
        {Object.entries(cities).map(([city, shown]) => (
          <div key={city} className="city-toggle">
            <span>{city}</span>
            <Toggle
              label={`Show ${city}`}
              on={shown}
              disabled={busy === "city_visibility"}
              onChange={(next) => save("city_visibility", { ...cities, [city]: next })}
            />
          </div>
        ))}
      </div>

      <Row title="Map tile warmer" help="Prepares map tiles in the background so maps open faster. Turn off if the server feels slow." info={settings.tile_warmer}>
        <Toggle label="Map tile warmer" on={settings.tile_warmer.value} disabled={busy === "tile_warmer"} onChange={(next) => save("tile_warmer", next)} />
      </Row>

      <Row title="Sign out after being idle" help="How long a person can sit without clicking before they are signed out." info={settings.idle_timeout}>
        <select
          aria-label="Sign out after being idle"
          value={settings.idle_timeout.value}
          disabled={busy === "idle_timeout"}
          onChange={(e) => save("idle_timeout", Number(e.target.value))}
        >
          <option value={15}>15 minutes</option>
          <option value={30}>30 minutes</option>
          <option value={60}>60 minutes</option>
        </select>
      </Row>

      {confirm === "allow_signins" && (
        <AdminModal title="Stop new sign-ins?" onClose={() => setConfirm(null)}>
          <div className="admin-form admin-form-single">
            <div className="admin-form-error">
              Nobody except admins will be able to sign in until you turn this back on.
            </div>
            <div className="admin-form-actions">
              <button type="button" className="secondary-btn" onClick={() => setConfirm(null)}>Cancel</button>
              <button
                type="button"
                className="danger-solid"
                onClick={async () => {
                  await save("allow_signins", false);
                  setConfirm(null);
                }}
              >
                Stop new sign-ins
              </button>
            </div>
          </div>
        </AdminModal>
      )}
    </section>
  );
}
