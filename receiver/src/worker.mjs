import { checkRateLimit, checkRatingRateLimit, checkTrustRank } from "./register-guard.mjs";
import { VerificationChallengeStore } from "./verification-challenge.mjs";
export { VerificationChallengeStore };

const MAX_SHOP = 2048;
const MAX_NAME = 80;
const MAX_THUMBNAIL_URL = 2048;
const VERIFICATION_TTL_SECONDS = 10 * 60;
const VERIFICATION_CODE_PATTERN = /^VRCB-[0-9A-F]{16}$/;
const REGISTRATION_SECRET_PATTERN = /^VRCB_[A-Za-z0-9_-]{43}$/;
const ratingLocks = new Map();

export function normalizeShop(input) {
  if (typeof input !== "string" || input.length > MAX_SHOP) return null;
  try {
    const url = new URL(input);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port) return null;
    const match = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.booth\.pm$/i.exec(url.hostname);
    if (!match || !/^\/(?:items\/\d+\/?|)?$/.test(url.pathname)) return null;
    return `https://${match[1].toLowerCase()}.booth.pm/`;
  } catch { return null; }
}

export function normalizeName(input) {
  if (typeof input !== "string" || input.length > MAX_NAME) return null;
  const name = input.normalize("NFC").replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "").trim();
  return name || null;
}

function normalizeUserId(input) {
  if (typeof input !== "string" || input.length > 80) return null;
  const userId = input.trim();
  return /^usr_[a-z0-9_-]{1,64}$/i.test(userId) ? userId : null;
}

function decodeEntity(value) {
  const named = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " " };
  return value.replace(/&(#x[\da-f]+|#\d+|amp|quot|apos|lt|gt|nbsp);/gi, (all, entity) => {
    if (entity[0] !== "#") return named[entity.toLowerCase()] ?? all;
    const n = entity[1].toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : all;
  });
}

export function parseMetadata(html, shopUrl) {
  const values = {};
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const attrs = parseAttributes(tag);
    const key = (attrs.property ?? attrs.name ?? "").toLowerCase();
    if (key === "og:title" && attrs.content && !values[key]) values[key] = attrs.content;
  }
  const title = values["og:title"]?.trim().replace(/\s*[-|｜]\s*BOOTH\s*$/i, "").trim();
  return {
    shopName: readShopNickname(html) || title || new URL(shopUrl).hostname.split(".")[0],
    thumbnailUrl: readShopIcon(html, shopUrl),
  };
}

