import { describe, it, expect } from "vitest";
import {
  parseVlessUri,
  parseSubscriptionText,
  buildXrayConfig,
} from "../../src/lib/proxy/vlessSubscription.js";

describe("vlessSubscription", () => {
  const sampleVless =
    "vless://11111111-2222-3333-4444-555555555555@1.2.3.4:443?encryption=none&flow=xtls-rprx-vision&security=reality&sni=www.microsoft.com&fp=chrome&pbk=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789ABCDEF&sid=a1b2c3d4&type=tcp#%F0%9F%87%A9%F0%9F%87%AA%20Germany%201";

  it("parses VLESS Reality URI correctly", () => {
    const server = parseVlessUri(sampleVless);
    expect(server).not.toBeNull();
    expect(server.protocol).toBe("vless");
    expect(server.host).toBe("1.2.3.4");
    expect(server.port).toBe(443);
    expect(server.security).toBe("reality");
    expect(server.sni).toBe("www.microsoft.com");
    expect(server.pbk).toBe("AbCdEfGhIjKlMnOpQrStUvWxYz0123456789ABCDEF");
    expect(server.sid).toBe("a1b2c3d4");
    expect(server.flow).toBe("xtls-rprx-vision");
    expect(server.name).toBe("🇩🇪 Germany 1");
  });

  it("decodes base64 subscription payload", () => {
    const b64 = Buffer.from(`${sampleVless}\n`, "utf8").toString("base64");
    const servers = parseSubscriptionText(b64);
    expect(servers).toHaveLength(1);
    expect(servers[0].host).toBe("1.2.3.4");
  });

  it("parses Clash YAML VLESS Reality entries", () => {
    const yaml = `
proxies:
  - name: "NL Reality"
    type: vless
    server: 5.6.7.8
    port: 443
    uuid: aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee
    network: tcp
    tls: true
    flow: xtls-rprx-vision
    servername: yahoo.com
    client-fingerprint: chrome
    reality-opts:
      public-key: TEST_PBK_123
      short-id: 1234abcd
`;
    const servers = parseSubscriptionText(yaml);
    expect(servers).toHaveLength(1);
    expect(servers[0].name).toBe("NL Reality");
    expect(servers[0].security).toBe("reality");
    expect(servers[0].pbk).toBe("TEST_PBK_123");
    expect(servers[0].sid).toBe("1234abcd");
  });

  it("builds valid Xray JSON config with individual + leastPing auto inbound", () => {
    const server = { ...parseVlessUri(sampleVless), localPort: 20801 };
    const cfg = buildXrayConfig([
      {
        id: "sub12345-6789",
        name: "MySub",
        enabled: true,
        autoPort: 20800,
        servers: [server],
      },
    ]);
    expect(cfg.inbounds).toHaveLength(2);
    expect(cfg.inbounds[0].port).toBe(20801);
    expect(cfg.inbounds[0].protocol).toBe("http");
    expect(cfg.inbounds[1].port).toBe(20800);
    expect(cfg.routing.balancers).toHaveLength(1);
    expect(cfg.routing.balancers[0].strategy.type).toBe("leastPing");
    expect(cfg.observatory.subjectSelector).toHaveLength(1);
    expect(cfg.outbounds[0].streamSettings.realitySettings.publicKey).toBe(
      "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789ABCDEF"
    );
  });
});
