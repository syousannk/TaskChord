// Cloudflare Workers エントリ（開発環境ログイン保護、/api/config の環境変数返却、/__/auth/* の認証プロキシ、静的アセット配信）

const DEV_COOKIE_NAME = "tc_dev_auth";
const DEV_COOKIE_MAX_AGE = 60 * 60 * 24 * 30; // 30日間セッション保持

function parseCookies(cookieHeader) {
  const map = {};
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) map[k] = v;
  }
  return map;
}

async function computeDevToken(user, pass) {
  const enc = new TextEncoder();
  const data = enc.encode(`taskchord-dev-session-v1:${user}:${pass}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function safeNextPath(raw) {
  if (!raw || typeof raw !== "string") return "/";
  if (!raw.startsWith("/") || raw.startsWith("//")) return "/";
  return raw;
}

function renderDevLoginPage(nextPath, hasError) {
  const escapedNext = nextPath.replace(/"/g, "&quot;");
  return `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex, nofollow, noarchive" />
  <title>開発環境ログイン | TaskChord</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
      padding: 20px; background: #f5f5f7; color: #1c1c1e;
      font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Hiragino Kaku Gothic ProN", sans-serif;
    }
    @media (prefers-color-scheme: dark) {
      body { background: #000; color: #f2f2f7; }
      .card { background: #1c1c1e !important; border-color: rgba(255,255,255,0.14) !important; }
      input { background: #2c2c2e !important; color: #f2f2f7 !important; border-color: rgba(255,255,255,0.14) !important; }
      .btn { background: #f2f2f7 !important; color: #1c1c1e !important; }
    }
    .card {
      width: 100%; max-width: 360px; background: #fff; border: 1px solid rgba(60,60,67,0.14);
      border-radius: 18px; padding: 28px 24px; box-shadow: 0 12px 32px rgba(0,0,0,0.08);
    }
    h1 { margin: 0 0 6px; font-size: 19px; font-weight: 800; text-align: center; }
    .sub { margin: 0 0 20px; font-size: 12.5px; color: #8e8e93; text-align: center; }
    label { display: block; font-size: 12px; font-weight: 700; margin: 12px 0 5px; }
    input {
      width: 100%; height: 42px; padding: 0 12px; border-radius: 10px;
      border: 1px solid rgba(60,60,67,0.18); background: #f2f2f7; font-size: 15px; outline: none;
    }
    .err {
      margin: 0 0 14px; padding: 10px 12px; border-radius: 10px;
      background: rgba(255,59,48,0.12); color: #ff3b30; font-size: 12.5px; font-weight: 700; text-align: center;
    }
    .btn {
      width: 100%; height: 44px; margin-top: 18px; border: none; border-radius: 12px;
      background: #1c1c1e; color: #fff; font-size: 14.5px; font-weight: 700; cursor: pointer;
    }
  </style>
</head>
<body>
  <form class="card" method="POST" action="/_dev-login">
    <h1>TaskChord 開発環境</h1>
    <p class="sub">ログインIDとパスワードを入力してください</p>
    ${hasError ? '<div class="err">IDまたはパスワードが正しくありません</div>' : ""}
    <input type="hidden" name="next" value="${escapedNext}" />
    <label for="u">ログインID</label>
    <input id="u" name="username" type="text" autocomplete="username" required autofocus />
    <label for="p">パスワード</label>
    <input id="p" name="password" type="password" autocomplete="current-password" required />
    <button class="btn" type="submit">ログイン</button>
  </form>
</body>
</html>`;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 開発環境用アクセス認証（DEV_AUTH_USER / DEV_AUTH_PASS が設定されている Worker のみ有効）
    const devUser = env.DEV_AUTH_USER || "";
    const devPass = env.DEV_AUTH_PASS || "";
    const isDevProtected = Boolean(devUser && devPass);

    if (isDevProtected) {
      const expectedToken = await computeDevToken(devUser, devPass);

      if (url.pathname === "/_dev-logout") {
        return new Response(null, {
          status: 302,
          headers: {
            Location: "/",
            "Set-Cookie": `${DEV_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
            "Cache-Control": "no-store"
          }
        });
      }

      if (url.pathname === "/_dev-login" && request.method === "POST") {
        const form = await request.formData();
        const u = String(form.get("username") || "");
        const p = String(form.get("password") || "");
        const next = safeNextPath(String(form.get("next") || "/"));
        if (u === devUser && p === devPass) {
          return new Response(null, {
            status: 302,
            headers: {
              Location: next,
              "Set-Cookie": `${DEV_COOKIE_NAME}=${expectedToken}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${DEV_COOKIE_MAX_AGE}`,
              "Cache-Control": "no-store"
            }
          });
        }
        return new Response(renderDevLoginPage(next, true), {
          status: 401,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Robots-Tag": "noindex, nofollow, noarchive"
          }
        });
      }

      const cookies = parseCookies(request.headers.get("Cookie"));
      if (cookies[DEV_COOKIE_NAME] !== expectedToken) {
        const nextPath = safeNextPath(url.pathname + url.search);
        return new Response(renderDevLoginPage(nextPath, false), {
          status: 401,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Robots-Tag": "noindex, nofollow, noarchive"
          }
        });
      }
    }

    const WEB_APP_PATH = "/app-7k4m9x2p6v8q3n5r";

    let response;
    if (url.pathname === "/api/config") {
      const config = {
        apiKey: env.FIREBASE_API_KEY || "",
        authDomain: env.FIREBASE_AUTH_DOMAIN || "",
        projectId: env.FIREBASE_PROJECT_ID || "",
        storageBucket: env.FIREBASE_STORAGE_BUCKET || "",
        messagingSenderId: env.FIREBASE_MESSAGING_SENDER_ID || "",
        appId: env.FIREBASE_APP_ID || ""
      };
      response = new Response(JSON.stringify(config), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store"
        }
      });
    } else if (url.pathname === "/app" || url.pathname === "/app/" || url.pathname === "/app.html") {
      // 旧URL（推測可能な /app・/app.html）への直接アクセスはトップページへ転送
      response = new Response(null, {
        status: 302,
        headers: {
          "Location": "/",
          "Cache-Control": "no-store"
        }
      });
    } else if (url.pathname === WEB_APP_PATH || url.pathname === `${WEB_APP_PATH}/`) {
      // 本番Web版（推測されにくい専用URL）→ 内部で app.html を配信（/app 指定で ASSETS の .html→拡張子なし 307 リダイレクトを回避）
      if (env.ASSETS) {
        const assetUrl = new URL(`/app${url.search}`, url.origin);
        const assetRes = await env.ASSETS.fetch(new Request(assetUrl, { method: "GET", headers: request.headers }));
        const headers = new Headers(assetRes.headers);
        headers.set("Cache-Control", "no-cache, no-store, must-revalidate");
        headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
        response = new Response(assetRes.body, {
          status: assetRes.status,
          statusText: assetRes.statusText,
          headers
        });
      } else {
        response = new Response("Not Found", { status: 404 });
      }
    } else if (url.pathname === "/demo" || url.pathname === "/demo/") {
      // LP埋め込み用のライブ体験デモ専用ルート（demo=1 のみ許可）
      if (url.searchParams.get("demo") !== "1") {
        const demoParams = new URLSearchParams(url.search);
        demoParams.set("demo", "1");
        response = new Response(null, {
          status: 302,
          headers: {
            "Location": `/demo?${demoParams.toString()}`,
            "Cache-Control": "no-store"
          }
        });
      } else if (env.ASSETS) {
        const assetUrl = new URL(`/app${url.search}`, url.origin);
        const assetRes = await env.ASSETS.fetch(new Request(assetUrl, { method: "GET", headers: request.headers }));
        const headers = new Headers(assetRes.headers);
        headers.set("Cache-Control", "no-cache, no-store, must-revalidate");
        headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
        response = new Response(assetRes.body, {
          status: assetRes.status,
          statusText: assetRes.statusText,
          headers
        });
      } else {
        response = new Response("Not Found", { status: 404 });
      }
    } else if (url.pathname.startsWith("/__/auth/") || url.pathname.startsWith("/__/firebase/")) {
      // 独自ドメイン（taskchord.jp / dev.taskchord.jp）で Google / Apple OAuth 画面を表示するための Firebase Auth リバースプロキシ
      const projectId = env.FIREBASE_PROJECT_ID || "taskchord";
      const targetUrl = `https://${projectId}.firebaseapp.com${url.pathname}${url.search}`;
      const proxyHeaders = new Headers(request.headers);
      proxyHeaders.set("Host", `${projectId}.firebaseapp.com`);
      proxyHeaders.set("X-Forwarded-Host", url.host);
      const init = {
        method: request.method,
        headers: proxyHeaders,
        redirect: "manual"
      };
      if (request.method !== "GET" && request.method !== "HEAD") {
        init.body = request.body;
      }
      response = await fetch(targetUrl, init);
    } else if (env.ASSETS) {
      response = await env.ASSETS.fetch(request);
    } else {
      response = new Response("Not Found", { status: 404 });
    }

    // 開発環境は常に検索エンジンから除外
    if (isDevProtected) {
      const headers = new Headers(response.headers);
      headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers
      });
    }
    return response;
  }
};