function parseAttributes(tag) {
  const attrs = {};
  for (const match of tag.matchAll(/([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g))
    attrs[match[1].toLowerCase()] = decodeEntity(match[2] ?? match[3] ?? match[4]);
  return attrs;
}

function readShopNickname(html) {
  for (const match of html.matchAll(/<div\b[^>]*>/gi)) {
    if (!(parseAttributes(match[0]).class ?? "").split(/\s+/).includes("home-link-container__nickname")) continue;
    const start = match.index + match[0].length;
    const end = html.indexOf("</div", start);
    if (end < 0) continue;
    const link = /<a\b[^>]*>([\s\S]*?)<\/a\s*>/i.exec(html.slice(start, end));
    if (!link) continue;
    const name = decodeEntity(link[1].replace(/<[^>]*>/g, "")).trim();
    if (name) return name;
  }
  return "";
}

function readShopIcon(html, shopUrl) {
  for (const anchor of html.matchAll(/<a\b[^>]*>/gi)) {
    if (!(parseAttributes(anchor[0]).class ?? "").split(/\s+/).includes("shop-global-nav__avatar-image-container"))
      continue;
    const start = anchor.index + anchor[0].length;
    const end = html.indexOf("</a", start);
    if (end < 0) continue;
    const contents = html.slice(start, end);
    for (const div of contents.matchAll(/<div\b[^>]*>/gi)) {
      if (!(parseAttributes(div[0]).class ?? "").split(/\s+/).includes("avatar-image")) continue;
      const style = parseAttributes(div[0]).style ?? "";
      const background = /background-image\s*:\s*url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/i.exec(style);
      const value = (background?.[1] ?? background?.[2] ?? background?.[3] ?? "").trim();
      if (!value) continue;
      try {
        const url = new URL(value, shopUrl);
        if (url.protocol === "https:" && url.hostname === "booth.pximg.net" &&
            !url.username && !url.password && !url.port) return url.href;
      } catch { /* missing or invalid icon */ }
    }
  }
  return "";
}

async function metadata(shopUrl, fetcher) {
  try {
    const response = await fetcher(shopUrl, {
      redirect: "follow",
      signal: AbortSignal.timeout(7000),
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
          "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "ja,en-US;q=0.9,en;q=0.8",
      },
    });
    if (!response.ok) {
      console.error("BOOTH metadata error", response.status, shopUrl);
      return {
        shopName: new URL(shopUrl).hostname.split(".")[0],
        thumbnailUrl: "",
        debug: `metadata HTTP ${response.status}`,
      };
    }
    return parseMetadata(await response.text(), shopUrl);
  } catch (e) {
    console.error("BOOTH metadata failed", shopUrl, String(e && e.message || e));
    return {
      shopName: new URL(shopUrl).hostname.split(".")[0],
      thumbnailUrl: "",
      debug: `metadata ${String(e && e.message || e)}`,
    };
  }
}

export function registerShop(document, shopUrl, name, info, now, userId, anonymous = false) {
  if (!document || document.version !== 1 || !Array.isArray(document.shops))
    throw new Error("Unsupported registry format");
  let shop = document.shops.find(s => normalizeShop(s.shopUrl) === shopUrl);
  if (!shop) {
    shop = { shopUrl, ...info, firstRegisteredAt: now, lastRegisteredAt: now, registeredBy: [] };
    document.shops.push(shop);
  }
  if (!Array.isArray(shop.registeredBy)) throw new Error("Invalid registeredBy");
  // 既存ショップの名前・サムネイルも、BOOTHから取得した情報で更新する
  let infoUpdated = false;
  if (info && info.shopName && info.shopName !== shop.shopName) {
    shop.shopName = info.shopName;
    infoUpdated = true;
  }
  if (info && info.thumbnailUrl && info.thumbnailUrl !== shop.thumbnailUrl) {
    shop.thumbnailUrl = info.thumbnailUrl;
    infoUpdated = true;
  }
  const existing = userId
    ? shop.registeredBy.find(entry => entry.id === userId)
    : undefined;
  if (existing) {
    if (existing.name !== name) {
      existing.name = name;
      infoUpdated = true;
    }
    if (!!existing.anonymous !== !!anonymous) {
      if (anonymous) existing.anonymous = true;
      else delete existing.anonymous;
      infoUpdated = true;
    }
    return infoUpdated;
  }
  const registrant = userId ? { name, id: userId, at: now } : { name, at: now };
  if (anonymous) registrant.anonymous = true;
  shop.registeredBy.push(registrant);
  shop.lastRegisteredAt = now;
  return true;
}

function updateRegistrantAnonymity(document, userId, on) {
  if (!document || document.version !== 1 || !Array.isArray(document.shops))
    throw new Error("Unsupported registry format");
  let changed = false;
  for (const shop of document.shops) {
    if (!Array.isArray(shop.registeredBy)) continue;
    for (const registrant of shop.registeredBy) {
      if (registrant.id !== userId) continue;
      if (on && registrant.anonymous !== true) {
        registrant.anonymous = true;
        changed = true;
      } else if (!on && Object.hasOwn(registrant, "anonymous")) {
        delete registrant.anonymous;
        changed = true;
      }
    }
  }
  return changed;
}

function encode(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function decode(base64) {
  return new TextDecoder().decode(Uint8Array.from(atob(base64.replace(/\s/g, "")), c => c.charCodeAt(0)));
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function githubFileConfig(env, fileName) {
  if (!env.GITHUB_OWNER || !env.GITHUB_REPO || !env.GITHUB_TOKEN)
    throw new Error("Missing configuration");
  const endpoint = `https://api.github.com/repos/${encodeURIComponent(env.GITHUB_OWNER)}/${encodeURIComponent(env.GITHUB_REPO)}/contents/${fileName}`;
  const branch = env.GITHUB_BRANCH || "main";
  const headers = { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json",
    "User-Agent": "booth-shop-registry", "X-GitHub-Api-Version": "2022-11-28" };
  return { endpoint, branch, headers };
}

async function readGitHubDocument(env, fetcher, fileName) {
  const { endpoint, branch, headers } = githubFileConfig(env, fileName);
  const response = await fetcher(`${endpoint}?ref=${encodeURIComponent(branch)}`, {
    headers,
    cache: "no-store",
  });
  if (!response.ok) throw new Error("Registry read failed");
  const file = await response.json();
  if (file.encoding !== "base64" || !file.sha || typeof file.content !== "string")
    throw new Error("Invalid file");
  return JSON.parse(decode(file.content));
}

async function writeRegistry(env, fetcher, mutate, fileName = "shops.json", initial = null) {
  const { endpoint, branch, headers } = githubFileConfig(env, fileName);
  for (let attempt = 0; attempt < 5; attempt++) {
    const read = await fetcher(`${endpoint}?ref=${encodeURIComponent(branch)}`, { headers, cache: "no-store" });
    let document, sha;
    if (read.status === 404 && initial) {
      document = JSON.parse(JSON.stringify(initial));
      sha = undefined;
    } else {
      if (!read.ok) throw new Error("Registry read failed");
      const file = await read.json();
      if (file.encoding !== "base64" || !file.sha || typeof file.content !== "string") throw new Error("Invalid file");
      document = JSON.parse(decode(file.content));
      sha = file.sha;
    }
    if (!mutate(document)) return false;
    const write = await fetcher(endpoint, { method: "PUT", headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Update shop registry", branch, ...(sha ? { sha } : {}),
        content: encode(JSON.stringify(document, null, 2) + "\n") }) });
    if (write.ok) return true;
    if (write.status !== 409 && write.status !== 422) throw new Error("Registry write failed");
    if (attempt < 4) await sleep(100 * (attempt + 1) + Math.random() * 100);
  }
  throw new Error("Registry conflict");
}

async function updateRegistry(env, shopUrl, name, info, fetcher, userId, anonymous) {
  const changed = await writeRegistry(env, fetcher, document =>
    registerShop(document, shopUrl, name, info, new Date().toISOString(), userId, anonymous));
  return changed ? "OK" : "DUPLICATE";
}

// 拡張機能がショップホームから取得したショップ名・アイコンで更新する
export function applyShopInfo(document, shopUrl, info) {
  if (!document || document.version !== 1 || !Array.isArray(document.shops))
    throw new Error("Unsupported registry format");
  const shop = document.shops.find(s => normalizeShop(s.shopUrl) === shopUrl);
  if (!shop) return false;
  let changed = false;
  if (info.shopName && info.shopName !== shop.shopName) {
    shop.shopName = info.shopName;
    changed = true;
  }
  if (info.thumbnailUrl && info.thumbnailUrl !== shop.thumbnailUrl) {
    shop.thumbnailUrl = info.thumbnailUrl;
    changed = true;
  }
  return changed;
}

function normalizeThumbnail(value) {
  if (!value) return "";
  if (typeof value !== "string" || value.length > MAX_THUMBNAIL_URL) return null;
  const authority = /^https:\/\/([^/?#]*)/i.exec(value)?.[1];
  if (!authority || authority.toLowerCase() !== "booth.pximg.net") return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.hostname !== "booth.pximg.net" ||
        url.username || url.password || url.port) return null;
    return url.toString();
  } catch { return null; }
}

async function registeredShop(env, fetcher, shopUrl) {
  const document = await readGitHubDocument(env, fetcher, "shops.json");
  return document?.version === 1 && Array.isArray(document.shops) &&
    document.shops.some(shop => normalizeShop(shop?.shopUrl) === shopUrl);
}

async function ratingVoteKey(installationId, itemId, kind, variation) {
  const source = `${installationId}\n${itemId}\n${kind}\n${variation || ""}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  return `vote:${hash}`;
}

async function serializeRating(key, operation) {
  const previous = ratingLocks.get(key) || Promise.resolve();
  let release;
  const current = new Promise(resolve => { release = resolve; });
  const queued = previous.then(() => current);
  ratingLocks.set(key, queued);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (ratingLocks.get(key) === queued) ratingLocks.delete(key);
  }
}

// アイテムURLから商品IDとショップを取り出す
export function normalizeItem(input) {
  if (typeof input !== "string" || input.length > MAX_SHOP) return null;
  try {
    const url = new URL(input);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port) return null;
    let match = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.booth\.pm$/i.exec(url.hostname);
    let path = url.pathname;
    if (!match && url.hostname.toLowerCase() === "booth.pm") {
      path = path.replace(/^\/[a-z]{2}(?=\/)/, "");
      match = [null, ""];
    }
    if (!match) return null;
    const item = /^\/items\/(\d+)\/?$/.exec(path);
    if (!item) return null;
    return {
      itemId: item[1],
      shopUrl: match[1] ? `https://${match[1].toLowerCase()}.booth.pm/` : "",
    };
  } catch { return null; }
}

