import crypto from "node:crypto";

/**
 * VLESS Reality / Trojan / Shadowsocks subscription parser & Xray-core JSON config builder.
 * Supports:
 *  - Base64-encoded URI lists (standard v2ray / Xray / Marzban / 3x-ui / Remnawave subscriptions)
 *  - Plaintext newline-separated vless:// / trojan:// / ss:// links
 *  - Clash / Mihomo YAML subscriptions (proxies: section with type: vless + reality-opts)
 */

function safeDecodeURIComponent(str) {
  if (!str) return "";
  try {
    return decodeURIComponent(str);
  } catch {
    return str;
  }
}

function tryBase64Decode(raw) {
  const cleaned = String(raw || "").trim().replace(/\s+/g, "");
  if (!cleaned || cleaned.length < 16) return null;
  // Standard or URL-safe base64 check
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(cleaned)) return null;
  const normalized = cleaned.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  try {
    const decoded = Buffer.from(normalized + "=".repeat(padLen), "base64").toString("utf8");
    if (/(vless|trojan|ss|vmess):\/\//i.test(decoded)) {
      return decoded;
    }
  } catch {
    return null;
  }
  return null;
}

function computeServerKey(parts) {
  return crypto
    .createHash("sha1")
    .update(parts.map((p) => String(p ?? "")).join("|"))
    .digest("hex")
    .slice(0, 10);
}

/**
 * Parse a single vless:// URI into a normalized server descriptor.
 */
