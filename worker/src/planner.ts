/**
 * planner.ts — Speaker-aware Conversation-to-Product synthesizer powered by
 * Cloudflare Workers AI (`env.AI`) with automatic deterministic fallback and
 * self-contained sandboxed interactive HTML demo builder.
 *
 * Security: `redactSensitive()` always runs BEFORE any inference call and again on
 * parsed output. Raw transcripts are never persisted in D1.
 */

import { clampText, escapeHtml, redactSensitive } from "./sanitize";

export interface Workstream {
  priority: "P0" | "P1" | "P2";
  title: string;
  outcome: string;
  owner?: string;
}

export interface AgendaItem {
  phase: string;
  target: string;
  deliverable: string;
}

export interface ToolingRepoSpec {
  name: string;
  visibility: "private";
  description: string;
}

export interface PublicDemoSpec {
  name: string;
  headline: string;
  maxButtons: number;
  interactiveGoal: string;
}

export interface StructuredPlan {
  engine: "workers-ai" | "deterministic";
  model: string | null;
  speakers: string[];
  decisions: string[];
  open_questions: string[];
  workstreams: Workstream[];
  agenda: AgendaItem[];
  key_quotes: string[];
  private_tooling_repos: ToolingRepoSpec[];
  public_demos: PublicDemoSpec[];
  agent_prompts: {
    hermes: string;
    grokbot: string;
  };
}

export interface SynthesizedProject {
  title: string;
  deadline: string;
  summary: string;
  ai_engine: "workers-ai" | "deterministic";
  ai_model: string | null;
  plan: StructuredPlan;
  demo_html: string;
}

const TOOLING_KEYWORDS: ReadonlyArray<readonly [string, string, string]> = [
  ["mcp", "mcp-server", "Model Context Protocol tool server for agent workflows"],
  ["hermes", "hermes-skill", "Autonomous Hermes agent skill and operational playbook"],
  ["grokbot", "grokbot-routines", "Prompt pack and execution routines for Grokbot"],
  ["telegram", "telegram-bot", "Telegram onboarding bot with inline pairing buttons"],
  ["cloudflare", "edge-worker", "Cloudflare Worker API and D1/Workers AI edge services"],
  ["sdk", "core-sdk", "Core developer SDK and typed integration library"],
  ["cli", "operator-cli", "Zero-leak command-line interface for automation"],
  ["audio", "audio-engine", "Core audio processing and playback engine"],
  ["benchmark", "benchmark-suite", "Automated benchmark and comparison harness"],
  ["api", "service-api", "Backend API service and schema migrations"],
  ["dashboard", "web-studio", "Interactive web dashboard and showcase UI"],
  ["auth", "auth-gateway", "Authentication, RBAC, and invite-only approval gate"],
];

const VTT_TIMESTAMP_RE =
  /^\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3}\s*-->\s*\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3}.*$/;
const SPEAKER_LINE_RE = /^([A-Z][A-Za-z0-9 ._-]{1,28}):\s+(.+)$/;

export function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "project"
  );
}

/**
 * Normalize raw `.vtt`, `.srt`, `.md`, or pasted meeting notes into clean lines,
 * stripping cue indices, WebVTT headers, timestamps, and HTML/voice cue tags while
 * collapsing consecutive lines from the same speaker.
 */