function validVariation(value) {
  return typeof value === "string" && /^\d{1,20}$/.test(value);
}

function ratingPair(value) {
  const sum = Array.isArray(value) ? value[0] : value?.sum;
  const count = Array.isArray(value) ? value[1] : value?.count;
  if (!Number.isSafeInteger(sum) || !Number.isSafeInteger(count) ||
      count <= 0 || sum < count || sum > count * 5) return null;
  return [sum, count];
}

function normalizeItemRatings(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const item = {};
  const purchase = ratingPair(value.p ?? value.purchase);
  const gift = ratingPair(value.g ?? value.gift);
  if (purchase) item.p = purchase;
  if (gift) item.g = gift;

  const source = value.v ?? value.variations;
  const variations = {};
  const entries = Array.isArray(source)
    ? source.map(entry => [String(entry?.variationId ?? ""), entry])
    : source && typeof source === "object" ? Object.entries(source) : [];
  for (const [id, entry] of entries) {
    if (!validVariation(id)) continue;
    const pair = ratingPair(entry?.purchase ?? entry);
    if (pair) variations[id] = pair;
  }
  if (Object.keys(variations).length) item.v = variations;
  return item;
}

export function migrateItems(document) {
  if (!document || !Array.isArray(document.items) && document.version === 1)
    throw new Error("Unsupported items format");
  if (document.version === 1) {
    const items = {};
    for (const old of document.items) {
      const id = String(old?.itemId ?? "");
      if (!/^\d+$/.test(id)) continue;
      const normalized = normalizeItemRatings(old);
      if (Object.keys(normalized).length) items[id] = normalized;
    }
    document.version = 2;
    document.items = items;
    return true;
  }
  if (document.version !== 2 || !document.items || typeof document.items !== "object" ||
      Array.isArray(document.items)) throw new Error("Unsupported items format");

  const normalized = {};
  for (const [id, old] of Object.entries(document.items)) {
    if (!/^\d+$/.test(id)) continue;
    const item = normalizeItemRatings(old);
    if (Object.keys(item).length) normalized[id] = item;
  }
  const changed = JSON.stringify(document.items) !== JSON.stringify(normalized);
  if (changed) document.items = normalized;
  return changed;
}

