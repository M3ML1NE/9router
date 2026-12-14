import { describe, expect, it } from "vitest";
import {
  maskSecretsInText,
  maskSecretsInBody,
  unmaskResponse,
} from "../../open-sse/rtk/secretMasker.js";

describe("maskSecretsInText & vault deduplication", () => {
  it("masks API keys, tokens, JWTs, PEM private keys, and URL passwords into reversible placeholders", () => {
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

    const { text, count, vault } = maskSecretsInText(sample);
    expect(count).toBe(9);
    expect(vault.size).toBe(9);
    expect(text).not.toContain("sk-proj-1234567890");
    expect(text).not.toContain("S3cr3tPass!");
    expect(text).not.toContain("MIIEowIBAAKCAQEAtest");
    expect(vault.unmaskText(text)).toBe(sample);
  });

  it("reuses the same placeholder for repeated secrets and skips env placeholders", () => {
    const sample = [
      '{"password": "MyRealPassword99", "api_key": "value_secret_98765", "enabled": true}',
      "DB_PASS=MyRealPassword99",
      'const pwd = "your_password_here";',
      "API_KEY=${OPENAI_API_KEY}",
      "const normalText = 'hello world';",
    ].join("\n");

    const { text, count, vault } = maskSecretsInText(sample);
    expect(count).toBe(3);
    expect(vault.size).toBe(2);
    expect(text).toContain('"password": "__9R_SECRET_1__"');
    expect(text).toContain("DB_PASS=__9R_SECRET_1__");
    expect(text).toContain("your_password_here");
    expect(text).toContain("${OPENAI_API_KEY}");
    expect(vault.unmaskText(text)).toBe(sample);
  });
});

describe("maskSecretsInBody", () => {
  it("does nothing when disabled", () => {
    const body = { messages: [{ role: "user", content: "password=MyRealPassword99" }] };
    const stats = maskSecretsInBody(body, false);
    expect(stats.maskedCount).toBe(0);
    expect(stats.vault.hasSecrets()).toBe(false);
    expect(body.messages[0].content).toBe("password=MyRealPassword99");
  });

  it("masks all formats while preserving signed thinking blocks and base64 media", () => {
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

    const { maskedCount, vault } = maskSecretsInBody(body, true);
    expect(maskedCount).toBe(5);
    expect(vault.hasSecrets()).toBe(true);
    expect(body.messages[0].content[0].thinking).toBe("password=DoNotTouchSignedThinking123");
    expect(body.messages[1].content[0].source.data).toBe("password=Base64ShouldStayUntouched");
    expect(body.contents[0].parts[0].text).toBe("password=KeepGeminiThoughtIntact123");
    expect(vault.unmaskText(body.instructions)).toBe("Use DB_PASSWORD=SecretPassword123");
    expect(vault.unmaskText(body.input[0].content)).toBe("redis://default:SuperRedisPass@127.0.0.1:6379");
  });
});

