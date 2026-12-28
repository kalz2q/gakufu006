import { useEffect, useRef, useState } from "react";

interface MusicData {
  title: string;
  info?: string;
  begin: string;
}

const OFFLINE_CACHE_NAME = "gakufu006-offline-v1";
const BASE_URL = import.meta.env.BASE_URL;

// 表示上の曲名と、public内の実ファイル名が異なる曲
const ASSET_TITLE_ALIASES: Record<string, string> = {
  春の歌: "メンデルスゾーンの春の歌",
  Jupiter: "木星",
  "Ba-LI-HAI/バリ・ハイ": "バリ・ハイ",
};

const getAssetUrl = (title: string, extension: "mp3" | "svg") => {
  const fileTitle =
    ASSET_TITLE_ALIASES[title] ?? title.split("/").pop() ?? title;
  // const publicPath = import.meta.env.DEV ? "public/" : "";
  // return `${BASE_URL}${publicPath}${encodeURIComponent(fileTitle.normalize("NFC"))}.${extension}`;
  return `${BASE_URL}${encodeURIComponent(fileTitle.normalize("NFC"))}.${extension}`;
};

const shuffleArray = <T,>(array: T[]): T[] => {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
  return array;
};

interface OfflineProgress {
  running: boolean;
  done: number;
  total: number;
  failed: number;
}