function applyRatingAggregate(pair, stars, prev) {
  if (!Array.isArray(pair) || pair.length !== 2 ||
      !Number.isSafeInteger(pair[0]) || !Number.isSafeInteger(pair[1]))
    throw new Error("Invalid rating aggregate");
  if (prev >= 1 && prev <= 5 && pair[1] > 0) {
    if (prev === stars) return false;
    pair[0] += stars - prev;
    return true;
  }
  pair[0] += stars;
  pair[1] += 1;
  return true;
}

function updateRating(entry, key, stars, prev) {
  const pair = entry[key] ? [...entry[key]] : [0, 0];
  const changed = applyRatingAggregate(pair, stars, prev);
  if (changed && pair[1] > 0 && pair[0] > 0) entry[key] = pair;
  return changed;
}

function removeRatingAggregate(entry, key, previous) {
  const pair = entry[key];
  if (!pair) return false;
  if (!Array.isArray(pair) || pair.length !== 2 ||
      !Number.isSafeInteger(pair[0]) || !Number.isSafeInteger(pair[1]) ||
      pair[1] <= 0 || pair[0] < previous)
    throw new Error("Invalid rating aggregate");
  const sum = pair[0] - previous;
  const count = pair[1] - 1;
  if (count === 0) {
    if (sum !== 0) throw new Error("Invalid final rating aggregate");
    delete entry[key];
  } else {
    if (sum < count || sum > count * 5) throw new Error("Invalid rating aggregate");
    entry[key] = [sum, count];
  }
  return true;
}

