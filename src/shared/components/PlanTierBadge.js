"use client";

import { cn } from "@/shared/utils/cn";

const IGNORED_PLAN_VALUES = new Set([
  "",
  "unknown",
  "antigravity",
  "claude code",
  "n/a",
  "none",
  "null",
  "undefined",
]);

/**
 * Normalize raw plan / tier strings from any provider (Antigravity, Gemini CLI,
 * OpenAI Codex/ChatGPT, Claude, GitHub Copilot, Cursor, Kiro, etc.) into a clean
 * OmniRoute-style display label + tier category.
 */
export function normalizePlanBadgeInfo(rawPlan, rawDetail = null, workspaceName = null) {
  const raw = String(rawPlan || "").trim();
  if (!raw || IGNORED_PLAN_VALUES.has(raw.toLowerCase())) {
    return null;
  }

  const lower = raw.toLowerCase();
  let label = raw;
  let tier = "default";

  // Ultra / Max 20x / Pro Max
  if (lower === "g1-ultra-tier" || lower.includes("ultra")) {
    label = "Ultra";
    tier = "ultra";
  } else if (lower.includes("20x")) {
    label = "Max 20x";
    tier = "ultra";
  } else if (lower === "pro_max" || lower === "promax" || lower === "pro max" || lower === "chatgptpromax") {
    label = "Pro Max";
    tier = "ultra";
  }
  // Claude Max / 5x
  else if (lower.includes("5x")) {
    label = "Max 5x";
    tier = "max";
  } else if (lower === "max" || lower === "claude_max" || lower.includes("claude max")) {
    label = "Max";
    tier = "max";
  }
  // Enterprise
  else if (lower.includes("enterprise")) {
    label = "Enterprise";
    tier = "enterprise";
  }
  // Business / Team / Edu
  else if (lower === "team" || lower === "business" || lower === "chatgptteamplan" || lower.includes("copilot_for_business") || lower.includes("_business")) {
    label = lower === "claude_team" ? "Team" : "Business";
    tier = "business";
  } else if (lower === "claude_team") {
    label = "Team";
    tier = "business";
  } else if (lower === "edu") {
    label = "Edu";
    tier = "business";
  }
  // Pro / Individual paid
  else if (lower === "pro_lite" || lower === "prolite" || lower === "pro lite" || lower === "chatgptprolite") {
    label = "Pro Lite";
    tier = "pro";
  } else if (
    lower === "pro" ||
    lower === "g1-pro-tier" ||
    lower === "google ai pro" ||
    lower === "claude_pro" ||
    lower === "chatgptpro" ||
    lower === "individual" ||
    lower.includes("copilot_for_individual") ||
    /\bpro\b/.test(lower)
  ) {
    label = "Pro";
    tier = "pro";
  }
  // Plus / Go / Standard
  else if (lower === "plus" || lower === "chatgptplusplan" || /\bplus\b/.test(lower)) {
    label = "Plus";
    tier = "plus";
  } else if (lower === "go" || lower === "chatgptgoplan") {
    label = "Go";
    tier = "plus";
  } else if (lower === "standard" || lower === "standard-tier") {
    label = "Standard";
    tier = "plus";
  }
  // Free / Trial
  else if (lower === "free" || lower === "free-tier" || lower === "chatgptfreeplan" || lower.includes("free")) {
    label = "Free";
    tier = "free";
  } else if (lower.includes("trial")) {
    label = "Trial";
    tier = "free";
  } else {
    label = raw.length <= 18 ? raw : `${raw.slice(0, 16)}…`;
    tier = "default";
  }

  const tooltipParts = [];
  if (rawDetail && String(rawDetail).trim()) {
    tooltipParts.push(String(rawDetail).trim());
  } else {
    tooltipParts.push(`Plan: ${label}`);
  }
  if (workspaceName && !tooltipParts.some((p) => p.includes(workspaceName))) {
    tooltipParts.push(workspaceName);
  }

  return {
    label,
    tier,
    tooltip: tooltipParts.join(" · "),
  };
}

export function resolveConnectionPlanInfo(connection, quotaEntry = null) {
  const psd = connection?.providerSpecificData || {};
  const rawPlan =
    quotaEntry?.plan ||
    quotaEntry?.raw?.plan ||
    psd.subscriptionPlan ||
    psd.chatgptPlanType ||
    psd.plan ||
    null;
  const rawDetail =
    quotaEntry?.raw?.planDetail ||
    psd.subscriptionPlanDetail ||
    null;
  const workspaceName =
    quotaEntry?.raw?.workspaceName ||
    psd.workspaceName ||
    null;

  return normalizePlanBadgeInfo(rawPlan, rawDetail, workspaceName);
}

const TIER_STYLES = {
  ultra:
    "bg-gradient-to-r from-fuchsia-500/15 via-purple-500/15 to-indigo-500/15 text-fuchsia-600 dark:text-fuchsia-300 ring-1 ring-inset ring-fuchsia-500/35 shadow-[0_0_10px_-3px_rgba(217,70,239,0.4)]",
  max:
    "bg-amber-500/15 text-amber-700 dark:text-amber-300 ring-1 ring-inset ring-amber-500/35",
  enterprise:
    "bg-violet-500/15 text-violet-700 dark:text-violet-300 ring-1 ring-inset ring-violet-500/35",
  business:
    "bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 ring-1 ring-inset ring-cyan-500/35",
  pro:
    "bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 ring-1 ring-inset ring-indigo-500/35",
  plus:
    "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 ring-1 ring-inset ring-emerald-500/35",
  free:
    "bg-black/[0.04] text-text-muted ring-1 ring-inset ring-black/10 dark:bg-white/[0.06] dark:ring-white/10",
  default:
    "bg-primary/10 text-primary ring-1 ring-inset ring-primary/25",
};

export default function PlanTierBadge({
  plan,
  detail = null,
  workspaceName = null,
  size = "xs",
  className = "",
}) {
  const info = normalizePlanBadgeInfo(plan, detail, workspaceName);
  if (!info) return null;

  const sizeClass =
    size === "sm"
      ? "px-2 py-0.5 text-[10px]"
      : "px-1.5 py-0.5 text-[10px] leading-none";

  return (
    <span
      title={info.tooltip}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full font-semibold tracking-tight select-none",
        sizeClass,
        TIER_STYLES[info.tier] || TIER_STYLES.default,
        className
      )}
    >
      {info.tier === "ultra" && (
        <span className="size-1.5 rounded-full bg-fuchsia-400 animate-pulse" />
      )}
      {info.label}
    </span>
  );
}
