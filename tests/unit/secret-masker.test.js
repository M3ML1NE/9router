import { describe, expect, it } from "vitest";
import { maskSecretsInText, maskSecretsInBody } from "../../open-sse/rtk/secretMasker.js";

describe("maskSecretsInText", () => {
  it("masks API keys, tokens, JWTs, PEM private keys, and URL passwords", () => {
    const sample = [
      "OPENAI_API_KEY=sk-proj-1234567890abcdefghij1234567890",
      "ANTHROPIC_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz012345",
      "AWS=AKIAIOSFODNN7EXAMPLE",
      "GH=ghp_1234567890abcdefghijklmnopqrstuvwxyz",
      "TG=123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw",
      "JWT=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
      "Authorization: Bearer super_secret_bearer_token_value_12345",
      "DATABASE_URL=postgres://admin:S3cr3tPass!@db.example.com:5432/app",
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAtest\n-----END RSA PRIVATE KEY-----",
    ].join("\n");

    const { text, count } = maskSecretsInText(sample);
    expect(count).toBeGreaterThanOrEqual(9);
    expect(text).not.toContain("sk-proj-1234567890");
    expect(text).not.toContain("sk-ant-api03-");
    expect(text).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(text).not.toContain("ghp_1234567890");
    expect(text).not.toContain("AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw");
    expect(text).not.toContain("dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U");
    expect(text).not.toContain("super_secret_bearer_token_value_12345");
    expect(text).not.toContain("S3cr3tPass!");
    expect(text).not.toContain("MIIEowIBAAKCAQEAtest");
    expect(text).toContain("postgres://admin:[REDACTED_PASSWORD]@db.example.com:5432/app");
    expect(text).toContain("[REDACTED_PRIVATE_KEY]");
  });

  it("masks quoted and unquoted password/secret assignments while preserving placeholders and normal text", () => {
    const sample = [
      '{"password": "MyRealPassword99", "api_key": "value_secret_98765", "enabled": true}',
      "DB_PASS=TopSecretValue42",
      'const pwd = "your_password_here";',
      "API_KEY=${OPENAI_API_KEY}",
      "const normalText = 'hello world';",
    ].join("\n");

    const { text, count } = maskSecretsInText(sample);
    expect(count).toBe(3);
    expect(text).toContain('"password": "[REDACTED_SECRET]"');
    expect(text).toContain('"api_key": "[REDACTED_SECRET]"');
    expect(text).toContain("DB_PASS=[REDACTED_SECRET]");
    expect(text).toContain("your_password_here");
    expect(text).toContain("${OPENAI_API_KEY}");
    expect(text).toContain("hello world");
  });
});

describe("maskSecretsInBody", () => {
  it("does nothing when disabled", () => {
    const body = { messages: [{ role: "user", content: "password=MyRealPassword99" }] };
    const stats = maskSecretsInBody(body, false);
    expect(stats.maskedCount).toBe(0);
    expect(body.messages[0].content).toBe("password=MyRealPassword99");
  });

  it("masks OpenAI Chat, Responses, Anthropic, and Gemini payloads while preserving signed thinking & base64 media", () => {
    const body = {
      instructions: "Use DB_PASSWORD=SecretPassword123",
      messages: [
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "password=DoNotTouchSignedThinking123", signature: "sig-abc" },
            { type: "text", text: "Here is key sk-proj-1234567890abcdefghij1234567890" },
          ],
        },
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: "image/png", data: "password=Base64ShouldStayUntouched" } },
            { type: "tool_result", tool_use_id: "toolu_123", content: "Authorization: Bearer my_secret_token_999999" },
          ],
        },
      ],
      input: [
        { role: "user", content: "redis://default:SuperRedisPass@127.0.0.1:6379" },
      ],
      contents: [
        {
          role: "user",
          parts: [
            { thought: true, text: "password=KeepGeminiThoughtIntact123" },
            { text: "ghp_1234567890abcdefghijklmnopqrstuvwxyz" },
          ],
        },
      ],
    };

    const stats = maskSecretsInBody(body, true);
    expect(stats.maskedCount).toBe(5);
    expect(body.instructions).toBe("Use DB_PASSWORD=[REDACTED_SECRET]");
    expect(body.messages[0].content[0].thinking).toBe("password=DoNotTouchSignedThinking123");
    expect(body.messages[0].content[1].text).toBe("Here is key [REDACTED_API_KEY]");
    expect(body.messages[1].content[0].source.data).toBe("password=Base64ShouldStayUntouched");
    expect(body.messages[1].content[1].content).toBe("Authorization: Bearer [REDACTED_TOKEN]");
    expect(body.input[0].content).toBe("redis://default:[REDACTED_PASSWORD]@127.0.0.1:6379");
    expect(body.contents[0].parts[0].text).toBe("password=KeepGeminiThoughtIntact123");
    expect(body.contents[0].parts[1].text).toBe("[REDACTED_GITHUB_TOKEN]");
  });
});