// prev はその人の前回の星（0なら新規評価）。変更時は差分だけ合計に足し引きする。
export function applyRating(document, item, stars, kind, prev, variation = null) {
  const migrated = migrateItems(document);
  const entry = document.items[item.itemId] || (document.items[item.itemId] = {});
  if (kind === "gift") return updateRating(entry, "g", stars, prev) || migrated;

  const totalChanged = updateRating(entry, "p", stars, prev);
  if (!validVariation(variation)) return totalChanged || migrated;

  const variations = entry.v || (entry.v = {});
  const pair = variations[variation] ? [...variations[variation]] : [0, 0];
  const variationPrev = pair[1] > 0 ? prev : 0;
  const variationChanged = applyRatingAggregate(pair, stars, variationPrev);
  if (variationChanged && pair[1] > 0 && pair[0] > 0) variations[variation] = pair;
  if (!Object.keys(variations).length) delete entry.v;
  return totalChanged || variationChanged || migrated;
}

export function removeRating(document, item, kind, previous, variation = null) {
  const migrated = migrateItems(document);
  if (!["purchase", "gift"].includes(kind) ||
      !Number.isInteger(previous) || previous < 1 || previous > 5)
    throw new Error("Invalid rating removal");
  const entry = document.items[item.itemId];
  if (!entry) return migrated;

  let changed;
  if (kind === "gift") {
    changed = removeRatingAggregate(entry, "g", previous);
  } else {
    changed = removeRatingAggregate(entry, "p", previous);
    if (validVariation(variation) && entry.v?.[variation]) {
      changed = removeRatingAggregate(entry.v, variation, previous) || changed;
      if (!Object.keys(entry.v).length) delete entry.v;
    }
  }
  if (!Object.keys(entry).length) delete document.items[item.itemId];
  return changed || migrated;
}

function responseHeaders(contentType = "text/plain; charset=utf-8") {
  return {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
}

function reply(message, status) {
  return new Response(message + "\n", { status, headers: responseHeaders() });
}

function replyJson(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: responseHeaders("application/json; charset=utf-8"),
  });
}

async function readJsonBody(request) {
  const contentLength = Number(request.headers.get("Content-Length") || 0);
  if (contentLength > 8192) return null;
  try {
    const value = await request.json();
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function createVerificationCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return "VRCB-" + Array.from(bytes, byte => byte.toString(16).padStart(2, "0"))
    .join("").toUpperCase();
}

function createRegistrationSecret() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return "VRCB_" + btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function hashRegistrationSecret(userId, secret) {
  return sha256Hex(`booth-registration-secret:v1\n${userId}\n${secret}`);
}

function constantTimeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || left.length !== right.length)
    return false;
  let difference = 0;
  for (let index = 0; index < left.length; index++)
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}

async function checkRegistrationSecret(env, userId, secret) {
  if (!env.RATE_LIMIT_KV) return {
    ok: false,
    status: 503,
    message: "現在認証を確認できません。レート制限用KVの設定を確認してください。",
  };
  if (!REGISTRATION_SECRET_PATTERN.test(secret || "")) return {
    ok: false,
    status: 403,
    message: "ERROR: invalid registration passphrase",
  };
  const storedHash = await env.RATE_LIMIT_KV.get(`registration-secret:${userId}`);
  const suppliedHash = await hashRegistrationSecret(userId, secret);
  return storedHash && /^[0-9a-f]{64}$/.test(storedHash) &&
      constantTimeEqual(storedHash, suppliedHash)
    ? { ok: true }
    : {
        ok: false,
        status: 403,
        message: "ERROR: invalid registration passphrase",
      };
}

function verificationStore(env, userId) {
  if (!env.VERIFICATION_CHALLENGES) return null;
  const id = env.VERIFICATION_CHALLENGES.idFromName(userId);
  return env.VERIFICATION_CHALLENGES.get(id);
}

