import PropTypes from "prop-types";
import { CapacityBadges } from "@/shared/components";
import { formatTokenLimit } from "@/shared/utils/modelCapOverrides";

export default function ModelRow({ model, fullModel, alias, copied, onCopy, testStatus, isCustom, isFree, isUnavailable, onDeleteAlias, onTest, isTesting, onDisable, caps, thinkingLevels, thinkingSuffix, onSelectThinking, onEditLimits }) {
  const displayModel = thinkingSuffix ? `${fullModel}(${thinkingSuffix})` : fullModel;
  const contextLabel = formatTokenLimit(caps?.contextWindow);
  const outputLabel = formatTokenLimit(caps?.maxOutput);
  const limitsTitle = [
    caps?.contextWindow ? `Context window: ${caps.contextWindow.toLocaleString()}` : null,
    caps?.maxOutput ? `Max output: ${caps.maxOutput.toLocaleString()}` : null,
    onEditLimits ? "Click to edit" : null,
  ].filter(Boolean).join(" · ");
  const visibleLevels = Array.isArray(thinkingLevels)
    ? thinkingLevels.filter((l) => l && l !== "none")
    : [];
  const borderColor = testStatus === "ok"
    ? "border-green-500/40"
    : testStatus === "error"
    ? "border-red-500/40"
    : isUnavailable
    ? "border-amber-500/30 border-dashed"
    : "border-border";

  const iconColor = testStatus === "ok"
    ? "#22c55e"
    : testStatus === "error"
    ? "#ef4444"
    : undefined;

  return (
    <div className={`group w-full sm:w-auto min-w-0 max-w-full rounded-lg border px-3 py-2 ${borderColor} ${isUnavailable ? "opacity-75" : ""} hover:bg-sidebar/50`}>
      <div className="flex min-w-0 items-start gap-2 sm:items-center">
        <span
          className="material-symbols-outlined shrink-0 text-base mt-0.5 sm:mt-0"
          style={iconColor ? { color: iconColor } : undefined}
        >
          {testStatus === "ok" ? "check_circle" : testStatus === "error" ? "cancel" : "smart_toy"}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex items-center gap-1.5 flex-wrap">
            <code className="w-fit max-w-full break-all rounded bg-sidebar px-1.5 py-0.5 font-mono text-xs text-text-muted sm:max-w-[360px] sm:truncate">{displayModel}</code>
            {isUnavailable && (
              <span
                className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400"
                title="Not returned by this account's live model catalog"
              >
                Unavailable
              </span>
            )}
          </div>
          <span className="flex min-w-0 flex-wrap items-center text-[9px] gap-1 pl-1">
            {model.name && <span className="break-all sm:truncate text-[9px] italic text-text-muted/70">{model.name}</span>}
            <CapacityBadges caps={caps} colorOverride="text-text-muted/70" size={12} />
            {(contextLabel || onEditLimits) && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (onEditLimits) onEditLimits();
                }}
                disabled={!onEditLimits}
                title={limitsTitle || "Edit context window & max output"}
                className={`rounded px-1 py-px font-mono text-[9px] leading-tight transition-colors ${
                  onEditLimits
                    ? "bg-black/[0.04] text-text-muted/80 hover:bg-primary/10 hover:text-primary dark:bg-white/[0.05] cursor-pointer"
                    : "bg-black/[0.04] text-text-muted/70 dark:bg-white/[0.05] cursor-default"
                }`}
              >
                {contextLabel || "limits"}{outputLabel ? `/${outputLabel}` : ""}
              </button>
            )}
            {visibleLevels.length > 0 && (
              <span className="inline-flex flex-wrap items-center gap-0.5 ml-0.5">
                {visibleLevels.map((lvl) => {
                  const active = thinkingSuffix === lvl;
                  return (
                    <button
                      key={lvl}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (onSelectThinking) onSelectThinking(lvl);
                      }}
                      title={`Reasoning effort: ${lvl} (click to ${active ? "reset to auto" : `select ${lvl}`})`}
                      className={`rounded px-1 py-px font-mono text-[9px] leading-tight transition-colors ${
                        active
                          ? "bg-primary/20 text-primary ring-1 ring-inset ring-primary/40 font-semibold"
                          : "bg-black/[0.04] text-text-muted/80 hover:bg-primary/10 hover:text-primary dark:bg-white/[0.05]"
                      }`}
                    >
                      {lvl}
                    </button>
                  );
                })}
              </span>
            )}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
          {onEditLimits && (
            <div className="relative shrink-0 group/btn">
              <button
                onClick={onEditLimits}
                className="rounded p-0.5 text-text-muted transition-opacity hover:bg-sidebar hover:text-primary opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
                title="Edit context window & max output"
                aria-label="Edit context window & max output"
              >
                <span className="material-symbols-outlined text-sm">tune</span>
              </button>
              <span className="pointer-events-none absolute mt-1 top-5 left-1/2 -translate-x-1/2 text-[10px] text-text-muted whitespace-nowrap opacity-0 group-hover/btn:opacity-100 transition-opacity">
                Limits
              </span>
            </div>
          )}
          {onTest && (
            <div className="relative shrink-0 group/btn">
              <button
                onClick={onTest}
                disabled={isTesting}
                className={`rounded p-0.5 text-text-muted transition-opacity hover:bg-sidebar hover:text-primary ${isTesting ? "opacity-100" : "opacity-100 sm:opacity-0 sm:group-hover:opacity-100"}`}
              >
                <span className="material-symbols-outlined text-sm" style={isTesting ? { animation: "spin 1s linear infinite" } : undefined}>
                  {isTesting ? "progress_activity" : "science"}
                </span>
              </button>
              <span className="pointer-events-none absolute mt-1 top-5 left-1/2 -translate-x-1/2 text-[10px] text-text-muted whitespace-nowrap opacity-0 group-hover/btn:opacity-100 transition-opacity">
                {isTesting ? "Testing..." : "Test"}
              </span>
            </div>
          )}
          <div className="relative shrink-0 group/btn">
            <button
              onClick={() => onCopy(displayModel, `model-${model.id}`)}
              className="rounded p-0.5 text-text-muted hover:bg-sidebar hover:text-primary"
            >
              <span className="material-symbols-outlined text-sm">
                {copied === `model-${model.id}` ? "check" : "content_copy"}
              </span>
            </button>
            <span className="pointer-events-none absolute mt-1 top-5 left-1/2 -translate-x-1/2 text-[10px] text-text-muted whitespace-nowrap opacity-0 group-hover/btn:opacity-100 transition-opacity">
              {copied === `model-${model.id}` ? "Copied!" : "Copy"}
            </span>
          </div>
          {isCustom ? (
            <button
              onClick={onDeleteAlias}
              className="rounded p-0.5 text-text-muted opacity-100 transition-opacity hover:bg-red-500/10 hover:text-red-500 sm:opacity-0 sm:group-hover:opacity-100"
              title="Remove custom model"
            >
              <span className="material-symbols-outlined text-sm">close</span>
            </button>
          ) : onDisable ? (
            <div className="relative shrink-0 group/btn">
              <button
                onClick={onDisable}
                className="rounded p-0.5 text-text-muted transition-colors hover:bg-red-500/10 hover:text-red-500"
                title="Hide from /v1/models"
                aria-label="Hide from /v1/models"
              >
                <span className="material-symbols-outlined text-sm">visibility_off</span>
              </button>
              <span className="pointer-events-none absolute mt-1 top-5 left-1/2 -translate-x-1/2 text-[10px] text-text-muted whitespace-nowrap opacity-0 group-hover/btn:opacity-100 transition-opacity">
                Hide from /v1/models
              </span>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

ModelRow.propTypes = {
  model: PropTypes.shape({
    id: PropTypes.string.isRequired,
  }).isRequired,
  fullModel: PropTypes.string.isRequired,
  alias: PropTypes.string,
  copied: PropTypes.string,
  onCopy: PropTypes.func.isRequired,
  testStatus: PropTypes.oneOf(["ok", "error"]),
  isCustom: PropTypes.bool,
  isFree: PropTypes.bool,
  isUnavailable: PropTypes.bool,
  onDeleteAlias: PropTypes.func,
  onTest: PropTypes.func,
  isTesting: PropTypes.bool,
  onDisable: PropTypes.func,
  caps: PropTypes.object,
  thinkingLevels: PropTypes.arrayOf(PropTypes.string),
  thinkingSuffix: PropTypes.string,
  onSelectThinking: PropTypes.func,
  onEditLimits: PropTypes.func,
};
