"use client";

import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Card, Input, Modal, Toggle } from "@/shared/components";
import { useNotificationStore } from "@/store/notificationStore";

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let idx = 0;
  let v = n;
  while (v >= 1024 && idx < units.length - 1) {
    v /= 1024;
    idx += 1;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[idx]}`;
}

export default function VlessSubscriptionSection({ onPoolsChanged }) {
  const notify = useNotificationStore();
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const [form, setForm] = useState({
    name: "",
    url: "",
    rawLinks: "",
    createAutoPool: true,
    createIndividualPools: true,
  });

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/proxy-pools/vless-subscriptions", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        setStatus(data);
      }
    } catch (err) {
      console.error("Failed to fetch VLESS bridge status:", err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      fetchStatus();
    }, 0);
    return () => clearTimeout(t);
  }, [fetchStatus]);

  const handleImport = async () => {
    if (!form.url.trim() && !form.rawLinks.trim()) {
      notify.warning("Укажите ссылку на подписку или вставьте vless:// ссылки");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/proxy-pools/vless-subscriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "import",
          name: form.name.trim(),
          url: form.url.trim(),
          rawLinks: form.rawLinks.trim(),
          createAutoPool: form.createAutoPool,
          createIndividualPools: form.createIndividualPools,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        notify.error(data.error || "Не удалось импортировать подписку");
        return;
      }
      setStatus(data.status);
      setShowModal(false);
      setForm({
        name: "",
        url: "",
        rawLinks: "",
        createAutoPool: true,
        createIndividualPools: true,
      });
      if (onPoolsChanged) await onPoolsChanged();
      const count = data.subscription?.serverCount || 0;
      if (data.bridge?.running) {
        notify.success(`Импортировано серверов: ${count}. Xray bridge запущен.`);
      } else {
        notify.warning(
          `Импортировано серверов: ${count}, но Xray bridge не запущен: ${data.bridge?.error || "нет бинарника xray"}`
        );
      }
    } catch (err) {
      notify.error(err?.message || "Ошибка импорта подписки");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSync = async (sub) => {
    setBusyId(sub.id);
    try {
      const res = await fetch("/api/proxy-pools/vless-subscriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync", subscriptionId: sub.id }),
      });
      const data = await res.json();
      if (!res.ok) {
        notify.error(data.error || "Ошибка синхронизации подписки");
        return;
      }
      setStatus(data.status);
      if (onPoolsChanged) await onPoolsChanged();
      notify.success(`Подписка "${sub.name}" обновлена (${data.subscription?.serverCount || 0} серв.)`);
    } catch (err) {
      notify.error(err?.message || "Ошибка синхронизации");
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (sub) => {
    setBusyId(sub.id);
    try {
      const res = await fetch("/api/proxy-pools/vless-subscriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete", subscriptionId: sub.id }),
      });
      const data = await res.json();
      if (!res.ok) {
        notify.error(data.error || "Ошибка удаления подписки");
        return;
      }
      setStatus(data.status);
      if (onPoolsChanged) await onPoolsChanged();
      notify.success(`Подписка "${sub.name}" удалена`);
    } catch (err) {
      notify.error(err?.message || "Ошибка удаления");
    } finally {
      setBusyId(null);
    }
  };

  const handleRestartBridge = async () => {
    setBusyId("restart");
    try {
      const res = await fetch("/api/proxy-pools/vless-subscriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "restart" }),
      });
      const data = await res.json();
      if (res.ok) {
        setStatus(data.status);
        notify.success(data.bridge?.running ? "Xray bridge перезапущен" : "Xray bridge остановлен");
      } else {
        notify.error(data.error || "Не удалось перезапустить Xray bridge");
      }
    } catch (err) {
      notify.error(err?.message || "Ошибка перезапуска");
    } finally {
      setBusyId(null);
    }
  };

  const subscriptions = status?.subscriptions || [];

  return (
    <>
      <Card className="p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="material-symbols-outlined text-[20px] text-primary">vpn_lock</span>
              <h2 className="text-base font-semibold text-text-main">VLESS Reality Subscriptions</h2>
              {!loading && status && (
                <Badge
                  variant={
                    status.bridgeRunning
                      ? "success"
                      : status.xrayInstalled
                      ? "default"
                      : "error"
                  }
                  size="sm"
                >
                  {status.bridgeRunning
                    ? "Xray Active"
                    : status.xrayInstalled
                    ? "Xray Standby"
                    : "Xray Missing"}
                </Badge>
              )}
            </div>
            <p className="mt-1 text-xs text-text-muted">
              Импорт подписки VLESS Reality / Trojan (Base64 URL, Clash YAML или ссылки) через встроенный Xray bridge в локальные HTTP-прокси пулы (с авто-выбором самого быстрого сервера).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {subscriptions.length > 0 && (
              <Button
                size="sm"
                variant="outline"
                icon="restart_alt"
                loading={busyId === "restart"}
                onClick={handleRestartBridge}
              >
                Restart Xray
              </Button>
            )}
            <Button
              size="sm"
              variant="primary"
              icon="add_link"
              onClick={() => setShowModal(true)}
            >
              Import VLESS Sub
            </Button>
          </div>
        </div>

        {status?.bridgeError && (
          <div className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400 font-mono">
            {status.bridgeError}
          </div>
        )}

        {subscriptions.length > 0 && (
          <div className="mt-4 space-y-2.5">
            {subscriptions.map((sub) => {
              const usedBytes = (sub.userInfo?.upload || 0) + (sub.userInfo?.download || 0);
              const totalBytes = sub.userInfo?.total || 0;
              const expireDate = sub.userInfo?.expire
                ? new Date(sub.userInfo.expire * 1000).toLocaleDateString()
                : null;

              return (
                <div
                  key={sub.id}
                  className="flex flex-col gap-2 rounded-xl border border-border bg-bg-subtle/40 p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-sm text-text-main">{sub.name}</span>
                      <Badge variant="info" size="sm">
                        {sub.serverCount} серв.
                      </Badge>
                      {sub.autoPort && (
                        <span className="rounded bg-primary/10 px-2 py-0.5 font-mono text-[11px] text-primary">
                          Auto: http://127.0.0.1:{sub.autoPort}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-text-muted">
                      {sub.url && (
                        <span className="max-w-[320px] truncate font-mono" title={sub.url}>
                          {sub.url}
                        </span>
                      )}
                      {totalBytes > 0 && (
                        <span>
                          Трафик: {formatBytes(usedBytes)} / {formatBytes(totalBytes)}
                        </span>
                      )}
                      {expireDate && <span>До: {expireDate}</span>}
                      {sub.updatedAt && (
                        <span>Обновлено: {new Date(sub.updatedAt).toLocaleString()}</span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {sub.url && (
                      <Button
                        size="sm"
                        variant="outline"
                        icon="sync"
                        loading={busyId === sub.id}
                        onClick={() => handleSync(sub)}
                      >
                        Sync
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      icon="delete"
                      disabled={busyId === sub.id}
                      onClick={() => handleDelete(sub)}
                    >
                      Delete
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Modal
        isOpen={showModal}
        onClose={() => !submitting && setShowModal(false)}
        title="Import VLESS Reality Subscription"
        maxWidth="lg"
      >
        <div className="space-y-4">
          <Input
            label="Название подписки (опционально)"
            placeholder="My VLESS Reality"
            value={form.name}
            onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
          />

          <Input
            label="Ссылка на подписку (URL — Base64 / Clash YAML / VLESS)"
            placeholder="https://sub.example.com/..."
            value={form.url}
            onChange={(e) => setForm((prev) => ({ ...prev, url: e.target.value }))}
          />

          <div>
            <label className="block text-sm font-medium text-text-main mb-1.5">
              Или вставьте ссылки vless:// / trojan:// напрямую (по одной в строке)
            </label>
            <textarea
              rows={4}
              value={form.rawLinks}
              onChange={(e) => setForm((prev) => ({ ...prev, rawLinks: e.target.value }))}
              placeholder="vless://uuid@host:443?security=reality&pbk=...&sid=...&sni=...#Germany"
              className="w-full rounded-lg border border-border bg-surface p-2.5 font-mono text-xs text-text-main focus:outline-none focus:ring-2 focus:ring-primary/50"
            />
          </div>

          <div className="space-y-2.5 rounded-lg border border-border bg-bg-subtle/40 p-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium text-text-main">
                  Создать Auto-пул (leastPing + авто-переключение)
                </div>
                <div className="text-xs text-text-muted">
                  Один локальный прокси, который сам выбирает самый быстрый живой сервер из подписки
                </div>
              </div>
              <Toggle
                checked={form.createAutoPool}
                onChange={(val) => setForm((prev) => ({ ...prev, createAutoPool: val }))}
              />
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-border pt-2.5">
              <div>
                <div className="text-sm font-medium text-text-main">
                  Создать отдельные пулы для каждого сервера
                </div>
                <div className="text-xs text-text-muted">
                  Позволяет привязывать конкретную страну/сервер к провайдеру и тестировать по отдельности
                </div>
              </div>
              <Toggle
                checked={form.createIndividualPools}
                onChange={(val) => setForm((prev) => ({ ...prev, createIndividualPools: val }))}
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setShowModal(false)} disabled={submitting}>
              Cancel
            </Button>
            <Button variant="primary" loading={submitting} onClick={handleImport}>
              Import & Start Xray
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}
