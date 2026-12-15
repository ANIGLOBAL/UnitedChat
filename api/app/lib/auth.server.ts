import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { APIError } from "better-auth/api";
import { bearer, genericOAuth, twoFactor } from "better-auth/plugins";

import type { AppEnv } from "./env";

type AuthInstance = ReturnType<typeof buildAuth>;

let cachedEnv: AppEnv | null = null;
let cachedAuth: AuthInstance | null = null;

function aniglobalUsername(profile: Record<string, unknown>) {
  const source = String(profile.preferred_username ?? profile.name ?? profile.email ?? "user");
  let base = source
    .toLowerCase()
    .split("@")[0]
    .replace(/[^a-z0-9_.]/g, "")
    .replace(/^[_.]+|[_.]+$/g, "")
    .slice(0, 18);
  if (base.length < 3) base = "user";
  const idPart = String(profile.id ?? profile.sub ?? "")
    .replace(/[^a-z0-9]/gi, "")
    .slice(-6);
  return `${base}_${idPart || "aniglobal"}`.slice(0, 24);
}

type CentralAccountInfo = { active: boolean; role: string };

const statusCache = new Map<string, { checkedAt: number; info: CentralAccountInfo }>();

async function centralAccountInfo(env: AppEnv, userId: string) {
  if (!env.ANIGLOBAL_STATUS_URL || !env.ANIGLOBAL_STATUS_SECRET) return null;
  const cached = statusCache.get(userId);
  if (cached && Date.now() - cached.checkedAt < 5 * 60 * 1000) return cached.info;

  const account = await env.DB.prepare(
    'SELECT "accountId" AS accountId FROM unitedchat_account WHERE "userId" = ? AND "providerId" = ? LIMIT 1',
  )
    .bind(userId, "aniglobal")
    .first<{ accountId: string }>();
  if (!account) return null;

  try {
    const response = await fetch(env.ANIGLOBAL_STATUS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ANIGLOBAL-Status-Secret": env.ANIGLOBAL_STATUS_SECRET,
      },
      body: JSON.stringify({ account_id: Number(account.accountId) }),
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as { active?: unknown; role?: unknown };
    if (typeof data.active !== "boolean") return null;
    const info: CentralAccountInfo = {
      active: data.active,
      role: typeof data.role === "string" ? data.role.toLowerCase() : "user",
    };
    statusCache.set(userId, { checkedAt: Date.now(), info });
    return info;
  } catch {
    return null;
  }
}

function isCentralOwner(info: CentralAccountInfo | null) {
  return info?.role === "owner";
}

async function syncCentralOwnerRole(
  env: AppEnv,
  userId: string,
  info: CentralAccountInfo | null,
) {
  if (!isCentralOwner(info)) return false;
  try {
    await env.DB.prepare(
      `UPDATE "unitedchat_user" SET "role" = 'admin' WHERE "id" = ? AND "role" != 'admin'`,
    )
      .bind(userId)
      .run();
    return true;
  } catch (error) {
    console.error(
      "Central Owner role sync failed:",
      error instanceof Error ? error.message : "unknown error",
    );
    return false;
  }
}

