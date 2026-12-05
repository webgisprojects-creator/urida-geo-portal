/* Login and session bootstrap for URIDA portal users. */
import React, { useState, useEffect, useRef } from "react";
import "./LoginPage.css";

const cmYogi = require("../../assets/Login/CM-Yogi-PNG.png");
// The client's CM Grids photos, one per file, in showcase order.
// Landscape pictures get a wide frame.
const WIDE_PHOTOS = [5, 12, 13, 14];
const SIGN_PHOTO = 4;
const MURAL_PHOTO = 5;

// Speed of the photo strip while it is hovered or after a tap.
const FAST = 3;
// Changing the playback rate keeps the strip where it is; changing the CSS
// duration would make it jump.
function setShowcaseSpeed(showcase, rate) {
  showcase.dataset.fast = rate > 1 ? "1" : "";
  const track = showcase.querySelector(".showcase-track");
  track.getAnimations?.().forEach((animation) => animation.updatePlaybackRate(rate));
}
const workPhotos = [4, 12, 2, 5, 1, 14, 9, 13, 15, 7, 16, 6].map((n) =>
  ({
    src: require(`../../assets/Login/work/cm-grids-${n}.jpg`),
    frame: [
      WIDE_PHOTOS.includes(n) && "is-wide",
      n === SIGN_PHOTO && "is-sign",
      n === MURAL_PHOTO && "is-mural",
    ].filter(Boolean).join(" "),
  })
);
const minister1 = require("../../assets/Login/portraits/arvind-sharma.jpg");
const minister2 = require("../../assets/Login/portraits/rakesh-rathor.jpg");
const secretary = require("../../assets/Login/portraits/p-guruprasad.jpg");
const ceo = require("../../assets/Login/portraits/mahendra-singh.jpg");

// Original Monolithic Banners
const uridaMark = require("../../assets/Login/urida_mark.png");
const upEmblem = require("../../assets/Login/up_emblem.png");
const rsacMark = require("../../assets/Login/rsac_mark.png");

// Small, readable build marker in the footer corner.
const APP_VERSION = "26.7.10";

const API_BASE_URL = "/api/auth";