export function parseVlessUri(rawUri) {
  const uri = String(rawUri || "").trim();
  if (!uri.toLowerCase().startsWith("vless://")) return null;

  let parsed;
  try {
    parsed = new URL(uri);
  } catch {
    return null;
  }

  const uuid = safeDecodeURIComponent(parsed.username);
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  const port = parseInt(parsed.port || "443", 10);
  if (!uuid || !host || !Number.isFinite(port) || port < 1 || port > 65535) return null;

  const params = parsed.searchParams;
  const get = (k, fallback = "") => params.get(k) ?? fallback;

  const name = safeDecodeURIComponent(parsed.hash ? parsed.hash.slice(1) : "") || `${host}:${port}`;
  const security = get("security", "none").toLowerCase();
  const network = get("type", "tcp").toLowerCase();
  const flow = get("flow", "");
  const encryption = get("encryption", "none") || "none";
  const sni = get("sni", "") || get("peer", "") || host;
  const pbk = get("pbk", "");
  const sid = get("sid", "");
  const spx = get("spx", "/");
  const fp = get("fp", "chrome") || "chrome";
  const path = get("path", "/");
  const wsHost = get("host", "");
  const serviceName = get("serviceName", "") || get("path", "");
  const mode = get("mode", "");
  const alpn = get("alpn", "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const allowInsecure = get("allowInsecure", "0") === "1" || get("insecure", "0") === "1";

  return {
    protocol: "vless",
    serverKey: computeServerKey(["vless", host, port, uuid, security, pbk, sid, network, path, serviceName]),
    name: name.trim() || `${host}:${port}`,
    host,
    port,
    uuid,
    encryption,
    security,
    network,
    flow,
    sni,
    pbk,
    sid,
    spx,
    fp,
    path,
    wsHost,
    serviceName,
    mode,
    alpn,
    allowInsecure,
  };
}

/**
 * Parse a single trojan:// URI.
 */
export function parseTrojanUri(rawUri) {
  const uri = String(rawUri || "").trim();
  if (!uri.toLowerCase().startsWith("trojan://")) return null;

  let parsed;
  try {
    parsed = new URL(uri);
  } catch {
    return null;
  }

  const password = safeDecodeURIComponent(parsed.username);
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  const port = parseInt(parsed.port || "443", 10);
  if (!password || !host || !Number.isFinite(port) || port < 1 || port > 65535) return null;

  const params = parsed.searchParams;
  const get = (k, fallback = "") => params.get(k) ?? fallback;
  const name = safeDecodeURIComponent(parsed.hash ? parsed.hash.slice(1) : "") || `${host}:${port}`;
  const security = get("security", "tls").toLowerCase();
  const network = get("type", "tcp").toLowerCase();
  const sni = get("sni", "") || get("peer", "") || host;
  const fp = get("fp", "chrome") || "chrome";
  const path = get("path", "/");
  const wsHost = get("host", "");
  const serviceName = get("serviceName", "");
  const allowInsecure = get("allowInsecure", "0") === "1";

  return {
    protocol: "trojan",
    serverKey: computeServerKey(["trojan", host, port, password, security, sni, network]),
    name: name.trim() || `${host}:${port}`,
    host,
    port,
    password,
    security,
    network,
    sni,
    fp,
    path,
    wsHost,
    serviceName,
    allowInsecure,
  };
}

/**
 * Lightweight parser for Clash/Mihomo YAML `proxies:` blocks containing VLESS Reality entries.
 */
function parseClashYamlVless(text) {
  if (!/^\s*proxies\s*:/m.test(text)) return [];
  const servers = [];
  const lines = text.split(/\r?\n/);
  let inProxies = false;
  let current = null;
  let subSection = null;

  const flush = () => {
    if (!current) return;
    if (String(current.type || "").toLowerCase() === "vless" && current.server && current.port && current.uuid) {
      const port = parseInt(current.port, 10);
      if (Number.isFinite(port) && port >= 1 && port <= 65535) {
        const pbk = current["reality-opts"]?.["public-key"] || "";
        const sid = current["reality-opts"]?.["short-id"] || "";
        const security = pbk ? "reality" : current.tls === "true" || current.tls === true ? "tls" : "none";
        const network = String(current.network || "tcp").toLowerCase();
        const sni = current.servername || current.sni || current.server;
        servers.push({
          protocol: "vless",
          serverKey: computeServerKey(["vless", current.server, port, current.uuid, security, pbk, sid, network]),
          name: String(current.name || `${current.server}:${port}`).trim(),
          host: String(current.server).trim(),
          port,
          uuid: String(current.uuid).trim(),
          encryption: "none",
          security,
          network,
          flow: String(current.flow || "").trim(),
          sni: String(sni).trim(),
          pbk: String(pbk).trim(),
          sid: String(sid).trim(),
          spx: "/",
          fp: String(current["client-fingerprint"] || "chrome").trim(),
          path: String(current["ws-opts"]?.path || "/").trim(),
          wsHost: String(current["ws-opts"]?.headers?.Host || "").trim(),
          serviceName: String(current["grpc-opts"]?.["grpc-service-name"] || "").trim(),
          mode: "",
          alpn: [],
          allowInsecure: current["skip-cert-verify"] === "true",
        });
      }
    }
    current = null;
    subSection = null;
  };

  const unquote = (v) => String(v || "").trim().replace(/^["']|["']$/g, "");

  for (const rawLine of lines) {
    if (/^\s*proxies\s*:\s*$/.test(rawLine)) {
      inProxies = true;
      continue;
    }
    if (inProxies && /^[a-zA-Z0-9_-]+\s*:/.test(rawLine)) {
      // Top-level key ended proxies section
      flush();
      inProxies = false;
      continue;
    }
    if (!inProxies) continue;

    // Inline JSON-like Clash item: - { name: ..., type: vless, ... }
    const inlineMatch = rawLine.match(/^\s*-\s*\{(.+)\}\s*$/);
    if (inlineMatch) {
      flush();
      const obj = {};
      // Parse simple key: value pairs inside braces
      const inner = inlineMatch[1];
      const kvRe = /([a-zA-Z0-9_-]+)\s*:\s*("[^"]*"|'[^']*'|\{[^}]*\}|[^,]+)/g;
      let m;
      while ((m = kvRe.exec(inner)) !== null) {
        const k = m[1];
        const v = m[2].trim();
        if (v.startsWith("{") && v.endsWith("}")) {
          const nested = {};
          const nRe = /([a-zA-Z0-9_-]+)\s*:\s*("[^"]*"|'[^']*'|[^,}]+)/g;
          let nm;
          while ((nm = nRe.exec(v.slice(1, -1))) !== null) {
            nested[nm[1]] = unquote(nm[2]);
          }
          obj[k] = nested;
        } else {
          obj[k] = unquote(v);
        }
      }
      current = obj;
      flush();
      continue;
    }

    // Multi-line YAML item
    const itemStart = rawLine.match(/^\s*-\s+([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (itemStart) {
      flush();
      current = { [itemStart[1]]: unquote(itemStart[2]) };
      subSection = null;
      continue;
    }
    if (!current) continue;

    const indent = rawLine.search(/\S/);
    if (indent < 0) continue;
    const kv = rawLine.trim().match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const [, key, val] = kv;
    if (indent <= 4) {
      if (!val.trim()) {
        subSection = key;
        current[subSection] = {};
      } else {
        subSection = null;
        current[key] = unquote(val);
      }
    } else if (subSection && current[subSection] && typeof current[subSection] === "object") {
      current[subSection][key] = unquote(val);
    }
  }
  flush();
  return servers;
}

/**
 * Parse raw subscription text (base64, URI list, or Clash YAML) into normalized servers.
 */
export function parseSubscriptionText(rawText) {
  const text = String(rawText || "").trim();
  if (!text) return [];

  // 1. Check Clash YAML first
  if (/^\s*proxies\s*:/m.test(text)) {
    const yamlServers = parseClashYamlVless(text);
    if (yamlServers.length > 0) return deduplicateServers(yamlServers);
  }

  // 2. Try base64 decode if not directly URI lines
  const content = /(vless|trojan):\/\//i.test(text) ? text : tryBase64Decode(text) || text;
  const lines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const servers = [];
  for (const line of lines) {
    if (line.toLowerCase().startsWith("vless://")) {
      const parsed = parseVlessUri(line);
      if (parsed) servers.push(parsed);
    } else if (line.toLowerCase().startsWith("trojan://")) {
      const parsed = parseTrojanUri(line);
      if (parsed) servers.push(parsed);
    }
  }
  return deduplicateServers(servers);
}

function deduplicateServers(servers) {
  const seen = new Set();
  const out = [];
  for (const s of servers) {
    if (seen.has(s.serverKey)) continue;
    seen.add(s.serverKey);
    out.push(s);
  }
  return out;
}

export function parseSubscriptionUserInfo(headerValue) {
  if (!headerValue) return null;
  const info = {};
  for (const part of String(headerValue).split(";")) {
    const [k, v] = part.split("=").map((s) => s.trim());
    if (!k || v === undefined) continue;
    const num = Number(v);
    if (Number.isFinite(num)) info[k.toLowerCase()] = num;
  }
  return Object.keys(info).length > 0 ? info : null;
}

/**
 * Fetch a subscription URL and return parsed servers + metadata.
 */
export async function fetchVlessSubscription(url) {
  const normalizedUrl = String(url || "").trim();
  if (!/^https?:\/\//i.test(normalizedUrl)) {
    throw new Error("Subscription URL must start with http:// or https://");
  }

  const res = await fetch(normalizedUrl, {
    headers: {
      "User-Agent": "v2rayN/7.10",
      Accept: "*/*",
    },
    redirect: "follow",
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) {
    throw new Error(`Subscription fetch failed: HTTP ${res.status} ${res.statusText}`);
  }

  const text = await res.text();
  const servers = parseSubscriptionText(text);
  const userInfo = parseSubscriptionUserInfo(res.headers.get("subscription-userinfo"));
  const profileTitleHeader = res.headers.get("profile-title") || "";
  let profileTitle = "";
  if (profileTitleHeader.toLowerCase().startsWith("base64:")) {
    try {
      profileTitle = Buffer.from(profileTitleHeader.slice(7).trim(), "base64").toString("utf8").trim();
    } catch {
      profileTitle = "";
    }
  } else {
    profileTitle = profileTitleHeader.trim();
  }

  return { servers, userInfo, profileTitle };
}

function buildStreamSettings(server) {
  const net = server.network === "raw" ? "tcp" : server.network || "tcp";
  const stream = {
    network: net === "splithttp" ? "xhttp" : net,
    security: server.security || "none",
  };

  if (server.security === "reality") {
    stream.realitySettings = {
      show: false,
      fingerprint: server.fp || "chrome",
      serverName: server.sni || server.host,
      publicKey: server.pbk || "",
      shortId: server.sid || "",
      spiderX: server.spx || "/",
    };
  } else if (server.security === "tls") {
    stream.tlsSettings = {
      serverName: server.sni || server.host,
      fingerprint: server.fp || "chrome",
      allowInsecure: Boolean(server.allowInsecure),
      ...(server.alpn?.length ? { alpn: server.alpn } : {}),
    };
  }

  if (stream.network === "ws") {
    stream.wsSettings = {
      path: server.path || "/",
      ...(server.wsHost ? { headers: { Host: server.wsHost } } : {}),
    };
  } else if (stream.network === "grpc") {
    stream.grpcSettings = {
      serviceName: server.serviceName || "",
      multiMode: server.mode === "multi",
    };
  } else if (stream.network === "xhttp") {
    stream.xhttpSettings = {
      path: server.path || "/",
      ...(server.wsHost ? { host: server.wsHost } : {}),
      ...(server.mode ? { mode: server.mode } : {}),
    };
  } else if (stream.network === "httpupgrade") {
    stream.httpupgradeSettings = {
      path: server.path || "/",
      ...(server.wsHost ? { host: server.wsHost } : {}),
    };
  }

  return stream;
}

function buildOutbound(server, tag) {
  if (server.protocol === "trojan") {
    return {
      tag,
      protocol: "trojan",
      settings: {
        servers: [
          {
            address: server.host,
            port: server.port,
            password: server.password,
          },
        ],
      },
      streamSettings: buildStreamSettings(server),
    };
  }

  const user = {
    id: server.uuid,
    encryption: server.encryption || "none",
  };
  // XTLS flow is only valid on TCP/raw + TLS/Reality
  const isTcp = !server.network || server.network === "tcp" || server.network === "raw";
  if (server.flow && isTcp && (server.security === "reality" || server.security === "tls")) {
    user.flow = server.flow;
  }

  return {
    tag,
    protocol: "vless",
    settings: {
      vnext: [
        {
          address: server.host,
          port: server.port,
          users: [user],
        },
      ],
    },
    streamSettings: buildStreamSettings(server),
  };
}

/**
 * Build a unified Xray-core JSON config from all subscriptions.
 * - Each server gets a dedicated HTTP proxy inbound on 127.0.0.1:<localPort>
 * - Each subscription with an autoPort gets a leastPing auto-failover HTTP inbound on 127.0.0.1:<autoPort>
 */
export function buildXrayConfig(subscriptions = []) {
  const inbounds = [];
  const outbounds = [];
  const rules = [];
  const balancers = [];
  const observedTags = [];

  for (const sub of subscriptions) {
    if (!sub || sub.enabled === false) continue;
    const servers = Array.isArray(sub.servers) ? sub.servers : [];
    const subOutboundTags = [];

    for (const server of servers) {
      if (!server.localPort) continue;
      const inTag = `in_${sub.id.slice(0, 8)}_${server.serverKey}`;
      const outTag = `out_${sub.id.slice(0, 8)}_${server.serverKey}`;

      inbounds.push({
        tag: inTag,
        listen: "127.0.0.1",
        port: server.localPort,
        protocol: "http",
        settings: { allowTransparent: false },
      });

      outbounds.push(buildOutbound(server, outTag));
      subOutboundTags.push(outTag);

      rules.push({
        type: "field",
        inboundTag: [inTag],
        outboundTag: outTag,
      });
    }

    if (sub.autoPort && subOutboundTags.length > 0) {
      const autoInTag = `in_auto_${sub.id.slice(0, 8)}`;
      const balancerTag = `bal_${sub.id.slice(0, 8)}`;

      inbounds.push({
        tag: autoInTag,
        listen: "127.0.0.1",
        port: sub.autoPort,
        protocol: "http",
        settings: { allowTransparent: false },
      });

      balancers.push({
        tag: balancerTag,
        selector: subOutboundTags,
        strategy: { type: "leastPing" },
        fallbackTag: subOutboundTags[0],
      });

      observedTags.push(...subOutboundTags);

      rules.push({
        type: "field",
        inboundTag: [autoInTag],
        balancerTag,
      });
    }
  }

  // Default direct fallback outbound (required by Xray if outbounds non-empty)
  outbounds.push({ tag: "direct", protocol: "freedom" });

  const config = {
    log: { loglevel: "warning" },
    inbounds,
    outbounds,
    routing: {
      domainStrategy: "AsIs",
      rules,
      ...(balancers.length > 0 ? { balancers } : {}),
    },
  };

  if (observedTags.length > 0) {
    config.observatory = {
      subjectSelector: observedTags,
      probeURL: "https://www.gstatic.com/generate_204",
      probeInterval: "60s",
      enableConcurrency: true,
    };
  }

  return config;
}