async function checkProfileVerification(env, displayName, userId, code, fetcher) {
  if (!env.VRCHAT_AUTH_COOKIE) return {
    ok: false,
    status: 503,
    message: "現在プロフィール確認ができません。WorkerのVRCHAT_AUTH_COOKIE設定を確認してください。",
  };
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const response = await fetcher(
        `https://api.vrchat.cloud/api/1/profile/${encodeURIComponent(userId)}`,
        {
          headers: {
            Cookie: env.VRCHAT_AUTH_COOKIE,
            Accept: "application/json",
            "User-Agent":
              "booth-shop-registry/1.0 https://github.com/2bakihsmt-ctrl/KI_VRCBOOTH",
          },
        }
      );
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          console.warn(
            `VRChat API rejected authentication (${response.status}); VRCHAT_AUTH_COOKIE may be expired or revoked.`
          );
          return {
            ok: false,
            status: 503,
            message: "VRChat APIが認証を拒否しました。WorkerのVRCHAT_AUTH_COOKIEを確認してください。",
          };
        }
        console.error("VRChat profile request failed", response.status);
        return {
          ok: false,
          status: 503,
          message: "現在プロフィール確認ができません。時間をおいてもう一度お試しください。",
        };
      }
      const user = await response.json();
      if (!user || user.id !== userId || user.displayName !== displayName)
        return {
          ok: false,
          status: 403,
          message: "プロフィールのユーザーIDと表示名を確認できませんでした。",
        };
      if (typeof user.bio === "string" && user.bio.toUpperCase().includes(code))
        return { ok: true };
      if (attempt < 2) await sleep(1500);
    }
    return {
      ok: false,
      status: 403,
      message:
        "確認コードがプロフィールの自己紹介欄に見つかりません。" +
        "プロフィール保存の反映待ちの可能性があります。数秒待って再確認してください。",
    };
  } catch (error) {
    console.error("VRChat profile request failed", String(error && error.message || error));
    return {
      ok: false,
      status: 503,
      message: "現在プロフィール確認ができません。時間をおいてもう一度お試しください。",
    };
  }
}

async function handleVerificationRequest(request, env, fetcher) {
  if (request.method !== "POST") return reply("ERROR: POST required", 405);
  const body = await readJsonBody(request);
  const name = normalizeName(body?.name);
  const userId = normalizeUserId(body?.userId);
  if (!name || !userId) return reply("ERROR: invalid name or VRChat user ID", 400);
  const rl = await checkRateLimit(request, env, userId, "verification-issue");
  if (!rl.ok) return reply(rl.message, rl.status);
  const rank = await checkTrustRank(env, name, userId, fetcher);
  if (!rank.ok) return reply(rank.message, rank.status);
  const store = verificationStore(env, userId);
  if (!store) return reply("ERROR: verification storage is not configured", 503);

  const code = createVerificationCode();
  const expiresAt = Date.now() + VERIFICATION_TTL_SECONDS * 1000;
  try {
    const saved = await store.fetch(new Request("https://verification.internal/issue", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        userId,
        displayName: name,
        code,
        codeHash: await sha256Hex(code),
        expiresAt,
      }),
    }));
    if (!saved.ok) throw new Error(`Challenge storage HTTP ${saved.status}`);
    const issued = await saved.json();
    if (issued.ok !== true || !VERIFICATION_CODE_PATTERN.test(issued.code || "") ||
        !Number.isSafeInteger(issued.expiresAt) || issued.expiresAt <= Date.now() ||
        issued.expiresAt > Date.now() + VERIFICATION_TTL_SECONDS * 1000)
      throw new Error("Invalid challenge response");
    return replyJson({
      code: issued.code,
      expiresAt: issued.expiresAt,
      expiresInSeconds: Math.ceil((issued.expiresAt - Date.now()) / 1000),
    });
  } catch (error) {
    console.error("Verification challenge storage failed", String(error && error.message || error));
    return reply("ERROR: verification code could not be issued", 503);
  }
}