describe("unmaskResponse (JSON & streaming SSE including split tool_call chunks)", () => {
  it("restores secrets in non-streaming JSON tool calls, keeping JSON arguments valid for multiline PEM keys", async () => {
    const pem = "-----BEGIN RSA PRIVATE KEY-----\nLINE1\nLINE2\n-----END RSA PRIVATE KEY-----";
    const reqBody = { messages: [{ role: "user", content: `Deploy with password=MySshPass99 and key:\n${pem}` }] };
    const { vault } = maskSecretsInBody(reqBody, true);
    const pemPlaceholder = vault.register(pem);
    const passPlaceholder = vault.register("MySshPass99");

    const upstreamJson = {
      choices: [
        {
          message: {
            role: "assistant",
            content: `Running ssh with ${passPlaceholder}`,
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: {
                  name: "ssh_run",
                  arguments: JSON.stringify({ password: passPlaceholder, privateKey: pemPlaceholder }),
                },
              },
            ],
          },
        },
      ],
    };

    const res = new Response(JSON.stringify(upstreamJson), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
    const unmasked = await unmaskResponse(res, vault);
    const parsed = await unmasked.json();

    expect(parsed.choices[0].message.content).toBe("Running ssh with MySshPass99");
    const toolArgs = JSON.parse(parsed.choices[0].message.tool_calls[0].function.arguments);
    expect(toolArgs.password).toBe("MySshPass99");
    expect(toolArgs.privateKey).toBe(pem);
  });

  it("restores secrets split across multiple SSE delta chunks in OpenAI tool_calls and text", async () => {
    const reqBody = { messages: [{ role: "user", content: "SSH password=Qzwxecrv123" }] };
    const { vault } = maskSecretsInBody(reqBody, true);
    const placeholder = vault.register("Qzwxecrv123"); // __9R_SECRET_1__

    const sseEvents = [
      `data: ${JSON.stringify({ choices: [{ delta: { content: "Using my_var and __9R_SEC" } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: "RET_1__ now" } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"password":"__9R_' } }] } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'SECRET_1__"}' } }] } }] })}\n\n`,
      "data: [DONE]\n\n",
    ];

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of sseEvents) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });

    const res = new Response(stream, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
    const unmasked = await unmaskResponse(res, vault);
    const outText = await unmasked.text();

    let combinedContent = "";
    let combinedArgs = "";
    for (const line of outText.split("\n")) {
      if (!line.startsWith("data: ") || line === "data: [DONE]") continue;
      const obj = JSON.parse(line.slice(6));
      if (obj.choices?.[0]?.delta?.content) combinedContent += obj.choices[0].delta.content;
      if (obj.choices?.[0]?.delta?.tool_calls?.[0]?.function?.arguments) {
        combinedArgs += obj.choices[0].delta.tool_calls[0].function.arguments;
      }
    }

    expect(combinedContent).toBe("Using my_var and Qzwxecrv123 now");
    expect(JSON.parse(combinedArgs)).toEqual({ password: "Qzwxecrv123" });
    expect(outText).not.toContain(placeholder);
  });

  it("restores secrets split across Anthropic input_json_delta and OpenAI Responses function_call_arguments.delta", async () => {
    const reqBody = { messages: [{ role: "user", content: "DB_PASSWORD=TopSecretPass42" }] };
    const { vault } = maskSecretsInBody(reqBody, true);

    const sseEvents = [
      `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"pwd":"__9R_SECR' } })}\n\n`,
      `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: 'ET_1__"}' } })}\n\n`,
      `data: ${JSON.stringify({ type: "response.function_call_arguments.delta", item_id: "fc_1", delta: '{"pwd":"__9R_' })}\n\n`,
      `data: ${JSON.stringify({ type: "response.function_call_arguments.delta", item_id: "fc_1", delta: 'SECRET_1__"}' })}\n\n`,
      `data: ${JSON.stringify({ type: "response.completed", response: { output: [{ type: "function_call", arguments: '{"pwd":"__9R_SECRET_1__"}' }] } })}\n\n`,
    ];

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of sseEvents) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });

    const unmasked = await unmaskResponse(
      new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } }),
      vault
    );
    const outText = await unmasked.text();

    let antJson = "";
    let respDelta = "";
    let respCompletedArgs = "";
    for (const line of outText.split("\n")) {
      if (!line.startsWith("data: ")) continue;
      const obj = JSON.parse(line.slice(6));
      if (obj.type === "content_block_delta") antJson += obj.delta.partial_json;
      if (obj.type === "response.function_call_arguments.delta") respDelta += obj.delta;
      if (obj.type === "response.completed") respCompletedArgs = obj.response.output[0].arguments;
    }

    expect(JSON.parse(antJson)).toEqual({ pwd: "TopSecretPass42" });
    expect(JSON.parse(respDelta)).toEqual({ pwd: "TopSecretPass42" });
    expect(JSON.parse(respCompletedArgs)).toEqual({ pwd: "TopSecretPass42" });
  });
});
