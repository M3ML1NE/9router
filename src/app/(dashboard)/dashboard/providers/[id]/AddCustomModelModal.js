"use client";

import { useState, useEffect } from "react";
import PropTypes from "prop-types";
import { Button, Modal, Select, Toggle } from "@/shared/components";
import { CAPACITY_META, STT_TRANSPORT_META, STT_TRANSPORTS } from "@/shared/constants/models";
import {
  CONTEXT_WINDOW_MIN,
  CONTEXT_WINDOW_MAX,
  MAX_OUTPUT_MIN,
  MAX_OUTPUT_MAX,
  formatTokenLimit,
} from "@/shared/utils/modelCapOverrides";

const defaultCaps = () => Object.fromEntries(Object.keys(CAPACITY_META).map((key) => [key, false]));
const CONTEXT_PRESETS = [128000, 200000, 256000, 1000000];

export default function AddCustomModelModal({ isOpen, providerAlias, providerDisplayAlias, onSave, onClose }) {
  const [modelId, setModelId] = useState("");
  const [caps, setCaps] = useState(defaultCaps);
  const [contextWindow, setContextWindow] = useState("");
  const [maxOutput, setMaxOutput] = useState("");
  const [limitError, setLimitError] = useState("");
  const [modelType, setModelType] = useState("llm");
  const [testStatus, setTestStatus] = useState(null); // null | "testing" | "ok" | "error"
  const [testError, setTestError] = useState("");
  const [saving, setSaving] = useState(false);
  // Realtime dispatch marker for the transport select; "" = provider default REST.
  const [transport, setTransport] = useState("");

  // Reset state when modal opens
  useEffect(() => {
    if (isOpen) {
      setModelId("");
      setCaps(defaultCaps());
      setContextWindow("");
      setMaxOutput("");
      setLimitError("");
      setModelType("llm");
      setTransport("");
      setTestStatus(null);
      setTestError("");
    }
  }, [isOpen]);

  // Strip provider's own alias prefix (e.g. "cc/model" -> "model" for cc provider)
  const stripAlias = (id) => {
    const prefix = `${providerAlias}/`;
    return id.startsWith(prefix) ? id.slice(prefix.length) : id;
  };

  const handleTest = async () => {
    const cleanId = stripAlias(modelId.trim());
    if (!cleanId) return;
    setTestStatus("testing");
    setTestError("");
    try {
      const res = await fetch("/api/models/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: `${providerAlias}/${cleanId}`, kind: modelType }),
      });
      const data = await res.json();
      setTestStatus(data.ok ? "ok" : "error");
      setTestError(data.error || "");
    } catch (err) {
      setTestStatus("error");
      setTestError(err.message);
    }
  };

  const handleSave = async () => {
    const cleanId = stripAlias(modelId.trim());
    if (!cleanId || saving) return;

    let nextCaps = modelType === "llm" ? { ...caps } : undefined;
    if (modelType === "llm") {
      const cwTrimmed = contextWindow.trim();
      if (cwTrimmed) {
        const cwNum = Number(cwTrimmed);
        if (!Number.isInteger(cwNum) || cwNum < CONTEXT_WINDOW_MIN || cwNum > CONTEXT_WINDOW_MAX) {
          setLimitError(`Context window must be an integer between ${CONTEXT_WINDOW_MIN.toLocaleString()} and ${CONTEXT_WINDOW_MAX.toLocaleString()}.`);
          return;
        }
        nextCaps.contextWindow = cwNum;
      }
      const moTrimmed = maxOutput.trim();
      if (moTrimmed) {
        const moNum = Number(moTrimmed);
        if (!Number.isInteger(moNum) || moNum < MAX_OUTPUT_MIN || moNum > MAX_OUTPUT_MAX) {
          setLimitError(`Max output must be an integer between ${MAX_OUTPUT_MIN.toLocaleString()} and ${MAX_OUTPUT_MAX.toLocaleString()}.`);
          return;
        }
        nextCaps.maxOutput = moNum;
      }
    }

    setLimitError("");
    setSaving(true);
    try {
      await onSave(cleanId, modelType, nextCaps, modelType === "stt" ? transport : null);
    } finally {
      setSaving(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter") handleTest();
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Add Custom Model">
      <div className="flex flex-col gap-4">
        <Select
          label="Model type"
          value={modelType}
          options={[
            { value: "llm", label: "Chat / LLM" },
            { value: "stt", label: "Speech to text (STT)" },
          ]}
          onChange={(e) => {
            setModelType(e.target.value);
            setCaps(defaultCaps());
            setContextWindow("");
            setMaxOutput("");
            setLimitError("");
            setTransport("");
            setTestStatus(null);
            setTestError("");
          }}
          disabled={saving || testStatus === "testing"}
          hint={modelType === "llm"
            ? "Chat models appear in this provider's Available Models."
            : "Audio transcription models use /v1/audio/transcriptions."}
        />
        <div>
          <label className="text-sm font-medium mb-1.5 block">Model ID</label>
          <div className="flex gap-2">
            <input
              type="text"
              value={modelId}
              onChange={(e) => { setModelId(e.target.value); setTestStatus(null); setTestError(""); }}
              onKeyDown={handleKeyDown}
              placeholder="e.g. claude-opus-4-5"
              className="flex-1 px-3 py-2 text-sm border border-border rounded-lg bg-background focus:outline-none focus:border-primary"
              autoFocus
            />
            <Button
              variant="secondary"
              icon="science"
              loading={testStatus === "testing"}
              onClick={handleTest}
              disabled={!modelId.trim() || testStatus === "testing"}
            >
              {testStatus === "testing" ? "Testing..." : "Test"}
            </Button>
          </div>
          <p className="text-xs text-text-muted mt-1">
            Sent to provider as: <code className="font-mono bg-sidebar px-1 rounded">{stripAlias(modelId.trim()) || "model-id"}</code>
          </p>
        </div>

        {modelType === "llm" && (
          <>
            <div>
              <label className="text-sm font-medium mb-1.5 block">Capabilities</label>
              <div className="flex flex-wrap gap-4">
                {Object.entries(CAPACITY_META).map(([key, meta]) => (
                  <Toggle
                    key={key}
                    checked={!!caps[key]}
                    onChange={(v) => setCaps((prev) => ({ ...prev, [key]: v }))}
                    label={meta.label}
                    description={meta.desc}
                    size="sm"
                  />
                ))}
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium text-text-muted mb-1 block">Context Window (optional)</label>
                <input
                  type="number"
                  min={CONTEXT_WINDOW_MIN}
                  max={CONTEXT_WINDOW_MAX}
                  step={1}
                  value={contextWindow}
                  onChange={(e) => { setContextWindow(e.target.value); setLimitError(""); }}
                  placeholder="Auto (e.g. 1000000)"
                  className="w-full px-2.5 py-1.5 text-xs font-mono border border-border rounded-lg bg-background focus:outline-none focus:border-primary"
                />
                <div className="flex flex-wrap gap-1 mt-1.5">
                  {CONTEXT_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => { setContextWindow(String(preset)); setLimitError(""); }}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-mono border transition-colors ${
                        Number(contextWindow) === preset
                          ? "border-primary bg-primary/15 text-primary"
                          : "border-border bg-sidebar/50 text-text-muted hover:border-primary/50"
                      }`}
                    >
                      {formatTokenLimit(preset)}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="text-xs font-medium text-text-muted mb-1 block">Max Output (optional)</label>
                <input
                  type="number"
                  min={MAX_OUTPUT_MIN}
                  max={MAX_OUTPUT_MAX}
                  step={1}
                  value={maxOutput}
                  onChange={(e) => { setMaxOutput(e.target.value); setLimitError(""); }}
                  placeholder="Auto (e.g. 64000)"
                  className="w-full px-2.5 py-1.5 text-xs font-mono border border-border rounded-lg bg-background focus:outline-none focus:border-primary"
                />
              </div>
            </div>
            {limitError && (
              <p className="text-xs text-red-500">{limitError}</p>
            )}
          </>
        )}

        {modelType === "stt" && (
          <Select
            label="Transport"
            value={transport}
            onChange={(e) => setTransport(e.target.value)}
            placeholder="Provider default (REST)"
            options={STT_TRANSPORTS.map((t) => ({ value: t, label: STT_TRANSPORT_META[t].label }))}
            hint="Realtime transport marker for the STT dispatcher. Empty keeps the provider's REST format."
          />
        )}

        {/* Test result */}
        {testStatus === "ok" && (
          <div className="flex items-center gap-2 text-sm text-green-600">
            <span className="material-symbols-outlined text-base">check_circle</span>
            Model is reachable
          </div>
        )}
        {testStatus === "error" && (
          <div className="flex items-start gap-2 text-sm text-red-500">
            <span className="material-symbols-outlined text-base shrink-0">cancel</span>
            <span>{testError || "Model not reachable"}</span>
          </div>
        )}

        <div className="flex gap-2 pt-1">
          <Button onClick={onClose} variant="ghost" fullWidth size="sm">Cancel</Button>
          <Button
            onClick={handleSave}
            fullWidth
            size="sm"
            disabled={!modelId.trim() || saving}
          >
            {saving ? "Adding..." : "Add Model"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

AddCustomModelModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  providerAlias: PropTypes.string.isRequired,
  providerDisplayAlias: PropTypes.string.isRequired,
  onSave: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
};
