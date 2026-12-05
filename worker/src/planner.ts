/**
 * planner.ts — Lightweight edge Conversation-to-Product plan synthesizer.
 *
 * Converts a bounded transcript into a public-safe structured plan,
 * private tooling repo specs, public GitHub Pages demo specs, and agent prompts.
 * Never persists raw transcripts.
 */

import { clampText, redactSensitive } from "./sanitize";

export interface Workstream {
  priority: "P0" | "P1" | "P2";
  title: string;
  outcome: string;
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
  plan: StructuredPlan;
}

const TOOLING_KEYWORDS: ReadonlyArray<readonly [string, string, string]> = [
  ["mcp", "mcp-server", "Model Context Protocol tool server for agent workflows"],
  ["hermes", "hermes-skill", "Autonomous Hermes agent skill and operational playbook"],
  ["grokbot", "grokbot-routines", "Prompt pack and execution routines for Grokbot"],
  ["telegram", "telegram-bot", "Telegram onboarding bot with inline pairing buttons"],
  ["cloudflare", "edge-worker", "Cloudflare Worker API and D1/R2 edge services"],
  ["sdk", "core-sdk", "Core developer SDK and typed integration library"],
  ["cli", "operator-cli", "Zero-leak command-line interface for automation"],
  ["audio", "audio-engine", "Core audio processing and playback engine"],
  ["benchmark", "benchmark-suite", "Automated benchmark and comparison harness"],
  ["api", "service-api", "Backend API service and schema migrations"],
];

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "project"
  );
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
    if (line.length >= 6) return line.slice(0, 100);
  }
  return "Untitled Conversation Project";
}

export function buildPlanFromTranscript(
  rawTranscript: string,
  pairingCode: string,
  explicitTitle?: string,
  explicitDeadline?: string
): SynthesizedProject {
  const cleanTranscript = redactSensitive(rawTranscript.slice(0, 48 * 1024)).trim();
  const title = extractTitle(cleanTranscript, explicitTitle);
  const deadline = clampText(explicitDeadline, 40, "TBD");

  const candidates: string[] = [];
  for (const rawLine of cleanTranscript.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (/^(?:[-*•]|\d+[.)])\s+/.test(line)) {
      const item = line.replace(/^(?:[-*•]|\d+[.)])\s+/, "").trim();
      if (item.length >= 8) candidates.push(item);
    }
  }
  if (candidates.length === 0) {
    const sentences = cleanTranscript.split(/(?<=[.!?])\s+/);
    for (const s of sentences) {
      const trimmed = s.trim();
      if (trimmed.length >= 16) candidates.push(trimmed);
      if (candidates.length >= 6) break;
    }
  }

  const workstreams: Workstream[] = candidates.slice(0, 6).map((item, idx) => {
    const lower = item.toLowerCase();
    let priority: "P0" | "P1" | "P2" = "P2";
    if (idx < 2 || /\b(must|critical|core|security|p0|launch|plan)\b/.test(lower)) {
      priority = "P0";
    } else if (idx < 4 || /\b(demo|api|cloudflare|ci|test|p1|worker|pr)\b/.test(lower)) {
      priority = "P1";
    }
    return {
      priority,
      title: item.slice(0, 140),
      outcome: `Verified deliverable with tests and review PR for: ${item.slice(0, 80)}`,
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
  const quoteMatches = cleanTranscript.matchAll(/["“]([^"”]{14,180})["”]/g);
  for (const match of quoteMatches) {
    keyQuotes.push(match[1].trim());
    if (keyQuotes.length >= 4) break;
  }
  if (keyQuotes.length === 0) {
    for (const rawLine of cleanTranscript.split(/\r?\n/)) {
      const line = rawLine.trim().replace(/^[-*•#\s]+/, "");
      if (line.length >= 20 && line.length <= 160) {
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
    interactiveGoal: `Public-safe interactive GitHub Pages showcase for ${ws.priority} workstream`,
  }));

  const phaseDefaults = [
    "Extract structured plan, priorities, quotes, and zero-leak contracts",
    "Scaffold private tooling repositories and CI guardrails",
    "Ship public-safe interactive GitHub Pages demos and pairing status",
    "Run E2E dogfood verification and submit review PRs",
  ];
  const agenda: AgendaItem[] = phaseDefaults.map((fallback, idx) => ({
    phase: `Phase ${idx + 1}`,
    target: deadline === "TBD" ? `Milestone ${idx + 1}` : deadline,
    deliverable: workstreams[idx]?.title.slice(0, 110) ?? fallback,
  }));

  const p0Count = workstreams.filter((w) => w.priority === "P0").length;
  const summary = `Structured plan for '${title}' with ${workstreams.length} prioritized workstream(s) (${p0Count} P0), ${privateRepos.length} private tooling blueprint(s), and ${publicDemos.length} public demo spec(s).`;

  return {
    title,
    deadline,
    summary,
    plan: {
      workstreams,
      agenda,
      key_quotes: keyQuotes,
      private_tooling_repos: privateRepos,
      public_demos: publicDemos,
      agent_prompts: {
        hermes: `Run conversation-to-product for '${title}' (code ${pairingCode}). Scaffold ${privateRepos.length} private repo(s), publish public-safe demos, emit anonymized CI telemetry, and submit every workflow improvement as a PR.`,
        grokbot: `Call MCP tools create_plan -> scaffold_private_repo -> generate_demo -> update_status('${pairingCode}') -> report_signal for '${title}'.`,
      },
    },
  };
}