export default function App() {
  const [musicData, setMusicData] = useState<MusicData[]>([]);
  const [currentMusic, setCurrentMusic] = useState<MusicData | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [lastSearchTerm, setLastSearchTerm] = useState("");
  const [offlineProgress, setOfflineProgress] = useState<OfflineProgress>({
    running: false,
    done: 0,
    total: 0,
    failed: 0,
  });
  const [offlineMessage, setOfflineMessage] = useState("");
  const [cachedFileCount, setCachedFileCount] = useState(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  const refreshCachedFileCount = async () => {
    if (!("caches" in window)) return;
    try {
      const cache = await caches.open(OFFLINE_CACHE_NAME);
      setCachedFileCount((await cache.keys()).length);
    } catch (error) {
      console.warn("オフライン保存状況を確認できませんでした", error);
    }
  };

  useEffect(() => {
    document.title = "楽譜(音付き)";

    fetch(`${BASE_URL}songs.json`)
      .then((response) => {
        if (!response.ok)
          throw new Error("songs.json の読み込みに失敗しました");
        return response.json() as Promise<MusicData[]>;
      })
      .then((data) => setMusicData(shuffleArray([...data])))
      .catch((error: unknown) => console.error(error));

    void refreshCachedFileCount();
  }, []);

  const handleMusicSelect = (music: MusicData) => {
    setIsLoading(true);
    setLastSearchTerm(searchTerm);
    setCurrentMusic(music);
    window.setTimeout(() => setIsLoading(false), 300);
  };

  const handleBackToList = () => {
    setCurrentMusic(null);
    setSearchTerm(lastSearchTerm);
  };

  const stopOfflineDownload = () => {
    abortControllerRef.current?.abort();
  };

  const downloadForOffline = async () => {
    if (offlineProgress.running || musicData.length === 0) return;
    if (!("caches" in window) || !("serviceWorker" in navigator)) {
      setOfflineMessage(
        "このブラウザーではオフライン保存機能を利用できません。",
      );
      return;
    }
    if (!navigator.serviceWorker.controller) {
      setOfflineMessage(
        "オフライン機能を準備中です。ページを一度再読み込みしてから、もう一度押してください。",
      );
      return;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setOfflineMessage("保存の準備をしています…");

    try {
      // 対応ブラウザーでは、保存データが自動消去されにくいよう永続化を申請
      try {
        if (navigator.storage?.persist) await navigator.storage.persist();
      } catch {
        // 永続化が許可されなくても、通常のキャッシュ保存は続行する
      }

      const cache = await caches.open(OFFLINE_CACHE_NAME);
      const songsUrl = new URL(`${BASE_URL}songs.json`, window.location.origin)
        .href;
      const songsResponse = await fetch(songsUrl, { cache: "no-cache" });
      if (!songsResponse.ok) throw new Error("曲一覧を取得できませんでした。");
      const latestSongs = (await songsResponse.clone().json()) as MusicData[];
      await cache.put(songsUrl, songsResponse.clone());
      setMusicData(shuffleArray([...latestSongs]));

      const taskUrls = Array.from(
        new Set(
          latestSongs.flatMap((song) => [
            new URL(getAssetUrl(song.title, "mp3"), window.location.origin)
              .href,
            new URL(getAssetUrl(song.title, "svg"), window.location.origin)
              .href,
          ]),
        ),
      );

      let done = 0;
      let failed = 0;
      const pendingUrls: string[] = [];
      for (const url of taskUrls) {
        if (await cache.match(url)) done++;
        else pendingUrls.push(url);
      }

      const total = taskUrls.length;
      setOfflineProgress({ running: true, done, total, failed });
      setOfflineMessage(
        "未保存の楽譜とMP3をダウンロードしています。画面を閉じずにお待ちください。",
      );

      let nextIndex = 0;
      let quotaError = false;
      const worker = async () => {
        while (!controller.signal.aborted) {
          const index = nextIndex++;
          if (index >= pendingUrls.length) return;
          const url = pendingUrls[index];
          try {
            const response = await fetch(url, {
              signal: controller.signal,
              cache: "no-store",
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            await cache.put(url, response.clone());
          } catch (error) {
            if (controller.signal.aborted) return;
            if (
              error &&
              typeof error === "object" &&
              "name" in error &&
              error.name === "QuotaExceededError"
            ) {
              quotaError = true;
              controller.abort();
              return;
            }
            failed++;
          }
          done++;
          if (done % 10 === 0 || done === total) {
            setOfflineProgress({ running: true, done, total, failed });
          }
          if (done % 50 === 0) await refreshCachedFileCount();
        }
      };

      await Promise.all([worker(), worker(), worker()]);
      const interrupted = controller.signal.aborted;
      setOfflineProgress({ running: false, done, total, failed });
      await refreshCachedFileCount();

      if (quotaError) {
        setOfflineMessage(
          "ブラウザーの保存容量の上限に達しました。端末の空き容量を確認してください。保存済みのファイルは残っているので、容量を確保してから再開できます。",
        );
      } else if (interrupted) {
        setOfflineMessage(
          "保存を中断しました。次回「オフライン保存」を押すと、保存済みのファイルを飛ばして続きから再開します。",
        );
      } else if (failed > 0) {
        setOfflineMessage(
          `保存処理が終わりました。${failed}個のファイルを取得できませんでした。該当する曲はオンラインでも元ファイルが見つからない可能性があります。`,
        );
      } else {
        setOfflineMessage(
          "全曲のオフライン保存が完了しました。機内モードにして動作を確認できます。",
        );
      }
    } catch (error) {
      console.error(error);
      setOfflineMessage(
        error instanceof Error
          ? `保存できませんでした: ${error.message}`
          : "オフライン保存に失敗しました。",
      );
    } finally {
      abortControllerRef.current = null;
      setOfflineProgress((previous) => ({ ...previous, running: false }));
    }
  };

  const normalizedSearch = searchTerm.toLowerCase();
  const filteredMusic = musicData.filter(
    (music) =>
      music.title.toLowerCase().includes(normalizedSearch) ||
      (music.info ?? "").toLowerCase().includes(normalizedSearch) ||
      music.begin.toLowerCase().includes(normalizedSearch),
  );

  return (
    <div className="min-h-screen bg-gray-50 p-4 md:p-8">
      {currentMusic ? (
        <div className="mx-auto max-w-6xl overflow-hidden rounded-xl bg-white p-6 shadow-md">
          <div className="mb-4 flex flex-col items-start justify-between gap-4 md:flex-row md:items-center">
            <button
              onClick={handleBackToList}
              className="whitespace-nowrap rounded-lg bg-blue-500 px-4 py-2 text-white transition-colors hover:bg-blue-600"
            >
              ← リストに戻る
            </button>
            <div className="w-full">
              <audio
                controls
                className="ml-auto w-full max-w-[800px]"
                src={getAssetUrl(currentMusic.title, "mp3")}
              />
            </div>
          </div>

          {isLoading ? (
            <div className="flex h-64 items-center justify-center">
              <div className="h-12 w-12 animate-spin rounded-full border-b-2 border-t-2 border-blue-500" />
            </div>
          ) : (
            <>
              <div className="mb-6">
                <h1 className="mb-2 text-2xl font-bold text-gray-800 md:text-3xl">
                  {currentMusic.title}
                </h1>
                {currentMusic.begin && (
                  <p className="mb-2 text-sm text-gray-600">
                    ({currentMusic.begin})
                  </p>
                )}
                {currentMusic.info && (
                  <p className="text-gray-600">{currentMusic.info}</p>
                )}
              </div>
              <div className="overflow-hidden rounded-lg border">
                <img
                  src={getAssetUrl(currentMusic.title, "svg")}
                  alt={`${currentMusic.title} 楽譜`}
                  className="h-auto w-full"
                />
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="mx-auto max-w-6xl">
          <div className="mb-6 overflow-hidden rounded-xl bg-white p-6 shadow-md">
            <h1 className="mb-6 text-center text-3xl font-bold text-gray-800">
              無料楽譜サイト(音付き)
            </h1>

            <section className="mb-6 rounded-lg border border-blue-100 bg-blue-50 p-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="font-semibold text-gray-800">
                    オフライン利用
                  </h2>
                  <p className="text-sm text-gray-600">
                    楽譜とMP3を端末に保存します（初回は約850MB必要です）。
                  </p>
                </div>
                <div className="flex shrink-0 gap-2">
                  <button
                    onClick={downloadForOffline}
                    disabled={offlineProgress.running || musicData.length === 0}
                    className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {offlineProgress.running
                      ? "保存中…"
                      : "オフライン保存／再開"}
                  </button>
                  <button
                    onClick={stopOfflineDownload}
                    disabled={!offlineProgress.running}
                    className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-700 disabled:opacity-40"
                  >
                    中断
                  </button>
                </div>
              </div>
              {offlineProgress.total > 0 && (
                <div className="mt-3">
                  <div className="mb-1 flex justify-between text-xs text-gray-600">
                    <span>
                      {offlineProgress.done.toLocaleString()} /{" "}
                      {offlineProgress.total.toLocaleString()} ファイル
                    </span>
                    <span>
                      {Math.floor(
                        (offlineProgress.done / offlineProgress.total) * 100,
                      )}
                      %
                    </span>
                  </div>
                  <progress
                    className="h-3 w-full accent-blue-600"
                    value={offlineProgress.done}
                    max={offlineProgress.total}
                  />
                </div>
              )}
              <p className="mt-2 text-xs text-gray-600">
                保存済みファイル: {cachedFileCount.toLocaleString()}件
              </p>
              {offlineMessage && (
                <p className="mt-2 text-sm text-gray-700" aria-live="polite">
                  {offlineMessage}
                </p>
              )}
            </section>

            <div className="mb-6">
              <input
                type="text"
                placeholder="曲名、歌い出し、ジャンルなどで検索..."
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
                className="w-full rounded-lg border px-4 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div className="overflow-hidden rounded-lg border">
              <ul className="divide-y divide-gray-200">
                {filteredMusic.map((music, index) => (
                  <li
                    key={music.title}
                    onClick={() => handleMusicSelect(music)}
                    className={`cursor-pointer px-4 py-3 transition-colors hover:bg-gray-50 ${
                      index % 2 === 0 ? "bg-gray-50" : "bg-white"
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <div className="flex min-w-0 flex-1 items-baseline gap-2 overflow-hidden whitespace-nowrap">
                        <span className="shrink-0 text-lg text-gray-800">
                          {music.title}
                        </span>
                        {music.begin && (
                          <span className="shrink-0 text-sm text-gray-600">
                            ({music.begin})
                          </span>
                        )}
                        <span className="overflow-hidden text-ellipsis text-sm text-gray-500">
                          {music.info}
                        </span>
                      </div>
                      <span className="shrink-0 text-blue-500">▶</span>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
            {filteredMusic.length === 0 && (
              <div className="py-8 text-center text-gray-500">
                該当する曲が見つかりませんでした
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
