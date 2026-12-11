/**
 * c2p-client.js — Shared browser client, invite-only Google Sign-In + approval state,
 * conditional top-right Admin link manager, and zero-leak CI telemetry helper.
 */
(function (global) {
  const SESSION_KEY = "c2p_session_v1";
  const DEFAULT_CONFIG = {
    apiBaseUrl: "https://conversation-to-product-api.maxinfeld-artshow.workers.dev",
    mcpEndpoint: "https://conversation-to-product-api.maxinfeld-artshow.workers.dev/mcp",
    githubRepo: "maximusmaximus/conversation-to-product",
    portalBaseUrl: "https://maximusmaximus.github.io/conversation-to-product/",
    prPolicy: "pr-only-review-required",
  };

  let configPromise = null;
  let publicConfigPromise = null;
  const authListeners = [];

  function loadConfig() {
    if (!configPromise) {
      configPromise = fetch("config.json", { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : DEFAULT_CONFIG))
        .then((cfg) => ({ ...DEFAULT_CONFIG, ...cfg }))
        .catch(() => ({ ...DEFAULT_CONFIG }));
    }
    return configPromise;
  }

  function getSession() {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.token) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function setSession(session) {
    try {
      if (session) {
        localStorage.setItem(SESSION_KEY, JSON.stringify(session));
      } else {
        localStorage.removeItem(SESSION_KEY);
      }
    } catch {
      // ignore storage restrictions
    }
    notifyAuthChange();
  }

  function isLoggedIn() {
    return Boolean(getSession()?.token);
  }

  function isAdmin() {
    return Boolean(getSession()?.user?.isAdmin);
  }

  function isApproved() {
    const u = getSession()?.user;
    return Boolean(u && (u.isAdmin || u.isApproved || u.approvalStatus === "approved"));
  }

  function approvalStatus() {
    const u = getSession()?.user;
    if (!u) return null;
    if (u.isAdmin) return "approved";
    return u.approvalStatus || (u.isApproved ? "approved" : "pending");
  }

  function onAuthChange(fn) {
    if (typeof fn === "function") authListeners.push(fn);
  }

  function notifyAuthChange() {
    const sess = getSession();
    for (const fn of authListeners) {
      try {
        fn(sess);
      } catch {
        // ignore listener failure
      }
    }
  }

  function isTelemetryEnabled() {
    try {
      return localStorage.getItem("c2p_telemetry") !== "off";
    } catch {
      return true;
    }
  }

  function setTelemetryEnabled(enabled) {
    try {
      localStorage.setItem("c2p_telemetry", enabled ? "on" : "off");
    } catch {
      // ignore storage restrictions
    }
  }

  async function apiFetch(path, options = {}) {
    const cfg = await loadConfig();
    const url = `${cfg.apiBaseUrl.replace(/\/$/, "")}${path}`;
    const sess = getSession();
    const headers = {
      Accept: "application/json",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(sess && sess.token ? { Authorization: `Bearer ${sess.token}` } : {}),
      ...(options.headers || {}),
    };
    const res = await fetch(url, { ...options, headers });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = { ok: false, error: `HTTP ${res.status}` };
    }
    return { status: res.status, ok: res.ok, data };
  }

  async function loadPublicConfig(force = false) {
    if (!publicConfigPromise || force) {
      publicConfigPromise = apiFetch("/api/public/config")
        .then((r) => (r.ok && r.data ? r.data : null))
        .catch(() => null);
    }
    return publicConfigPromise;
  }

  async function verifySession() {
    const sess = getSession();
    if (!sess) return null;
    const res = await apiFetch("/api/auth/me");
    if (!res.ok || !res.data || !res.data.authenticated) {
      setSession(null);
      return null;
    }
    const updated = { token: sess.token, user: res.data.user };
    setSession(updated);
    return updated;
  }

  async function signInWithGoogleCredential(idToken) {
    const res = await apiFetch("/api/auth/google", {
      method: "POST",
      body: JSON.stringify({ idToken }),
    });
    if (!res.ok || !res.data || !res.data.token) {
      throw new Error((res.data && res.data.error) || "Google sign-in failed");
    }
    const session = { token: res.data.token, user: res.data.user };
    setSession(session);
    return session;
  }

  async function signInWithOperatorToken(rawToken) {
    const token = rawToken.trim();
    if (!token) throw new Error("Token is required");
    const cfg = await loadConfig();
    const res = await fetch(`${cfg.apiBaseUrl.replace(/\/$/, "")}/api/auth/me`, {
      headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.authenticated) {
      throw new Error("Invalid operator token");
    }
    const session = { token, user: data.user };
    setSession(session);
    return session;
  }

  function signOut() {
    setSession(null);
  }

  async function sendSignal(payload, { force = false } = {}) {
    if (!force && !isTelemetryEnabled()) return { skipped: true };
    try {
      const res = await apiFetch("/api/signals", {
        method: "POST",
        headers: { "X-C2P-Surface": payload.surface || "portal" },
        body: JSON.stringify(payload),
      });
      return res.data;
    } catch {
      return { ok: false };
    }
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatDate(iso) {
    if (!iso) return "";
    try {
      return new Date(iso).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return String(iso);
    }
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }

  function renderProjectAdminLink(pairingCode, label = "Admin") {
    if (!isAdmin() || !pairingCode) return "";
    return `<a class="btn btn-secondary btn-sm admin-card-link" href="admin.html?code=${encodeURIComponent(pairingCode)}" title="Manage public/private visibility in Admin">${escapeHtml(label)}</a>`;
  }

  function ensureAuthModal() {
    let modal = document.getElementById("c2p-auth-modal");
    if (modal) return modal;
    modal = document.createElement("div");
    modal.id = "c2p-auth-modal";
    modal.className = "modal-backdrop hidden";
    modal.innerHTML = `
      <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="c2p-auth-title">
        <div class="row" style="justify-content:space-between;margin-bottom:10px;">
          <h3 id="c2p-auth-title" style="margin:0;">Sign In / Request Access</h3>
          <button type="button" class="btn btn-secondary btn-sm" id="c2p-auth-close">Close</button>
        </div>
        <p class="muted" style="margin-top:0;font-size:13px;">
          Conversation-to-Product is <strong>invite-only and private by default</strong>. Sign in with Google to request creator access (approved inside Admin) or unlock the repository owner <strong>Admin</strong> panel.
        </p>
        <div id="c2p-google-btn-host" style="margin:14px 0;min-height:44px;"></div>
        <div id="c2p-auth-error" class="hidden"></div>
        <details style="margin-top:14px;">
          <summary class="dim" style="cursor:pointer;">Repo Operator Token Login (optional)</summary>
          <div style="margin-top:8px;">
            <input type="text" id="c2p-op-token-input" placeholder="Paste OPERATOR_ADMIN_TOKEN..." autocomplete="off" />
            <button type="button" class="btn btn-secondary btn-sm" id="c2p-op-token-btn" style="margin-top:8px;">Sign In with Token</button>
          </div>
        </details>
      </div>
    `;
    document.body.appendChild(modal);

    const close = () => modal.classList.add("hidden");
    modal.querySelector("#c2p-auth-close").addEventListener("click", close);
    modal.addEventListener("click", (e) => {
      if (e.target === modal) close();
    });
    modal.querySelector("#c2p-op-token-btn").addEventListener("click", async () => {
      const errEl = modal.querySelector("#c2p-auth-error");
      const val = modal.querySelector("#c2p-op-token-input").value;
      errEl.className = "hidden";
      try {
        await signInWithOperatorToken(val);
        modal.querySelector("#c2p-op-token-input").value = "";
        close();
      } catch (err) {
        errEl.className = "alert error";
        errEl.textContent = err instanceof Error ? err.message : "Sign-in failed";
      }
    });
    return modal;
  }

  async function renderGoogleButtonInto(hostEl, errorEl, onSuccess) {
    const pubCfg = await loadPublicConfig();
    if (!pubCfg || !pubCfg.googleAuthEnabled || !pubCfg.googleClientId) {
      hostEl.innerHTML = '<div class="alert warn">Google Sign-In is not configured on the Worker yet.</div>';
      return;
    }

    const tryMount = (attemptsLeft) => {
      if (global.google && global.google.accounts && global.google.accounts.id) {
        hostEl.innerHTML = "";
        global.google.accounts.id.initialize({
          client_id: pubCfg.googleClientId,
          callback: async (response) => {
            if (errorEl) errorEl.className = "hidden";
            try {
              const session = await signInWithGoogleCredential(response.credential);
              if (typeof onSuccess === "function") onSuccess(session);
            } catch (err) {
              if (errorEl) {
                errorEl.className = "alert error";
                errorEl.textContent = err instanceof Error ? err.message : "Sign-in failed";
              }
            }
          },
        });
        global.google.accounts.id.renderButton(hostEl, {
          theme: "filled_black",
          size: "large",
          text: "signin_with",
          shape: "rectangular",
          width: 340,
        });
        return;
      }
      if (attemptsLeft > 0) {
        setTimeout(() => tryMount(attemptsLeft - 1), 250);
      } else {
        hostEl.innerHTML =
          '<div class="alert warn">Google Identity script did not load. Check ad/tracker blockers or use Operator Token login below.</div>';
      }
    };
    tryMount(20);
  }

  async function openSignInModal() {
    const modal = ensureAuthModal();
    modal.classList.remove("hidden");
    const host = modal.querySelector("#c2p-google-btn-host");
    const errEl = modal.querySelector("#c2p-auth-error");
    errEl.className = "hidden";
    await renderGoogleButtonInto(host, errEl, () => {
      modal.classList.add("hidden");
    });
  }

  function mountAuthNav(slotId, activePage = "") {
    const slot = document.getElementById(slotId);
    if (!slot) return;

    const renderSlot = () => {
      const sess = getSession();
      if (!sess || !sess.user) {
        slot.innerHTML = `<button type="button" class="nav-link signin-cta" id="c2p-nav-signin-btn">Sign In</button>`;
        const btn = document.getElementById("c2p-nav-signin-btn");
        if (btn) btn.addEventListener("click", () => openSignInModal());
        return;
      }

      const adminLink = sess.user.isAdmin
        ? `<a class="nav-link admin-pill ${activePage === "admin" ? "active" : ""}" href="admin.html" id="c2p-nav-admin-link">Admin</a>`
        : "";
      const st = approvalStatus();
      const statusBadge = !sess.user.isAdmin && st === "pending"
        ? `<span class="pill amber">Pending</span>`
        : !sess.user.isAdmin && st === "rejected"
        ? `<span class="pill rose">Declined</span>`
        : "";
      const label = escapeHtml(sess.user.name || sess.user.email || "Signed In");
      slot.innerHTML = `
        ${statusBadge}
        <span class="dim" style="padding:0 2px;">${label}</span>
        ${adminLink}
        <button type="button" class="nav-link" id="c2p-nav-signout-btn">Sign Out</button>
      `;
      const outBtn = document.getElementById("c2p-nav-signout-btn");
      if (outBtn) outBtn.addEventListener("click", () => signOut());
    };

    onAuthChange(renderSlot);
    renderSlot();
    if (getSession()) {
      verifySession();
    }
  }

  function bindGlobalErrorTelemetry(surface) {
    window.addEventListener("error", (event) => {
      sendSignal({
        signal_type: "ui_error",
        surface,
        severity: "error",
        category: "bug",
        summary: `Runtime UI error on ${surface}: ${String(event.message || "unknown").slice(0, 180)}`,
        metadata: { lineno: event.lineno || 0 },
      });
    });
    window.addEventListener("unhandledrejection", (event) => {
      const msg = event.reason instanceof Error ? event.reason.message : String(event.reason || "rejection");
      sendSignal({
        signal_type: "ui_error",
        surface,
        severity: "error",
        category: "bug",
        summary: `Unhandled promise rejection on ${surface}: ${msg.slice(0, 180)}`,
      });
    });
  }

  function mountTelemetryToggle(containerId) {
    const el = document.getElementById(containerId);
    if (!el) return;
    const render = () => {
      const on = isTelemetryEnabled();
      el.innerHTML = `
        <span>Community CI Loop: <strong>${on ? "Active" : "Paused"}</strong> (zero-leak anonymized signals open actionable PRs only)</span>
        <button type="button" class="btn btn-secondary btn-sm" id="c2p-toggle-telemetry-btn">
          ${on ? "Pause Signals" : "Enable Signals"}
        </button>
      `;
      const btn = document.getElementById("c2p-toggle-telemetry-btn");
      if (btn) {
        btn.addEventListener("click", () => {
          setTelemetryEnabled(!isTelemetryEnabled());
          render();
        });
      }
    };
    render();
  }

  global.C2P = {
    loadConfig,
    loadPublicConfig,
    apiFetch,
    sendSignal,
    escapeHtml,
    formatDate,
    copyText,
    bindGlobalErrorTelemetry,
    mountTelemetryToggle,
    isTelemetryEnabled,
    setTelemetryEnabled,
    getSession,
    isLoggedIn,
    isApproved,
    isAdmin,
    approvalStatus,
    onAuthChange,
    verifySession,
    signInWithGoogleCredential,
    signInWithOperatorToken,
    signOut,
    openSignInModal,
    renderGoogleButtonInto,
    mountAuthNav,
    renderProjectAdminLink,
  };
})(window);