function buildAuth(env: AppEnv) {
  if (!env.SESSION_SIGNING_SECRET) {
    throw new Error("SESSION_SIGNING_SECRET is not configured.");
  }

  const origin = (env.APP_ORIGIN || "http://localhost:5173").replace(/\/+$/, "");
  const secure = origin.startsWith("https://");

  const trustedOrigins = new Set([origin]);
  const uiOrigin = (env.UI_ORIGIN || "").replace(/\/+$/, "");
  if (uiOrigin) trustedOrigins.add(uiOrigin);
  const pagesOrigin = (env.PAGES_ORIGIN || "").replace(/\/+$/, "");
  if (pagesOrigin) trustedOrigins.add(pagesOrigin);
  const chatspaceOrigin = (env.CHATSPACE_ORIGIN || "").replace(/\/+$/, "");
  if (chatspaceOrigin) trustedOrigins.add(chatspaceOrigin);
  if (origin === "http://localhost:5173") {
    trustedOrigins.add("http://127.0.0.1:5173");
    trustedOrigins.add("http://localhost:4173");
    trustedOrigins.add("http://127.0.0.1:4173");
    trustedOrigins.add("http://localhost:5174");
    trustedOrigins.add("http://127.0.0.1:5174");
  }

  const plugins: BetterAuthPlugin[] = [
    twoFactor({ issuer: "UnitedChat", twoFactorTable: "unitedchat_twoFactor" }),
    bearer(),
  ];
  if (env.ANIGLOBAL_CLIENT_ID && env.ANIGLOBAL_CLIENT_SECRET) {
    plugins.push(
      genericOAuth({
        config: [
          {
            providerId: "aniglobal",
            clientId: env.ANIGLOBAL_CLIENT_ID,
            clientSecret: env.ANIGLOBAL_CLIENT_SECRET,
            authorizationUrl:
              env.ANIGLOBAL_AUTH_URL ??
              "https://aniglobal.github.io/ANIGLOBAL-client/auth/continue",
            tokenUrl:
              env.ANIGLOBAL_TOKEN_URL ??
              "https://sginup-loginsystem.aniviet.workers.dev/api/oauth/token",
            userInfoUrl:
              env.ANIGLOBAL_USERINFO_URL ??
              "https://sginup-loginsystem.aniviet.workers.dev/api/oauth/userinfo",
            scopes: ["openid", "profile", "email"],
            pkce: true,
            mapProfileToUser: (profile) => ({
              username: aniglobalUsername(profile as Record<string, unknown>),
            }),
          },
        ],
      }),
    );
  }

  return betterAuth({
    appName: "UnitedChat",
    baseURL: origin,
    secret: env.SESSION_SIGNING_SECRET,
    database: env.DB,
    trustedOrigins: [...trustedOrigins],
    plugins,
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      requireEmailVerification: false,
    },
    user: {
      modelName: "unitedchat_user",
      // role/status are server-managed (PROJECT_SPEC.md Section 9/10).
      additionalFields: {
        username: { type: "string", required: true, input: true },
        bio: { type: "string", required: false, input: true },
        role: { type: "string", required: false, defaultValue: "user", input: false },
        status: { type: "string", required: false, defaultValue: "active", input: false },
        bannerFileId: { type: "string", required: false, input: false },
        // Premium tiers (ChatSpace profile features).
        plan: { type: "string", required: false, defaultValue: "free", input: false },
      },
      changeEmail: { enabled: false },
      deleteUser: { enabled: true },
    },
    session: {
      modelName: "unitedchat_session",
      expiresIn: 60 * 60 * 24 * 30,
      freshAge: 0,
      cookieCache: {
        enabled: true,
        maxAge: 5 * 60,
      },
    },
    account: {
      modelName: "unitedchat_account",
      accountLinking: {
        enabled: true,
        trustedProviders: ["aniglobal"],
        requireLocalEmailVerified: false,
      },
    },
    verification: {
      modelName: "unitedchat_verification",
    },
    rateLimit: {
      modelName: "unitedchat_rateLimit",
      enabled: true,
      storage: "database",
      window: 60,
      max: 120,
      customRules: {
        "/sign-in/email": { window: 60, max: 10 },
        "/sign-up/email": { window: 60, max: 5 },
        "/change-password": { window: 60, max: 5 },
      },
    },
    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            const userId = String(session.userId);
            const info = await centralAccountInfo(env, userId);
            if (info?.active === false) {
              throw new APIError("FORBIDDEN", {
                message: "Tài khoản ANIGLOBAL đang bị tạm khóa.",
              });
            }
            await syncCentralOwnerRole(env, userId, info);
          },
        },
      },
      user: {
        delete: {
          after: async (user) => {
            try {
              const userId = (user as { id: string }).id;
              await env.DB.prepare("DELETE FROM unitedchat_passwordResetToken WHERE userId = ?").bind(userId).run();
            } catch {
              // Cleanup failures must not block the account deletion flow.
            }
          },
        },
      },
    },
    advanced: {
      useSecureCookies: secure,
      defaultCookieAttributes: {
        httpOnly: true,
        secure,
        sameSite: secure ? "none" : "lax",
        path: "/",
      },
    },
  });
}

export function createAuth(env: AppEnv) {
  if (cachedEnv === env && cachedAuth) return cachedAuth;
  cachedEnv = env;
  cachedAuth = buildAuth(env);
  return cachedAuth;
}

const USERNAME_PATTERN = /^[a-z0-9_.]{3,24}$/;

/**
 * Username rules (PROJECT_SPEC.md Section 8):
 * 3-24 characters, ASCII letters/digits/underscore/dot, no leading dot,
 * no trailing dot, no double dots, case-insensitively unique (UNIQUE COLLATE NOCASE).
 * Stored lowercase for stable lookups.
 */
export function normalizeUsername(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const candidate = value.trim().toLowerCase();
  if (!USERNAME_PATTERN.test(candidate)) return null;
  if (candidate.startsWith(".") || candidate.includes("..") || candidate.endsWith(".")) return null;
  return candidate;
}

export type SessionResult = Awaited<ReturnType<AuthInstance["api"]["getSession"]>>;
export type AuthUser = NonNullable<SessionResult>["user"];

export async function getSession(env: AppEnv, request: Request) {
  const result = await createAuth(env).api.getSession({ headers: request.headers });
  if (!result) return null;
  const userId = String(result.user.id);
  const info = await centralAccountInfo(env, userId);
  if (info?.active === false) {
    try {
      await env.DB.prepare('DELETE FROM unitedchat_session WHERE id = ?')
        .bind(result.session.id)
        .run();
    } catch {
      // Session cleanup is best effort; return null so the request is signed out.
    }
    return null;
  }
  if (isCentralOwner(info)) {
    if (String((result.user as { role?: unknown }).role ?? "").toLowerCase() !== "admin") {
      await syncCentralOwnerRole(env, userId, info);
    }
    (result.user as { role?: string }).role = "admin";
  }
  return result;
}

export function copySetCookieHeaders(target: Headers, source: Headers) {
  const sourceWithCookies = source as Headers & { getSetCookie?: () => string[] };
  const cookies = sourceWithCookies.getSetCookie?.();
  if (cookies && cookies.length > 0) {
    for (const cookie of cookies) target.append("Set-Cookie", cookie);
    return target;
  }

  const combined = source.get("set-cookie");
  if (combined) target.append("Set-Cookie", combined);
  return target;
}

export function authErrorMessage(error: unknown) {
  if (error && typeof error === "object") {
    const candidate = error as { body?: { message?: unknown }; message?: unknown };
    const bodyMessage = candidate.body?.message;
    if (typeof bodyMessage === "string" && bodyMessage.trim()) return bodyMessage;
    if (typeof candidate.message === "string" && candidate.message.trim()) {
      return candidate.message;
    }
  }
  return "Something went wrong. Try again.";
}