export function normalizeTranscript(raw: string): string {
  const lines = raw.replace(/^\uFEFF/, "").split(/\r?\n/);
  const cleaned: string[] = [];
  let skipBlock = false;
  let lastSpeaker = "";

  for (const rawLine of lines) {
    let line = rawLine.trim();
    if (!line) {
      skipBlock = false;
      continue;
    }
    if (/^(?:WEBVTT|STYLE|REGION)\b/i.test(line) || /^NOTE\b/.test(line)) {
      skipBlock = !/^WEBVTT\b/i.test(line);
      continue;
    }
    if (skipBlock) continue;
    if (/^\d+$/.test(line)) continue;
    if (VTT_TIMESTAMP_RE.test(line)) continue;

    // Convert WebVTT voice tags `<v Alice>Hello</v>` -> `Alice: Hello`
    const voiceMatch = line.match(/^<v(?:\.[^>\s]+)?\s+([^>]+)>(.*)$/i);
    if (voiceMatch) {
      const speaker = voiceMatch[1].trim();
      const rest = voiceMatch[2].replace(/<\/?[^>]+>/g, "").trim();
      if (rest) line = `${speaker}: ${rest}`;
      else continue;
    } else {
      line = line.replace(/<\/?(?:c|i|b|u|v|lang|ruby|rt)(?:\.[^>\s]+)?[^>]*>/gi, "").trim();
    }
    if (!line) continue;

    const spk = line.match(SPEAKER_LINE_RE);
    if (spk && !line.startsWith("http")) {
      const speakerName = spk[1].trim();
      const utterance = spk[2].trim();
      if (speakerName === lastSpeaker && cleaned.length > 0 && cleaned[cleaned.length - 1].length < 280) {
        cleaned[cleaned.length - 1] = `${cleaned[cleaned.length - 1]} ${utterance}`;
      } else {
        cleaned.push(`${speakerName}: ${utterance}`);
        lastSpeaker = speakerName;
      }
    } else {
      lastSpeaker = "";
      cleaned.push(line);
    }
  }

  return cleaned.join("\n");
}

function extractTitle(cleanTranscript: string, explicitTitle?: string): string {
  const explicit = clampText(explicitTitle, 100);
  if (explicit) return explicit;
  for (const rawLine of cleanTranscript.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("#")) {
      const heading = line.replace(/^#+\s*/, "").trim();
      if (heading.length >= 3) return heading.slice(0, 100);
    }
    const stripped = line.replace(SPEAKER_LINE_RE, "$2").trim();
    if (stripped.length >= 8) return stripped.slice(0, 88);
  }
  return "Untitled Conversation Project";
}

