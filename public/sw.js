/* gakufu006 offline service worker */
const SHELL_CACHE = "gakufu006-shell-v1";
const OFFLINE_CACHE = "gakufu006-offline-v1";
const APP_BASE = new URL("./", self.location.href);

// iPadの音声プレーヤーがRangeリクエストを送った場合、保存済みMP3から部分応答を返す
async function responseForRange(request, response) {
  const rangeHeader = request.headers.get("range");
  if (!rangeHeader || response.status !== 200) return response;

  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
  if (!match) return response;

  const data = await response.arrayBuffer();
  const size = data.byteLength;
  let start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2] || 0));
  let end = match[1] ? (match[2] ? Number(match[2]) : size - 1) : size - 1;
  if (start >= size || start > end) {
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  }
  end = Math.min(end, size - 1);

  return new Response(data.slice(start, end + 1), {
    status: 206,
    headers: {
      "Accept-Ranges": "bytes",
      "Content-Length": String(end - start + 1),
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Content-Type": response.headers.get("Content-Type") || "audio/mpeg",
    },
  });
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      const response = await fetch(APP_BASE.href, { cache: "reload" });
      if (!response.ok) throw new Error("アプリ本体を取得できませんでした");
      await cache.put(APP_BASE.href, response.clone());

      // ビルド後のHTMLからJS/CSS等のファイル名を読み取り、起動に必要なものを保存
      const html = await response.text();
      const references = [...html.matchAll(/(?:src|href)=["']([^"']+)["']/g)]
        .map((match) => new URL(match[1], APP_BASE.href))
        .filter(
          (url) =>
            url.origin === self.location.origin &&
            url.pathname.startsWith(APP_BASE.pathname),
        );

      await Promise.all(
        references.map(async (url) => {
          try {
            const assetResponse = await fetch(url.href, { cache: "reload" });
            if (assetResponse.ok) await cache.put(url.href, assetResponse);
          } catch (error) {
            console.warn("アプリ資産を事前保存できませんでした", url.href, error);
          }
        }),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith("gakufu006-shell-") && key !== SHELL_CACHE)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const requestUrl = new URL(request.url);
  if (
    requestUrl.origin !== self.location.origin ||
    !requestUrl.pathname.startsWith(APP_BASE.pathname)
  ) {
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          if (response.ok) {
            const cache = await caches.open(SHELL_CACHE);
            await cache.put(APP_BASE.href, response.clone());
          }
          return response;
        } catch {
          return (await caches.match(APP_BASE.href)) || Response.error();
        }
      })(),
    );
    return;
  }

  // 曲一覧はオンライン時に最新版を取得し、通信断時は保存済み一覧を返す
  if (requestUrl.pathname.endsWith("/songs.json")) {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          if (response.ok) {
            const cache = await caches.open(SHELL_CACHE);
            await cache.put(request, response.clone());
          }
          return response;
        } catch {
          return (await caches.match(request)) || Response.error();
        }
      })(),
    );
    return;
  }

  // MP3・SVGはダウンロードボタンが保存したCache Storageから優先して返す
  event.respondWith(
    (async () => {
      const cached = await caches.match(request);
      if (cached) return responseForRange(request, cached);
      try {
        const response = await fetch(request);
        // Range応答は部分データなので、完全なファイルとしてキャッシュしない
        if (response.ok && !request.headers.has("range")) {
          const cache = await caches.open(SHELL_CACHE);
          await cache.put(request, response.clone());
        }
        return response;
      } catch {
        return new Response("このファイルはまだオフライン保存されていません。", {
          status: 503,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }
    })(),
  );
});
