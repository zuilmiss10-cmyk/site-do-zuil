/**
 * ZUIL MODS - Cloudflare Worker Backend + D1 Database
 * Rotas públicas:
 *  - GET  /api/health         -> Verifica status do servidor e banco
 *  - POST /api/key/generate   -> Gera (ou reutiliza) KEY automática de 24h por dispositivo
 *  - POST /api/key/validate   -> Valida KEY e vincula ao dispositivo no primeiro uso
 *
 * Rotas administrativas (protegidas por sessão):
 *  - POST   /api/admin/login        -> Login com usuário/senha (Secrets)
 *  - POST   /api/admin/logout       -> Encerra sessão
 *  - GET    /api/admin/me           -> Verifica sessão ativa
 *  - GET    /api/admin/stats        -> Estatísticas do dashboard
 *  - GET    /api/admin/keys         -> Lista todas as KEYs
 *  - POST   /api/admin/keys         -> Cria KEY manual com validade em horas
 *  - POST   /api/admin/keys/block   -> Bloqueia ou desbloqueia uma KEY
 *  - DELETE /api/admin/keys/:id     -> Exclui uma KEY
 */

const CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // Sem O, 0, I, 1 para evitar confusão
const KEY_DURATION_AUTO_MS = 24 * 60 * 60 * 1000; // 24 horas
const SESSION_DURATION_MS = 12 * 60 * 60 * 1000;  // 12 horas
const SESSION_COOKIE = "zuil_session";

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function generateRandomSegment(len = 4) {
  const arr = new Uint8Array(len);
  crypto.getRandomValues(arr);
  let out = "";
  for (let i = 0; i < len; i++) {
    out += CHARS[arr[i] % CHARS.length];
  }
  return out;
}

function generateKeyCode() {
  return `ZUIL-${generateRandomSegment(4)}-${generateRandomSegment(4)}-${generateRandomSegment(4)}-${generateRandomSegment(4)}`;
}

function generateSessionToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function parseCookies(request) {
  const header = request.headers.get("Cookie") || "";
  const cookies = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    cookies[k] = decodeURIComponent(v);
  }
  return cookies;
}

async function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const enc = new TextEncoder();
  const hashA = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(a)));
  const hashB = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(b)));
  if (hashA.length !== hashB.length) return false;
  let diff = 0;
  for (let i = 0; i < hashA.length; i++) {
    diff |= hashA[i] ^ hashB[i];
  }
  return diff === 0;
}

async function getAdminSession(request, env) {
  const cookies = parseCookies(request);
  const authHeader = request.headers.get("Authorization") || "";
  const token = authHeader.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : cookies[SESSION_COOKIE];

  if (!token || token.length < 32) return null;

  const now = Date.now();
  const row = await env.DB.prepare(
    "SELECT token, expires_at FROM sessions WHERE token = ?"
  ).bind(token).first();

  if (!row) return null;
  if (row.expires_at <= now) {
    await env.DB.prepare("DELETE FROM sessions WHERE token = ?").bind(token).run();
    return null;
  }
  return row;
}

function sanitizeDeviceId(deviceId) {
  if (typeof deviceId !== "string") return "";
  return deviceId.trim().replace(/[^a-zA-Z0-9._:-]/g, "").slice(0, 128);
}

function sanitizeKeyCode(keyCode) {
  if (typeof keyCode !== "string") return "";
  return keyCode.trim().toUpperCase().slice(0, 64);
}

async function createUniqueKey(env, { deviceId = null, origin = "auto", durationMs = KEY_DURATION_AUTO_MS, note = null }) {
  const now = Date.now();
  const expiresAt = now + durationMs;

  for (let attempt = 0; attempt < 10; attempt++) {
    const keyCode = generateKeyCode();
    try {
      const result = await env.DB.prepare(
        "INSERT INTO keys (key_code, device_id, status, origin, created_at, expires_at, note) VALUES (?, ?, 'active', ?, ?, ?, ?)"
      )
        .bind(keyCode, deviceId, origin, now, expiresAt, note)
        .run();

      return {
        id: result.meta?.last_row_id || null,
        key_code: keyCode,
        device_id: deviceId,
        status: "active",
        origin,
        created_at: now,
        expires_at: expiresAt,
        note,
      };
    } catch (err) {
      if (!String(err).includes("UNIQUE")) {
        throw err;
      }
    }
  }
  throw new Error("Não foi possível gerar uma KEY única. Tente novamente.");
}

