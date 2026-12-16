import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, execFileSync } from "node:child_process";
import { v4 as uuidv4 } from "uuid";
import {
  buildXrayConfig,
  fetchVlessSubscription,
  parseSubscriptionText,
} from "./vlessSubscription.js";
import {
  createProxyPool,
  deleteProxyPool,
  getProxyPools,
  updateProxyPool,
} from "@/lib/db/repos/proxyPoolsRepo.js";

const GLOBAL_KEY = "__9routerXrayBridgeState";
const DATA_DIR = path.join(os.homedir(), ".9router");
const SUBS_FILE = path.join(DATA_DIR, "vless-subscriptions.json");
const CONFIG_FILE = path.join(DATA_DIR, "xray-bridge.json");
const PID_FILE = path.join(DATA_DIR, "xray-bridge.pid");
const PORT_START = 20800;
const PORT_END = 21500;

function getState() {
  if (!globalThis[GLOBAL_KEY]) {
    globalThis[GLOBAL_KEY] = {
      child: null,
      running: false,
      lastError: null,
      startedAt: null,
      xrayBin: null,
      xrayVersion: null,
    };
  }
  return globalThis[GLOBAL_KEY];
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function detectXrayBinary() {
  const candidates = [
    process.env.XRAY_BIN,
    "/usr/local/bin/xray",
    "/usr/bin/xray",
    path.join(DATA_DIR, "bin", process.platform === "win32" ? "xray.exe" : "xray"),
    process.platform === "win32" ? "xray.exe" : "xray",
  ].filter(Boolean);

  for (const bin of candidates) {
    try {
      const out = execFileSync(bin, ["version"], {
        timeout: 3000,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      const firstLine = String(out || "").split(/\r?\n/)[0]?.trim() || "xray";
      return { bin, version: firstLine };
    } catch {
      // try next candidate
    }
  }
  return { bin: null, version: null };
}

export function loadSubscriptionsStore() {
  try {
    if (!fs.existsSync(SUBS_FILE)) return { subscriptions: [] };
    const parsed = JSON.parse(fs.readFileSync(SUBS_FILE, "utf8"));
    return {
      subscriptions: Array.isArray(parsed?.subscriptions) ? parsed.subscriptions : [],
    };
  } catch {
    return { subscriptions: [] };
  }
}

export function saveSubscriptionsStore(store) {
  ensureDataDir();
  fs.writeFileSync(SUBS_FILE, JSON.stringify(store, null, 2), "utf8");
}

function collectUsedPorts(subscriptions) {
  const used = new Set();
  for (const sub of subscriptions) {
    if (sub.autoPort) used.add(sub.autoPort);
    for (const s of sub.servers || []) {
      if (s.localPort) used.add(s.localPort);
    }
  }
  return used;
}

function allocatePort(usedPorts) {
  for (let p = PORT_START; p <= PORT_END; p++) {
    if (!usedPorts.has(p)) {
      usedPorts.add(p);
      return p;
    }
  }
  throw new Error("No free local bridge ports available (20800-21500)");
}

function killPidFileProcess() {
  try {
    if (!fs.existsSync(PID_FILE)) return;
    const pid = parseInt(fs.readFileSync(PID_FILE, "utf8").trim(), 10);
    if (Number.isFinite(pid) && pid > 1 && pid !== process.pid) {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        // already exited
      }
    }
    fs.unlinkSync(PID_FILE);
  } catch {
    // ignore
  }
}

export async function stopXrayBridge() {
  const state = getState();
  if (state.child) {
    const proc = state.child;
    state.child = null;
    try {
      proc.kill("SIGTERM");
    } catch {
      // ignore
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  killPidFileProcess();
  state.running = false;
  state.startedAt = null;
}

export async function reloadXrayBridge() {
  const state = getState();
  const { subscriptions } = loadSubscriptionsStore();
  const activeSubs = subscriptions.filter((s) => s.enabled !== false && (s.servers?.length || 0) > 0);

  await stopXrayBridge();

  if (activeSubs.length === 0) {
    state.lastError = null;
    return { running: false, inboundCount: 0 };
  }

  const detected = detectXrayBinary();
  state.xrayBin = detected.bin;
  state.xrayVersion = detected.version;

  if (!detected.bin) {
    state.lastError = "Xray-core binary not found (/usr/local/bin/xray). Install xray to activate VLESS Reality bridge.";
    return { running: false, error: state.lastError };
  }

  const config = buildXrayConfig(activeSubs);
  ensureDataDir();
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), "utf8");

  return new Promise((resolve) => {
    let stderrBuf = "";
    let settled = false;

    const child = spawn(detected.bin, ["run", "-c", CONFIG_FILE], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    state.child = child;
    state.lastError = null;
    try {
      fs.writeFileSync(PID_FILE, String(child.pid), "utf8");
    } catch {
      // ignore
    }

    child.stderr?.on("data", (chunk) => {
      stderrBuf = (stderrBuf + chunk.toString("utf8")).slice(-2000);
    });

    child.on("error", (err) => {
      state.running = false;
      state.lastError = err?.message || "Failed to spawn xray";
      if (!settled) {
        settled = true;
        resolve({ running: false, error: state.lastError });
      }
    });

    child.on("exit", (code, signal) => {
      if (state.child === child) {
        state.child = null;
        state.running = false;
      }
      if (!settled) {
        settled = true;
        state.lastError = stderrBuf.trim() || `xray exited (${code ?? signal})`;
        resolve({ running: false, error: state.lastError });
      }
    });

    // If xray stays alive for 600ms without crashing on config, consider it started
    setTimeout(() => {
      if (!settled) {
        settled = true;
        state.running = true;
        state.startedAt = new Date().toISOString();
        resolve({ running: true, inboundCount: config.inbounds.length });
      }
    }, 600);
  });
}

async function syncProxyPoolsForSubscription(sub) {
  const existingPools = await getProxyPools();
  const byTag = new Map();
  for (const p of existingPools) {
    if (p.vlessSubId === sub.id && p.vlessTag) {
      byTag.set(p.vlessTag, p);
    }
  }

  const keepTags = new Set();

  // 1. Auto-balanced pool (leastPing across all servers in subscription)
  if (sub.createAutoPool !== false && sub.autoPort && sub.servers.length > 0) {
    const tag = `auto:${sub.id}`;
    keepTags.add(tag);
    const poolName = `[VLESS Auto] ${sub.name}`;
    const proxyUrl = `http://127.0.0.1:${sub.autoPort}`;
    const existing = byTag.get(tag);
    if (existing) {
      await updateProxyPool(existing.id, {
        name: poolName,
        proxyUrl,
        isActive: true,
        vlessSubId: sub.id,
        vlessTag: tag,
      });
    } else {
      await createProxyPool({
        name: poolName,
        proxyUrl,
        type: "http",
        isActive: true,
        strictProxy: false,
        vlessSubId: sub.id,
        vlessTag: tag,
      });
    }
  }

  // 2. Individual server pools
  if (sub.createIndividualPools !== false) {
    for (const server of sub.servers) {
      const tag = `node:${sub.id}:${server.serverKey}`;
      keepTags.add(tag);
      const poolName = `[${sub.name}] ${server.name}`;
      const proxyUrl = `http://127.0.0.1:${server.localPort}`;
      const existing = byTag.get(tag);
      if (existing) {
        await updateProxyPool(existing.id, {
          name: poolName,
          proxyUrl,
          isActive: true,
          vlessSubId: sub.id,
          vlessTag: tag,
        });
      } else {
        await createProxyPool({
          name: poolName,
          proxyUrl,
          type: "http",
          isActive: true,
          strictProxy: false,
          vlessSubId: sub.id,
          vlessTag: tag,
        });
      }
    }
  }

  // 3. Remove obsolete pools from this subscription
  for (const [tag, pool] of byTag) {
    if (!keepTags.has(tag)) {
      await deleteProxyPool(pool.id).catch(() => {});
    }
  }
}

export async function importOrUpdateVlessSubscription({
  subscriptionId = null,
  name = "",
  url = "",
  rawLinks = "",
  createAutoPool = true,
  createIndividualPools = true,
} = {}) {
  const store = loadSubscriptionsStore();
  const existing = subscriptionId
    ? store.subscriptions.find((s) => s.id === subscriptionId)
    : null;

  const targetUrl = String(url || existing?.url || "").trim();
  const targetRaw = String(rawLinks || "").trim();
  if (!targetUrl && !targetRaw) {
    throw new Error("Provide either a subscription URL or pasted VLESS links");
  }

  let servers = [];
  let userInfo = existing?.userInfo || null;
  let profileTitle = "";

  if (targetUrl) {
    const fetched = await fetchVlessSubscription(targetUrl);
    servers = fetched.servers;
    userInfo = fetched.userInfo;
    profileTitle = fetched.profileTitle;
  } else {
    servers = parseSubscriptionText(targetRaw);
  }

  if (servers.length === 0) {
    throw new Error("No valid VLESS/Trojan servers found in subscription");
  }

  // Preserve existing ports for matching serverKeys
  const prevPortByKey = new Map();
  for (const s of existing?.servers || []) {
    if (s.serverKey && s.localPort) prevPortByKey.set(s.serverKey, s.localPort);
  }

  const otherSubs = store.subscriptions.filter((s) => s.id !== existing?.id);
  const usedPorts = collectUsedPorts(otherSubs);

  const autoPort = createAutoPool
    ? existing?.autoPort && !usedPorts.has(existing.autoPort)
      ? (usedPorts.add(existing.autoPort), existing.autoPort)
      : allocatePort(usedPorts)
    : null;

  const assignedServers = servers.map((s) => {
    const prev = prevPortByKey.get(s.serverKey);
    const localPort = prev && !usedPorts.has(prev) ? (usedPorts.add(prev), prev) : allocatePort(usedPorts);
    return { ...s, localPort };
  });

  const subRecord = {
    id: existing?.id || uuidv4(),
    name: String(name || existing?.name || profileTitle || "VLESS Sub").trim(),
    url: targetUrl,
    enabled: true,
    createAutoPool: createAutoPool !== false,
    createIndividualPools: createIndividualPools !== false,
    autoPort,
    userInfo,
    serverCount: assignedServers.length,
    servers: assignedServers,
    updatedAt: new Date().toISOString(),
    createdAt: existing?.createdAt || new Date().toISOString(),
  };

  store.subscriptions = [...otherSubs, subRecord];
  saveSubscriptionsStore(store);

  await syncProxyPoolsForSubscription(subRecord);
  const bridge = await reloadXrayBridge();

  return { subscription: subRecord, bridge };
}

export async function removeVlessSubscription(subscriptionId) {
  const store = loadSubscriptionsStore();
  const target = store.subscriptions.find((s) => s.id === subscriptionId);
  if (!target) return { removed: false };

  store.subscriptions = store.subscriptions.filter((s) => s.id !== subscriptionId);
  saveSubscriptionsStore(store);

  const existingPools = await getProxyPools();
  for (const p of existingPools) {
    if (p.vlessSubId === subscriptionId) {
      await deleteProxyPool(p.id).catch(() => {});
    }
  }

  const bridge = await reloadXrayBridge();
  return { removed: true, bridge };
}

export function getVlessBridgeStatus() {
  const state = getState();
  const { subscriptions } = loadSubscriptionsStore();
  const detected = state.xrayBin
    ? { bin: state.xrayBin, version: state.xrayVersion }
    : detectXrayBinary();
  if (detected.bin) {
    state.xrayBin = detected.bin;
    state.xrayVersion = detected.version;
  }

  return {
    xrayInstalled: Boolean(detected.bin),
    xrayVersion: detected.version,
    bridgeRunning: Boolean(state.running && state.child),
    bridgeError: state.lastError,
    startedAt: state.startedAt,
    subscriptions: subscriptions.map((s) => ({
      id: s.id,
      name: s.name,
      url: s.url,
      autoPort: s.autoPort,
      createAutoPool: s.createAutoPool,
      createIndividualPools: s.createIndividualPools,
      serverCount: s.servers?.length || 0,
      userInfo: s.userInfo || null,
      updatedAt: s.updatedAt,
      servers: (s.servers || []).map((n) => ({
        serverKey: n.serverKey,
        name: n.name,
        protocol: n.protocol,
        security: n.security,
        network: n.network,
        host: n.host,
        port: n.port,
        localPort: n.localPort,
      })),
    })),
  };
}

export async function restoreVlessBridgeOnBoot() {
  try {
    const { subscriptions } = loadSubscriptionsStore();
    if (subscriptions.length === 0) return;
    await reloadXrayBridge();
  } catch (err) {
    console.warn("[VLESS Bridge] Failed to restore on boot:", err?.message || err);
  }
}