export default function LoginPage() {
  const [showLogin, setShowLogin] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [captcha, setCaptcha] = useState("");
  const [captchaImage, setCaptchaImage] = useState("");
  const [captchaLoading, setCaptchaLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [messageType, setMessageType] = useState("error");
  const [loading, setLoading] = useState(false);


  // Phones: tell each photo its distance from the middle of the strip (-1 to 1)
  // so the stylesheet can bring the centre one into focus.
  useEffect(() => {
    if (!window.matchMedia) return undefined;
    const phone = window.matchMedia(
      "(max-width: 640px) and (prefers-reduced-motion: no-preference)"
    );
    let frame = 0;
    const update = () => {
      const showcase = document.querySelector(".showcase");
      const track = showcase?.querySelector(".showcase-track");
      if (!track) return;
      const view = showcase.getBoundingClientRect();
      const start = track.getBoundingClientRect().left;
      const first = track.firstElementChild.offsetLeft;
      const middle = view.left + view.width / 2;
      for (const img of track.children) {
        const centre = start + img.offsetLeft - first + img.offsetWidth / 2;
        const d = Math.max(-1, Math.min(1, (centre - middle) / img.offsetWidth));
        img.style.setProperty("--d", d.toFixed(3));
        img.style.setProperty("--a", Math.abs(d).toFixed(3));
      }
      frame = requestAnimationFrame(update);
    };
    const toggle = () => {
      cancelAnimationFrame(frame);
      if (phone.matches) frame = requestAnimationFrame(update);
    };
    toggle();
    phone.addEventListener("change", toggle);
    return () => {
      cancelAnimationFrame(frame);
      phone.removeEventListener("change", toggle);
    };
  }, []);

  const closeLoginModal = () => {
    setShowLogin(false);
    stopCaptchaAudio();
  };

  // The server speaks the CAPTCHA; the page never receives its text.
  const captchaAudioRef = useRef(null);
  const stopCaptchaAudio = () => {
    captchaAudioRef.current?.pause();
    captchaAudioRef.current = null;
  };
  const handleCaptchaAudio = () => {
    if (!captchaImage) return;
    stopCaptchaAudio();
    captchaAudioRef.current = new Audio(`${API_BASE_URL}/captcha/audio?t=${Date.now()}`);
    captchaAudioRef.current.play().catch(() => {});
  };

  const loadCaptcha = async () => {
    setCaptchaLoading(true);
    // Stop any in-flight speech referencing the captcha that's about to be
    // replaced — otherwise a refresh mid-utterance keeps speaking the old
    // (now invalid) characters.
    stopCaptchaAudio();
    try {
      const response = await fetch(`${API_BASE_URL}/captcha`, { credentials: "include" });
      const data = await response.json().catch(() => ({}));
      setCaptchaImage(String(data?.captcha?.image || ""));
      setCaptcha("");
    } catch {
      setCaptchaImage("");
    } finally {
      setCaptchaLoading(false);
    }
  };

  useEffect(() => {
    const push = () => {
      window.history.pushState({ portal_lock: true }, "", window.location.href);
    };

    push();
    const onPopState = () => {
      push();
    };

    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("popstate", onPopState);
    };
  }, []);

  useEffect(() => {
    const rootEl = document.getElementById("root");
    document.body.classList.add("login-page");
    document.documentElement.classList.add("login-page");
    if (rootEl) {
      rootEl.classList.add("login-page");
    }
    return () => {
      document.body.classList.remove("login-page");
      document.documentElement.classList.remove("login-page");
      if (rootEl) {
        rootEl.classList.remove("login-page");
      }
    };
  }, []);

  useEffect(() => {
    if (showLogin) {
      loadCaptcha();
    }
  }, [showLogin]);

  useEffect(() => {
    if (!showLogin) return undefined;

    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        closeLoginModal();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [showLogin]);

  const handleLogin = async (e) => {
    e.preventDefault();
    setLoading(true);
    setMessage("");
    setMessageType("error");

    // Passed straight through to the backend, which uses it to confirm a
    // shared field-task account (e.g. "chainage") is actually being used as
    // part of a KMC/iGile redirect and not typed into this form directly —
    // see authController.js's login() for the actual gate.
    const redirectContext = new URLSearchParams(window.location.search).get("redirect");

    try {
      const response = await fetch(`${API_BASE_URL}/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ username, password, captcha, redirect: redirectContext }),
      });

      const loginData = await response.json().catch(() => ({}));

      if (!response.ok) {
        // Backend already sends the exact user-facing wording (invalid
        // credentials / incorrect captcha / account locked) — never a raw
        // stack trace or technical error, so this is passed straight
        // through rather than mapped again here.
        setMessage(String(loginData?.message || "Invalid login credentials."));
        setMessageType("error");
        await loadCaptcha();
        return;
      }

      const profileRes = await fetch(`${API_BASE_URL}/profile`, { credentials: "include" });
      const profile = await profileRes.json().catch(() => ({}));
      if (!profileRes.ok || !profile?.success || !profile?.user) {
        setMessage("Invalid login credentials.");
        setMessageType("error");
        await loadCaptcha();
        return;
      }

      localStorage.setItem("authUser", String(profile.user.username || username || ""));
      if (profile.user.role != null) localStorage.setItem("authRole", String(profile.user.role));
      if (profile.user.city != null) localStorage.setItem("authCity", String(profile.user.city));

      const role = String(profile.user.role || "").toLowerCase();

      const params = new URLSearchParams(window.location.search);
      const redirect = params.get("redirect");

      const safeRedirect =
        redirect &&
        redirect.startsWith("/") &&
        !redirect.startsWith("//") &&
        !redirect.includes("\\")
          ? redirect
          : null;

      // A temporary (admin-reset) password must not land the user straight
      // in the dashboard — see App.js's Protected guard, which enforces
      // this same redirect for any direct URL navigation too.
      const mustChangePassword = Boolean(loginData?.mustChangePassword || profile.user.must_change_password);
      const target = mustChangePassword
        ? "/change-password"
        : safeRedirect || (role === "admin" ? "/admin" : "/home");

      setMessage("Signed in successfully. Redirecting to your dashboard...");
      setMessageType("success");
      setTimeout(() => {
        window.location.href = target;
      }, 300);
    } catch (error) {
      console.error(error);
      setMessage("Server not reachable. Please try again.");
      setMessageType("error");
      await loadCaptcha();
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-container">
      <header className="header-native">
        <div className="wrap brand">
          <img className="brand-mark" src={uridaMark} alt="URIDA" />
          <div className="brand-name">
            <span lang="hi">अर्बन रोड इन्फ्रास्ट्रक्चर डेवलपमेन्ट एजेन्सी</span>
            <span>Urban Road Infrastructure Development Agency</span>
          </div>
          <span className="brand-wave" aria-hidden="true" />
          <img className="brand-emblem" src={upEmblem} alt="Government of Uttar Pradesh" />
        </div>
      </header>

      <main className="login-main">
        <div className="wrap hero">
          <div className="cm-oval">
            <img src={cmYogi} alt="CM Yogi Adityanath" />
            <div className="cm-plate">
              <strong>Shri Yogi Adityanath</strong>
              <p>
                Hon'ble Chief Minister
                <br />
                Uttar Pradesh
              </p>
            </div>
          </div>

          <div className="call">
            <h1 className="page-title">Urban Geo-Portal</h1>
            <button
              type="button"
              className="login-button"
              onClick={() => setShowLogin(true)}
            >
              Geo-Portal Login
            </button>
          </div>

          <div className="gallery">
            <div
              className="showcase"
              role="group"
              aria-label="CM Grids road works"
              tabIndex={0}
              onPointerEnter={(e) => {
                if (e.pointerType === "mouse") setShowcaseSpeed(e.currentTarget, FAST);
              }}
              onPointerLeave={(e) => {
                if (e.pointerType === "mouse") setShowcaseSpeed(e.currentTarget, 1);
              }}
              onPointerDown={(e) => {
                if (e.pointerType === "mouse") return;
                const el = e.currentTarget;
                setShowcaseSpeed(el, el.dataset.fast ? 1 : FAST);
              }}
            >
              <div className="showcase-track">
                {[...workPhotos, ...workPhotos].map(({ src, frame }, i) => (
                  <img
                    key={i}
                    src={src}
                    className={frame}
                    alt={i < workPhotos.length ? `CM Grids work, photo ${i + 1}` : ""}
                    aria-hidden={i >= workPhotos.length}
                  />
                ))}
              </div>
            </div>
          </div>

          <section className="leaders" aria-label="Department leadership">
            <ul>
                <li className="leader">
                  <img src={minister1} alt="Shri Arvind Kumar Sharma" />
                  <div>
                    <span className="minister-name">Shri Arvind Kumar Sharma</span>
                    <p className="minister-title">
                      Hon'ble Minister
                      <br />
                      <span className="role-part">Urban Development Department,</span>{" "}
                      <span className="role-part">Uttar Pradesh</span>
                    </p>
                  </div>
                </li>
                <li className="leader">
                  <img src={minister2} alt="Shri Rakesh Rathor" />
                  <div>
                    <span className="minister-name">Shri Rakesh Rathor</span>
                    <p className="minister-title">
                      Hon'ble Minister of State
                      <br />
                      <span className="role-part">Urban Development Department,</span>{" "}
                      <span className="role-part">Uttar Pradesh</span>
                    </p>
                  </div>
                </li>
                <li className="leader">
                  <img src={secretary} alt="Shri P Guruprasad" />
                  <div>
                    <span className="minister-name">Shri P Guruprasad&nbsp;(I.A.S.)</span>
                    <p className="minister-title">
                      Principal Secretary,
                      <br />
                      <span className="role-part">Urban Development Department,</span>{" "}
                      <span className="role-part">Urban Employment &amp; Poverty Alleviation,</span>{" "}
                      <span className="role-part">Uttar Pradesh</span>
                    </p>
                  </div>
                </li>
                <li className="leader">
                  <img src={ceo} alt="Shri Mahendra Bahadur Singh" />
                  <div>
                    <span className="minister-name">Shri Mahendra Bahadur Singh&nbsp;(I.A.S.)</span>
                    <p className="minister-title">
                      CEO URIDA,
                      <br />
                      <span className="role-part">Special Secretary,</span>{" "}
                      <span className="role-part">Urban Development Department,</span>{" "}
                      <span className="role-part">Director of Urban Transport,</span>{" "}
                      <span className="role-part">Uttar Pradesh</span>
                    </p>
                  </div>
                </li>
            </ul>
          </section>
        </div>
      </main>

      <footer className="footer-native">
        <div className="rsac-orbit" aria-hidden="true">
          <img src={rsacMark} alt="" />
          <span className="orbit-plane">
            <span className="orbit-spin">
              <span className="satellite" />
            </span>
          </span>
        </div>
        <p>
          <strong>Remote Sensing Applications Centre, Uttar Pradesh</strong>
          <em>Department of Science &amp; Technology, (Government of Uttar Pradesh)</em>
        </p>
        <div className="gis-layers" aria-hidden="true">
          <span className="gis-stack">
            <span className="gis-layer gis-imagery" />
            <span className="gis-layer gis-roads" />
            <span className="gis-layer gis-places" />
          </span>
        </div>
        <span className="footer-version">v{APP_VERSION}</span>
      </footer>

      {/* LOGIN POPUP OVERLAY */}
      {showLogin && (
        <div
          className="login-overlay"
          onClick={(e) => {
            // Only the backdrop itself should close it — a click that
            // starts inside .login-modal and bubbles up still has
            // e.target pointing at whatever was actually clicked inside
            // the modal, not the overlay, so this never fires for those.
            if (e.target === e.currentTarget) setShowLogin(false);
          }}
        >
          <div className="login-modal" role="dialog" aria-modal="true" aria-labelledby="login-modal-title">
            <button
              type="button"
              className="close-btn"
              onClick={closeLoginModal}
              aria-label="Close login"
              title="Close"
            >
              <span aria-hidden="true">×</span>
            </button>
            <h2 className="form__title" id="login-modal-title">Login</h2>
            {message && (
              <div
                role={messageType === "success" ? "status" : "alert"}
                className={`form__message${messageType === "success" ? " form__message--success" : ""}`}
              >
                {message}
              </div>
            )}
            <form onSubmit={handleLogin}>
              <div className="form__input-group">
                <input
                  type="text"
                  id="login-username"
                  name="username"
                  aria-label="Username"
                  autoComplete="username"
                  autoFocus
                  required
                  placeholder="Username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="form__input"
                />
              </div>
              <div className="form__input-group" style={{ position: "relative" }}>
                <input
                  type={showPassword ? "text" : "password"}
                  id="login-password"
                  name="password"
                  aria-label="Password"
                  autoComplete="current-password"
                  required
                  placeholder="Password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="form__input form__input--with-toggle"
                />
                <button
                  type="button"
                  className="password-toggle"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                >
                  <i className={`fa-solid ${showPassword ? "fa-eye-slash" : "fa-eye"}`} aria-hidden="true" />
                </button>
              </div>
              <div className="form__input-group">
                <div className="captcha-panel">
                  <div className="captcha-visual">
                    {captchaImage ? (
                      <img
                        src={captchaImage}
                        alt="CAPTCHA challenge"
                        className="captcha-image"
                      />
                    ) : (
                      <div className="captcha-placeholder" role="status">
                        {captchaLoading ? "Loading CAPTCHA..." : "CAPTCHA unavailable"}
                      </div>
                    )}
                  </div>
                  <div className="captcha-actions">
                    <button
                      type="button"
                      className="captcha-action-btn"
                      onClick={handleCaptchaAudio}
                      disabled={captchaLoading || loading}
                      aria-label="CAPTCHA instructions"
                      title="CAPTCHA instructions"
                    >
                      <i className="fa-solid fa-volume-high" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="captcha-action-btn"
                      onClick={loadCaptcha}
                      disabled={captchaLoading || loading}
                      aria-label="Refresh CAPTCHA"
                      title="Refresh CAPTCHA"
                    >
                      <i className="fa-solid fa-rotate-right" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>
              <div className="form__input-group">
                <input
                  type="text"
                  id="login-captcha"
                  name="captcha"
                  aria-label="Enter CAPTCHA (case-sensitive)"
                  required
                  placeholder="Enter CAPTCHA (case-sensitive)"
                  value={captcha}
                  onChange={(e) => setCaptcha(e.target.value)}
                  className="form__input"
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                />
              </div>
              <button type="submit" className="form__button" disabled={loading}>
                {loading ? "Logging in..." : "Login"}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}