"use client";

import { useState } from "react";
import PropTypes from "prop-types";
import { Button, Modal } from "@/shared/components";
import {
  CONTEXT_WINDOW_MIN,
  CONTEXT_WINDOW_MAX,
  MAX_OUTPUT_MIN,
  MAX_OUTPUT_MAX,
  formatTokenLimit,
} from "@/shared/utils/modelCapOverrides";

const CONTEXT_PRESETS = [128000, 200000, 256000, 512000, 1000000, 2000000];
const OUTPUT_PRESETS = [8192, 32768, 64000, 128000, 256000];

function validateLimitInput(raw, min, max, label) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return { value: null, error: null };
  const num = Number(trimmed);
  if (!Number.isFinite(num) || !Number.isInteger(num)) {
    return { value: null, error: `${label} must be a whole number.` };
  }
  if (num < min || num > max) {
    return {
      value: null,
      error: `${label} must be between ${min.toLocaleString()} and ${max.toLocaleString()}.`,
    };
  }
  return { value: num, error: null };
}

function EditModelLimitsForm({
  fullModel,
  currentCaps,
  isCustom,
  onSave,
  onReset,
  onClose,
}) {
  const [contextWindow, setContextWindow] = useState(
    Number.isFinite(currentCaps?.contextWindow) ? String(currentCaps.contextWindow) : ""
  );
  const [maxOutput, setMaxOutput] = useState(
    Number.isFinite(currentCaps?.maxOutput) ? String(currentCaps.maxOutput) : ""
  );
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    if (saving) return;
    const cw = validateLimitInput(contextWindow, CONTEXT_WINDOW_MIN, CONTEXT_WINDOW_MAX, "Context window");
    if (cw.error) {
      setError(cw.error);
      return;
    }
    const mo = validateLimitInput(maxOutput, MAX_OUTPUT_MIN, MAX_OUTPUT_MAX, "Max output");
    if (mo.error) {
      setError(mo.error);
      return;
    }

    setError("");
    setSaving(true);
    try {
      const ok = await onSave({
        contextWindow: cw.value,
        maxOutput: mo.value,
      });
      if (ok !== false) onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    if (saving || !onReset) return;
    setError("");
    setSaving(true);
    try {
      const ok = await onReset();
      if (ok !== false) onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleSave();
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-lg border border-border bg-sidebar/60 px-3 py-2">
        <div className="text-[11px] text-text-muted mb-0.5">Model ID</div>
        <code className="font-mono text-xs break-all text-text-primary">{fullModel}</code>
      </div>

      <div>
        <label className="text-sm font-medium mb-1.5 block">Context Window (tokens)</label>
        <input
          type="number"
          min={CONTEXT_WINDOW_MIN}
          max={CONTEXT_WINDOW_MAX}
          step={1}
          value={contextWindow}
          onChange={(e) => {
            setContextWindow(e.target.value);
            setError("");
          }}
          onKeyDown={handleKeyDown}
          placeholder="e.g. 1000000 (leave empty for default)"
          className="w-full px-3 py-2 text-sm border border-border rounded-lg bg-background focus:outline-none focus:border-primary font-mono"
          autoFocus
        />
        <div className="flex flex-wrap gap-1.5 mt-2">
          {CONTEXT_PRESETS.map((preset) => {
            const active = Number(contextWindow) === preset;
            return (
              <button
                key={preset}
                type="button"
                onClick={() => {
                  setContextWindow(String(preset));
                  setError("");
                }}
                className={`px-2 py-0.5 rounded text-xs font-mono border transition-colors ${
                  active
                    ? "border-primary bg-primary/15 text-primary font-medium"
                    : "border-border bg-sidebar/50 text-text-muted hover:border-primary/50 hover:text-text-primary"
                }`}
              >
                {formatTokenLimit(preset)}
              </button>
            );
          })}
        </div>
        <p className="text-xs text-text-muted mt-1.5">
          Published as <code className="font-mono bg-sidebar px-1 rounded">context_length</code> in{" "}
          <code className="font-mono bg-sidebar px-1 rounded">/v1/models</code>.
        </p>
      </div>

      <div>
        <label className="text-sm font-medium mb-1.5 block">Max Output (tokens)</label>
        <input
          type="number"
          min={MAX_OUTPUT_MIN}
          max={MAX_OUTPUT_MAX}
          step={1}
          value={maxOutput}
          onChange={(e) => {
            setMaxOutput(e.target.value);
            setError("");
          }}
          onKeyDown={handleKeyDown}
          placeholder="e.g. 64000 (leave empty for default)"
          className="w-full px-3 py-2 text-sm border border-border rounded-lg bg-background focus:outline-none focus:border-primary font-mono"
        />
        <div className="flex flex-wrap gap-1.5 mt-2">
          {OUTPUT_PRESETS.map((preset) => {
            const active = Number(maxOutput) === preset;
            return (
              <button
                key={preset}
                type="button"
                onClick={() => {
                  setMaxOutput(String(preset));
                  setError("");
                }}
                className={`px-2 py-0.5 rounded text-xs font-mono border transition-colors ${
                  active
                    ? "border-primary bg-primary/15 text-primary font-medium"
                    : "border-border bg-sidebar/50 text-text-muted hover:border-primary/50 hover:text-text-primary"
                }`}
              >
                {formatTokenLimit(preset)}
              </button>
            );
          })}
        </div>
        <p className="text-xs text-text-muted mt-1.5">
          Published as <code className="font-mono bg-sidebar px-1 rounded">max_completion_tokens</code> in{" "}
          <code className="font-mono bg-sidebar px-1 rounded">/v1/models</code>.
        </p>
      </div>

      {error && (
        <div className="text-xs text-red-500 flex items-center gap-1.5">
          <span className="material-symbols-outlined text-sm">error</span>
          <span>{error}</span>
        </div>
      )}

      <div className="flex items-center justify-between gap-2 pt-1">
        <Button
          onClick={handleReset}
          variant="ghost"
          size="sm"
          disabled={saving}
          title={isCustom ? "Clear custom token limit overrides" : "Reset to built-in model limits"}
        >
          Reset Default
        </Button>
        <div className="flex gap-2">
          <Button onClick={onClose} variant="ghost" size="sm" disabled={saving}>
            Cancel
          </Button>
          <Button onClick={handleSave} size="sm" disabled={saving}>
            {saving ? "Saving..." : "Save Limits"}
          </Button>
        </div>
      </div>
    </div>
  );
}

export default function EditModelLimitsModal({
  isOpen,
  modelId,
  fullModel,
  currentCaps,
  isCustom,
  onSave,
  onReset,
  onClose,
}) {
  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Edit Model Token Limits">
      {isOpen && (
        <EditModelLimitsForm
          key={`${modelId}:${currentCaps?.contextWindow ?? ""}:${currentCaps?.maxOutput ?? ""}`}
          fullModel={fullModel}
          currentCaps={currentCaps}
          isCustom={isCustom}
          onSave={onSave}
          onReset={onReset}
          onClose={onClose}
        />
      )}
    </Modal>
  );
}

EditModelLimitsForm.propTypes = {
  fullModel: PropTypes.string.isRequired,
  currentCaps: PropTypes.object,
  isCustom: PropTypes.bool,
  onSave: PropTypes.func.isRequired,
  onReset: PropTypes.func,
  onClose: PropTypes.func.isRequired,
};

EditModelLimitsModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  modelId: PropTypes.string.isRequired,
  fullModel: PropTypes.string.isRequired,
  currentCaps: PropTypes.object,
  isCustom: PropTypes.bool,
  onSave: PropTypes.func.isRequired,
  onReset: PropTypes.func,
  onClose: PropTypes.func.isRequired,
};
