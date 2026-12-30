// register-guard.js
// BOOTHショップ登録の受け口（Cloudflare Workers）に追加する部品。
// 1) 短時間の連続登録制限（IPごと・ユーザーIDごと）
// 2) 表示名を外部検索し、Userランク以上の登録だけを通す
//
// 注意：表示名だけでは本人確認にはならない。これは厳密な認証ではなく、
// Visitor / New User の捨てアカウント登録を減らすためのフィルター。
//
// 必要な設定：
// - KVバインディング RATE_LIMIT_KV（wrangler.toml に [[kv_namespaces]]）
// - シークレット VRCHAT_AUTH_COOKIE（専用アカウントのセッションCookie）。
//   実値をコード、リポジトリ、ログへ書かないこと。

const RATE_LIMITS = [
  // { keyの種類, 上限回数, 窓（秒） }
  { kind: "ip", limit: 5, windowSec: 600 },        // 同じIPから10分に5回まで
  { kind: "subject", limit: 3, windowSec: 600 },   // 同じ識別子から10分に3回まで
];

// ランク確認結果のキャッシュ時間（秒）。APIへの問い合わせを減らすため。
const RANK_CACHE_TTL_SEC = 24 * 60 * 60;

// Userランク以上を示すタグ
const TRUST_TAGS_OK = new Set([
  "system_trust_basic",   // User
  "system_trust_known",   // Known User
  "system_trust_trusted", // Trusted User
  "system_trust_veteran", // Veteran
]);

// ---- 1) 連続登録制限 ----
// 戻り値: { ok: true } または { ok: false, message, status }
export async function checkRateLimit(request, env, subjectId, scope = "registration") {
  if (!env.RATE_LIMIT_KV) {
    return {
      ok: false,
      status: 503,
      message: "現在書き込みを受け付けられません。レート制限用KVの設定を確認してください。",
    };
  }
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const now = Math.floor(Date.now() / 1000);

  for (const rule of RATE_LIMITS) {
    // IPの回数も用途ごとに数える。店舗情報の自動送信で本人確認が止まらないようにする
    const id = rule.kind === "ip" ? `${scope}:${ip}` : `${scope}:${subjectId}`;
    const key = `rl:${rule.kind}:${id}`;
    const raw = await env.RATE_LIMIT_KV.get(key);
    let entry = raw ? JSON.parse(raw) : null;

    if (!entry || now - entry.start >= rule.windowSec) {
      entry = { start: now, count: 0 };
    }
    if (entry.count >= rule.limit) {
      const waitMin = Math.ceil((entry.start + rule.windowSec - now) / 60);
      return {
        ok: false,
        status: 429,
        message: `登録が短時間に集中しています。約${waitMin}分後にもう一度お試しください。`,
      };
    }
    entry.count += 1;
    await env.RATE_LIMIT_KV.put(key, JSON.stringify(entry), {
      expirationTtl: rule.windowSec,
    });
  }
  return { ok: true };
}

// 本人確認を通った評価だけを数える。普通の操作では届かない値にする
export async function checkRatingRateLimit(request, env, userId) {
  if (!env.RATE_LIMIT_KV) {
    return {
      ok: false,
      status: 503,
      message: "現在書き込みを受け付けられません。レート制限用KVの設定を確認してください。",
    };
  }
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const now = Math.floor(Date.now() / 1000);
  const wait = waitSec => `評価が短時間に集中しています。約${Math.ceil(waitSec / 60)}分後にもう一度お試しください。`;
  const limits = [
    { key: `rl:rating:user:${userId}`, limit: 100, windowSec: 600, message: wait },
    { key: `rl:rating:ip:${ip}`, limit: 300, windowSec: 600, message: wait },
    // GitHubへの書き込みを守るための全体の上限
    { key: "rl:rating:global", limit: 60, windowSec: 60,
      message: waitSec => `評価送信が集中しています。約${waitSec}秒後にもう一度お試しください。` },
  ];
  const entries = [];
  for (const rule of limits) {
    const raw = await env.RATE_LIMIT_KV.get(rule.key);
    let entry = raw ? JSON.parse(raw) : null;
    if (!entry || now - entry.start >= rule.windowSec) entry = { start: now, count: 0 };
    if (entry.count >= rule.limit) {
      const waitSec = Math.max(1, entry.start + rule.windowSec - now);
      return { ok: false, status: 429, message: rule.message(waitSec) };
    }
    entries.push({ rule, entry });
  }
  for (const { rule, entry } of entries) {
    entry.count += 1;
    await env.RATE_LIMIT_KV.put(rule.key, JSON.stringify(entry), {
      expirationTtl: rule.windowSec,
    });
  }
  return { ok: true };
}

