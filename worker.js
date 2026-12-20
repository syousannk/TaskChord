// Cloudflare Workers エントリ（/api/config の環境変数返却、/__/auth/* の認証プロキシ、静的アセット配信）
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/config") {
      const config = {
        apiKey: env.FIREBASE_API_KEY || "",
        authDomain: env.FIREBASE_AUTH_DOMAIN || "",
        projectId: env.FIREBASE_PROJECT_ID || "",
        storageBucket: env.FIREBASE_STORAGE_BUCKET || "",
        messagingSenderId: env.FIREBASE_MESSAGING_SENDER_ID || "",
        appId: env.FIREBASE_APP_ID || ""
      };
      return new Response(JSON.stringify(config), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store"
        }
      });
    }
    // 独自ドメイン（taskchord.jp）で Google / Apple OAuth 画面を表示するための Firebase Auth リバースプロキシ
    if (url.pathname.startsWith("/__/auth/") || url.pathname.startsWith("/__/firebase/")) {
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
      return fetch(targetUrl, init);
    }
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response("Not Found", { status: 404 });
  }
};
