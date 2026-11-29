import { CLAUDE_CONFIG } from "../constants/oauth.js";
import { resolveClaudeSubscriptionPlan } from "open-sse/services/usage/claude.js";
import { ANTHROPIC_API_VERSION, CLAUDE_CLI_VERSION } from "open-sse/providers/shared.js";

const claude = {
  config: CLAUDE_CONFIG,
  flowType: "authorization_code_pkce",
  buildAuthUrl: (config, redirectUri, state, codeChallenge) => {
    const params = new URLSearchParams({
      code: "true",
      client_id: config.clientId,
      response_type: "code",
      redirect_uri: redirectUri,
      scope: config.scopes.join(" "),
      code_challenge: codeChallenge,
      code_challenge_method: config.codeChallengeMethod,
      state: state,
    });
    return `${config.authorizeUrl}?${params.toString()}`;
  },
  exchangeToken: async (config, code, redirectUri, codeVerifier, state) => {
    // Parse code - may contain state after #
    let authCode = code;
    let codeState = "";
    if (authCode.includes("#")) {
      const parts = authCode.split("#");
      authCode = parts[0];
      codeState = parts[1] || "";
    }

    const response = await fetch(config.tokenUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        code: authCode,
        state: codeState || state,
        grant_type: "authorization_code",
        client_id: config.clientId,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Token exchange failed: ${error}`);
    }

    return await response.json();
  },
  postExchange: async (tokens) => {
    try {
      const res = await fetch("https://api.anthropic.com/api/oauth/profile", {
        headers: {
          Authorization: `Bearer ${tokens.access_token}`,
          "anthropic-beta": "oauth-2025-04-20",
          "anthropic-version": ANTHROPIC_API_VERSION,
          "User-Agent": `claude-cli/${CLAUDE_CLI_VERSION} (external, cli)`,
        },
      });
      if (!res.ok) return {};
      const profile = await res.json();
      return {
        email: profile?.account?.email || undefined,
        displayName: profile?.account?.display_name || undefined,
        resolvedPlan: resolveClaudeSubscriptionPlan(profile),
      };
    } catch {
      return {};
    }
  },
  mapTokens: (tokens, extra) => ({
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresIn: tokens.expires_in,
    scope: tokens.scope,
    ...(extra?.email ? { email: extra.email } : {}),
    ...(extra?.displayName ? { displayName: extra.displayName } : {}),
    ...(extra?.resolvedPlan?.plan
      ? {
          providerSpecificData: {
            subscriptionPlan: extra.resolvedPlan.plan,
            subscriptionPlanDetail: extra.resolvedPlan.planDetail || null,
          },
        }
      : {}),
  }),
};

export default claude;