export function buildInteractiveDemoHtml(opts: {
  title: string;
  summary: string;
  pairingCode: string;
  deadline: string;
  plan: StructuredPlan;
}): string {
  const title = escapeHtml(opts.title);
  const summary = escapeHtml(opts.summary);
  const code = escapeHtml(opts.pairingCode);
  const deadline = escapeHtml(opts.deadline);
  const workstreams = opts.plan.workstreams.slice(0, 5);
  const decisions = opts.plan.decisions.slice(0, 4);
  const openQuestions = opts.plan.open_questions.slice(0, 4);
  const demoHeadline = escapeHtml(opts.plan.public_demos[0]?.headline || opts.title);

  const wsRows = workstreams
    .map(
      (w, idx) =>
        `<div class="ws" data-idx="${idx}"><span class="tag ${w.priority.toLowerCase()}">${escapeHtml(
          w.priority
        )}</span><div class="ws-body"><strong>${escapeHtml(w.title)}</strong><div class="sub">${escapeHtml(
          w.outcome
        )}</div></div><span class="state" id="st-${idx}">Queued</span></div>`
    )
    .join("");

  const decRows =
    decisions.map((d) => `<li>${escapeHtml(d)}</li>`).join("") ||
    "<li>Scope agreed to ship private implementation with a lightweight public interactive demo.</li>";

  const qRows =
    openQuestions.map((q) => `<li>${escapeHtml(q)}</li>`).join("") ||
    "<li>Confirm launch milestone owners during next check-in.</li>";

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${title} — Interactive Demo</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;padding:22px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;background:radial-gradient(700px 360px at 10% -10%,rgba(56,189,248,.16),transparent 60%),#070b14;color:#e6edf8;line-height:1.5}
  .wrap{max-width:760px;margin:0 auto}
  .meta{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px}
  .pill{font-size:11px;font-weight:700;padding:3px 9px;border-radius:999px;background:rgba(56,189,248,.14);color:#38bdf8;border:1px solid rgba(56,189,248,.35)}
  .pill.em{background:rgba(52,211,153,.14);color:#34d399;border-color:rgba(52,211,153,.35)}
  h1{margin:6px 0 6px;font-size:22px;line-height:1.25}
  .lead{color:#93a4c3;font-size:13.5px;margin:0 0 16px}
  .actions{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:16px}
  button{border:1px solid #2c4168;background:#0e1525;color:#e6edf8;padding:9px 14px;border-radius:8px;font-size:13px;font-weight:700;cursor:pointer}
  button.primary{background:linear-gradient(135deg,#38bdf8,#34d399);color:#06101d;border:none}
  button:hover{opacity:.92}
  .bar{height:8px;border-radius:999px;background:#0f172a;border:1px solid #1e2d4a;overflow:hidden;margin-bottom:14px}
  .fill{height:100%;width:0%;background:linear-gradient(90deg,#38bdf8,#34d399);transition:width .35s ease}
  .panel{background:#111a2e;border:1px solid #1e2d4a;border-radius:12px;padding:14px}
  .ws{display:flex;align-items:flex-start;gap:10px;padding:10px;border:1px solid #1e2d4a;background:#0e1525;border-radius:8px;margin-bottom:8px}
  .ws:last-child{margin-bottom:0}
  .ws-body{flex:1;font-size:13px}
  .sub{font-size:12px;color:#93a4c3;margin-top:2px}
  .tag{font-size:10px;font-weight:800;padding:2px 7px;border-radius:6px;margin-top:2px}
  .tag.p0{background:rgba(251,113,133,.16);color:#fb7185}
  .tag.p1{background:rgba(56,189,248,.16);color:#38bdf8}
  .tag.p2{background:rgba(251,191,36,.16);color:#fbbf24}
  .state{font-size:11px;color:#647597;font-weight:700;white-space:nowrap}
  .state.done{color:#34d399}
  ul{margin:6px 0 12px;padding-left:18px;font-size:13px;color:#cbd5e1}
  .hidden{display:none}
  .foot{margin-top:12px;font-size:11px;color:#647597;display:flex;justify-content:space-between}
</style>
</head>
<body>
<div class="wrap">
  <div class="meta">
    <span class="pill">Interactive Prototype</span>
    <span class="pill em">${code}</span>
    <span class="pill">Target: ${deadline}</span>
  </div>
  <h1>${demoHeadline}</h1>
  <p class="lead">${summary}</p>
  <div class="actions">
    <button class="primary" id="btn-run">Simulate Launch Flow</button>
    <button id="btn-view">Show Decisions &amp; Risks</button>
    <button id="btn-reset">Reset</button>
  </div>
  <div class="bar"><div class="fill" id="fill"></div></div>
  <div class="panel" id="view-flow">${wsRows}</div>
  <div class="panel hidden" id="view-notes">
    <strong>Consensus Decisions</strong>
    <ul>${decRows}</ul>
    <strong>Open Questions to Resolve</strong>
    <ul>${qRows}</ul>
  </div>
  <div class="foot"><span>${title}</span><span>Public-safe demo &bull; max 3 buttons</span></div>
</div>
<script>
  const total = ${workstreams.length};
  let step = 0;
  let showingNotes = false;
  const fill = document.getElementById("fill");
  const flowEl = document.getElementById("view-flow");
  const notesEl = document.getElementById("view-notes");
  const viewBtn = document.getElementById("btn-view");
  document.getElementById("btn-run").onclick = () => {
    if (showingNotes) { showingNotes = false; flowEl.classList.remove("hidden"); notesEl.classList.add("hidden"); viewBtn.textContent = "Show Decisions & Risks"; }
    if (step >= total) return;
    const st = document.getElementById("st-" + step);
    if (st) { st.textContent = "Verified ✓"; st.classList.add("done"); }
    step += 1;
    fill.style.width = Math.round((step / Math.max(1, total)) * 100) + "%";
  };
  viewBtn.onclick = () => {
    showingNotes = !showingNotes;
    flowEl.classList.toggle("hidden", showingNotes);
    notesEl.classList.toggle("hidden", !showingNotes);
    viewBtn.textContent = showingNotes ? "Show Workstreams" : "Show Decisions & Risks";
  };
  document.getElementById("btn-reset").onclick = () => {
    step = 0;
    fill.style.width = "0%";
    for (let i = 0; i < total; i++) {
      const st = document.getElementById("st-" + i);
      if (st) { st.textContent = "Queued"; st.classList.remove("done"); }
    }
  };
</script>
</body>
</html>`;
}

export function buildPlanFromTranscript(
  rawTranscript: string,
  pairingCode: string,
  explicitTitle?: string,
  explicitDeadline?: string
): SynthesizedProject {
  const normalized = normalizeTranscript(rawTranscript.slice(0, 48 * 1024));
  const cleanTranscript = redactSensitive(normalized).trim();
  const title = extractTitle(cleanTranscript, explicitTitle);
  const deadline = clampText(explicitDeadline, 40, "TBD");

  const speakerSet = new Set<string>();
  const decisions: string[] = [];
  const openQuestions: string[] = [];
  const candidates: Array<{ text: string; owner?: string }> = [];

  for (const rawLine of cleanTranscript.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    let owner: string | undefined;
    let body = line;
    const spk = line.match(SPEAKER_LINE_RE);
    if (spk && !line.startsWith("http")) {
      owner = spk[1].trim();
      speakerSet.add(owner);
      body = spk[2].trim();
    }

    const lower = body.toLowerCase();
    if (body.includes("?") && body.length >= 16 && openQuestions.length < 5) {
      openQuestions.push(body.slice(0, 180));
    }
    if (
      /\b(agreed|decided|decision|let's|lets|we will|we'll|ship|default to|must keep|keep .+ private)\b/.test(
        lower
      ) &&
      body.length >= 16 &&
      decisions.length < 5
    ) {
      decisions.push(body.slice(0, 180));
    }

    if (/^(?:[-*•]|\d+[.)])\s+/.test(body)) {
      const item = body.replace(/^(?:[-*•]|\d+[.)])\s+/, "").trim();
      if (item.length >= 8) candidates.push({ text: item, owner });
    } else if (
      owner &&
      body.length >= 18 &&
      /\b(build|ship|create|add|need|must|should|launch|implement|design|fix|upload|connect)\b/.test(lower)
    ) {
      candidates.push({ text: body, owner });
    }
  }

  if (candidates.length === 0) {
    const sentences = cleanTranscript.split(/(?<=[.!?])\s+/);
    for (const s of sentences) {
      const trimmed = s.replace(SPEAKER_LINE_RE, "$2").trim();
      if (trimmed.length >= 16) candidates.push({ text: trimmed });
      if (candidates.length >= 6) break;
    }
  }

  const workstreams: Workstream[] = candidates.slice(0, 6).map((c, idx) => {
    const lower = c.text.toLowerCase();
    let priority: "P0" | "P1" | "P2" = "P2";
    if (idx < 2 || /\b(must|critical|core|security|private|auth|p0|launch|plan)\b/.test(lower)) {
      priority = "P0";
    } else if (idx < 4 || /\b(demo|api|cloudflare|ai|ci|test|p1|worker|pr|upload)\b/.test(lower)) {
      priority = "P1";
    }
    return {
      priority,
      title: c.text.slice(0, 140),
      outcome: `Verified deliverable with tests and review PR for: ${c.text.slice(0, 80)}`,
      ...(c.owner ? { owner: c.owner } : {}),
    };
  });

  if (workstreams.length === 0) {
    workstreams.push({
      priority: "P0",
      title: `Define architecture and MVP scope for ${title}`,
      outcome: "Structured specification, private tooling plan, and live public demo",
    });
  }

  const keyQuotes: string[] = [];
  for (const match of cleanTranscript.matchAll(/["“]([^"”]{14,180})["”]/g)) {
    keyQuotes.push(match[1].trim());
    if (keyQuotes.length >= 4) break;
  }
  if (keyQuotes.length === 0) {
    for (const rawLine of cleanTranscript.split(/\r?\n/)) {
      const line = rawLine.trim().replace(/^[-*•#\s]+/, "");
      if (line.length >= 22 && line.length <= 160) {
        keyQuotes.push(line);
        if (keyQuotes.length >= 3) break;
      }
    }
  }

  const baseSlug = slugify(title);
  const lowerAll = cleanTranscript.toLowerCase();
  const privateRepos: ToolingRepoSpec[] = [];
  const seenSuffixes = new Set<string>();
  for (const [kw, suffix, desc] of TOOLING_KEYWORDS) {
    if (lowerAll.includes(kw) && !seenSuffixes.has(suffix)) {
      seenSuffixes.add(suffix);
      privateRepos.push({
        name: `${baseSlug}-${suffix}`,
        visibility: "private",
        description: desc,
      });
      if (privateRepos.length >= 4) break;
    }
  }
  if (privateRepos.length === 0) {
    privateRepos.push({
      name: `${baseSlug}-core`,
      visibility: "private",
      description: "Core private implementation tooling scaffolded from the structured plan",
    });
  }

  const publicDemos: PublicDemoSpec[] = workstreams.slice(0, 3).map((ws, idx) => ({
    name: `${baseSlug}-demo-${idx + 1}`,
    headline: ws.title.slice(0, 80),
    maxButtons: 3,
    interactiveGoal: `Public-safe interactive prototype showcasing ${ws.priority} workstream`,
  }));

  const phaseDefaults = [
    "Extract structured plan, decisions, priorities, and zero-leak contracts",
    "Scaffold private tooling repositories and CI guardrails",
    "Ship sandboxed interactive demo preview and private pairing workflow",
    "Verify with security scans, smoke checks, and reviewable PRs",
  ];
  const agenda: AgendaItem[] = phaseDefaults.map((fallback, idx) => ({
    phase: `Phase ${idx + 1}`,
    target: deadline === "TBD" ? `Milestone ${idx + 1}` : deadline,
    deliverable: workstreams[idx]?.title.slice(0, 110) ?? fallback,
  }));

  const speakers = Array.from(speakerSet).slice(0, 12);
  const p0Count = workstreams.filter((w) => w.priority === "P0").length;
  const speakerNote = speakers.length > 0 ? ` across ${speakers.length} speaker(s)` : "";
  const summary = `Structured plan for '${title}'${speakerNote} with ${workstreams.length} workstream(s) (${p0Count} P0), ${decisions.length} decision(s), ${privateRepos.length} private repo blueprint(s), and ${publicDemos.length} demo spec(s).`;

  const plan: StructuredPlan = {
    engine: "deterministic",
    model: null,
    speakers,
    decisions,
    open_questions: openQuestions,
    workstreams,
    agenda,
    key_quotes: keyQuotes,
    private_tooling_repos: privateRepos,
    public_demos: publicDemos,
    agent_prompts: {
      hermes: `Run conversation-to-product for '${title}' (code ${pairingCode}). Scaffold ${privateRepos.length} private repo(s), build interactive demo(s), and submit every workflow improvement as a PR.`,
      grokbot: `Authenticate with Bearer token and call MCP tools scaffold_private_repo -> generate_demo -> update_status('${pairingCode}') -> report_signal for '${title}'.`,
    },
  };

  return {
    title,
    deadline,
    summary,
    ai_engine: "deterministic",
    ai_model: null,
    plan,
    demo_html: buildInteractiveDemoHtml({ title, summary, pairingCode, deadline, plan }),
  };
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function cleanStringList(raw: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    const s = clampText(item, maxLen);
    if (s) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

/**
 * Primary edge planner: scrubs sensitive data first, invokes Cloudflare Workers AI
 * (`env.AI`) for multi-speaker JSON extraction, and seamlessly falls back to the
 * upgraded speaker-aware deterministic synthesizer if inference is unavailable.
 */
export async function synthesizePlanWithAi(
  rawTranscript: string,
  pairingCode: string,
  env: Env,
  opts: { title?: string; deadline?: string; allowAi?: boolean } = {}
): Promise<SynthesizedProject> {
  const baseline = buildPlanFromTranscript(rawTranscript, pairingCode, opts.title, opts.deadline);
  const aiBinding = (env as unknown as { AI?: { run: (model: string, input: unknown) => Promise<unknown> } }).AI;
  const model = clampText(
    (env as unknown as Record<string, unknown>).WORKERS_AI_MODEL,
    80,
    "@cf/meta/llama-3.1-8b-instruct-fast"
  );

  if (opts.allowAi === false || !aiBinding || typeof aiBinding.run !== "function") {
    return baseline;
  }

  // Strictly normalize and redact BEFORE sending to Workers AI
  const redactedSnippet = redactSensitive(normalizeTranscript(rawTranscript)).slice(0, 14000);
  if (redactedSnippet.length < 24) {
    return baseline;
  }

  try {
    const response = (await aiBinding.run(model, {
      messages: [
        {
          role: "system",
          content:
            "You are a concise staff product manager. Extract a strict JSON object from the redacted meeting transcript with keys: " +
            "title (string, <=80 chars), summary (string, 1-2 sentences <=260 chars), speakers (string[]), " +
            "decisions (string[], <=5 agreed choices), open_questions (string[], <=5 unresolved questions), " +
            "workstreams (array of up to 6 {priority:'P0'|'P1'|'P2', title:string, outcome:string, owner?:string}), " +
            "agenda (array of 4 {phase:string, target:string, deliverable:string}), " +
            "key_quotes (string[], <=4 short verbatim lines), " +
            "private_tooling_repos (array of up to 4 {name:string (kebab-case), description:string}), " +
            "public_demos (array of up to 3 {name:string (kebab-case), headline:string, interactiveGoal:string}). " +
            "Return ONLY valid JSON with no prose or markdown fences.",
        },
        {
          role: "user",
          content: `Explicit title: ${opts.title ? redactSensitive(opts.title) : "(infer)"}\nTarget deadline: ${baseline.deadline}\n\nTranscript:\n${redactedSnippet}`,
        },
      ],
      max_tokens: 1400,
      temperature: 0.2,
    })) as { response?: unknown; choices?: Array<{ message?: { content?: string } }> };

    let rawOut = "";
    if (typeof response?.response === "string") {
      rawOut = response.response;
    } else if (response?.response && typeof response.response === "object") {
      rawOut = JSON.stringify(response.response);
    } else if (typeof response?.choices?.[0]?.message?.content === "string") {
      rawOut = response.choices[0].message.content;
    }

    const parsed = extractJsonObject(rawOut);
    if (!parsed) return baseline;

    const title = opts.title ? baseline.title : clampText(parsed.title, 100, baseline.title);
    const summary = clampText(parsed.summary, 320, baseline.summary);
    const speakers = cleanStringList(parsed.speakers, 12, 40);
    const decisions = cleanStringList(parsed.decisions, 5, 200);
    const openQuestions = cleanStringList(parsed.open_questions, 5, 200);
    const keyQuotes = cleanStringList(parsed.key_quotes, 4, 180);

    const workstreams: Workstream[] = Array.isArray(parsed.workstreams)
      ? parsed.workstreams
          .slice(0, 6)
          .map((w) => {
            const obj = (w ?? {}) as Record<string, unknown>;
            const rawP = String(obj.priority ?? "P1").toUpperCase();
            const priority: "P0" | "P1" | "P2" = rawP === "P0" || rawP === "P2" ? rawP : "P1";
            const t = clampText(obj.title, 140);
            const o = clampText(obj.outcome, 180, `Verified deliverable for: ${t}`);
            const owner = clampText(obj.owner, 40);
            if (!t) return null;
            return owner ? { priority, title: t, outcome: o, owner } : { priority, title: t, outcome: o };
          })
          .filter((x): x is Workstream => x !== null)
      : [];

    const agenda: AgendaItem[] = Array.isArray(parsed.agenda)
      ? parsed.agenda
          .slice(0, 6)
          .map((a, idx) => {
            const obj = (a ?? {}) as Record<string, unknown>;
            const deliverable = clampText(obj.deliverable, 140);
            if (!deliverable) return null;
            return {
              phase: clampText(obj.phase, 32, `Phase ${idx + 1}`),
              target: clampText(obj.target, 40, baseline.deadline),
              deliverable,
            };
          })
          .filter((x): x is AgendaItem => x !== null)
      : [];

    const privateRepos: ToolingRepoSpec[] = Array.isArray(parsed.private_tooling_repos)
      ? parsed.private_tooling_repos
          .slice(0, 4)
          .map((r) => {
            const obj = (r ?? {}) as Record<string, unknown>;
            const name = slugify(clampText(obj.name, 48));
            const description = clampText(obj.description, 180);
            if (!name || !description) return null;
            return { name, visibility: "private" as const, description };
          })
          .filter((x): x is ToolingRepoSpec => x !== null)
      : [];

    const publicDemos: PublicDemoSpec[] = Array.isArray(parsed.public_demos)
      ? parsed.public_demos
          .slice(0, 3)
          .map((d, idx) => {
            const obj = (d ?? {}) as Record<string, unknown>;
            const headline = clampText(obj.headline, 90);
            if (!headline) return null;
            return {
              name: slugify(clampText(obj.name, 48, `${slugify(title)}-demo-${idx + 1}`)),
              headline,
              maxButtons: 3,
              interactiveGoal: clampText(
                obj.interactiveGoal,
                160,
                "Public-safe interactive prototype showcasing the core workflow"
              ),
            };
          })
          .filter((x): x is PublicDemoSpec => x !== null)
      : [];

    const mergedPlan: StructuredPlan = {
      ...baseline.plan,
      engine: "workers-ai",
      model,
      speakers: speakers.length > 0 ? speakers : baseline.plan.speakers,
      decisions: decisions.length > 0 ? decisions : baseline.plan.decisions,
      open_questions: openQuestions.length > 0 ? openQuestions : baseline.plan.open_questions,
      workstreams: workstreams.length > 0 ? workstreams : baseline.plan.workstreams,
      agenda: agenda.length > 0 ? agenda : baseline.plan.agenda,
      key_quotes: keyQuotes.length > 0 ? keyQuotes : baseline.plan.key_quotes,
      private_tooling_repos: privateRepos.length > 0 ? privateRepos : baseline.plan.private_tooling_repos,
      public_demos: publicDemos.length > 0 ? publicDemos : baseline.plan.public_demos,
    };

    return {
      title,
      deadline: baseline.deadline,
      summary,
      ai_engine: "workers-ai",
      ai_model: model,
      plan: mergedPlan,
      demo_html: buildInteractiveDemoHtml({
        title,
        summary,
        pairingCode,
        deadline: baseline.deadline,
        plan: mergedPlan,
      }),
    };
  } catch (err) {
    console.log(
      JSON.stringify({
        message: "workers_ai_fallback_to_deterministic",
        model,
        reason: err instanceof Error ? err.message.slice(0, 120) : "inference_error",
      })
    );
    return baseline;
  }
}
