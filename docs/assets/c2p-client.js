/**
 * c2p-client.js — Shared browser client & zero-leak User-Powered CI telemetry helper.
 */
(function (global) {
  const DEFAULT_CONFIG = {
    apiBaseUrl: "https://conversation-to-product-api.maxinfeld-artshow.workers.dev",
    mcpEndpoint: "https://conversation-to-product-api.maxinfeld-artshow.workers.dev/mcp",
    githubRepo: "maximusmaximus/conversation-to-product",
    portalBaseUrl: "https://maximusmaximus.github.io/conversation-to-product/",
    prPolicy: "pr-only-review-required",
  };

  let configPromise = null;

  function loadConfig() {
    if (!configPromise) {
      configPromise = fetch("config.json", { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : DEFAULT_CONFIG))
        .then((cfg) => ({ ...DEFAULT_CONFIG, ...cfg }))
        .catch(() => ({ ...DEFAULT_CONFIG }));
    }
    return configPromise;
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
    const headers = {
      Accept: "application/json",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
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
        <span>Community CI Loop: <strong>${on ? "Active" : "Paused"}</strong> (zero-leak anonymized signals open review PRs)</span>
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
    apiFetch,
    sendSignal,
    escapeHtml,
    formatDate,
    copyText,
    bindGlobalErrorTelemetry,
    mountTelemetryToggle,
    isTelemetryEnabled,
    setTelemetryEnabled,
  };
})(window);
