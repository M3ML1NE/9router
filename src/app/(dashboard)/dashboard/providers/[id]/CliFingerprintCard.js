"use client";

import { useCallback, useEffect, useState } from "react";
import PropTypes from "prop-types";
import { Card, Badge, Toggle } from "@/shared/components";
import { useNotificationStore } from "@/store/notificationStore";

const PLATFORM_OPTIONS = [
  { value: "auto", label: "Auto (Host OS/Arch)" },
  { value: "darwin-arm64", label: "macOS (darwin / arm64)" },
  { value: "linux-amd64", label: "Linux (linux / amd64)" },
  { value: "windows-amd64", label: "Windows (windows / amd64)" },
];

const TLS_PROFILES = [
  { value: "off", label: "Off — Standard Node.js TLS" },
  { value: "bun-boringssl", label: "Bun / BoringSSL — Native CLI Cipher List (Claude Code)" },
  { value: "chrome", label: "Chrome 146 — BoringSSL + HTTP/2 Impersonation" },
  { value: "safari", label: "Safari 18 — macOS TLS Impersonation" },
  { value: "firefox", label: "Firefox 136 — NSS TLS Impersonation" },
];

const SYSTEM_PROMPT_MODES = [
  {
    value: "off",
    label: "Off — Keep client system prompt",
    hint: "Sends the client's system prompt untouched.",
  },
  {
    value: "prepend",
    label: "Prepend — Inject native CLI identity first",
    hint: "Prepends the official CLI identity prompt while keeping your client's instructions.",
  },
  {
    value: "move-to-user",
    label: "Move to User Turn — Anti-Ban (Recommended for Antigravity)",
    hint: "Keeps only the native CLI prompt in system and moves client system instructions to the first user message (avoids Antigravity 429 prompt fingerprinting).",
  },
  {
    value: "strict",
    label: "Strict — Native CLI system prompt only",
    hint: "Drops third-party system prompts completely and sends only the official CLI prompt template.",
  },
];