async function handleVerifyRequest(request, env, fetcher) {
  if (request.method !== "POST") return reply("ERROR: POST required", 405);
  const body = await readJsonBody(request);
  const name = normalizeName(body?.name);
  const userId = normalizeUserId(body?.userId);
  const code = typeof body?.code === "string" ? body.code.trim().toUpperCase() : "";
  if (!name || !userId || !VERIFICATION_CODE_PATTERN.test(code))
    return reply("ERROR: invalid verification request", 400);
  const rl = await checkRateLimit(request, env, userId, "verification-verify");
  if (!rl.ok) return reply(rl.message, rl.status);
  const rank = await checkTrustRank(env, name, userId, fetcher);
  if (!rank.ok) return reply(rank.message, rank.status);
  const store = verificationStore(env, userId);
  if (!store || !env.RATE_LIMIT_KV)
    return reply("ERROR: verification storage is not configured", 503);
  const profile = await checkProfileVerification(env, name, userId, code, fetcher);
  if (!profile.ok) return reply(profile.message, profile.status);

  try {
    const consumed = await store.fetch(new Request("https://verification.internal/consume", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        userId,
        displayName: name,
        codeHash: await sha256Hex(code),
      }),
    }));
    if (!consumed.ok) throw new Error(`Challenge storage HTTP ${consumed.status}`);
    if (!(await consumed.json()).ok)
      return reply("ERROR: verification code is expired, invalid, or already used", 403);

    const secret = createRegistrationSecret();
    await env.RATE_LIMIT_KV.put(
      `registration-secret:${userId}`,
      await hashRegistrationSecret(userId, secret)
    );
    return replyJson({ secret });
  } catch (error) {
    console.error("Registration credential issue failed", String(error && error.message || error));
    return reply("ERROR: registration credential could not be issued; verify again", 503);
  }
}

async function handleRegisterRequest(request, env, fetcher) {
  if (request.method !== "POST") return reply("ERROR: POST required", 405);
  const body = await readJsonBody(request);
  const shop = normalizeShop(body?.shop);
  const name = normalizeName(body?.name);
  const userId = normalizeUserId(body?.userId);
  if (!shop) return reply("ERROR: invalid shop URL", 400);
  if (!name) return reply("ERROR: invalid display name", 400);
  if (!userId) return reply("ERROR: invalid VRChat user ID", 400);
  if (body.anonymous !== undefined && typeof body.anonymous !== "boolean")
    return reply("ERROR: invalid anonymous setting", 400);
  try {
    const credential = await checkRegistrationSecret(env, userId, body.secret);
    if (!credential.ok) return reply(credential.message, credential.status);
  } catch {
    return reply("ERROR: registration credential check failed", 503);
  }
  const rl = await checkRateLimit(request, env, userId);
  if (!rl.ok) return reply(rl.message, rl.status);
  const rank = await checkTrustRank(env, name, userId, fetcher);
  if (!rank.ok) return reply(rank.message, rank.status);
  try {
    const { debug, ...info } = await metadata(shop, fetcher);
    const anonymous = body.anonymous === true && rank.trusted === true;
    const result = await updateRegistry(env, shop, name, info, fetcher, rank.userId, anonymous);
    return reply(debug ? `${result} (${debug})` : result, 200);
  } catch { return reply("ERROR: registration failed", 503); }
}

async function handleAnonymousRequest(request, env, fetcher) {
  if (request.method !== "POST") return reply("ERROR: POST required", 405);
  const body = await readJsonBody(request);
  const name = normalizeName(body?.name);
  const userId = normalizeUserId(body?.userId);
  if (!name || !userId || typeof body.on !== "boolean")
    return reply("ERROR: invalid name or setting", 400);
  try {
    const credential = await checkRegistrationSecret(env, userId, body.secret);
    if (!credential.ok) return reply(credential.message, credential.status);
  } catch {
    return reply("ERROR: registration credential check failed", 503);
  }
  const rl = await checkRateLimit(request, env, userId, "anonymous");
  if (!rl.ok) return reply(rl.message, rl.status);
  const rank = await checkTrustRank(env, name, userId, fetcher);
  if (!rank.ok) return reply(rank.message, rank.status);
  if (rank.trusted !== true) return reply("ERROR: Trusted User rank required", 403);
  try {
    await writeRegistry(env, fetcher, document =>
      updateRegistrantAnonymity(document, userId, body.on));
    return reply("OK", 200);
  } catch { return reply("ERROR: anonymous update failed", 503); }
}

