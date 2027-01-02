import React, { useEffect, useRef, useState } from "react";
import {
  ArrowsClockwise,
  ArrowsLeftRight,
  CheckCircle,
  Cloud,
  Cpu,
  DownloadSimple,
  Eye,
  EyeSlash,
  Key,
  Keyboard,
  PlugCharging,
  TerminalWindow,
  Trash,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useDialogA11y } from "@/hooks/useDialogA11y";
import { SUPPORTED_LANGUAGES } from "@/lib/languages";
import { SHORTCUT_GROUPS } from "@/lib/shortcuts";
import { engineApi } from "@/services/api";
import { deleteApiKey, getApiKey, isTauriRuntime, saveApiKey } from "@/services/tauri";
import { APP_VERSION, useStudioStore } from "@/stores/useStudioStore";
import {
  AUTO_FIT_MODES,
  REASONING_LABELS,
  type AutoFitMode,
  type DetectionScope,
  type LanguageCode,
  type ProviderId,
  type ReasoningEffort,
  type VisionFallbackMode,
} from "@/types";

export const SettingsModal: React.FC = () => {
  const {
    settingsOpen,
    settingsTab,
    health,
    providers,
    localClis,
    models,
    savedKeyProviders,
    discoveredModels,
    prefs,
    setSettingsOpen,
    refreshModels,
    refreshSavedKeys,
    setProvider,
    setModelForProvider,
    setEffortForProvider,
    setBaseUrlForProvider,
    setCliPathForProvider,
    setDiscoveredModels,
    updatePrefs,
    buildActiveTranslatorConfig,
    updateInfo,
    updateProgress,
    checkForUpdates,
    installAppUpdate,
    showToast,
  } = useStudioStore();
  const effectiveKeepNames = useStudioStore((s) =>
    s.project ? Boolean(s.project.keepNamesInEnglish) : Boolean(s.prefs.keepNamesInEnglish)
  );
  const hasOpenProject = useStudioStore((s) => Boolean(s.project));
  const currentDefaultFitMode: AutoFitMode = prefs.defaultFitMode ?? "balanced";

  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateCheckMsg, setUpdateCheckMsg] = useState<string | null>(null);

  const [selectedProv, setSelectedProv] = useState<ProviderId>(prefs.provider);
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [keyDirty, setKeyDirty] = useState(false);
  const [showApiKey, setShowApiKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [confirmDeleteModelId, setConfirmDeleteModelId] = useState<string | null>(null);
  const [deletingModelId, setDeletingModelId] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useDialogA11y(settingsOpen, dialogRef, () => {
    if (confirmDeleteModelId) {
      setConfirmDeleteModelId(null);
    } else {
      setSettingsOpen(false);
    }
  });

  useEffect(() => {
    setConfirmDeleteModelId(null);
  }, [settingsTab, settingsOpen]);

  const handleConfirmDeleteModel = async (id: string, name: string) => {
    setDeletingModelId(id);
    try {
      await engineApi.deleteModel(id);
      await refreshModels();
      setConfirmDeleteModelId(null);
      showToast(`Removed ${name}.`, "info");
    } catch (err) {
      showToast(err instanceof Error ? err.message : `Failed to remove ${name}`, "error");
    } finally {
      setDeletingModelId(null);
    }
  };

  // Close modal cleanly with Escape key
  useEffect(() => {
    if (!settingsOpen) return;
    // Re-scan local CLIs when Settings opens so newly installed CLIs show up immediately
    void engineApi
      .getProviders()
      .then((provRes) => {
        useStudioStore.setState({
          providers: provRes.providers,
          localClis: provRes.localClis,
        });
      })
      .catch(() => {});
  }, [settingsOpen]);

  useEffect(() => {
    if (settingsOpen) {
      setSelectedProv(prefs.provider);
      setTestResult(null);
    }
  }, [settingsOpen, prefs.provider]);

  useEffect(() => {
    if (!settingsOpen) return;
    setShowApiKey(false);
    if (selectedProv.startsWith("cli_")) {
      setApiKeyDraft("");
      setKeyDirty(false);
      return;
    }
    let cancelled = false;
    void getApiKey(selectedProv).then((k) => {
      if (!cancelled) {
        setApiKeyDraft(k);
        setKeyDirty(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [settingsOpen, selectedProv]);

  const anyDownloading = models.some(
    (m) => m.downloadStatus === "downloading" || m.downloadStatus === "verifying"
  );
  useEffect(() => {
    if (!settingsOpen || !anyDownloading) return;
    const id = setInterval(() => void refreshModels(), 900);
    return () => clearInterval(id);
  }, [settingsOpen, anyDownloading, refreshModels]);

  if (!settingsOpen) return null;

  const meta = providers.find((p) => p.id === selectedProv);
  const isCli = meta?.kind === "cli";
  const cliInfo = localClis[selectedProv];
  const currentModel = prefs.modelsByProvider[selectedProv] ?? meta?.defaultModel ?? "";
  const currentEffort = prefs.effortByProvider[selectedProv] ?? "medium";
  const currentBaseUrl = prefs.baseUrlsByProvider[selectedProv] ?? "";
  const currentCliPath = prefs.cliPathsByProvider[selectedProv] ?? "";

  const availableModels = Array.from(
    new Set([
      ...(discoveredModels[selectedProv] || []),
      ...(meta?.presetModels || []),
      ...(currentModel ? [currentModel] : []),
    ])
  ).filter(Boolean);

  const handleSaveKey = async () => {
    try {
      await saveApiKey(selectedProv, apiKeyDraft);
      setKeyDirty(false);
      await refreshSavedKeys();
      showToast("API key saved securely to OS keychain.", "success");
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(`Failed to save API key: ${msg}`, "error");
      return false;
    }
  };

  const handleClearKey = async () => {
    try {
      await deleteApiKey(selectedProv);
      setApiKeyDraft("");
      setKeyDirty(false);
      await refreshSavedKeys();
      showToast("API key removed from OS keychain.", "info");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(`Failed to delete API key: ${msg}`, "error");
    }
  };

  const handleTest = async () => {
    if (!isCli && apiKeyDraft.trim() && (keyDirty || !savedKeyProviders.includes(selectedProv))) {
      await handleSaveKey();
    }
    setTesting(true);
    setTestResult(null);
    try {
      const cfg = await buildActiveTranslatorConfig();
      const res = await engineApi.testProvider({
        ...cfg,
        provider: selectedProv,
        apiKey: isCli ? "" : apiKeyDraft.trim(),
        model: currentModel,
        reasoningEffort: currentEffort,
        baseUrl: currentBaseUrl,
        cliPath: currentCliPath,
      });
      setTestResult(res);
      if (isCli) {
        void engineApi
          .getProviders()
          .then((provRes) => {
            useStudioStore.setState({
              providers: provRes.providers,
              localClis: provRes.localClis,
            });
          })
          .catch(() => {});
      }
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleDiscoverModels = async () => {
    if (keyDirty && !isCli) {
      await handleSaveKey();
    }
    setFetchingModels(true);
    try {
      const cfg = await buildActiveTranslatorConfig();
      const res = await engineApi.discoverModels({
        ...cfg,
        provider: selectedProv,
        apiKey: isCli ? "" : apiKeyDraft,
        baseUrl: currentBaseUrl,
        cliPath: currentCliPath,
      });
      if (res.ok && res.models.length > 0) {
        setDiscoveredModels(selectedProv, res.models);
        showToast(`Loaded ${res.models.length} model(s) for ${meta?.name}.`, "success");
      } else {
        showToast(res.error || "No live models returned; using curated presets.", "info");
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to refresh models", "error");
    } finally {
      setFetchingModels(false);
    }
  };

  const handleDownloadModel = async (modelId: string) => {
    try {
      await engineApi.downloadModel(modelId);
      await refreshModels();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to start download", "error");
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[var(--color-scrim)] backdrop-blur-xs flex items-center justify-center p-4"
      onClick={() => setSettingsOpen(false)}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl h-[620px] max-h-[90vh] rounded-2xl border studio-card shadow-2xl flex flex-col overflow-hidden studio-enter outline-none"
      >
        {/* Header */}
        <div className="h-13 shrink-0 px-5 border-b border-[var(--color-border)] studio-panel flex items-center justify-between gap-3">
          <div className="flex items-center gap-4 min-w-0">
            <h2 id="settings-modal-title" className="text-sm font-heading font-bold whitespace-nowrap">
              Studio Settings
            </h2>
            <div
              role="tablist"
              aria-label="Settings sections"
              onKeyDown={(e) => {
                const order = ["providers", "pipeline", "models", "general"] as const;
                const idx = order.indexOf(settingsTab);
                if (e.key === "ArrowRight") {
                  e.preventDefault();
                  const next = order[(idx + 1) % order.length];
                  setSettingsOpen(true, next);
                  document.getElementById(`settings-tab-${next}`)?.focus();
                } else if (e.key === "ArrowLeft") {
                  e.preventDefault();
                  const prev = order[(idx - 1 + order.length) % order.length];
                  setSettingsOpen(true, prev);
                  document.getElementById(`settings-tab-${prev}`)?.focus();
                }
              }}
              className="flex items-center gap-1 rounded-lg bg-[var(--color-primary)] border border-[var(--color-border)] p-0.5 text-xs"
            >
              {(
                [
                  ["providers", "AI Providers & CLIs"],
                  ["pipeline", "Pipeline"],
                  ["models", "ONNX Models"],
                  ["general", "Shortcuts & Info"],
                ] as const
              ).map(([tab, label]) => (
                <button
                  key={tab}
                  id={`settings-tab-${tab}`}
                  aria-controls={`settings-panel-${tab}`}
                  role="tab"
                  aria-selected={settingsTab === tab}
                  type="button"
                  onClick={() => setSettingsOpen(true, tab)}
                  className={`px-3 py-1 rounded-md cursor-pointer transition-colors whitespace-nowrap ${
                    settingsTab === tab
                      ? "bg-[var(--color-secondary)] text-[var(--color-brand-text)] font-semibold"
                      : "studio-muted hover:text-[var(--color-foreground)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setSettingsOpen(false)}
            aria-label="Close settings"
            className="p-1.5 rounded-md studio-muted hover:text-[var(--color-foreground)] hover:bg-[var(--color-secondary)] cursor-pointer transition-colors"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        {settingsTab === "providers" && (
          <div
            role="tabpanel"
            id="settings-panel-providers"
            aria-labelledby="settings-tab-providers"
            className="flex-1 flex overflow-hidden"
          >
            {/* Left Provider List */}
            <div className="w-60 shrink-0 border-r border-[var(--color-border)] studio-panel overflow-y-auto p-3 space-y-4">
              <div>
                <div className="text-[10px] font-heading font-bold uppercase tracking-wider studio-muted px-2 mb-1.5 flex items-center gap-1.5">
                  <Cloud size={12} aria-hidden="true" />
                  <span>Cloud APIs (BYOK)</span>
                </div>
                <div className="space-y-1">
                  {providers
                    .filter((p) => p.kind === "cloud")
                    .map((p) => {
                      const hasKey = savedKeyProviders.includes(p.id);
                      const isActiveDefault = prefs.provider === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            setSelectedProv(p.id);
                            setTestResult(null);
                          }}
                          className={`w-full px-2.5 py-2 rounded-lg text-left text-xs flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                            selectedProv === p.id
                              ? "bg-[var(--color-secondary)] font-semibold"
                              : "studio-muted hover:bg-[var(--color-primary)] hover:text-[var(--color-foreground)]"
                          }`}
                        >
                          <span className="truncate">{p.name}</span>
                          <span className="flex items-center gap-1 shrink-0">
                            {hasKey && (
                              <span
                                className="w-2 h-2 rounded-full bg-emerald-500"
                                title="API key saved"
                              />
                            )}
                            {isActiveDefault && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--color-brand-soft)] text-[var(--color-brand-text)] whitespace-nowrap">
                                Active
                              </span>
                            )}
                          </span>
                        </button>
                      );
                    })}
                </div>
              </div>

              <div>
                <div className="text-[10px] font-heading font-bold uppercase tracking-wider studio-muted px-2 mb-1.5 flex items-center gap-1.5">
                  <TerminalWindow size={12} aria-hidden="true" />
                  <span>Local CLI Agents</span>
                </div>
                <div className="space-y-1">
                  {providers
                    .filter((p) => p.kind === "cli")
                    .map((p) => {
                      const installed = localClis[p.id]?.installed;
                      const isActiveDefault = prefs.provider === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            setSelectedProv(p.id);
                            setTestResult(null);
                          }}
                          className={`w-full px-2.5 py-2 rounded-lg text-left text-xs flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                            selectedProv === p.id
                              ? "bg-[var(--color-secondary)] font-semibold"
                              : "studio-muted hover:bg-[var(--color-primary)] hover:text-[var(--color-foreground)]"
                          }`}
                        >
                          <span className="truncate">{p.name}</span>
                          <span className="flex items-center gap-1 shrink-0">
                            <span
                              className={`w-2 h-2 rounded-full ${
                                installed ? "bg-emerald-500" : "bg-zinc-500"
                              }`}
                              title={installed ? "Detected on PATH" : "Not found"}
                            />
                            {isActiveDefault && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--color-brand-soft)] text-[var(--color-brand-text)] whitespace-nowrap">
                                Active
                              </span>
                            )}
                          </span>
                        </button>
                      );
                    })}
                </div>
              </div>
            </div>

            {/* Right Provider Configuration */}
            <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs [scroll-padding-bottom:24px]">
              {meta && (
                <>
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <h3 className="text-base font-heading font-bold">{meta.name}</h3>
                      <p className="text-xs studio-muted mt-0.5 leading-relaxed">
                        {isCli
                          ? "Runs your locally signed-in CLI inside an isolated read-only scratch directory — no API key needed."
                          : "Direct BYOK connection. API keys are encrypted in your OS credential manager (never saved inside project files)."}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setProvider(selectedProv);
                        showToast(`Set ${meta.name} as active translator.`, "success");
                      }}
                      className={`shrink-0 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap ${
                        prefs.provider === selectedProv
                          ? "bg-[var(--color-brand-soft)] text-[var(--color-brand-text)] border border-[var(--color-brand)]/40"
                          : "studio-cta"
                      }`}
                    >
                      {prefs.provider === selectedProv ? "Active Translator" : "Set as Active"}
                    </button>
                  </div>

                  {/* Cloud API Key OR Local CLI Binary Path */}
                  {!isCli ? (
                    <div className="space-y-3 rounded-xl border studio-surface p-4">
                      <label className="block space-y-1.5">
                        <span className="font-semibold flex items-center gap-1.5">
                          <Key size={13} className="text-[var(--color-brand)]" aria-hidden="true" />
                          <span>
                            API Key {meta.requiresApiKey ? "" : "(Optional for local endpoints)"}
                          </span>
                          {keyDirty && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] text-[var(--color-warning-text)] font-semibold">
                              Unsaved
                            </span>
                          )}
                        </span>
                        <div className="flex gap-2">
                          <div className="relative flex-1 min-w-0">
                            <input
                              type={showApiKey ? "text" : "password"}
                              value={apiKeyDraft}
                              onChange={(e) => {
                                setApiKeyDraft(e.target.value);
                                setKeyDirty(true);
                              }}
                              placeholder={`Enter ${meta.name} key...`}
                              className="w-full h-9 pl-3 pr-9 rounded-lg studio-input text-xs"
                            />
                            <button
                              type="button"
                              onClick={() => setShowApiKey((v) => !v)}
                              aria-label={showApiKey ? "Hide API key" : "Show API key"}
                              title={showApiKey ? "Hide API key" : "Show API key"}
                              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded studio-muted hover:text-[var(--color-foreground)] cursor-pointer transition-colors"
                            >
                              {showApiKey ? (
                                <EyeSlash size={14} aria-hidden="true" />
                              ) : (
                                <Eye size={14} aria-hidden="true" />
                              )}
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleSaveKey()}
                            className={`px-3.5 h-9 rounded-lg border font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                              keyDirty
                                ? "border-[var(--color-brand)] bg-[var(--color-brand-soft)] text-[var(--color-brand-text)]"
                                : "studio-card hover:border-[var(--color-border-strong)]"
                            }`}
                          >
                            Save Key
                          </button>
                          {savedKeyProviders.includes(selectedProv) && (
                            <button
                              type="button"
                              onClick={() => void handleClearKey()}
                              aria-label="Delete saved key"
                              className="px-2.5 h-9 rounded-lg border studio-card hover:border-red-500/50 studio-muted hover:text-red-500 cursor-pointer"
                            >
                              <Trash size={14} aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </label>

                      {(selectedProv === "custom" ||
                        selectedProv === "openrouter" ||
                        selectedProv === "openai") && (
                        <label className="block space-y-1">
                          <span className="studio-muted">Custom Base URL (optional)</span>
                          <input
                            type="text"
                            value={currentBaseUrl}
                            onChange={(e) => setBaseUrlForProvider(selectedProv, e.target.value)}
                            placeholder={
                              selectedProv === "custom"
                                ? "http://127.0.0.1:11434/v1"
                                : "Leave empty for official endpoint"
                            }
                            className="w-full h-8 px-3 rounded-lg studio-input text-xs"
                          />
                        </label>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-3 rounded-xl border studio-surface p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold">CLI Detection Status</span>
                        {cliInfo?.installed ? (
                          <span className="inline-flex items-center gap-1.5 text-[var(--color-success-text)] text-xs">
                            <CheckCircle size={14} weight="fill" aria-hidden="true" />
                            <span>Detected:</span>
                            <code className="text-[11px] studio-muted">{cliInfo.path}</code>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-[var(--color-brand-text)] text-xs">
                            <WarningCircle size={14} weight="fill" aria-hidden="true" />
                            <span>Not found on PATH — enter custom binary path below</span>
                          </span>
                        )}
                      </div>

                      <label className="block space-y-1">
                        <span className="studio-muted">Custom Binary Path Override (optional)</span>
                        <input
                          type="text"
                          value={currentCliPath}
                          onChange={(e) => setCliPathForProvider(selectedProv, e.target.value)}
                          placeholder={`Auto-detect (${meta.cliCommand})`}
                          className="w-full h-8 px-3 rounded-lg studio-input text-xs font-mono"
                        />
                      </label>

                      <div className="flex items-center justify-between gap-3 pt-1">
                        <div>
                          <div className="font-semibold">Multi-Page CLI Batching</div>
                          <div className="text-[11px] studio-muted">
                            Combine 1–3 pages per CLI run to amortize startup time
                          </div>
                        </div>
                        <select
                          aria-label="Multi-page CLI batching"
                          value={prefs.batchPages}
                          onChange={(e) => updatePrefs({ batchPages: Number(e.target.value) })}
                          className="h-8 px-2.5 rounded-lg studio-input text-xs cursor-pointer"
                        >
                          <option value={1}>1 page / call</option>
                          <option value={2}>2 pages / call</option>
                          <option value={3}>3 pages / call</option>
                        </select>
                      </div>
                    </div>
                  )}

                  {/* Model & Reasoning Speed Controls */}
                  <div className="space-y-4 rounded-xl border studio-surface p-4">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold">Model Selection</span>
                        <button
                          type="button"
                          disabled={fetchingModels}
                          onClick={() => void handleDiscoverModels()}
                          className="inline-flex items-center gap-1 text-[11px] text-[var(--color-brand-text)] hover:underline cursor-pointer disabled:opacity-40 whitespace-nowrap"
                        >
                          <ArrowsClockwise
                            size={12}
                            className={fetchingModels ? "animate-spin" : ""}
                            aria-hidden="true"
                          />
                          <span>
                            {selectedProv === "cli_agy" ? "Run `agy models`" : "Refresh Models"}
                          </span>
                        </button>
                      </div>

                      <input
                        list={`settings-models-${selectedProv}`}
                        value={currentModel}
                        onChange={(e) => setModelForProvider(selectedProv, e.target.value)}
                        placeholder={
                          meta.defaultModel || "Leave blank to use CLI's saved default model"
                        }
                        className="w-full h-9 px-3 rounded-lg studio-input text-xs"
                      />
                      <datalist id={`settings-models-${selectedProv}`}>
                        {availableModels.map((m) => (
                          <option key={m} value={m} />
                        ))}
                      </datalist>

                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {availableModels.slice(0, 8).map((m) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => setModelForProvider(selectedProv, m)}
                            className={`px-2 py-0.5 rounded text-[11px] border cursor-pointer transition-colors whitespace-nowrap ${
                              currentModel === m
                                ? "border-[var(--color-brand)] bg-[var(--color-brand-soft)] text-[var(--color-brand-text)] font-semibold"
                                : "studio-card studio-muted hover:text-[var(--color-foreground)]"
                            }`}
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Reasoning Speed / Effort */}
                    <div className="space-y-1.5">
                      <span className="font-semibold block">Reasoning Speed / Effort</span>
                      <div className="flex flex-wrap gap-1.5">
                        {meta.reasoningLevels.map((lvl: ReasoningEffort) => (
                          <button
                            key={lvl}
                            type="button"
                            aria-pressed={currentEffort === lvl}
                            onClick={() => setEffortForProvider(selectedProv, lvl)}
                            title={REASONING_LABELS[lvl].hint}
                            className={`px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer transition-colors whitespace-nowrap ${
                              currentEffort === lvl
                                ? "border-[var(--color-brand)] bg-[var(--color-brand-soft)] text-[var(--color-brand-text)] font-semibold"
                                : "studio-card studio-muted hover:text-[var(--color-foreground)]"
                            }`}
                          >
                            {REASONING_LABELS[lvl].label}
                          </button>
                        ))}
                      </div>
                      <p className="text-[11px] studio-muted">
                        Use <strong>Fastest / Low</strong> for rapid chapter drafts and{" "}
                        <strong>Balanced / High</strong> for nuanced Burmese manga dialogue.
                      </p>
                    </div>

                    {/* Test Connection */}
                    <div className="flex items-center justify-between gap-3 pt-2 border-t border-[var(--color-border)]">
                      <div
                        role="status"
                        aria-live="polite"
                        className="text-xs min-w-0 flex-1 break-words leading-snug"
                      >
                        {testResult && (
                          <span
                            className={
                              testResult.ok
                                ? "text-[var(--color-success-text)]"
                                : "text-[var(--color-danger-text)]"
                            }
                          >
                            {testResult.message}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={testing}
                        onClick={() => void handleTest()}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border studio-card hover:border-[var(--color-border-strong)] font-semibold cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        <PlugCharging size={14} aria-hidden="true" />
                        <span>{testing ? "Testing..." : "Test Connection"}</span>
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: Global Pipeline & Detection Settings */}
        {settingsTab === "pipeline" && (
          <div
            role="tabpanel"
            id="settings-panel-pipeline"
            aria-labelledby="settings-tab-pipeline"
            className="flex-1 overflow-y-auto p-5 space-y-4 text-xs"
          >
            {/* Vision-LLM OCR Fallback */}
                  <div className="rounded-xl border studio-surface p-4 flex flex-wrap items-center justify-between gap-4">
                    <div className="min-w-0">
                      <div className="font-semibold">
                        Vision-LLM Fallback for Stylized Comic Fonts
                      </div>
                      <div className="text-[11px] studio-muted mt-0.5">
                        When local RapidOCR confidence is low, send the cropped bubble image to a vision-capable Cloud API.
                      </div>
                    </div>
                    <select
                      aria-label="Vision-LLM fallback mode"
                      value={prefs.visionFallback}
                      onChange={(e) =>
                        updatePrefs({ visionFallback: e.target.value as VisionFallbackMode })
                      }
                      className="h-8 px-2.5 rounded-lg studio-input text-xs cursor-pointer"
                    >
                      <option value="off">Off (Local OCR only)</option>
                      <option value="auto">Auto (Low OCR confidence)</option>
                      <option value="always">Always use Vision LLM</option>
                    </select>
                  </div>

                  {/* Text Detection Scope (Dialogue vs Margins vs SFX/Paper Signs) */}
                  <div className="rounded-xl border studio-surface p-4 space-y-2.5">
                    <div>
                      <div className="font-semibold">
                        Text Detection Scope (Outside Dialogue Boxes & SFX)
                      </div>
                      <div className="text-[11px] studio-muted mt-0.5">
                        Choose whether to translate only speech bubbles, include 90° vertical margin captions, or also include sound effects (SFX) and text written on paper/signs.
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      {(
                        [
                          [
                            "bubbles_only",
                            "Dialogue Only",
                            "Speech bubbles & narration boxes only; ignores vertical margins & artwork SFX",
                          ],
                          [
                            "bubbles_and_margins",
                            "Dialogue + Margins",
                            "Includes 90° vertical sidebar blurbs while skipping noisy SFX over artwork",
                          ],
                          [
                            "all_including_sfx",
                            "All + SFX & Signs",
                            "Also detects sound effects, notes on paper, and signs outside bubbles",
                          ],
                        ] as [DetectionScope, string, string][]
                      ).map(([scopeId, title, desc]) => (
                        <button
                          key={scopeId}
                          type="button"
                          aria-pressed={prefs.detectionScope === scopeId}
                          onClick={() => updatePrefs({ detectionScope: scopeId })}
                          className={`p-2.5 rounded-lg border text-left cursor-pointer transition-colors ${
                            prefs.detectionScope === scopeId
                              ? "border-[var(--color-brand)] bg-[var(--color-brand-soft)]"
                              : "studio-card hover:border-[var(--color-border-strong)]"
                          }`}
                        >
                          <div className="font-semibold text-xs">{title}</div>
                          <div className="text-[11px] studio-muted mt-0.5 leading-snug">{desc}</div>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Default Bubble Fill (Auto-Fit Size) */}
                  <div className="rounded-xl border studio-surface p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="font-semibold">Default Bubble Fill (Auto-Fit Size)</div>
                        <div className="text-[11px] studio-muted mt-0.5">
                          Choose how aggressively Burmese text scales to fill available speech bubble space on newly translated chapters.
                        </div>
                      </div>
                      {hasOpenProject && (
                        <button
                          type="button"
                          onClick={() => {
                            const label =
                              AUTO_FIT_MODES.find((m) => m.id === currentDefaultFitMode)?.label ??
                              "Default";
                            useStudioStore
                              .getState()
                              .applyStyleToChapter({ autoFit: true, fitMode: currentDefaultFitMode });
                            showToast(
                              `Applied ${label} Bubble Fill to current chapter.`,
                              "success"
                            );
                          }}
                          className="shrink-0 px-2.5 py-1.5 rounded-lg border border-[var(--color-brand)]/40 bg-[var(--color-brand-soft)] text-[var(--color-brand-text)] text-[11px] font-semibold cursor-pointer whitespace-nowrap hover:opacity-90 transition-opacity"
                        >
                          Apply to Current Chapter
                        </button>
                      )}
                    </div>
                    <div
                      role="group"
                      aria-label="Default auto-fit bubble fill size"
                      className="grid grid-cols-2 sm:grid-cols-4 gap-2"
                    >
                      {AUTO_FIT_MODES.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          aria-pressed={currentDefaultFitMode === m.id}
                          onClick={() => useStudioStore.getState().setDefaultFitMode(m.id)}
                          className={`p-2.5 rounded-lg border text-left cursor-pointer transition-colors ${
                            currentDefaultFitMode === m.id
                              ? "border-[var(--color-brand)] bg-[var(--color-brand-soft)]"
                              : "studio-card hover:border-[var(--color-border-strong)]"
                          }`}
                        >
                          <div className="font-semibold text-xs">{m.label}</div>
                          <div className="text-[11px] studio-muted mt-0.5 leading-snug">
                            {m.hint}
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Default Translation Languages */}
                  <div className="rounded-xl border studio-surface p-4 space-y-2.5">
                    <div>
                      <div className="font-semibold">Default Translation Languages</div>
                      <div className="text-[11px] studio-muted mt-0.5">
                        Choose the default source and target languages for newly created chapters. You can swap or change languages anytime on Home or in the Editor toolbar.
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="flex-1 min-w-[160px] space-y-1">
                        <span className="text-[11px] studio-muted block">Source Language</span>
                        <select
                          aria-label="Default source language"
                          value={prefs.defaultSourceLanguage ?? "en"}
                          onChange={(e) =>
                            useStudioStore
                              .getState()
                              .setDefaultLanguages(
                                e.target.value as LanguageCode,
                                prefs.defaultTargetLanguage ?? "my"
                              )
                          }
                          className="w-full h-9 px-2.5 rounded-lg studio-input text-xs cursor-pointer"
                        >
                          {SUPPORTED_LANGUAGES.map((l) => (
                            <option key={l.code} value={l.code}>
                              {l.name} ({l.nativeName})
                            </option>
                          ))}
                        </select>
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          useStudioStore
                            .getState()
                            .setDefaultLanguages(
                              prefs.defaultTargetLanguage ?? "my",
                              prefs.defaultSourceLanguage ?? "en"
                            )
                        }
                        title="Swap default source and target languages"
                        aria-label="Swap default source and target languages"
                        className="mt-5 h-9 px-2.5 rounded-lg border studio-card hover:border-[var(--color-brand)] hover:text-[var(--color-brand-text)] cursor-pointer transition-colors shrink-0"
                      >
                        <ArrowsLeftRight size={15} aria-hidden="true" />
                      </button>
                      <label className="flex-1 min-w-[160px] space-y-1">
                        <span className="text-[11px] studio-muted block">Target Language</span>
                        <select
                          aria-label="Default target language"
                          value={prefs.defaultTargetLanguage ?? "my"}
                          onChange={(e) =>
                            useStudioStore
                              .getState()
                              .setDefaultLanguages(
                                prefs.defaultSourceLanguage ?? "en",
                                e.target.value as LanguageCode
                              )
                          }
                          className="w-full h-9 px-2.5 rounded-lg studio-input text-xs cursor-pointer"
                        >
                          {SUPPORTED_LANGUAGES.map((l) => (
                            <option key={l.code} value={l.code}>
                              {l.name} ({l.nativeName})
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                  </div>

                  {/* Keep Character Names in English Option */}
                  <div className="rounded-xl border studio-surface p-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-semibold">Keep Character &amp; Place Names Original (English / Romanized)</div>
                      <div className="text-[11px] studio-muted mt-0.5">
                        Leave proper names in their original/Romanized spelling inside translated dialogue instead of transliterating them (unless overridden in your glossary).
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-label="Keep character and place names in English"
                      aria-checked={effectiveKeepNames}
                      onClick={() =>
                        useStudioStore.getState().setKeepNamesInEnglish(!effectiveKeepNames)
                      }
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
                        effectiveKeepNames
                          ? "bg-[var(--color-brand)] border-[var(--color-brand)]"
                          : "bg-[var(--color-primary)] border-[var(--color-border-strong)]"
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
                          effectiveKeepNames ? "translate-x-5" : "translate-x-1"
                        }`}
                      />
                    </button>
                  </div>

                  {/* Gemini & Cloud API Retry & Rate-Limit Rules */}
                  <div className="rounded-xl border studio-surface p-4 space-y-3">
                    <div>
                      <div className="font-semibold">API Retry & Rate-Limit Pacing</div>
                      <div className="text-[11px] studio-muted mt-0.5">
                        Automatically retries <code>429</code> rate limits (honoring server <code>Retry-After</code>), <code>5xx</code> overloads, network timeouts, malformed JSON, and safety-blocked panel images (text-only fallback) with exponential backoff + jitter.
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className="space-y-1">
                        <span className="studio-muted block">Parallel Workers (Cloud & Local CLIs)</span>
                        <select
                          aria-label="Parallel workers"
                          value={prefs.parallelPages ?? 1}
                          onChange={(e) =>
                            updatePrefs({ parallelPages: Number(e.target.value) })
                          }
                          className="w-full h-8 px-2.5 rounded-lg studio-input text-xs cursor-pointer"
                        >
                          <option value={1}>1× Sequential (Strict Story Context)</option>
                          <option value={2}>2× Fast Parallel</option>
                          <option value={3}>3× Rapid Parallel (Recommended for CLIs)</option>
                          <option value={4}>4× Turbo (Max Local CLIs / Cloud)</option>
                          <option value={5}>5× Ultra (Cloud APIs)</option>
                          <option value={6}>6× Max Speed (Cloud APIs)</option>
                        </select>
                      </label>

                      <label className="space-y-1">
                        <span className="studio-muted block">CLI Pages per Call (Local CLIs)</span>
                        <select
                          aria-label="CLI pages per call"
                          value={prefs.batchPages ?? 2}
                          onChange={(e) =>
                            updatePrefs({ batchPages: Number(e.target.value) })
                          }
                          className="w-full h-8 px-2.5 rounded-lg studio-input text-xs cursor-pointer"
                        >
                          <option value={1}>1 page / call (Maximum per-page focus)</option>
                          <option value={2}>2 pages / call (Recommended — smart 26-bubble cap)</option>
                          <option value={3}>3 pages / call (Fastest on light pages — smart cap)</option>
                        </select>
                      </label>

                      <label className="space-y-1">
                        <span className="studio-muted block">Page Image Context (768px Visual Check)</span>
                        <select
                          value={prefs.pageContextMode ?? "auto"}
                          onChange={(e) =>
                            updatePrefs({
                              pageContextMode: e.target.value as "auto" | "always" | "off",
                            })
                          }
                          className="w-full h-8 px-2.5 rounded-lg studio-input text-xs cursor-pointer"
                        >
                          <option value="auto">Auto (Send 768px Image Only When Needed)</option>
                          <option value="always">Always Send 768px Page Image</option>
                          <option value="off">Off (Text-Only — Fastest & Lowest Tokens)</option>
                        </select>
                      </label>

                      <label className="space-y-1">
                        <span className="studio-muted block">Max Retries per Page</span>
                        <select
                          value={prefs.maxRetries ?? 4}
                          onChange={(e) => updatePrefs({ maxRetries: Number(e.target.value) })}
                          className="w-full h-8 px-2.5 rounded-lg studio-input text-xs cursor-pointer"
                        >
                          <option value={0}>0 (No retries)</option>
                          <option value={2}>2 retries</option>
                          <option value={4}>4 retries (Recommended)</option>
                          <option value={6}>6 retries (Aggressive / Free Tier)</option>
                        </select>
                      </label>

                      <label className="space-y-1">
                        <span className="studio-muted block">Cooldown (RPM Pacing)</span>
                        <select
                          value={prefs.requestDelaySec ?? 0}
                          onChange={(e) =>
                            updatePrefs({ requestDelaySec: Number(e.target.value) })
                          }
                          className="w-full h-8 px-2.5 rounded-lg studio-input text-xs cursor-pointer"
                        >
                          <option value={0}>0s (Fastest — Paid / High Quota)</option>
                          <option value={1.5}>1.5s between pages</option>
                          <option value={3}>3s between pages (Free Tier ~15 RPM)</option>
                          <option value={6}>6s between pages (Strict Free Tier)</option>
                        </select>
                      </label>
                    </div>
                  </div>
          </div>
        )}

        {/* TAB 3: ONNX Model Manager */}
        {settingsTab === "models" && (
          <div
            role="tabpanel"
            id="settings-panel-models"
            aria-labelledby="settings-tab-models"
            className="flex-1 overflow-y-auto p-5 space-y-4 text-xs"
          >
            <div className="rounded-xl border studio-surface p-4 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-lg bg-[var(--color-success-bg)] border border-[var(--color-success-border)] flex items-center justify-center text-[var(--color-success-text)]">
                  <Cpu size={18} aria-hidden="true" />
                </div>
                <div>
                  <div className="font-heading font-bold">
                    ONNX Runtime: {health?.runtime.activeLabel || "Detecting..."}
                  </div>
                  <div className="text-[11px] studio-muted mt-0.5">
                    Available providers: {health?.runtime.availableProviders.join(", ") || "CPU"}
                  </div>
                </div>
              </div>

              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={prefs.forceCpu}
                  onChange={(e) => updatePrefs({ forceCpu: e.target.checked })}
                  className="accent-[var(--color-brand)]"
                />
                <span>Force CPU Mode</span>
              </label>
            </div>

            <div className="space-y-3">
              {models.map((m) => {
                const isDownloading =
                  m.downloadStatus === "downloading" || m.downloadStatus === "verifying";
                const pct = Math.round(m.progress * 100);
                return (
                  <div key={m.id} className="rounded-xl border studio-surface p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <div className="font-heading font-bold flex flex-wrap items-center gap-2">
                          <span>{m.name}</span>
                          <span className="text-[11px] font-mono font-normal studio-muted">
                            ~{m.sizeMb} MB
                          </span>
                          {m.installed && (
                            <span className="px-1.5 py-0.5 rounded bg-[var(--color-success-bg)] border border-[var(--color-success-border)] text-[var(--color-success-text)] text-[10px] font-semibold whitespace-nowrap">
                              {m.builtin ? "Bundled" : "Installed"}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] studio-muted mt-0.5">{m.description}</p>
                        {m.error && (
                          <p className="text-[11px] text-[var(--color-danger-text)] mt-1">
                            Error: {m.error}
                          </p>
                        )}
                      </div>

                      <div className="shrink-0 flex items-center gap-2">
                        {!m.builtin && !m.installed && !isDownloading && (
                          <button
                            type="button"
                            onClick={() => void handleDownloadModel(m.id)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg studio-cta font-semibold cursor-pointer whitespace-nowrap"
                          >
                            <DownloadSimple size={14} weight="bold" aria-hidden="true" />
                            <span>Download</span>
                          </button>
                        )}
                        {isDownloading && (
                          <button
                            type="button"
                            onClick={() =>
                              void engineApi.cancelModelDownload(m.id).then(() => refreshModels())
                            }
                            className="px-3 py-1.5 rounded-lg border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] hover:opacity-90 font-semibold cursor-pointer whitespace-nowrap transition-opacity"
                          >
                            Cancel
                          </button>
                        )}
                        {!m.builtin && m.installed && (
                          confirmDeleteModelId === m.id ? (
                            <div className="flex items-center gap-1.5">
                              <span className="text-[11px] studio-muted whitespace-nowrap">
                                Remove?
                              </span>
                              <button
                                type="button"
                                disabled={deletingModelId === m.id}
                                onClick={() => void handleConfirmDeleteModel(m.id, m.name)}
                                className="px-2.5 py-1 rounded-lg border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger-text)] hover:opacity-90 text-[11px] font-semibold cursor-pointer disabled:opacity-50 whitespace-nowrap transition-opacity"
                              >
                                {deletingModelId === m.id ? "Removing..." : "Delete"}
                              </button>
                              <button
                                type="button"
                                disabled={deletingModelId === m.id}
                                onClick={() => setConfirmDeleteModelId(null)}
                                className="px-2.5 py-1 rounded-lg border studio-card studio-muted hover:text-[var(--color-foreground)] text-[11px] cursor-pointer disabled:opacity-50 whitespace-nowrap transition-colors"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteModelId(m.id)}
                              aria-label={`Delete ${m.name}`}
                              className="p-1.5 rounded-lg border studio-card studio-muted hover:text-[var(--color-danger-text)] hover:border-[var(--color-danger-border)] cursor-pointer transition-colors"
                              title="Delete local model file"
                            >
                              <Trash size={14} aria-hidden="true" />
                            </button>
                          )
                        )}
                      </div>
                    </div>

                    {isDownloading && (
                      <div className="space-y-1">
                        <div className="h-1.5 w-full rounded-full bg-[var(--color-secondary)] overflow-hidden">
                          <div
                            style={{ width: `${pct}%` }}
                            className="h-full bg-[var(--color-brand)] transition-all"
                          />
                        </div>
                        <div className="flex justify-between text-[11px] studio-muted font-mono">
                          <span>
                            {m.downloadStatus === "verifying"
                              ? "Verifying file integrity..."
                              : `${(m.downloadedBytes / 1048576).toFixed(1)} / ${(
                                  m.totalBytes / 1048576
                                ).toFixed(1)} MB`}
                          </span>
                          <span>{pct}%</span>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* TAB 3: General & Shortcuts */}
        {settingsTab === "general" && (
          <div
            role="tabpanel"
            id="settings-panel-general"
            aria-labelledby="settings-tab-general"
            className="flex-1 overflow-y-auto p-5 space-y-4 text-xs"
          >
            <div className="rounded-xl border studio-surface p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="font-heading font-bold flex items-center gap-2">
                    <span>Mango Studio</span>
                    <span className="text-[11px] font-mono px-1.5 py-0.5 rounded border studio-card studio-muted">
                      v{APP_VERSION}
                    </span>
                  </div>
                  <div className="text-[11px] studio-muted mt-0.5">
                    {updateProgress.phase === "downloading"
                      ? `Downloading v${updateInfo?.version || ""} (${updateProgress.percent}%)...`
                      : updateProgress.phase === "installing"
                      ? "Installing update & preparing restart..."
                      : updateProgress.phase === "error"
                      ? `Update failed: ${updateProgress.error}`
                      : updateInfo
                      ? updateInfo.nativeReady
                        ? `New signed update v${updateInfo.version} is ready to install.`
                        : `New version v${updateInfo.version} is available on GitHub Releases.`
                      : updateCheckMsg || "Checks for signed updates automatically on startup."}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {updateInfo && (
                    <>
                      <button
                        type="button"
                        disabled={
                          updateProgress.phase === "downloading" ||
                          updateProgress.phase === "installing"
                        }
                        onClick={() => void installAppUpdate()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--color-brand)] text-[var(--color-on-brand)] font-semibold cursor-pointer hover:opacity-90 disabled:opacity-60 transition-opacity whitespace-nowrap"
                      >
                        <span>
                          {updateProgress.phase === "downloading"
                            ? `Downloading ${updateProgress.percent}%`
                            : updateProgress.phase === "installing"
                            ? "Installing..."
                            : updateInfo.nativeReady
                            ? `Install & Restart v${updateInfo.version}`
                            : `Download v${updateInfo.version}`}
                        </span>
                      </button>
                      {updateInfo.nativeReady && (
                        <button
                          type="button"
                          onClick={() => {
                            if (isTauriRuntime()) {
                              void openUrl(updateInfo.url).catch(() =>
                                window.open(updateInfo.url, "_blank")
                              );
                            } else {
                              window.open(updateInfo.url, "_blank", "noopener,noreferrer");
                            }
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border studio-card hover:border-[var(--color-border-strong)] studio-muted hover:text-[var(--color-foreground)] cursor-pointer whitespace-nowrap"
                        >
                          <span>Release Notes</span>
                        </button>
                      )}
                    </>
                  )}
                  <button
                    type="button"
                    disabled={
                      checkingUpdate ||
                      updateProgress.phase === "downloading" ||
                      updateProgress.phase === "installing"
                    }
                    onClick={async () => {
                      setCheckingUpdate(true);
                      setUpdateCheckMsg(null);
                      const status = await checkForUpdates();
                      setCheckingUpdate(false);
                      if (status === "up_to_date") {
                        setUpdateCheckMsg(`You are up to date (v${APP_VERSION}).`);
                      } else if (status === "error") {
                        setUpdateCheckMsg("Could not reach GitHub Releases (offline or rate-limited).");
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border studio-card hover:border-[var(--color-border-strong)] font-semibold cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    <ArrowsClockwise
                      size={13}
                      className={checkingUpdate ? "animate-spin" : ""}
                      aria-hidden="true"
                    />
                    <span>{checkingUpdate ? "Checking..." : "Check for Updates"}</span>
                  </button>
                </div>
              </div>

              {(updateProgress.phase === "downloading" ||
                updateProgress.phase === "installing") && (
                <div className="space-y-1">
                  <div className="h-1.5 w-full rounded-full bg-[var(--color-primary)] overflow-hidden">
                    <div
                      style={{ width: `${updateProgress.percent}%` }}
                      className="h-full bg-[var(--color-brand)] transition-all duration-200 motion-reduce:transition-none"
                    />
                  </div>
                  {updateProgress.totalBytes > 0 && (
                    <div className="flex justify-between text-[11px] font-mono studio-muted">
                      <span>
                        {(updateProgress.downloadedBytes / 1048576).toFixed(1)} /{" "}
                        {(updateProgress.totalBytes / 1048576).toFixed(1)} MB
                      </span>
                      <span>{updateProgress.percent}%</span>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="rounded-xl border studio-surface p-4 space-y-2">
              <div className="font-heading font-bold flex items-center gap-2">
                <Keyboard size={15} className="text-[var(--color-brand)]" aria-hidden="true" />
                <span>Studio Keyboard Shortcuts</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 pt-1">
                {SHORTCUT_GROUPS.flatMap((group) => group.items).map(([action, key]) => (
                  <div
                    key={action}
                    className="flex justify-between items-center py-1.5 border-b border-[var(--color-border)]"
                  >
                    <span>{action}</span>
                    <kbd className="px-1.5 py-0.5 rounded border studio-card font-mono text-[11px] whitespace-nowrap">
                      {key}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border studio-surface p-4 space-y-1.5">
              <div className="font-heading font-bold">Local Storage Paths</div>
              <div className="text-[11px] studio-muted">
                Data & Auto-Saved Chapters:{" "}
                <code className="text-[var(--color-foreground)]">{health?.dataDir || "-"}</code>
              </div>
              <div className="text-[11px] studio-muted">
                Default Exports Folder:{" "}
                <code className="text-[var(--color-foreground)]">{health?.exportsDir || "-"}</code>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
