import path from "path";

// Run from the repo root so data/ and .env resolve the same way as for the bot.
const ROOT = path.resolve(import.meta.dirname, "../..");
process.chdir(ROOT);

const { env } = await import("../../utils/config");
const analytics = await import("../../utils/analytics/index");
const { getKeyInfo, listSessions } = await import("../../utils/auth/devAuth");
const { hasPermission } = await import("../../utils/auth/permissions");
const sessions = await import("../../utils/auth/dashboardSessions");

const isProd = process.env.NODE_ENV === "production";
const WEB_ROOT = path.join(ROOT, "dashboard", "dist");
const SESSION_COOKIE = "dash_session";

function json(data: unknown, status = 200, headers?: HeadersInit) {
  return Response.json(data, { status, headers });
}

function getSessionId(req: Request): string | null {
  const cookie = req.headers.get("cookie") ?? "";
  for (const part of cookie.split(";")) {
    const [name, ...value] = part.trim().split("=");
    if (name === SESSION_COOKIE) return value.join("=") || null;
  }
  return null;
}

function cookie(req: Request, value: string, maxAge: number): string {
  const secure =
    new URL(req.url).protocol === "https:" || req.headers.get("x-forwarded-proto") === "https";
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

async function serveStatic(pathname: string): Promise<Response | null> {
  const filePath = path.resolve(WEB_ROOT, `.${path.posix.normalize(pathname)}`);
  if (filePath !== WEB_ROOT && !filePath.startsWith(WEB_ROOT + path.sep)) return null;
  const file = Bun.file(filePath);
  return (await file.exists()) ? new Response(file) : null;
}

async function serveApp(): Promise<Response> {
  const index = Bun.file(path.join(WEB_ROOT, "index.html"));
  if (await index.exists()) return new Response(index);
  return new Response("Dashboard is not built. Run `bun run build:dashboard` first.", {
    status: 503,
  });
}

/** Start of the requested period: `?days=N`, or the earliest data for `all`/missing. */
function startDate(url: URL): string {
  const days = parseInt(url.searchParams.get("days") ?? "", 10);
  if (Number.isFinite(days) && days > 0) return analytics.daysAgo(days);
  return analytics.earliestDate() ?? analytics.daysAgo(7);
}

function orNull<T>(fn: () => T): T | null {
  try {
    return fn();
  } catch {
    return null;
  }
}

// ── handlers ────────────────────────────────────────────

async function handleLogin(req: Request): Promise<Response> {
  let key: unknown;
  try {
    key = ((await req.json()) as { key?: unknown }).key;
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }
  if (typeof key !== "string" || !key) return json({ error: "Key is required" }, 400);

  const info = getKeyInfo(key.trim());
  if (!info.valid) return json({ error: info.error || "Invalid key" }, 401);

  const permissions = info.permissions ?? [];
  if (!hasPermission(permissions, "view_dashboard")) {
    return json({ error: "Key does not have view_dashboard permission" }, 403);
  }

  const session = sessions.createDashboardSession(
    key.trim(),
    info.username || "unknown",
    permissions,
  );
  return json({ ok: true, username: info.username }, 200, {
    "Set-Cookie": cookie(req, session.id, sessions.DASHBOARD_SESSION_TTL_SECONDS),
  });
}

function handleLogout(req: Request): Response {
  const id = getSessionId(req);
  if (id) sessions.deleteDashboardSession(id);
  return json({ ok: true }, 200, { "Set-Cookie": cookie(req, "", 0) });
}

const API_ROUTES: Record<string, (url: URL) => unknown> = {
  "/api/stats": (url) => {
    const start = startDate(url);
    const end = analytics.today();
    return {
      stats: analytics.getStats(),
      cmdStats: orNull(() => analytics.getCommandStats(start, end)),
      msgStats: orNull(() => analytics.getMessageStats(start, end)),
      aiStats: orNull(() => analytics.getAIStats(start, end)),
      eventStats: orNull(() => analytics.getEventStats(start, end)),
      topUsers: orNull(() => analytics.getTopUsers(start, end, 5)),
    };
  },
  "/api/commands": (url) => ({
    stats: orNull(() => analytics.getCommandStats(startDate(url), analytics.today())),
  }),
  "/api/messages": (url) => ({
    stats: orNull(() => analytics.getMessageStats(startDate(url), analytics.today())),
  }),
  "/api/ai": (url) => ({
    stats: orNull(() => analytics.getAIStats(startDate(url), analytics.today())),
  }),
  "/api/events": (url) => ({
    stats: orNull(() => analytics.getEventStats(startDate(url), analytics.today())),
  }),
  "/api/dev-sessions": () => ({
    sessions: listSessions().map((session) => {
      const info = getKeyInfo(session.key);
      return {
        userId: session.userId,
        username: info.username,
        loginTime: session.loginTime,
        permissions: info.permissions,
      };
    }),
  }),
};

// ── server ──────────────────────────────────────────────

const server = Bun.serve({
  port: env.dashboardPort,

  async fetch(req) {
    const url = new URL(req.url);

    if (url.pathname === "/api/login" && req.method === "POST") return handleLogin(req);
    if (url.pathname === "/api/logout" && req.method === "POST") return handleLogout(req);

    const id = getSessionId(req);
    const session = id ? sessions.getDashboardSession(id) : null;

    if (url.pathname === "/api/check" && req.method === "GET") {
      if (!session) return json({ authenticated: false }, 401);
      return json({
        authenticated: true,
        username: session.username,
        permissions: session.permissions,
      });
    }

    if (url.pathname.startsWith("/api/")) {
      if (!session) return json({ error: "Unauthorized" }, 401);
      const route = API_ROUTES[url.pathname];
      if (!route) return json({ error: "Not found" }, 404);
      try {
        return json(route(url));
      } catch (error) {
        console.error(`Dashboard API error on ${url.pathname}:`, error);
        return json({ error: "Internal server error" }, 500);
      }
    }

    if (url.pathname !== "/") {
      const file = await serveStatic(url.pathname);
      if (file) return file;
    }
    return serveApp();
  },

  development: !isProd && { hmr: true, console: true },
});

console.log(`Dashboard running at ${server.url}`);