export async function handle(request, env, fetcher = fetch) {
  // Cloudflareは第3引数にExecutionContextを渡すため、関数でなければfetchを使う
  if (typeof fetcher !== "function") fetcher = fetch;
  const url = new URL(request.url);
  if (request.method === "OPTIONS")
    return new Response(null, { status: 204, headers: responseHeaders() });
  if (url.pathname === "/verification")
    return handleVerificationRequest(request, env, fetcher);
  if (url.pathname === "/verify")
    return handleVerifyRequest(request, env, fetcher);
  if (url.pathname === "/register")
    return handleRegisterRequest(request, env, fetcher);
  if (url.pathname === "/anonymous")
    return handleAnonymousRequest(request, env, fetcher);
  if (url.pathname === "/update-info") {
    if (request.method !== "POST") return reply("ERROR: POST required", 405);
    const body = await readJsonBody(request);
    const shop = normalizeShop(body?.shop);
    const shopName = (typeof body?.shopName === "string" ? body.shopName : "").trim();
    const thumbnailUrl = normalizeThumbnail(body?.thumbnail);
    if (!shop || thumbnailUrl === null ||
        shopName.length > 100 || /[\u0000-\u001f]/.test(shopName) ||
        (!shopName && !thumbnailUrl))
      return reply("ERROR: invalid parameters", 400);
    const rl = await checkRateLimit(request, env, new URL(shop).hostname, "update-info");
    if (!rl.ok) return reply(rl.message, rl.status);
    try {
      const changed = await writeRegistry(env, fetcher, document =>
        applyShopInfo(document, shop, { shopName, thumbnailUrl }));
      return reply(changed ? "OK" : "DUPLICATE", 200);
    } catch { return reply("ERROR: update failed", 503); }
  }
  if (url.pathname === "/rate") {
    if (request.method !== "POST") return reply("ERROR: POST required", 405);
    const body = await readJsonBody(request);
    const item = normalizeItem(body?.item);
    const stars = body?.stars;
    const kind = body?.kind;
    const action = body?.action || "submit";
    const variation = kind === "purchase" ? body?.variation ?? null : null;
    const installationId = body?.installationId;
    if (!item || !["submit", "delete"].includes(action) ||
        (action === "submit" && (!Number.isInteger(stars) || stars < 1 || stars > 5)) ||
        (action === "delete" && Object.hasOwn(body, "stars")) ||
        !["purchase", "gift"].includes(kind) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(installationId || "") ||
        (variation !== null && !validVariation(variation)))
      return reply("ERROR: invalid item or stars", 400);
    const rl = await checkRatingRateLimit(request, env, item.itemId);
    if (!rl.ok) return reply(rl.message, rl.status);
    try {
      if (!await registeredShop(env, fetcher, item.shopUrl))
        return reply("ERROR: shop is not registered", 403);
      const voteKey = await ratingVoteKey(installationId, item.itemId, kind, variation);
      return await serializeRating(voteKey, async () => {
        const stored = await env.RATE_LIMIT_KV.get(voteKey);
        if (stored !== null && !/^[1-5]$/.test(stored))
          throw new Error("Invalid stored rating");
        const previous = stored === null ? 0 : Number(stored);
        if (action === "delete") {
          if (previous) {
            await writeRegistry(env, fetcher, document =>
              removeRating(document, item, kind, previous, variation),
            "items.json", { version: 2, items: {} });
            await env.RATE_LIMIT_KV.delete(voteKey);
          }
          return reply(`OK ${previous}`, 200);
        }
        if (previous !== stars) {
          await writeRegistry(env, fetcher, document =>
            applyRating(document, item, stars, kind, previous, variation),
          "items.json", { version: 2, items: {} });
          await env.RATE_LIMIT_KV.put(voteKey, String(stars));
        }
        return reply(`OK ${previous}`, 200);
      });
    } catch { return reply("ERROR: rating failed", 503); }
  }
  if (request.method !== "GET") return reply("ERROR: GET required", 405);
  return reply("ERROR: not found", 404);
}
export default { fetch: handle };