export default function CliFingerprintCard({ providerId }) {
  const notify = useNotificationStore();
  const [expanded, setExpanded] = useState(false);
  const [preset, setPreset] = useState(null);
  const [saving, setSaving] = useState(false);
  const [showWirePreview, setShowWirePreview] = useState(false);
  const [config, setConfig] = useState({
    enabled: false,
    cloakMode: "always",
    profile: "",
    platform: "auto",
    tlsProfile: "off",
    isolateDevice: false,
    jitterMinMs: 0,
    jitterMaxMs: 0,
    maxRpmPerAccount: 0,
    userAgent: "",
    orderHeaders: true,
    orderBodyFields: true,
    sanitizeHeaders: true,
    systemPromptMode: "off",
    obfuscateSensitiveWords: false,
    scrubGiveawayPatterns: false,
    sensitiveWordsText: "",
    regexRulesText: "",
  });

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/providers/${providerId}/overrides`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        const builtin = data.builtinFingerprint || null;
        setPreset(builtin);
        const defaultWords = (builtin?.defaultSensitiveWords || []).join(", ");
        const saved = data.fingerprint || null;
        if (saved) {
          setConfig({
            enabled: Boolean(saved.enabled),
            cloakMode: saved.cloakMode || "always",
            profile: saved.profile || builtin?.defaultProfile || "",
            platform: saved.platform || "auto",
            tlsProfile: saved.tlsProfile || "off",
            isolateDevice: Boolean(saved.isolateDevice),
            jitterMinMs: Number(saved.jitterMinMs) || 0,
            jitterMaxMs: Number(saved.jitterMaxMs) || 0,
            maxRpmPerAccount: Number(saved.maxRpmPerAccount) || 0,
            userAgent: saved.userAgent || "",
            orderHeaders: saved.orderHeaders !== false,
            orderBodyFields: saved.orderBodyFields !== false,
            sanitizeHeaders: saved.sanitizeHeaders !== false,
            systemPromptMode: saved.systemPromptMode || "off",
            obfuscateSensitiveWords: Boolean(saved.obfuscateSensitiveWords),
            scrubGiveawayPatterns: Boolean(saved.scrubGiveawayPatterns),
            sensitiveWordsText: Array.isArray(saved.sensitiveWords) && saved.sensitiveWords.length > 0
              ? saved.sensitiveWords.join(", ")
              : defaultWords,
            regexRulesText: Array.isArray(saved.regexReplacements) && saved.regexReplacements.length > 0
              ? saved.regexReplacements.map((r) => `${r.pattern} => ${r.replacement || ""}`).join("\n")
              : "",
          });
        } else if (builtin) {
          setConfig((prev) => ({
            ...prev,
            profile: builtin.defaultProfile || Object.keys(builtin.profiles || {})[0] || "",
            sensitiveWordsText: defaultWords,
          }));
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [providerId]);

  const parseWords = (text) =>
    String(text || "")
      .split(/[,\n]/)
      .map((w) => w.trim())
      .filter(Boolean);

  const parseRegexRules = (text) =>
    String(text || "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const idx = line.indexOf("=>");
        if (idx < 0) return { pattern: line, replacement: "" };
        return {
          pattern: line.slice(0, idx).trim(),
          replacement: line.slice(idx + 2).trim(),
        };
      })
      .filter((r) => r.pattern);

  const save = useCallback(async (nextConfig = config) => {
    setSaving(true);
    try {
      const sensitiveWords = parseWords(nextConfig.sensitiveWordsText);
      const regexReplacements = parseRegexRules(nextConfig.regexRulesText);
      const minJ = Math.max(0, Number.parseInt(nextConfig.jitterMinMs, 10) || 0);
      const maxJ = Math.max(minJ, Number.parseInt(nextConfig.jitterMaxMs, 10) || 0);
      const maxRpm = Math.max(0, Number.parseInt(nextConfig.maxRpmPerAccount, 10) || 0);
      const payload = {
        fingerprint: {
          enabled: Boolean(nextConfig.enabled),
          cloakMode: nextConfig.cloakMode || "always",
          profile: nextConfig.profile || undefined,
          platform: nextConfig.platform || "auto",
          tlsProfile: nextConfig.tlsProfile || "off",
          isolateDevice: Boolean(nextConfig.isolateDevice),
          jitterMinMs: minJ,
          jitterMaxMs: maxJ,
          maxRpmPerAccount: maxRpm,
          userAgent: nextConfig.userAgent?.trim() || undefined,
          orderHeaders: nextConfig.orderHeaders !== false,
          orderBodyFields: nextConfig.orderBodyFields !== false,
          sanitizeHeaders: nextConfig.sanitizeHeaders !== false,
          systemPromptMode: nextConfig.systemPromptMode || "off",
          obfuscateSensitiveWords: Boolean(nextConfig.obfuscateSensitiveWords),
          scrubGiveawayPatterns: Boolean(nextConfig.scrubGiveawayPatterns),
          sensitiveWords: sensitiveWords.length > 0 ? sensitiveWords : undefined,
          regexReplacements: regexReplacements.length > 0 ? regexReplacements : undefined,
        },
      };
      const res = await fetch(`/api/providers/${providerId}/overrides`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        notify.error(err.error || "Failed to save CLI fingerprint settings");
        return;
      }
      notify.success("CLI fingerprint & anti-ban settings saved");
    } finally {
      setSaving(false);
    }
  }, [config, providerId, notify]);

  const applyRecommendedAntiBan = useCallback(() => {
    const pKey = preset?.providerKey;
    const isAg = pKey === "antigravity";
    const isClaude = pKey === "claude";
    const recommended = {
      ...config,
      enabled: true,
      cloakMode: "auto",
      profile: preset?.defaultProfile || config.profile,
      platform: isAg ? "darwin-arm64" : config.platform || "auto",
      tlsProfile: isClaude ? "bun-boringssl" : "chrome",
      isolateDevice: true,
      jitterMinMs: 80,
      jitterMaxMs: 280,
      maxRpmPerAccount: config.maxRpmPerAccount || 0,
      orderHeaders: true,
      orderBodyFields: true,
      sanitizeHeaders: true,
      systemPromptMode: isAg ? "move-to-user" : "prepend",
      obfuscateSensitiveWords: true,
      scrubGiveawayPatterns: true,
      sensitiveWordsText: config.sensitiveWordsText || (preset?.defaultSensitiveWords || []).join(", "),
    };
    setConfig(recommended);
    save(recommended);
  }, [config, preset, save]);

  const resetToDefault = useCallback(async () => {
    const defaultProfile = preset?.defaultProfile || Object.keys(preset?.profiles || {})[0] || "";
    const resetCfg = {
      enabled: false,
      cloakMode: "always",
      profile: defaultProfile,
      platform: "auto",
      tlsProfile: "off",
      isolateDevice: false,
      jitterMinMs: 0,
      jitterMaxMs: 0,
      maxRpmPerAccount: 0,
      userAgent: "",
      orderHeaders: true,
      orderBodyFields: true,
      sanitizeHeaders: true,
      systemPromptMode: "off",
      obfuscateSensitiveWords: false,
      scrubGiveawayPatterns: false,
      sensitiveWordsText: (preset?.defaultSensitiveWords || []).join(", "),
      regexRulesText: "",
    };
    setConfig(resetCfg);
    setSaving(true);
    try {
      const res = await fetch(`/api/providers/${providerId}/overrides`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fingerprint: null }),
      });
      if (res.ok) notify.success("CLI fingerprint reset to default");
    } finally {
      setSaving(false);
    }
  }, [preset, providerId, notify]);

  if (!preset) return null;

  const profiles = preset.profiles || {};
  const profileList = Object.values(profiles);
  const activeProfile = profiles[config.profile] || profiles[preset.defaultProfile] || profileList[0] || null;
  const activeSystemMode = SYSTEM_PROMPT_MODES.find((m) => m.value === config.systemPromptMode) || SYSTEM_PROMPT_MODES[0];

  return (
    <Card padding="xs">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between text-left"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="material-symbols-outlined text-primary text-[20px]">fingerprint</span>
          <span className="text-sm font-semibold">CLI Fingerprint & Anti-Ban Emulation</span>
          {config.enabled ? (
            <Badge variant="success" size="sm">
              {activeProfile?.label || "Active"}
            </Badge>
          ) : (
            <Badge variant="default" size="sm">Off</Badge>
          )}
          {config.enabled && config.tlsProfile && config.tlsProfile !== "off" && (
            <Badge variant="info" size="sm">TLS: {config.tlsProfile}</Badge>
          )}
          {config.enabled && config.isolateDevice && (
            <Badge variant="info" size="sm">Device Isolated</Badge>
          )}
          {config.enabled && config.obfuscateSensitiveWords && (
            <Badge variant="info" size="sm">ZWJ Cloak</Badge>
          )}
          {config.enabled && config.systemPromptMode !== "off" && (
            <Badge variant="info" size="sm">System: {config.systemPromptMode}</Badge>
          )}
        </div>
        <span className="material-symbols-outlined text-text-muted">
          {expanded ? "expand_less" : "expand_more"}
        </span>
      </button>

      {expanded && (
        <div className="mt-3 border-t border-border pt-3 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-text-main">Enable CLI Compatibility & Anti-Ban Suite</p>
              <p className="text-xs text-text-muted">
                Full-stack {preset.label} emulation: TLS/JA4 handshake (wreq-js), HTTP/JSON wire order, per-account virtual device isolation, human-timing jitter, and prompt/keyword cloaking.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={applyRecommendedAntiBan}
                className="rounded-md border border-primary/40 bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary hover:bg-primary/20 disabled:opacity-50"
                title="Applies optimal TLS + wire fingerprint + virtual device isolation + prompt cloaking + jitter"
              >
                Recommended Anti-Ban
              </button>
              <Toggle
                size="sm"
                checked={config.enabled}
                onChange={(checked) => setConfig((prev) => ({ ...prev, enabled: checked }))}
              />
            </div>
          </div>

          {/* Section 1: Wire & TLS Transport Identity */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium text-text-muted">Cloak Trigger Mode</label>
              <select
                value={config.cloakMode}
                onChange={(e) => setConfig((prev) => ({ ...prev, cloakMode: e.target.value }))}
                className="h-9 rounded-md border border-border bg-background px-2.5 text-xs text-text-main focus:border-primary focus:outline-none"
              >
                <option value="always">Always — Cloak all requests</option>
                <option value="auto">Auto — Third-party clients only</option>
              </select>
              <p className="text-[11px] text-text-muted">
                Auto skips prompt/UA rewrite when caller is already native CLI.
              </p>
            </div>

            {profileList.length > 0 && (
              <div className="flex flex-col gap-1">
                <label className="text-xs font-medium text-text-muted">Client Profile</label>
                <select
                  value={config.profile}
                  onChange={(e) => setConfig((prev) => ({ ...prev, profile: e.target.value }))}
                  className="h-9 rounded-md border border-border bg-background px-2.5 text-xs text-text-main focus:border-primary focus:outline-none"
                >
                  {profileList.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
                {activeProfile?.description && (
                  <p className="text-[11px] text-text-muted">{activeProfile.description}</p>
                )}
              </div>
            )}

            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium text-text-muted">Emulated OS / Architecture</label>
              <select
                value={config.platform}
                onChange={(e) => setConfig((prev) => ({ ...prev, platform: e.target.value }))}
                className="h-9 rounded-md border border-border bg-background px-2.5 text-xs text-text-main focus:border-primary focus:outline-none"
              >
                {PLATFORM_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-text-muted">
                Aligns User-Agent, Go GOOS/GOARCH, X-Stainless-*, and TLS OS.
              </p>
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium text-text-muted">TLS / JA3 / JA4 Impersonation (wreq-js)</label>
              <select
                value={config.tlsProfile}
                onChange={(e) => setConfig((prev) => ({ ...prev, tlsProfile: e.target.value }))}
                className="h-9 rounded-md border border-border bg-background px-2.5 text-xs text-text-main focus:border-primary focus:outline-none"
              >
                {TLS_PROFILES.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-text-muted">
                Replaces Node OpenSSL handshake via wreq-js (supports proxies; fail-open if absent).
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium text-text-muted">
              User-Agent Override <span className="font-normal opacity-70">(optional — leave empty to use profile default)</span>
            </label>
            <input
              type="text"
              value={config.userAgent}
              onChange={(e) => setConfig((prev) => ({ ...prev, userAgent: e.target.value }))}
              placeholder={activeProfile?.defaultUserAgent || "Custom User-Agent"}
              spellCheck={false}
              className="rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-xs text-text-main focus:border-primary focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <label className="flex items-center gap-2 rounded-md border border-border/70 px-2.5 py-2 text-xs text-text-main cursor-pointer">
              <input
                type="checkbox"
                checked={config.orderHeaders}
                onChange={(e) => setConfig((prev) => ({ ...prev, orderHeaders: e.target.checked }))}
                className="accent-primary"
              />
              <span>Reorder HTTP headers</span>
            </label>
            <label className="flex items-center gap-2 rounded-md border border-border/70 px-2.5 py-2 text-xs text-text-main cursor-pointer">
              <input
                type="checkbox"
                checked={config.orderBodyFields}
                onChange={(e) => setConfig((prev) => ({ ...prev, orderBodyFields: e.target.checked }))}
                className="accent-primary"
              />
              <span>Reorder JSON body fields</span>
            </label>
            <label className="flex items-center gap-2 rounded-md border border-border/70 px-2.5 py-2 text-xs text-text-main cursor-pointer">
              <input
                type="checkbox"
                checked={config.sanitizeHeaders}
                onChange={(e) => setConfig((prev) => ({ ...prev, sanitizeHeaders: e.target.checked }))}
                className="accent-primary"
              />
              <span>Strip proxy headers</span>
            </label>
            <label
              className="flex items-center gap-2 rounded-md border border-border/70 px-2.5 py-2 text-xs text-text-main cursor-pointer"
              title="Generates deterministic unique device_id / machine_id / session_id per account connectionId to prevent cross-account correlation (domino bans)"
            >
              <input
                type="checkbox"
                checked={config.isolateDevice}
                onChange={(e) => setConfig((prev) => ({ ...prev, isolateDevice: e.target.checked }))}
                className="accent-primary"
              />
              <span>Isolate device per account</span>
            </label>
          </div>

          {/* Section 2: Behavioral Pacing & Rate Governance */}
          <div className="rounded-md border border-border/70 bg-black/[0.015] dark:bg-white/[0.015] p-3 space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-text-main">
              <span className="material-symbols-outlined text-[16px] text-primary">schedule</span>
              <span>Behavioral Pacing & Per-Account Rate Guard</span>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="flex flex-col gap-1">
                <label className="text-[11px] font-medium text-text-muted">Min Pre-Request Jitter (ms)</label>
                <input
                  type="number"
                  min={0}
                  max={10000}
                  value={config.jitterMinMs}
                  onChange={(e) => setConfig((prev) => ({ ...prev, jitterMinMs: e.target.value }))}
                  className="h-8 rounded-md border border-border bg-background px-2.5 font-mono text-xs text-text-main focus:border-primary focus:outline-none"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-[11px] font-medium text-text-muted">Max Pre-Request Jitter (ms)</label>
                <input
                  type="number"
                  min={0}
                  max={15000}
                  value={config.jitterMaxMs}
                  onChange={(e) => setConfig((prev) => ({ ...prev, jitterMaxMs: e.target.value }))}
                  className="h-8 rounded-md border border-border bg-background px-2.5 font-mono text-xs text-text-main focus:border-primary focus:outline-none"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-[11px] font-medium text-text-muted">Soft Max RPM per Account (0 = off)</label>
                <input
                  type="number"
                  min={0}
                  max={600}
                  value={config.maxRpmPerAccount}
                  onChange={(e) => setConfig((prev) => ({ ...prev, maxRpmPerAccount: e.target.value }))}
                  className="h-8 rounded-md border border-border bg-background px-2.5 font-mono text-xs text-text-main focus:border-primary focus:outline-none"
                />
              </div>
            </div>
            <p className="text-[11px] text-text-muted">
              Smooths out robotic 10ms agent bursts by adding human-like randomized delay and spacing rapid consecutive calls on the same account.
            </p>
          </div>

          {/* Section 3: Anti-Ban Payload Cloaking */}
          <div className="rounded-md border border-border/70 bg-black/[0.015] dark:bg-white/[0.015] p-3 space-y-3">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-text-main">
              <span className="material-symbols-outlined text-[16px] text-primary">shield</span>
              <span>Anti-Ban Payload & Prompt Cloaking</span>
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium text-text-muted">System Prompt Cloaking</label>
              <select
                value={config.systemPromptMode}
                onChange={(e) => setConfig((prev) => ({ ...prev, systemPromptMode: e.target.value }))}
                className="h-9 rounded-md border border-border bg-background px-2.5 text-xs text-text-main focus:border-primary focus:outline-none"
              >
                {SYSTEM_PROMPT_MODES.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-text-muted">{activeSystemMode.hint}</p>
            </div>

            <div className="space-y-2">
              <label className="flex items-center gap-2 text-xs text-text-main cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.obfuscateSensitiveWords}
                  onChange={(e) => setConfig((prev) => ({ ...prev, obfuscateSensitiveWords: e.target.checked }))}
                  className="accent-primary"
                />
                <span className="font-medium">Obfuscate third-party client names (ZWJ cloaking)</span>
                <span className="text-[11px] text-text-muted">(preserves thinking signatures)</span>
              </label>

              {config.obfuscateSensitiveWords && (
                <div className="flex flex-col gap-1">
                  <label className="text-[11px] text-text-muted">
                    Sensitive words (comma-separated) — masked in system prompt, messages & tool descriptions:
                  </label>
                  <textarea
                    rows={2}
                    value={config.sensitiveWordsText}
                    onChange={(e) => setConfig((prev) => ({ ...prev, sensitiveWordsText: e.target.value }))}
                    spellCheck={false}
                    className="rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-xs text-text-main focus:border-primary focus:outline-none"
                  />
                </div>
              )}

              <label className="flex items-center gap-2 text-xs text-text-main cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={config.scrubGiveawayPatterns}
                  onChange={(e) => setConfig((prev) => ({ ...prev, scrubGiveawayPatterns: e.target.checked }))}
                  className="accent-primary"
                />
                <span className="font-medium">Scrub giveaway harness boilerplate & regex patterns</span>
                <span className="text-[11px] text-text-muted">(RFC 2119, &quot;You are Cline/Cursor...&quot;)</span>
              </label>

              {config.scrubGiveawayPatterns && (
                <div className="flex flex-col gap-1">
                  <label className="text-[11px] text-text-muted">
                    Optional custom regex rules (one per line: <code>pattern =&gt; replacement</code>):
                  </label>
                  <textarea
                    rows={2}
                    value={config.regexRulesText}
                    onChange={(e) => setConfig((prev) => ({ ...prev, regexRulesText: e.target.value }))}
                    placeholder="^RFC 2119[^\n]*\n? => "
                    spellCheck={false}
                    className="rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-xs text-text-main focus:border-primary focus:outline-none"
                  />
                </div>
              )}
            </div>
          </div>

          {activeProfile && (
            <div className="rounded-md border border-border/60 bg-black/[0.02] dark:bg-white/[0.02] p-2.5">
              <button
                type="button"
                onClick={() => setShowWirePreview((v) => !v)}
                className="flex w-full items-center justify-between text-xs font-medium text-text-muted hover:text-text-main"
              >
                <span>Wire Fingerprint Preview ({activeProfile.headerOrder?.length || 0} headers, {activeProfile.bodyFieldOrder?.length || 0} body keys)</span>
                <span className="material-symbols-outlined text-[16px]">
                  {showWirePreview ? "expand_less" : "expand_more"}
                </span>
              </button>
              {showWirePreview && (
                <div className="mt-2 space-y-2 text-[11px] font-mono text-text-muted">
                  <div>
                    <span className="font-semibold text-text-main">Effective User-Agent:</span>{" "}
                    <span className="break-all">{config.userAgent.trim() || activeProfile.defaultUserAgent}</span>
                  </div>
                  {activeProfile.headerOrder?.length > 0 && (
                    <div>
                      <span className="font-semibold text-text-main">Header Order:</span>{" "}
                      <span>{activeProfile.headerOrder.join(" → ")}</span>
                    </div>
                  )}
                  {activeProfile.bodyFieldOrder?.length > 0 && (
                    <div>
                      <span className="font-semibold text-text-main">Body Field Order:</span>{" "}
                      <span>{activeProfile.bodyFieldOrder.join(" → ")}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={resetToDefault}
              className="rounded-md border border-border px-3 py-1.5 text-xs hover:bg-black/[0.03] dark:hover:bg-white/[0.03] disabled:opacity-50"
            >
              Reset
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => save(config)}
              className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              {saving ? "Saving..." : "Save"}
            </button>
          </div>
        </div>
      )}
    </Card>
  );
}

CliFingerprintCard.propTypes = {
  providerId: PropTypes.string.isRequired,
};
