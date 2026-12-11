/**
 * transcript-tools.js — In-browser .vtt/.srt/.md/.txt transcript parser,
 * 100% client-side sample preview (zero API/D1 writes), artifact exporters
 * (PLAN.md, standalone demo.html, runnable scaffold.sh, JSON), and reusable
 * 4-tab Studio renderer.
 */
(function (global) {
  const MAX_RAW_FILE_BYTES = 512 * 1024;
  const MAX_NORMALIZED_CHARS = 46 * 1024;
  const ALLOWED_EXTENSIONS = [".txt", ".md", ".vtt", ".srt"];
  const VTT_TS = /^\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3}\s*-->\s*\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3}.*$/;
  const SPEAKER_RE = /^([A-Z][A-Za-z0-9 ._-]{1,28}):\s+(.+)$/;

  const SAMPLE_VTT = `WEBVTT

1
00:00:01.000 --> 00:00:05.200
<v Maya>Let's lock scope for the 1-Bit Audio Format GTM launch targeting December 19.</v>

2
00:00:05.600 --> 00:00:11.000
<v Devon>Agreed — we must ship the OSS core decoder and deterministic benchmark harness first as P0.</v>

3
00:00:11.500 --> 00:00:17.400
<v Maya>We will keep the commercial SDK and MCP server in private repositories while shipping a lightweight public benchmark demo.</v>

4
00:00:18.000 --> 00:00:22.800
<v Priya>Should the interactive browser A/B demo stay strictly under three buttons so mobile listeners can compare instantly?</v>

5
00:00:23.200 --> 00:00:28.100
<v Devon>Yes, decided: "Plan first, then ship — private repos for SDK internals, effortless public demos for listeners."</v>

6
00:00:28.600 --> 00:00:34.000
<v Priya>We should also connect Cloudflare Workers AI and Hermes launch skills after confirming creator approval limits. What rate limit makes sense per user?</v>`;

  function esc(val) {
    return global.C2P ? global.C2P.escapeHtml(val) : String(val ?? "");
  }

  function slugify(value) {
    return (
      String(value || "project")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 32) || "project"
    );
  }

  function normalizeTranscriptText(raw) {
    const lines = String(raw || "").replace(/^\uFEFF/, "").split(/\r?\n/);
    const out = [];
    const speakers = new Set();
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
      if (VTT_TS.test(line)) continue;

      const voiceMatch = line.match(/^<v(?:\.[^>\s]+)?\s+([^>]+)>(.*)$/i);
      if (voiceMatch) {
        const sp = voiceMatch[1].trim();
        const rest = voiceMatch[2].replace(/<\/?[^>]+>/g, "").trim();
        if (!rest) continue;
        line = `${sp}: ${rest}`;
      } else {
        line = line.replace(/<\/?(?:c|i|b|u|v|lang|ruby|rt)(?:\.[^>\s]+)?[^>]*>/gi, "").trim();
      }
      if (!line) continue;

      const m = line.match(SPEAKER_RE);
      if (m && !line.startsWith("http")) {
        const sp = m[1].trim();
        const body = m[2].trim();
        speakers.add(sp);
        if (sp === lastSpeaker && out.length > 0 && out[out.length - 1].length < 280) {
          out[out.length - 1] += " " + body;
        } else {
          out.push(`${sp}: ${body}`);
          lastSpeaker = sp;
        }
      } else {
        lastSpeaker = "";
        out.push(line);
      }
    }

    const text = out.join("\n").slice(0, MAX_NORMALIZED_CHARS);
    return { text, lineCount: out.length, speakers: Array.from(speakers) };
  }

  async function parseTranscriptFile(file) {
    const name = String(file.name || "transcript.txt");
    const lower = name.toLowerCase();
    const ext = ALLOWED_EXTENSIONS.find((e) => lower.endsWith(e));
    if (!ext) {
      throw new Error(`Unsupported file type. Please drop a ${ALLOWED_EXTENSIONS.join(", ")} file.`);
    }
    if (file.size > MAX_RAW_FILE_BYTES) {
      throw new Error(`File exceeds ${Math.round(MAX_RAW_FILE_BYTES / 1024)} KB upload cap.`);
    }
    const raw = await file.text();
    const norm = normalizeTranscriptText(raw);
    if (norm.text.trim().length < 12) {
      throw new Error("Could not extract usable text from that transcript file.");
    }
    const inferredTitle = name.replace(/\.(?:txt|md|vtt|srt)$/i, "").replace(/[_-]+/g, " ").trim();
    return { fileName: name, ext: ext.slice(1).toUpperCase(), inferredTitle, ...norm };
  }

  function buildLocalDemoHtml(project) {
    const plan = project.plan || {};
    const title = esc(project.title);
    const summary = esc(project.summary);
    const code = esc(project.pairing_code || "SAMPLE");
    const deadline = esc(project.deadline || "TBD");
    const ws = (plan.workstreams || []).slice(0, 5);
    const decs = (plan.decisions || []).slice(0, 4);
    const qs = (plan.open_questions || []).slice(0, 4);
    const headline = esc((plan.public_demos && plan.public_demos[0] && plan.public_demos[0].headline) || project.title);

    const wsHtml = ws
      .map(
        (w, i) =>
          `<div class="ws"><span class="tag ${esc((w.priority || "P1").toLowerCase())}">${esc(w.priority || "P1")}</span><div class="b"><strong>${esc(w.title)}</strong><div class="s">${esc(w.outcome || "")}</div></div><span class="st" id="s-${i}">Queued</span></div>`
      )
      .join("");
    const decHtml = decs.map((d) => `<li>${esc(d)}</li>`).join("") || "<li>Keep core code private and demo public-safe.</li>";
    const qHtml = qs.map((q) => `<li>${esc(q)}</li>`).join("") || "<li>Confirm milestone owners.</li>";

    return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>${title}</title><style>*{box-sizing:border-box}body{margin:0;padding:22px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;background:radial-gradient(700px 360px at 10% -10%,rgba(56,189,248,.16),transparent 60%),#070b14;color:#e6edf8;line-height:1.5}.wrap{max-width:740px;margin:0 auto}.meta{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px}.pill{font-size:11px;font-weight:700;padding:3px 9px;border-radius:999px;background:rgba(56,189,248,.14);color:#38bdf8;border:1px solid rgba(56,189,248,.35)}.pill.em{background:rgba(52,211,153,.14);color:#34d399;border-color:rgba(52,211,153,.35)}h1{margin:6px 0;font-size:21px}.lead{color:#93a4c3;font-size:13px;margin:0 0 14px}.actions{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px}button{border:1px solid #2c4168;background:#0e1525;color:#e6edf8;padding:9px 14px;border-radius:8px;font-size:13px;font-weight:700;cursor:pointer}button.primary{background:linear-gradient(135deg,#38bdf8,#34d399);color:#06101d;border:none}.bar{height:8px;border-radius:999px;background:#0f172a;border:1px solid #1e2d4a;overflow:hidden;margin-bottom:14px}.fill{height:100%;width:0%;background:linear-gradient(90deg,#38bdf8,#34d399);transition:width .3s ease}.panel{background:#111a2e;border:1px solid #1e2d4a;border-radius:12px;padding:14px}.ws{display:flex;gap:10px;padding:10px;border:1px solid #1e2d4a;background:#0e1525;border-radius:8px;margin-bottom:8px}.ws:last-child{margin-bottom:0}.b{flex:1;font-size:13px}.s{font-size:12px;color:#93a4c3;margin-top:2px}.tag{font-size:10px;font-weight:800;padding:2px 7px;border-radius:6px;height:fit-content}.tag.p0{background:rgba(251,113,133,.16);color:#fb7185}.tag.p1{background:rgba(56,189,248,.16);color:#38bdf8}.tag.p2{background:rgba(251,191,36,.16);color:#fbbf24}.st{font-size:11px;color:#647597;font-weight:700}.st.done{color:#34d399}ul{margin:6px 0 12px;padding-left:18px;font-size:13px;color:#cbd5e1}.hidden{display:none}.foot{margin-top:12px;font-size:11px;color:#647597;display:flex;justify-content:space-between}</style></head><body><div class="wrap"><div class="meta"><span class="pill">Interactive Prototype</span><span class="pill em">${code}</span><span class="pill">Target: ${deadline}</span></div><h1>${headline}</h1><p class="lead">${summary}</p><div class="actions"><button class="primary" id="run">Simulate Launch Flow</button><button id="tog">Show Decisions &amp; Risks</button><button id="rst">Reset</button></div><div class="bar"><div class="fill" id="fill"></div></div><div class="panel" id="p1">${wsHtml}</div><div class="panel hidden" id="p2"><strong>Consensus Decisions</strong><ul>${decHtml}</ul><strong>Open Questions</strong><ul>${qHtml}</ul></div><div class="foot"><span>${title}</span><span>Sandboxed demo &bull; max 3 buttons</span></div></div><script>const n=${ws.length};let k=0,m=false;const f=document.getElementById("fill"),p1=document.getElementById("p1"),p2=document.getElementById("p2"),t=document.getElementById("tog");document.getElementById("run").onclick=()=>{if(m){m=false;p1.classList.remove("hidden");p2.classList.add("hidden");t.textContent="Show Decisions & Risks"}if(k>=n)return;const e=document.getElementById("s-"+k);if(e){e.textContent="Verified \\u2713";e.classList.add("done")}k++;f.style.width=Math.round((k/Math.max(1,n))*100)+"%"};t.onclick=()=>{m=!m;p1.classList.toggle("hidden",m);p2.classList.toggle("hidden",!m);t.textContent=m?"Show Workstreams":"Show Decisions & Risks"};document.getElementById("rst").onclick=()=>{k=0;f.style.width="0%";for(let i=0;i<n;i++){const e=document.getElementById("s-"+i);if(e){e.textContent="Queued";e.classList.remove("done")}}};<\/script></body></html>`;
  }

  function getClientSampleProject() {
    const project = {
      pairing_code: "CTP-SAMPLE",
      title: "1-Bit Audio Format GTM",
      deadline: "2026-12-19",
      visibility: "private",
      is_public: false,
      ai_engine: "sample-preview",
      ai_model: "client-side (zero API writes)",
      demo_allowed: true,
      summary:
        "Client-side preview parsed from the 3-speaker WebVTT kickoff: ship the OSS core decoder & benchmark harness first, keep commercial SDK/MCP private, and launch a 3-button interactive A/B browser demo.",
      plan: {
        speakers: ["Maya", "Devon", "Priya"],
        decisions: [
          "Ship the OSS core decoder and deterministic benchmark harness first as P0 (Devon).",
          "Keep commercial SDK and MCP server in private repositories while publishing only a public-safe demo (Maya).",
          "Cap the interactive browser A/B demo at 3 primary buttons for fast mobile comparison (Devon & Priya).",
        ],
        open_questions: [
          "What per-user rate limit should apply once invited creators test Workers AI generation?",
          "Should mobile benchmark samples stream FLAC or quantized WebAudio blobs?",
        ],
        workstreams: [
          {
            priority: "P0",
            owner: "Devon",
            title: "OSS core decoder & deterministic benchmark harness",
            outcome: "Reproducible reference decoder with automated regression quality scores.",
          },
          {
            priority: "P0",
            owner: "Maya",
            title: "Private commercial SDK & Bearer-authenticated MCP server",
            outcome: "Private GitHub tooling repos isolated from public demo output.",
          },
          {
            priority: "P1",
            owner: "Priya",
            title: "3-button interactive browser A/B listening demo",
            outcome: "Sandboxed GitHub Pages showcase with instant mobile playback.",
          },
          {
            priority: "P1",
            owner: "Priya",
            title: "Cloudflare Workers AI synthesis & Hermes launch skills",
            outcome: "Automated transcript extraction gated behind Admin creator approval.",
          },
        ],
        agenda: [
          { phase: "Phase 1", target: "Dec 12", deliverable: "Finalize decoder contract, decisions & zero-leak policy" },
          { phase: "Phase 2", target: "Dec 15", deliverable: "Scaffold private SDK + authenticated MCP repositories" },
          { phase: "Phase 3", target: "Dec 17", deliverable: "Publish interactive 3-button browser demo preview" },
          { phase: "Phase 4", target: "Dec 19", deliverable: "Approve release via dual-gate Repo PR + Admin switch" },
        ],
        key_quotes: [
          "Plan first, then ship — private repos for SDK internals, effortless public demos for listeners.",
        ],
        private_tooling_repos: [
          { name: "1-bit-audio-core-sdk", visibility: "private", description: "Core 1-bit audio decoder & commercial SDK" },
          { name: "1-bit-audio-mcp-server", visibility: "private", description: "Authenticated MCP tool server for agent execution" },
          { name: "1-bit-audio-edge-worker", visibility: "private", description: "Cloudflare Worker API & Workers AI orchestration" },
        ],
        public_demos: [
          {
            name: "1-bit-audio-ab-demo",
            headline: "1-Bit Audio Launch & Benchmark Simulator",
            maxButtons: 3,
            interactiveGoal: "Step through verified launch deliverables and review key architecture decisions.",
          },
        ],
        agent_prompts: {
          hermes: "Run conversation-to-product for '1-Bit Audio Format GTM'. Scaffold private SDK & MCP repos, keep all defaults private, and open review PRs.",
          grokbot: "Authenticate with Authorization: Bearer $C2P_ADMIN_TOKEN and call create_plan -> scaffold_private_repo -> generate_demo -> update_status.",
        },
      },
    };
    project.demo_html = buildLocalDemoHtml(project);
    return project;
  }

  function buildPlanMarkdown(project) {
    const p = project.plan || {};
    const lines = [
      `# ${project.title || "Conversation-to-Product Plan"}`,
      "",
      `- **Pairing Code:** \`${project.pairing_code || "N/A"}\``,
      `- **Visibility:** \`${project.visibility || "private"}\` (private by default)`,
      `- **Target Deadline:** ${project.deadline || "TBD"}`,
      `- **Synthesis Engine:** \`${project.ai_engine || "deterministic"}\`${project.ai_model ? ` (${project.ai_model})` : ""}`,
      ...(p.speakers && p.speakers.length ? [`- **Speakers:** ${p.speakers.join(", ")}`] : []),
      "",
      "## Summary",
      project.summary || "",
      "",
    ];
    if (p.decisions && p.decisions.length) {
      lines.push("## Consensus Decisions", ...p.decisions.map((d) => `- ${d}`), "");
    }
    if (p.open_questions && p.open_questions.length) {
      lines.push("## Open Questions & Risks", ...p.open_questions.map((q) => `- ${q}`), "");
    }
    if (p.workstreams && p.workstreams.length) {
      lines.push("## Prioritized Workstreams");
      for (const w of p.workstreams) {
        const who = w.owner ? ` _(${w.owner})_` : "";
        lines.push(`- **[${w.priority}]** ${w.title}${who} — ${w.outcome || ""}`);
      }
      lines.push("");
    }
    if (p.agenda && p.agenda.length) {
      lines.push("## Phased Agenda", "| Phase | Target | Deliverable |", "| --- | --- | --- |");
      for (const a of p.agenda) {
        lines.push(`| ${a.phase} | ${a.target} | ${a.deliverable} |`);
      }
      lines.push("");
    }
    if (p.key_quotes && p.key_quotes.length) {
      lines.push("## Key Quotes", ...p.key_quotes.map((q) => `> "${q}"`), "");
    }
    if (p.private_tooling_repos && p.private_tooling_repos.length) {
      lines.push("## Private Tooling Repositories");
      for (const r of p.private_tooling_repos) {
        lines.push(`- \`${r.name}\` (\`private\`) — ${r.description}`);
      }
      lines.push("");
    }
    if (p.public_demos && p.public_demos.length) {
      lines.push("## Public Demo Specifications");
      for (const d of p.public_demos) {
        lines.push(`- **${d.headline}** (\`${d.name}\`, max ${d.maxButtons || 3} buttons) — ${d.interactiveGoal || ""}`);
      }
      lines.push("");
    }
    if (p.agent_prompts) {
      lines.push(
        "## Ready-to-Use Agent Prompts",
        "### Hermes",
        "```text",
        p.agent_prompts.hermes || "",
        "```",
        "### Grokbot (Authenticated MCP)",
        "```text",
        p.agent_prompts.grokbot || "",
        "```",
        ""
      );
    }
    return lines.join("\n");
  }

  function buildScaffoldScript(project) {
    const slug = slugify(project.title);
    const planMd = buildPlanMarkdown(project).replace(/__C2P_EOF__/g, "C2P_EOF");
    const demoHtml = (project.demo_html || buildLocalDemoHtml(project)).replace(/__C2P_DEMO_EOF__/g, "C2P_DEMO_EOF");
    const repos = (project.plan && project.plan.private_tooling_repos) || [];
    const ghLines = repos
      .map(
        (r) =>
          `# gh repo create ${slugify(r.name)} --private --description "${String(r.description || "").replace(/"/g, "'")}"`
      )
      .join("\n");

    return `#!/usr/bin/env bash
set -euo pipefail

# Runnable local scaffold generated by Conversation-to-Product
PROJECT_DIR="${slug}"
mkdir -p "$PROJECT_DIR/docs"

cat <<'__C2P_EOF__' > "$PROJECT_DIR/PLAN.md"
${planMd}
__C2P_EOF__

cat <<'__C2P_DEMO_EOF__' > "$PROJECT_DIR/docs/index.html"
${demoHtml}
__C2P_DEMO_EOF__

cat <<'__C2P_IGNORE__' > "$PROJECT_DIR/.gitignore"
.env
.env.*
node_modules/
__pycache__/
.wrangler/
__C2P_IGNORE__

echo "Scaffolded private project workspace in ./$PROJECT_DIR"
echo "Open ./$PROJECT_DIR/docs/index.html in a browser to test the interactive prototype."
echo ""
echo "Optional: initialize git and create private GitHub repo(s):"
echo "  cd $PROJECT_DIR && git init && git add -A && git commit -m 'chore: initial scaffold'"
${ghLines ? `echo '${ghLines.replace(/'/g, "")}'` : ""}
`;
  }

  function downloadTextFile(filename, content, mime = "text/plain;charset=utf-8") {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function renderStudioTabs(container, project, opts = {}) {
    const plan = project.plan || {};
    const slug = slugify(project.title);
    const uid = "st-" + Math.random().toString(36).slice(2, 8);
    const demoHtml = project.demo_html || (project.demo_allowed !== false ? buildLocalDemoHtml(project) : null);
    const ghCommands = (plan.private_tooling_repos || [])
      .map((r) => `gh repo create ${slugify(r.name)} --private --description "${String(r.description || "").replace(/"/g, "'")}"`)
      .join("\n");

    const speakersHtml =
      (plan.speakers || []).map((s) => `<span class="pill violet">${esc(s)}</span>`).join("") ||
      '<span class="dim">No explicit speaker labels detected.</span>';

    const decisionsHtml =
      (plan.decisions || []).map((d) => `<div class="list-item">${esc(d)}</div>`).join("") ||
      '<div class="list-item dim">No explicit consensus decision cues detected yet.</div>';

    const questionsHtml =
      (plan.open_questions || []).map((q) => `<div class="list-item">${esc(q)}</div>`).join("") ||
      '<div class="list-item dim">No unresolved open questions flagged.</div>';

    const quotesHtml =
      (plan.key_quotes || []).map((q) => `<div class="list-item"><em>&ldquo;${esc(q)}&rdquo;</em></div>`).join("") ||
      '<div class="list-item dim">No verbatim quotes captured.</div>';

    const wsHtml = (plan.workstreams || [])
      .map(
        (w) => `<div class="list-item">
          <div class="row" style="justify-content:space-between;">
            <div>
              <span class="pill ${w.priority === "P0" ? "rose" : w.priority === "P1" ? "cyan" : "amber"}">${esc(w.priority)}</span>
              <strong style="margin-left:6px;">${esc(w.title)}</strong>
            </div>
            ${w.owner ? `<span class="pill violet">${esc(w.owner)}</span>` : ""}
          </div>
          <div class="dim" style="margin-top:5px;">${esc(w.outcome)}</div>
        </div>`
      )
      .join("");

    const agendaHtml = (plan.agenda || [])
      .map(
        (a) => `<div class="list-item">
          <strong>${esc(a.phase)}</strong> <span class="dim">(${esc(a.target)})</span>
          <div class="muted" style="font-size:13px;margin-top:3px;">${esc(a.deliverable)}</div>
        </div>`
      )
      .join("");

    const engineBadge =
      project.ai_engine === "workers-ai"
        ? `<span class="pill emerald">Workers AI (${esc(project.ai_model || "edge")})</span>`
        : project.ai_engine === "sample-preview"
        ? `<span class="pill cyan">Client-Side Sample &bull; Zero API Writes</span>`
        : `<span class="pill amber">Deterministic Fallback</span>`;

    const demoPanelHtml = demoHtml
      ? `<div class="demo-frame-wrap">
          <div class="demo-frame-bar">
            <span>Sandboxed Live Prototype (<code>sandbox="allow-scripts"</code>) &bull; Interactive</span>
            <button type="button" class="btn btn-secondary btn-sm" id="${uid}-dl-demo-top">Download demo.html</button>
          </div>
          <iframe class="demo-frame" sandbox="allow-scripts" title="Interactive demo preview" id="${uid}-iframe"></iframe>
        </div>`
      : `<div class="alert info">Live public interactive demo previews are currently switched <strong>OFF</strong> by the repository Admin (<code>public_demos_enabled = false</code>).</div>`;

    container.innerHTML = `
      <div class="pill-row" style="margin-bottom:10px;">
        <span class="pill cyan">${esc(project.pairing_code || "CTP-SAMPLE")}</span>
        <span class="pill ${project.is_public ? "emerald" : "amber"}">${project.is_public ? "Public" : "Private by Default"}</span>
        ${engineBadge}
      </div>
      <h3 style="font-size:20px;margin-bottom:4px;">${esc(project.title)}</h3>
      <p class="muted" style="margin-top:0;font-size:14px;">${esc(project.summary)}</p>

      <div class="tab-bar" role="tablist">
        <button type="button" class="tab-btn active" data-tab="plan">Plan &amp; Roadmap</button>
        <button type="button" class="tab-btn" data-tab="decisions">Decisions &amp; Speakers (${(plan.decisions || []).length})</button>
        <button type="button" class="tab-btn" data-tab="demo">Live Demo Preview</button>
        <button type="button" class="tab-btn" data-tab="export">Export &amp; Launch</button>
      </div>

      <div data-panel="plan">
        <div class="grid-2">
          <div><div class="dim" style="margin-bottom:8px;font-weight:700;">PRIORITIZED WORKSTREAMS</div>${wsHtml}</div>
          <div><div class="dim" style="margin-bottom:8px;font-weight:700;">PHASED AGENDA</div>${agendaHtml}</div>
        </div>
      </div>

      <div data-panel="decisions" class="hidden">
        <div style="margin-bottom:12px;"><div class="dim" style="margin-bottom:6px;font-weight:700;">DETECTED SPEAKERS</div><div class="pill-row">${speakersHtml}</div></div>
        <div class="grid-2">
          <div><div class="dim" style="margin-bottom:8px;font-weight:700;">CONSENSUS DECISIONS</div>${decisionsHtml}</div>
          <div><div class="dim" style="margin-bottom:8px;font-weight:700;">OPEN QUESTIONS &amp; RISKS</div>${questionsHtml}</div>
        </div>
        <div style="margin-top:14px;"><div class="dim" style="margin-bottom:8px;font-weight:700;">VERBATIM KEY QUOTES</div>${quotesHtml}</div>
      </div>

      <div data-panel="demo" class="hidden">${demoPanelHtml}</div>

      <div data-panel="export" class="hidden">
        <div class="row" style="margin-bottom:14px;">
          <button type="button" class="btn btn-primary btn-sm" id="${uid}-dl-plan">Download PLAN.md</button>
          <button type="button" class="btn btn-secondary btn-sm" id="${uid}-dl-demo" ${demoHtml ? "" : "disabled"}>Download demo.html</button>
          <button type="button" class="btn btn-secondary btn-sm" id="${uid}-dl-scaffold">Download scaffold-${esc(slug)}.sh</button>
          <button type="button" class="btn btn-secondary btn-sm" id="${uid}-dl-json">Download JSON</button>
        </div>
        ${
          ghCommands
            ? `<div class="list-item">
                <div class="row" style="justify-content:space-between;">
                  <strong>Private GitHub Repo Commands</strong>
                  <button type="button" class="btn btn-secondary btn-sm" id="${uid}-copy-gh">Copy gh Commands</button>
                </div>
                <pre>${esc(ghCommands)}</pre>
              </div>`
            : ""
        }
        <div class="grid-2" style="margin-top:10px;">
          <div class="list-item">
            <div class="row" style="justify-content:space-between;">
              <strong>Hermes Agent Prompt</strong>
              <button type="button" class="btn btn-secondary btn-sm" id="${uid}-copy-hermes">Copy</button>
            </div>
            <pre style="white-space:pre-wrap;">${esc((plan.agent_prompts && plan.agent_prompts.hermes) || "")}</pre>
          </div>
          <div class="list-item">
            <div class="row" style="justify-content:space-between;">
              <strong>Grokbot Prompt (Auth MCP)</strong>
              <button type="button" class="btn btn-secondary btn-sm" id="${uid}-copy-grok">Copy</button>
            </div>
            <pre style="white-space:pre-wrap;">${esc((plan.agent_prompts && plan.agent_prompts.grokbot) || "")}</pre>
          </div>
        </div>
      </div>
    `;

    // Populate sandboxed iframe srcdoc via property (safely avoids attribute quoting issues)
    const iframe = container.querySelector(`#${uid}-iframe`);
    if (iframe && demoHtml) {
      iframe.srcdoc = demoHtml;
    }

    // Wire tab switcher
    const tabBtns = container.querySelectorAll(".tab-btn");
    const panels = container.querySelectorAll("[data-panel]");
    tabBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.dataset.tab;
        tabBtns.forEach((b) => b.classList.toggle("active", b === btn));
        panels.forEach((p) => p.classList.toggle("hidden", p.dataset.panel !== target));
      });
    });

    const wireDl = (id, fn) => {
      const el = container.querySelector(`#${id}`);
      if (el) el.addEventListener("click", fn);
    };
    const wireCopy = (id, text, defaultLabel) => {
      const el = container.querySelector(`#${id}`);
      if (!el || !global.C2P) return;
      el.addEventListener("click", async () => {
        await global.C2P.copyText(text);
        el.textContent = "Copied!";
        setTimeout(() => (el.textContent = defaultLabel), 1400);
      });
    };

    wireDl(`${uid}-dl-plan`, () => downloadTextFile(`${slug}-PLAN.md`, buildPlanMarkdown(project), "text/markdown;charset=utf-8"));
    wireDl(`${uid}-dl-demo`, () => demoHtml && downloadTextFile(`${slug}-demo.html`, demoHtml, "text/html;charset=utf-8"));
    wireDl(`${uid}-dl-demo-top`, () => demoHtml && downloadTextFile(`${slug}-demo.html`, demoHtml, "text/html;charset=utf-8"));
    wireDl(`${uid}-dl-scaffold`, () => downloadTextFile(`scaffold-${slug}.sh`, buildScaffoldScript(project), "text/x-shellscript;charset=utf-8"));
    wireDl(`${uid}-dl-json`, () => downloadTextFile(`${slug}-package.json`, JSON.stringify(project, null, 2), "application/json;charset=utf-8"));
    wireCopy(`${uid}-copy-gh`, ghCommands, "Copy gh Commands");
    wireCopy(`${uid}-copy-hermes`, (plan.agent_prompts && plan.agent_prompts.hermes) || "", "Copy");
    wireCopy(`${uid}-copy-grok`, (plan.agent_prompts && plan.agent_prompts.grokbot) || "", "Copy");

    if (opts.defaultTab) {
      const targetBtn = container.querySelector(`.tab-btn[data-tab="${opts.defaultTab}"]`);
      if (targetBtn) targetBtn.click();
    }
  }

  global.C2PTools = {
    SAMPLE_VTT,
    normalizeTranscriptText,
    parseTranscriptFile,
    getClientSampleProject,
    buildLocalDemoHtml,
    buildPlanMarkdown,
    buildScaffoldScript,
    downloadTextFile,
    renderStudioTabs,
  };
})(window);