// ---- 2) 信頼ランク確認 ----
// ユーザーIDを記録キーにし、表示名はVRChat検索結果との照合にのみ使う。
export async function checkTrustRank(env, displayName, expectedUserId, fetcher = fetch) {
  const cacheKey = `rank:${expectedUserId}`;

  if (env.RATE_LIMIT_KV) {
    const cached = await env.RATE_LIMIT_KV.get(cacheKey);
    if (cached) {
      const { ok, userId, trusted, cachedName } = JSON.parse(cached);
      if (userId === expectedUserId && cachedName === displayName &&
          typeof ok === "boolean" && typeof trusted === "boolean") {
        if (!ok) return {
            ok: false,
            status: 403,
            message:
              "Userランク以上のアカウントの登録だけ反映されます。" +
              "ランクが上がった後に、もう一度お試しください。",
          };
        return { ok: true, userId, trusted };
      }
      // 旧キャッシュや別IDの結果は現在のアカウントで再確認する
    }
  }

  if (!env.VRCHAT_AUTH_COOKIE) {
    return {
      ok: false,
      status: 503,
      message: "現在ランク確認ができません。WorkerのVRCHAT_AUTH_COOKIE設定を確認してください。",
    };
  }

  let users;
  try {
    const url =
      "https://api.vrchat.cloud/api/1/users?search=" +
      encodeURIComponent(displayName) +
      "&n=20";
    const res = await fetcher(url, {
      headers: {
        Cookie: env.VRCHAT_AUTH_COOKIE,
        Accept: "application/json",
        // VRChat APIの作法として、アプリ名と連絡先が分かるUAにする
        "User-Agent":
          "booth-shop-registry/1.0 https://github.com/2bakihsmt-ctrl/KI_VRCBOOTH",
      },
    });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        console.warn(
          `VRChat API rejected authentication (${res.status}); VRCHAT_AUTH_COOKIE may be expired or revoked.`
        );
        return {
          ok: false,
          status: 503,
          message:
            "VRChat APIが認証を拒否しました。WorkerのVRCHAT_AUTH_COOKIEが期限切れ、または無効になった可能性があります。",
        };
      }
      console.error("VRChat API request failed", res.status);
      throw new Error(`VRChat API ${res.status}`);
    }
    users = await res.json();
  } catch (e) {
    console.error("VRChat API fetch failed", String(e && e.message || e));
    // Cookie期限切れ・API障害時は、記録せずに再試行を促す
    // 原因特定のため、エラー種別を末尾に付ける
    return {
      ok: false,
      status: 503,
      message:
        "現在ランク確認ができません。時間をおいてもう一度お試しください。" +
        ` (${String(e && e.message || e)})`,
    };
  }

  // 表示名は現在の名前の照合にのみ使い、キャッシュと登録者の同一性はIDで扱う。
  const exact = (Array.isArray(users) ? users : []).find(
    (u) => u && u.displayName === displayName && u.id === expectedUserId
  ) || null;
  const isOkUser = (u) =>
    Array.isArray(u.tags) && u.tags.some((t) => TRUST_TAGS_OK.has(t));

  const matched = exact;
  const ok = !!matched && isOkUser(matched);
  const userId =
    matched && typeof matched.id === "string" && matched.id.startsWith("usr_")
      ? matched.id
      : undefined;
  const trusted = !!matched && Array.isArray(matched.tags) &&
    matched.tags.some((tag) => tag === "system_trust_trusted" || tag === "system_trust_veteran");

  if (env.RATE_LIMIT_KV) {
    await env.RATE_LIMIT_KV.put(cacheKey, JSON.stringify({
      ok,
      userId,
      trusted,
      cachedName: displayName,
    }), {
      expirationTtl: RANK_CACHE_TTL_SEC,
    });
  }

  return ok
    ? { ok: true, userId, trusted }
    : {
        ok: false,
        status: 403,
        message:
          "Userランク以上のアカウントの登録だけ反映されます。" +
          "ランクが上がった後に、もう一度お試しください。",
      };
}

// ---- 組み込み例 ----
// 既存Workerの /register 処理で、記録する前に次を入れる。
//
// import { checkRateLimit, checkTrustRank } from "./register-guard.mjs";
//
// const name = url.searchParams.get("name") ?? "";
// const userId = url.searchParams.get("userId") ?? "";
// // （既存の入力検証のあと）
// const rl = await checkRateLimit(request, env, userId);
// if (!rl.ok) return new Response(rl.message, { status: rl.status,
//   headers: { "Content-Type": "text/plain; charset=utf-8" } });
//
// const rank = await checkTrustRank(env, name, userId);
// if (!rank.ok) return new Response(rank.message, { status: rank.status,
//   headers: { "Content-Type": "text/plain; charset=utf-8" } });
//
// // ここから先は既存の記録処理