async function handleApi(request, env, url) {
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const now = Date.now();

  // CORS básico para testes em apps/scripts externos (validate/health)
  if (method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": request.headers.get("Origin") || "*",
        "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
        "Access-Control-Allow-Credentials": "true",
      },
    });
  }

  // 1. Health Check
  if (path === "/api/health" && method === "GET") {
    try {
      await env.DB.prepare("SELECT 1 as ok").first();
      return jsonResponse({
        ok: true,
        service: "ZUIL MODS API",
        database: "connected",
        server_time: now,
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: "Erro ao conectar ao banco D1." }, 500);
    }
  }

  // 2. Gerar KEY automática (24h, 1 ativa por dispositivo)
  if (path === "/api/key/generate" && method === "POST") {
    let body = {};
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ ok: false, error: "Corpo da requisição inválido." }, 400);
    }

    const deviceId = sanitizeDeviceId(body.device_id);
    if (!deviceId || deviceId.length < 8) {
      return jsonResponse({ ok: false, error: "Identificador de dispositivo inválido." }, 400);
    }

    // Reutiliza KEY automática ativa e não expirada do dispositivo
    const existing = await env.DB.prepare(
      `SELECT id, key_code, device_id, status, origin, created_at, expires_at
       FROM keys
       WHERE device_id = ? AND origin = 'auto' AND status = 'active' AND expires_at > ?
       ORDER BY expires_at DESC
       LIMIT 1`
    )
      .bind(deviceId, now)
      .first();

    if (existing) {
      return jsonResponse({
        ok: true,
        reused: true,
        message: "Você já possui uma KEY ativa para este dispositivo.",
        key: existing,
        server_time: now,
      });
    }

    const created = await createUniqueKey(env, {
      deviceId,
      origin: "auto",
      durationMs: KEY_DURATION_AUTO_MS,
    });

    return jsonResponse(
      {
        ok: true,
        reused: false,
        message: "KEY gerada com sucesso!",
        key: created,
        server_time: now,
      },
      201
    );
  }

  // 3. Validar KEY (vincula ao dispositivo no primeiro uso)
  if (path === "/api/key/validate" && method === "POST") {
    let body = {};
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ ok: false, valid: false, error: "Corpo da requisição inválido." }, 400);
    }

    const keyCode = sanitizeKeyCode(body.key);
    const deviceId = sanitizeDeviceId(body.device_id);

    if (!keyCode) {
      return jsonResponse({ ok: false, valid: false, error: "KEY não informada." }, 400);
    }
    if (!deviceId || deviceId.length < 4) {
      return jsonResponse({ ok: false, valid: false, error: "device_id não informado ou inválido." }, 400);
    }

    const row = await env.DB.prepare(
      "SELECT id, key_code, device_id, status, origin, created_at, expires_at FROM keys WHERE key_code = ?"
    )
      .bind(keyCode)
      .first();

    if (!row) {
      return jsonResponse({ ok: true, valid: false, reason: "not_found", message: "KEY não encontrada." }, 404);
    }

    if (row.status === "blocked") {
      return jsonResponse({ ok: true, valid: false, reason: "blocked", message: "Esta KEY está bloqueada." }, 403);
    }

    if (row.expires_at <= now) {
      return jsonResponse({ ok: true, valid: false, reason: "expired", message: "Esta KEY está expirada." }, 403);
    }

    // Vincula na primeira validação
    if (!row.device_id) {
      await env.DB.prepare("UPDATE keys SET device_id = ? WHERE id = ?").bind(deviceId, row.id).run();
      row.device_id = deviceId;
    } else if (row.device_id !== deviceId) {
      return jsonResponse(
        {
          ok: true,
          valid: false,
          reason: "device_mismatch",
          message: "Esta KEY já está vinculada a outro dispositivo.",
        },
        403
      );
    }

    return jsonResponse({
      ok: true,
      valid: true,
      message: "KEY válida e autenticada!",
      key: {
        key_code: row.key_code,
        origin: row.origin,
        created_at: row.created_at,
        expires_at: row.expires_at,
        remaining_ms: row.expires_at - now,
      },
      server_time: now,
    });
  }

  // 4. Admin Login
  if (path === "/api/admin/login" && method === "POST") {
    let body = {};
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ ok: false, error: "Dados inválidos." }, 400);
    }

    const expectedUser = env.ADMIN_USER || "admin";
    const expectedPass = env.ADMIN_PASSWORD;

    if (!expectedPass) {
      return jsonResponse(
        { ok: false, error: "ADMIN_PASSWORD não configurada no servidor (Cloudflare Secrets)." },
        500
      );
    }

    const userOk = await safeEqual(String(body.username || ""), String(expectedUser));
    const passOk = await safeEqual(String(body.password || ""), String(expectedPass));

    if (!userOk || !passOk) {
      return jsonResponse({ ok: false, error: "Usuário ou senha incorretos." }, 401);
    }

    // Limpa sessões antigas
    await env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now).run();

    const token = generateSessionToken();
    const expiresAt = now + SESSION_DURATION_MS;
    await env.DB.prepare(
      "INSERT INTO sessions (token, created_at, expires_at) VALUES (?, ?, ?)"
    )
      .bind(token, now, expiresAt)
      .run();

    const isHttps = url.protocol === "https:";
    const cookieFlags = `HttpOnly; Path=/; SameSite=Lax; Max-Age=${Math.floor(SESSION_DURATION_MS / 1000)}${isHttps ? "; Secure" : ""}`;

    return jsonResponse(
      { ok: true, message: "Login realizado com sucesso.", expires_at: expiresAt },
      200,
      { "Set-Cookie": `${SESSION_COOKIE}=${encodeURIComponent(token)}; ${cookieFlags}` }
    );
  }

  // 5. Admin Logout
  if (path === "/api/admin/logout" && method === "POST") {
    const cookies = parseCookies(request);
    const token = cookies[SESSION_COOKIE];
    if (token) {
      await env.DB.prepare("DELETE FROM sessions WHERE token = ?").bind(token).run();
    }
    return jsonResponse(
      { ok: true, message: "Sessão encerrada." },
      200,
      { "Set-Cookie": `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0` }
    );
  }

  // --- A partir daqui, todas as rotas exigem sessão administrativa ---
  if (path.startsWith("/api/admin/")) {
    const session = await getAdminSession(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: "Não autorizado. Faça login novamente." }, 401);
    }

    if (path === "/api/admin/me" && method === "GET") {
      return jsonResponse({ ok: true, authenticated: true, expires_at: session.expires_at });
    }

    if (path === "/api/admin/stats" && method === "GET") {
      const totalRow = await env.DB.prepare("SELECT COUNT(*) as c FROM keys").first();
      const activeRow = await env.DB.prepare(
        "SELECT COUNT(*) as c FROM keys WHERE status = 'active' AND expires_at > ?"
      ).bind(now).first();
      const expiredRow = await env.DB.prepare(
        "SELECT COUNT(*) as c FROM keys WHERE status = 'active' AND expires_at <= ?"
      ).bind(now).first();
      const blockedRow = await env.DB.prepare(
        "SELECT COUNT(*) as c FROM keys WHERE status = 'blocked'"
      ).first();

      return jsonResponse({
        ok: true,
        stats: {
          total: totalRow?.c || 0,
          active: activeRow?.c || 0,
          expired: expiredRow?.c || 0,
          blocked: blockedRow?.c || 0,
        },
        server_time: now,
      });
    }

    if (path === "/api/admin/keys" && method === "GET") {
      const { results } = await env.DB.prepare(
        "SELECT id, key_code, device_id, status, origin, created_at, expires_at, note FROM keys ORDER BY id DESC LIMIT 500"
      ).all();

      const keys = (results || []).map((k) => ({
        ...k,
        computed_status: k.status === "blocked" ? "blocked" : k.expires_at <= now ? "expired" : "active",
      }));

      return jsonResponse({ ok: true, keys, server_time: now });
    }

    if (path === "/api/admin/keys" && method === "POST") {
      let body = {};
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ ok: false, error: "Dados inválidos." }, 400);
      }

      const hours = Number(body.hours);
      if (!Number.isFinite(hours) || hours <= 0 || hours > 8760) {
        return jsonResponse({ ok: false, error: "Informe uma validade válida entre 1 e 8760 horas." }, 400);
      }

      const note = typeof body.note === "string" ? body.note.trim().slice(0, 120) : null;
      const created = await createUniqueKey(env, {
        deviceId: null, // será vinculada na primeira validação
        origin: "manual",
        durationMs: Math.round(hours * 60 * 60 * 1000),
        note,
      });

      return jsonResponse({ ok: true, message: "KEY manual criada!", key: created }, 201);
    }

    if (path === "/api/admin/keys/block" && method === "POST") {
      let body = {};
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ ok: false, error: "Dados inválidos." }, 400);
      }

      const id = Number(body.id);
      const newStatus = body.status === "active" ? "active" : "blocked";
      if (!Number.isInteger(id) || id <= 0) {
        return jsonResponse({ ok: false, error: "ID da KEY inválido." }, 400);
      }

      await env.DB.prepare("UPDATE keys SET status = ? WHERE id = ?").bind(newStatus, id).run();
      return jsonResponse({
        ok: true,
        message: newStatus === "blocked" ? "KEY bloqueada com sucesso." : "KEY desbloqueada com sucesso.",
      });
    }

    const delMatch = path.match(/^\/api\/admin\/keys\/(\d+)$/);
    if (delMatch && method === "DELETE") {
      const id = Number(delMatch[1]);
      await env.DB.prepare("DELETE FROM keys WHERE id = ?").bind(id).run();
      return jsonResponse({ ok: true, message: "KEY excluída com sucesso." });
    }
  }

  return jsonResponse({ ok: false, error: "Rota da API não encontrada." }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/api/")) {
      return handleApi(request, env, url);
    }

    // Serve arquivos estáticos de /public via Cloudflare Workers Assets
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response("ZUIL MODS - Configure [assets] no wrangler.toml.", { status: 404 });
  },
};
