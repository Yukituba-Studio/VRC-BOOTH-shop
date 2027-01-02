import { checkRateLimit, checkRatingRateLimit, checkTrustRank } from "./register-guard.mjs";
import { VerificationChallengeStore as ChallengeStore } from "./verification-challenge.mjs";
import { consistentKv, createQueue } from "./rating-ledger.mjs";

const MAX_SHOP = 2048;
const MAX_NAME = 80;
const MAX_THUMBNAIL_URL = 2048;
const VERIFICATION_TTL_SECONDS = 10 * 60;
const VERIFICATION_CODE_PATTERN = /^VRCB-[0-9A-F]{16}$/;
const REGISTRATION_SECRET_PATTERN = /^VRCB_[A-Za-z0-9_-]{43}$/;
const RATING_MIGRATION_KEY = "rating-identity-migration:v1";
const RATING_VOTE_PREFIX = "rating:v2:item:";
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
  const name = readShopNickname(html) || title;
  return {
    ...(name ? {} : { fallbackName: true }),
    shopName: name || new URL(shopUrl).hostname.split(".")[0],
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
        fallbackName: true,
        debug: `metadata HTTP ${response.status}`,
      };
    }
    // 別のホストへ転送されたページは、このショップの情報として扱わない
    if (response.url && new URL(response.url).hostname !== new URL(shopUrl).hostname)
      return { shopName: new URL(shopUrl).hostname.split(".")[0], thumbnailUrl: "",
        fallbackName: true, debug: "metadata redirected" };
    return parseMetadata(await response.text(), shopUrl);
  } catch (e) {
    console.error("BOOTH metadata failed", shopUrl, String(e && e.message || e));
    return {
      shopName: new URL(shopUrl).hostname.split(".")[0],
      thumbnailUrl: "",
      fallbackName: true,
      debug: `metadata ${String(e && e.message || e)}`,
    };
  }
}

// 店名の形式確認。おかしい値は空文字にする
function cleanShopName(value) {
  if (typeof value !== "string") return "";
  const name = value.trim();
  return name.length <= 100 &&
    !/[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/.test(name) ? name : "";
}

// 空欄だけを埋める。すでにある店名と画像は変えない
function fillShopInfo(shop, info) {
  let changed = false;
  for (const key of ["shopName", "thumbnailUrl"]) {
    if (info?.[key] && !shop[key]) {
      shop[key] = info[key];
      changed = true;
    }
  }
  return changed;
}

export function registerShop(document, shopUrl, name, info, now, userId, anonymous = false) {
  if (!document || document.version !== 1 || !Array.isArray(document.shops))
    throw new Error("Unsupported registry format");
  let shop = document.shops.find(s => normalizeShop(s.shopUrl) === shopUrl);
  if (!shop) {
    shop = { shopUrl, shopName: "", thumbnailUrl: "", ...info, firstRegisteredAt: now, lastRegisteredAt: now, registeredBy: [] };
    document.shops.push(shop);
  }
  if (!Array.isArray(shop.registeredBy)) throw new Error("Invalid registeredBy");
  let infoUpdated = fillShopInfo(shop, info);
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
  return fillShopInfo(shop, info);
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
    if (!/\.(?:jpe?g|png|gif|webp)$/i.test(url.pathname)) return null;
    return url.toString();
  } catch { return null; }
}

async function registeredShop(env, fetcher, shopUrl) {
  const document = await readGitHubDocument(env, fetcher, "shops.json");
  return document?.version === 1 && Array.isArray(document.shops) &&
    document.shops.some(shop => normalizeShop(shop?.shopUrl) === shopUrl);
}

async function ratingIdentityHash(userId) {
  return sha256Hex(`booth-rating-identity:v1\n${userId}`);
}

function ratingVoteKey(identityHash, itemId, kind, variation) {
  return `${RATING_VOTE_PREFIX}${itemId}:${kind}:${variation || "-"}:${identityHash}`;
}

function parseRatingVoteKey(value) {
  const match = /^rating:v2:item:(\d{1,20}):(purchase|gift):(-|\d{1,20}):([0-9a-f]{64})$/.exec(value);
  if (!match || (match[2] === "gift" && match[3] !== "-")) return null;
  return {
    itemId: match[1],
    kind: match[2],
    variation: match[3] === "-" ? null : match[3],
    identityHash: match[4],
  };
}

function parseRatingVote(value, raw) {
  const key = parseRatingVoteKey(value);
  if (!key || typeof raw !== "string") throw new Error("Invalid stored rating");
  let record;
  try { record = JSON.parse(raw); } catch { throw new Error("Invalid stored rating"); }
  const shopUrl = normalizeShop(record?.shopUrl);
  if (!Number.isInteger(record?.stars) || record.stars < 1 || record.stars > 5 ||
      !shopUrl || shopUrl !== record.shopUrl ||
      !Number.isSafeInteger(record.updatedAt) || record.updatedAt <= 0)
    throw new Error("Invalid stored rating");
  return {...key, id:value, shopUrl, stars:record.stars, updatedAt:record.updatedAt};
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

function adminTokenConfigured(env) {
  return typeof env.ADMIN_TOKEN === "string" && env.ADMIN_TOKEN.length >= 32;
}

function adminAuthorized(request, env) {
  const header = request.headers.get("Authorization") || "";
  const match = /^Basic ([A-Za-z0-9+/]+={0,2})$/.exec(header);
  if (!match) return false;
  try {
    const credentials = atob(match[1]);
    const separator = credentials.indexOf(":");
    return separator > 0 && credentials.slice(0, separator) === "admin" &&
      constantTimeEqual(credentials.slice(separator + 1), env.ADMIN_TOKEN);
  } catch { return false; }
}

function adminUnauthorized(env) {
  if (!adminTokenConfigured(env))
    return reply("ERROR: admin is not configured", 503);
  return new Response("管理者認証が必要です。\n", {
    status: 401,
    headers: {
      ...responseHeaders(),
      "WWW-Authenticate": 'Basic realm="VRC BOOTH rating administration", charset="UTF-8"',
    },
  });
}

function adminPage() {
  const html = `<!doctype html>
<html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>管理 | VRC BOOTH shop</title>
<style>
body{font:16px system-ui,sans-serif;max-width:1000px;margin:2rem auto;padding:0 1rem;color:#111;background:#fff}
h1{font-size:1.5rem}p{line-height:1.6}
button{padding:.45rem .9rem;cursor:pointer;color:#111;background:#fff;border:1px solid #111;border-radius:4px}
button:disabled{color:#999;border-color:#bbb;cursor:default}
input{padding:.45rem .6rem;color:#111;background:#fff;border:1px solid #111;border-radius:4px}
nav{display:flex;gap:.5rem;border-bottom:2px solid #111;padding-bottom:.75rem;margin-bottom:1rem}
nav button[aria-selected="true"]{color:#fff;background:#111}
.tools,.pager{display:flex;flex-wrap:wrap;gap:.75rem;align-items:center;margin:1rem 0}
table{border-collapse:collapse;width:100%;margin-top:1rem}th,td{padding:.55rem;border-bottom:1px solid #ccc;text-align:left}
#shop-table>thead th:last-child,#shop-table>tbody>tr>td:last-child{text-align:right;width:6em;white-space:nowrap}
#shop-table td{overflow-wrap:anywhere}
#shop-table tr.people>td{text-align:left;white-space:normal;background:#f4f4f4}
.person{display:flex;flex-wrap:wrap;gap:.75rem;align-items:center;justify-content:space-between;padding:.35rem 0}
code{font-size:.85em}a{color:#111}.actions{white-space:nowrap}
#status,#shop-status,#ban-status,#limit-status{min-height:1.5em;color:#555}.danger{font-weight:bold}
</style>
<h1>VRC BOOTH shop 管理</h1>
<nav role="tablist">
<button id="tab-shops" type="button" role="tab" aria-selected="true" aria-controls="shops">登録ショップ</button>
<button id="tab-ratings" type="button" role="tab" aria-selected="false" aria-controls="ratings">評価管理</button>
<button id="tab-bans" type="button" role="tab" aria-selected="false" aria-controls="bans">アクセス禁止</button>
<button id="tab-limits" type="button" role="tab" aria-selected="false" aria-controls="limits">制限解除</button>
</nav>
<section id="ratings" role="tabpanel" aria-labelledby="tab-ratings" hidden>
<p>VRChat本人確認済みアカウントに紐付いた評価のみを表示します。アカウントIDや表示名は保存せず、照合用ハッシュだけを表示します。</p>
<section id="legacy" hidden>
<p class="danger">旧評価は匿名集計のため、個別に確認・削除できません。移行を開始するには既存評価と旧投票記録をリセットします。</p>
<button id="reset" type="button">旧評価をリセットして開始</button>
</section>
<p><button id="backup" type="button">バックアップをダウンロード</button></p>
<p id="status" role="status" aria-live="polite">読み込み中...</p>
<table><thead><tr><th>商品</th><th>種類</th><th>点数</th><th>照合ID（ハッシュ）</th><th>更新日時</th><th></th></tr></thead><tbody id="rows"></tbody></table>
<button id="next" type="button" hidden>次の評価</button>
</section>
<section id="bans" role="tabpanel" aria-labelledby="tab-bans" hidden>
<p>禁止を解除すると、再び登録と評価ができます。削除した登録と評価は戻りません。</p>
<p id="ban-status" role="status" aria-live="polite">読み込み中...</p>
<table><thead><tr><th>名前</th><th>禁止日</th><th></th></tr></thead><tbody id="ban-rows"></tbody></table>
</section>
<section id="limits" role="tabpanel" aria-labelledby="tab-limits" hidden>
<p>追加したアカウントは、本人確認（合言葉）の後のショップ登録で回数制限がかかりません。評価と匿名設定の制限、アクセス禁止は変わりません。コードで固定している管理者本人の例外は、この一覧には出ません。</p>
<form id="limit-form" class="tools">
<input id="limit-id" type="text" placeholder="usr_ で始まるuserID" aria-label="VRChatのuserID" size="44" autocomplete="off" spellcheck="false" required>
<button id="limit-add" type="submit">追加</button>
</form>
<p id="limit-status" role="status" aria-live="polite">読み込み中...</p>
<table><thead><tr><th>名前・userID</th><th>追加日</th><th></th></tr></thead><tbody id="limit-rows"></tbody></table>
</section>
<section id="shops" role="tabpanel" aria-labelledby="tab-shops">
<div class="tools">
<input id="shop-search" type="search" placeholder="ショップ名・URLで検索" aria-label="ショップ名・URLで検索">
<button id="shop-reload" type="button">再読み込み</button>
<button id="shop-backup" type="button">登録ショップのバックアップをダウンロード</button>
</div>
<p id="shop-status" role="status" aria-live="polite">読み込み中...</p>
<table id="shop-table"><thead><tr><th>ショップ名</th><th>登録者数</th></tr></thead><tbody id="shop-rows"></tbody></table>
<div class="pager"><button id="shop-prev" type="button" disabled>前の50件</button><span id="shop-page"></span><button id="shop-following" type="button" disabled>次の50件</button></div>
</section>
<script>
let cursor=null;
const status=document.querySelector('#status');
const rows=document.querySelector('#rows');
const next=document.querySelector('#next');
function download(result){
 const link=document.createElement('a');
 link.href=URL.createObjectURL(new Blob([JSON.stringify(result.backup,null,2)],{type:'application/json'}));
 link.download=result.backupKey.replace(/:/g,'-')+'.json';link.click();
}
function addCell(row,value){const cell=document.createElement('td');cell.textContent=value;row.append(cell);return cell}
async function load(reset){
 if(reset)cursor=null;
 status.textContent='読み込み中...';
 rows.replaceChildren();
 try{
  const url='/admin/ratings'+(cursor?'?cursor='+encodeURIComponent(cursor):'');
  const response=await fetch(url,{cache:'no-store'});
  if(!response.ok)throw new Error('HTTP '+response.status);
  const result=await response.json();
  document.querySelector('#legacy').hidden=result.migrationComplete;
  for(const rating of result.ratings){
   const row=document.createElement('tr');
   const itemCell=addCell(row,'');
   const link=document.createElement('a');
   link.href=rating.itemUrl;link.textContent=rating.itemId;link.target='_blank';link.rel='noopener noreferrer';
   itemCell.append(link);
   addCell(row,rating.kind==='gift'?'ギフト':('購入'+(rating.variation?'（種類 '+rating.variation+'）':'')));
   addCell(row,String(rating.stars));
   addCell(row,rating.identityHash.slice(0,12));
   addCell(row,new Date(rating.updatedAt).toLocaleString());
   const action=addCell(row,'');action.className='actions';
   const button=document.createElement('button');button.type='button';button.textContent='この評価を削除';
   button.addEventListener('click',async()=>{
    if(!confirm('この評価を集計から削除しますか？'))return;
    button.disabled=true;
    try{
     const removed=await fetch('/admin/ratings/delete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:rating.id})});
     if(!removed.ok)throw new Error('HTTP '+removed.status);
     await load(false);
    }catch(error){status.textContent='削除できませんでした: '+error.message;button.disabled=false}
   });
   action.append(button);rows.append(row);
  }
  cursor=result.cursor||null;next.hidden=!cursor;
  status.textContent=result.migrationComplete?('表示中: '+result.ratings.length+' 件'):'旧評価のリセットが必要です';
 }catch(error){status.textContent='読み込めませんでした: '+error.message}
}
document.querySelector('#backup').addEventListener('click',async()=>{
 try{
  const response=await fetch('/admin/ratings/backup',{method:'POST'});
  if(!response.ok)throw new Error('HTTP '+response.status);
  download(await response.json());status.textContent='バックアップを保存しました';
 }catch(error){status.textContent='バックアップできませんでした: '+error.message}
});
document.querySelector('#reset').addEventListener('click',async()=>{
 if(!confirm('現在の匿名評価をすべてリセットします。この操作は取り消せません。'))return;
 const button=document.querySelector('#reset');button.disabled=true;
 try{
  const response=await fetch('/admin/ratings/reset',{method:'POST'});
  if(!response.ok)throw new Error('HTTP '+response.status);
  download(await response.json());
  await load(true);
 }catch(error){status.textContent='リセットできませんでした: '+error.message;button.disabled=false}
});
next.addEventListener('click',()=>load(false));
load(true);
{
 const search=document.querySelector('#shop-search');
 const shopStatus=document.querySelector('#shop-status');
 const body=document.querySelector('#shop-rows');
 let shops=[],page=0;
 const opened=new Set();
 const previous=document.querySelector('#shop-prev');
 const following=document.querySelector('#shop-following');
 const fold=value=>value.normalize('NFKC').toLowerCase();
 const day=value=>Date.parse(value)?new Date(value).toLocaleDateString('ja-JP'):'不明';
 function profile(id,name){
  const link=document.createElement('a');
  link.href='https://vrchat.com/home/user/'+encodeURIComponent(id);
  link.textContent=name||id;link.target='_blank';link.rel='noopener noreferrer';
  return link;
 }
 function person(who){
  const line=document.createElement('div');line.className='person';
  const name=who.id?profile(who.id,who.name):document.createElement('span');
  if(!who.id)name.textContent=who.name||'（名前なし）';
  const date=document.createElement('span');
  date.textContent='登録日: '+day(who.at)+(who.anonymous?'（匿名登録）':'');
  line.append(name,date);
  if(who.id){
   const button=document.createElement('button');button.type='button';button.textContent='アクセス禁止';
   button.addEventListener('click',()=>ban(who,button));
   line.append(button);
  }else{
   const note=document.createElement('span');note.textContent='IDがないため禁止できません';
   line.append(note);
  }
  return line;
 }
 async function ban(who,button){
  if(!confirm((who.name||who.id)+' をアクセス禁止にします。\\nこの人の登録と評価をすべて削除し、登録者が0人になるショップは一覧から消えます。\\n実行前にバックアップを保存します。'))return;
  button.disabled=true;shopStatus.textContent='処理中...';
  let message;
  try{
   const response=await fetch('/admin/bans/add',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({userId:who.id})});
   const result=await response.json();
   if(result.backup)download(result);
   message=response.ok
    ?'禁止しました（登録 '+result.registrations+' 件、評価 '+result.ratings+' 件、ショップ '+result.removedShops+' 件を削除）'
    :result.backup?'禁止しましたが削除が完了していません。もう一度実行してください':'禁止できませんでした。何も削除していません';
  }catch(error){message='結果を確認できませんでした。アクセス禁止タブを確認してください'}
  await loadShops();await loadBans();await load(true);
  shopStatus.textContent=message;
 }
 async function loadBans(){
  const banStatus=document.querySelector('#ban-status'),list=document.querySelector('#ban-rows');
  try{
   const response=await fetch('/admin/bans',{cache:'no-store'});
   if(!response.ok)throw new Error('HTTP '+response.status);
   const {bans}=await response.json();
   list.replaceChildren(...bans.map(entry=>{
    const row=document.createElement('tr');
    addCell(row,'').append(profile(entry.userId,entry.name));
    addCell(row,day(entry.bannedAt));
    const button=document.createElement('button');button.type='button';button.textContent='禁止を解除';
    button.addEventListener('click',async()=>{
     if(!confirm((entry.name||entry.userId)+' の禁止を解除しますか？'))return;
     button.disabled=true;
     try{
      const removed=await fetch('/admin/bans/remove',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({userId:entry.userId})});
      if(!removed.ok)throw new Error('HTTP '+removed.status);
      await loadBans();
     }catch(error){banStatus.textContent='解除できませんでした: '+error.message;button.disabled=false}
    });
    addCell(row,'').append(button);
    return row;
   }));
   banStatus.textContent='禁止中: '+bans.length+' 人';
  }catch(error){list.replaceChildren();banStatus.textContent='読み込めませんでした: '+error.message}
 }
 const limitStatus=document.querySelector('#limit-status');
 async function loadLimits(done){
  const list=document.querySelector('#limit-rows');
  try{
   const response=await fetch('/admin/limits',{cache:'no-store'});
   if(!response.ok)throw new Error('HTTP '+response.status);
   const {limits}=await response.json();
   list.replaceChildren(...limits.map(entry=>{
    const row=document.createElement('tr');
    const who=addCell(row,'');
    who.append(profile(entry.userId,entry.name));
    if(entry.name){const id=document.createElement('code');id.textContent=entry.userId;who.append(document.createElement('br'),id)}
    addCell(row,day(entry.addedAt));
    const button=document.createElement('button');button.type='button';button.textContent='解除をやめる';
    button.addEventListener('click',async()=>{
     if(!confirm((entry.name||entry.userId)+' の登録回数を、また制限しますか？'))return;
     button.disabled=true;
     try{
      const removed=await fetch('/admin/limits/remove',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({userId:entry.userId})});
      if(!removed.ok)throw new Error('HTTP '+removed.status);
      await loadLimits('また制限するようにしました');
     }catch(error){limitStatus.textContent='変更できませんでした: '+error.message;button.disabled=false}
    });
    addCell(row,'').append(button);
    return row;
   }));
   limitStatus.textContent=(done?done+'。':'')+'制限解除中: '+limits.length+' 人';
  }catch(error){list.replaceChildren();limitStatus.textContent='読み込めませんでした: '+error.message}
 }
 document.querySelector('#limit-form').addEventListener('submit',async event=>{
  event.preventDefault();
  const input=document.querySelector('#limit-id'),button=document.querySelector('#limit-add');
  button.disabled=true;limitStatus.textContent='処理中...';
  try{
   const response=await fetch('/admin/limits/add',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({userId:input.value.trim()})});
   if(response.status===400)throw new Error('userIDの形式を確認してください');
   if(!response.ok)throw new Error('HTTP '+response.status);
   input.value='';
   await loadLimits('追加しました');
  }catch(error){limitStatus.textContent='追加できませんでした: '+error.message}
  finally{button.disabled=false}
 });
 function draw(){
  const word=fold(search.value.trim());
  const found=shops.filter(shop=>fold(shop.name+' '+shop.url).includes(word));
  const pages=Math.max(1,Math.ceil(found.length/50));
  page=Math.min(page,pages-1);
  body.replaceChildren(...found.slice(page*50,(page+1)*50).map(shop=>{
   const row=document.createElement('tr');
   const label=shop.name||(shop.linkable?new URL(shop.url).hostname.split('.')[0]:'（名前なし）');
   const nameCell=addCell(row,shop.linkable?'':label);
   if(shop.linkable){
    const link=document.createElement('a');
    link.href=shop.url;link.textContent=label;link.target='_blank';link.rel='noopener noreferrer';
    nameCell.append(link);
   }
   const toggle=document.createElement('button');toggle.type='button';
   const open=opened.has(shop.url);
   toggle.textContent=shop.count+'人 '+(open?'▲':'▼');
   toggle.setAttribute('aria-expanded',String(open));
   toggle.addEventListener('click',()=>{open?opened.delete(shop.url):opened.add(shop.url);draw()});
   addCell(row,'').append(toggle);
   if(!open)return [row];
   const detail=document.createElement('tr');detail.className='people';
   const cell=addCell(detail,'');cell.colSpan=2;
   cell.append(...shop.registrants.map(person));
   if(!shop.registrants.length)cell.textContent='登録者はいません';
   return [row,detail];
  }).flat());
  shopStatus.textContent='該当: '+found.length+' / 全 '+shops.length+' 件';
  document.querySelector('#shop-page').textContent=(page+1)+' / '+pages+' ページ';
  previous.disabled=page===0;following.disabled=page>=pages-1;
 }
 async function loadShops(){
  shopStatus.textContent='読み込み中...';
  try{
   const response=await fetch('/admin/shops',{cache:'no-store'});
   if(!response.ok)throw new Error('HTTP '+response.status);
   shops=(await response.json()).shops.sort((a,b)=>(Date.parse(b.registeredAt)||0)-(Date.parse(a.registeredAt)||0));
   draw();
  }catch(error){shops=[];draw();shopStatus.textContent='読み込めませんでした: '+error.message}
 }
 search.addEventListener('input',()=>{page=0;draw()});
 previous.addEventListener('click',()=>{page--;draw()});
 following.addEventListener('click',()=>{page++;draw()});
 document.querySelector('#shop-reload').addEventListener('click',loadShops);
 document.querySelector('#shop-backup').addEventListener('click',async()=>{
  try{
   const response=await fetch('/admin/shops/backup',{cache:'no-store'});
   if(!response.ok)throw new Error('HTTP '+response.status);
   const link=document.createElement('a');
   link.href=URL.createObjectURL(await response.blob());
   link.download='shops-backup-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json';link.click();
   shopStatus.textContent='バックアップを保存しました';
  }catch(error){shopStatus.textContent='バックアップできませんでした: '+error.message}
 });
 for(const name of ['shops','ratings','bans','limits'])document.querySelector('#tab-'+name).addEventListener('click',()=>{
  for(const other of ['shops','ratings','bans','limits']){
   document.querySelector('#'+other).hidden=other!==name;
   document.querySelector('#tab-'+other).setAttribute('aria-selected',String(other===name));
  }
 });
 loadShops();
 loadBans();
 loadLimits();
}
</script></html>`;
  return new Response(html, {
    status: 200,
    headers: {
      ...responseHeaders("text/html; charset=utf-8"),
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function adminRatingList(request, env) {
  if (!env.RATE_LIMIT_KV?.list)
    return replyJson({ error:"admin rating storage unavailable" }, 503);
  const cursor = new URL(request.url).searchParams.get("cursor");
  if (cursor && cursor.length > 2048) return replyJson({ error:"invalid cursor" }, 400);
  try {
    const options = { prefix:RATING_VOTE_PREFIX, limit:100 };
    if (cursor) options.cursor = cursor;
    const page = await env.RATE_LIMIT_KV.list(options);
    const ratings = [];
    for (const key of page.keys || []) {
      const raw = await env.RATE_LIMIT_KV.get(key.name);
      if (raw === null) continue;
      const record = parseRatingVote(key.name, raw);
      ratings.push({
        id:record.id,
        itemId:record.itemId,
        itemUrl:record.shopUrl + "items/" + record.itemId,
        kind:record.kind,
        variation:record.variation,
        identityHash:record.identityHash,
        stars:record.stars,
        updatedAt:record.updatedAt,
      });
    }
    return replyJson({
      ratings,
      cursor:page.list_complete ? null : page.cursor || null,
      migrationComplete:await env.RATE_LIMIT_KV.get(RATING_MIGRATION_KEY) === "complete",
    });
  } catch {
    return replyJson({ error:"could not list ratings" }, 503);
  }
}

async function adminDeleteRating(request, env, fetcher) {
  const body = await readJsonBody(request);
  if (typeof body?.id !== "string" || body.id.length > 200 || !parseRatingVoteKey(body.id))
    return replyJson({ error:"invalid rating ID" }, 400);
  if (await env.RATE_LIMIT_KV.get(RATING_MIGRATION_KEY) !== "complete")
    return replyJson({ error:"rating migration is pending" }, 409);
  try {
    const removed = await serializeRating(body.id, async () => {
      const raw = await env.RATE_LIMIT_KV.get(body.id);
      if (raw === null) return false;
      const record = parseRatingVote(body.id, raw);
      const item = normalizeItem(record.shopUrl + "items/" + record.itemId);
      if (!item) throw new Error("Invalid stored shop");
      await writeRegistry(env, fetcher, document =>
        removeRating(document, item, record.kind, record.stars, record.variation),
      "items.json", { version:2, items:{} });
      await env.RATE_LIMIT_KV.delete(body.id);
      return true;
    });
    return replyJson({ ok:true, removed });
  } catch {
    return replyJson({ error:"could not delete rating" }, 503);
  }
}

// 管理画面の登録ショップ一覧。読み取り専用で、shops.json は書き換えない
async function adminShopList(env, fetcher) {
  try {
    const document = await readGitHubDocument(env, fetcher, "shops.json");
    if (document?.version !== 1 || !Array.isArray(document.shops)) throw new Error("Unsupported registry format");
    const shops = document.shops.map(shop => {
      const url = normalizeShop(shop?.shopUrl);
      const registrants = Array.isArray(shop?.registeredBy) ? shop.registeredBy : [];
      // 登録日は最初の登録日時。ない場合は登録者の日時のうち最も古いもの
      const registeredAt = [shop?.firstRegisteredAt, ...registrants.map(r => r?.at), shop?.lastRegisteredAt]
        .find(value => !Number.isNaN(Date.parse(value))) ?? null;
      return {
        name: typeof shop?.shopName === "string" ? shop.shopName.trim() : "",
        url: url || String(shop?.shopUrl ?? ""),
        linkable: !!url,
        count: registrants.length,
        registrants: registrants.map(r => ({
          name: typeof r?.name === "string" ? r.name : "",
          id: normalizeUserId(r?.id) || null,
          at: typeof r?.at === "string" ? r.at : null,
          anonymous: r?.anonymous === true,
        })),
        registeredAt,
      };
    });
    return replyJson({ shops });
  } catch {
    return replyJson({ error:"could not list shops" }, 503);
  }
}

// 登録ショップの控え。shops.json の中身をそのまま返し、書き換えない
async function adminShopBackup(env, fetcher) {
  try {
    return replyJson(await readGitHubDocument(env, fetcher, "shops.json"));
  } catch {
    return replyJson({ error:"could not back up shops" }, 503);
  }
}

// ---- アクセス禁止 ----
const BAN_PREFIX = "ban:";
const BANNED_MESSAGE = "ERROR: this account is banned";

async function isBanned(env, userId) {
  return !!await env.RATE_LIMIT_KV?.get(BAN_PREFIX + userId);
}

async function adminBanList(env) {
  try {
    const bans = [];
    for (const key of await env.RATE_LIMIT_KV.ownedKeys(BAN_PREFIX)) {
      const raw = await env.RATE_LIMIT_KV.get(key);
      if (raw) bans.push(JSON.parse(raw));
    }
    bans.sort((a, b) => String(b.bannedAt).localeCompare(String(a.bannedAt)));
    return replyJson({ bans });
  } catch { return replyJson({ error:"could not list bans" }, 503); }
}

// 順番: 控えを保存 → 禁止を記録 → 評価を削除 → 登録を削除。
// 途中で失敗しても禁止は残り、登録者として表示されている間はもう一度実行できる
async function adminBan(request, env, fetcher) {
  const userId = normalizeUserId((await readJsonBody(request))?.userId);
  if (!userId) return replyJson({ error:"invalid user ID" }, 400);
  try {
    const registry = await readGitHubDocument(env, fetcher, "shops.json");
    if (registry?.version !== 1 || !Array.isArray(registry.shops)) throw new Error("Unsupported registry format");
    const suffix = ":" + await ratingIdentityHash(userId);
    const votes = [];
    for (const key of await env.RATE_LIMIT_KV.ownedKeys(RATING_VOTE_PREFIX)) {
      if (!key.endsWith(suffix)) continue;
      const raw = await env.RATE_LIMIT_KV.get(key);
      if (raw !== null) votes.push({ key, raw, record: parseRatingVote(key, raw) });
    }
    const { endpoint, branch, headers } = githubFileConfig(env, "items.json");
    const response = await fetcher(`${endpoint}?ref=${encodeURIComponent(branch)}`, { headers, cache: "no-store" });
    if (!response.ok && response.status !== 404) throw new Error("Items read failed");
    const items = response.status === 404 ? null : JSON.parse(decode((await response.json()).content));

    const createdAt = new Date().toISOString();
    const backup = { createdAt, userId, shops: registry, items,
      records: Object.fromEntries(votes.map(vote => [vote.key, vote.raw])) };
    const backupKey = `backup:ban:${createdAt}`;
    await env.RATE_LIMIT_KV.put(backupKey, JSON.stringify(backup)); // 控えを保存できなければ何も変えない

    const name = registry.shops.flatMap(shop => shop.registeredBy || [])
      .filter(r => r?.id === userId).at(-1)?.name || "";
    await env.RATE_LIMIT_KV.put(BAN_PREFIX + userId, JSON.stringify({ userId, name, bannedAt: createdAt }));

    try {
      if (votes.length) {
        await writeRegistry(env, fetcher, document => {
          let changed = false;
          for (const { record } of votes) {
            const item = normalizeItem(record.shopUrl + "items/" + record.itemId);
            if (!item) throw new Error("Invalid stored shop");
            changed = removeRating(document, item, record.kind, record.stars, record.variation) || changed;
          }
          return changed;
        }, "items.json", { version:2, items:{} });
        for (const { key } of votes) await env.RATE_LIMIT_KV.delete(key);
      }
      let registrations = 0, removedShops = 0;
      await writeRegistry(env, fetcher, document => {
        if (document?.version !== 1 || !Array.isArray(document.shops)) throw new Error("Unsupported registry format");
        registrations = 0;
        removedShops = 0;
        document.shops = document.shops.filter(shop => {
          if (!Array.isArray(shop.registeredBy)) return true;
          const others = shop.registeredBy.filter(r => r?.id !== userId);
          const removed = shop.registeredBy.length - others.length;
          if (!removed) return true; // もともと0人のショップは残す
          registrations += removed;
          shop.registeredBy = others;
          if (others.length) return true;
          removedShops++;
          return false;
        });
        return registrations > 0;
      });
      return replyJson({ ok:true, backupKey, backup, registrations, removedShops, ratings: votes.length });
    } catch {
      return replyJson({ error:"banned, but deletion did not finish", backupKey, backup }, 503);
    }
  } catch { return replyJson({ error:"could not ban; nothing was deleted" }, 503); }
}

async function adminUnban(request, env) {
  const userId = normalizeUserId((await readJsonBody(request))?.userId);
  if (!userId) return replyJson({ error:"invalid user ID" }, 400);
  try {
    await env.RATE_LIMIT_KV.delete(BAN_PREFIX + userId);
    return replyJson({ ok:true });
  } catch { return replyJson({ error:"could not unban" }, 503); }
}

// 管理画面で追加した、ショップ登録の回数制限を外すアカウント
const UNLIMITED_PREFIX = "unlimited:";

async function adminLimitList(env) {
  try {
    const limits = [];
    for (const key of await env.RATE_LIMIT_KV.ownedKeys(UNLIMITED_PREFIX)) {
      const raw = await env.RATE_LIMIT_KV.get(key);
      if (raw) limits.push(JSON.parse(raw));
    }
    limits.sort((a, b) => String(b.addedAt).localeCompare(String(a.addedAt)));
    return replyJson({ limits });
  } catch { return replyJson({ error:"could not list accounts" }, 503); }
}

async function adminLimitAdd(request, env, fetcher) {
  const userId = normalizeUserId((await readJsonBody(request))?.userId);
  if (!userId) return replyJson({ error:"invalid user ID" }, 400);
  // 名前は一覧の見出し用。登録がない人や、読めないときは空欄にする
  let name = "";
  try {
    const registry = await readGitHubDocument(env, fetcher, "shops.json");
    name = registry.shops.flatMap(shop => shop.registeredBy || [])
      .filter(r => r?.id === userId).at(-1)?.name || "";
  } catch {}
  try {
    await env.RATE_LIMIT_KV.put(UNLIMITED_PREFIX + userId,
      JSON.stringify({ userId, name, addedAt: new Date().toISOString() }));
    return replyJson({ ok:true });
  } catch { return replyJson({ error:"could not add" }, 503); }
}

async function adminLimitRemove(request, env) {
  const userId = normalizeUserId((await readJsonBody(request))?.userId);
  if (!userId) return replyJson({ error:"invalid user ID" }, 400);
  try {
    await env.RATE_LIMIT_KV.delete(UNLIMITED_PREFIX + userId);
    return replyJson({ ok:true });
  } catch { return replyJson({ error:"could not remove" }, 503); }
}

// リセット前や手動で取る控え。公開リポジトリには置かず、KVとダウンロードに残す
async function createBackup(env, fetcher) {
  const { endpoint, branch, headers } = githubFileConfig(env, "items.json");
  const response = await fetcher(`${endpoint}?ref=${encodeURIComponent(branch)}`,
    { headers, cache: "no-store" });
  if (!response.ok && response.status !== 404) throw new Error("Items read failed");
  const items = response.status === 404 ? null : JSON.parse(decode((await response.json()).content));
  const records = {};
  for (const prefix of ["vote:", RATING_VOTE_PREFIX]) {
    let cursor;
    do {
      const page = await env.RATE_LIMIT_KV.list({ prefix, limit: 1000, ...(cursor ? { cursor } : {}) });
      for (const { name } of page.keys || []) {
        const value = await env.RATE_LIMIT_KV.get(name);
        if (value !== null) records[name] = value;
      }
      cursor = page.list_complete ? null : page.cursor;
      if (!page.list_complete && !cursor) throw new Error("Incomplete rating key list");
    } while (cursor);
  }
  const backup = { createdAt: new Date().toISOString(), items, records };
  const backupKey = `backup:${backup.createdAt}`;
  await env.RATE_LIMIT_KV.put(backupKey, JSON.stringify(backup));
  return { backupKey, backup };
}

async function adminBackup(env, fetcher) {
  if (!env.RATE_LIMIT_KV?.list) return replyJson({ error:"rating storage unavailable" }, 503);
  try { return replyJson({ ok:true, ...await createBackup(env, fetcher) }); }
  catch { return replyJson({ error:"could not create backup" }, 503); }
}

async function resetLegacyRatings(env, fetcher) {
  if (!env.RATE_LIMIT_KV?.list || !env.RATE_LIMIT_KV?.delete)
    return replyJson({ error:"rating storage unavailable" }, 503);
  if (await env.RATE_LIMIT_KV.get(RATING_MIGRATION_KEY) === "complete")
    return replyJson({ error:"rating migration already completed" }, 409);
  try {
    const saved = await createBackup(env, fetcher); // 控えを保存できなければ消さない
    await writeRegistry(env, fetcher, document => {
      document.version = 2;
      document.items = {};
      return true;
    }, "items.json", { version:2, items:{} });
    let cursor;
    do {
      const options = { prefix:"vote:", limit:1000 };
      if (cursor) options.cursor = cursor;
      const page = await env.RATE_LIMIT_KV.list(options);
      await Promise.all((page.keys || []).map(key => env.RATE_LIMIT_KV.delete(key.name)));
      cursor = page.list_complete ? null : page.cursor;
      if (!page.list_complete && !cursor) throw new Error("Incomplete rating key list");
    } while (cursor);
    await env.RATE_LIMIT_KV.put(RATING_MIGRATION_KEY, "complete");
    return replyJson({ ok:true, ...saved });
  } catch {
    return replyJson({ error:"could not reset legacy ratings" }, 503);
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

// ショップ登録の回数制限を受けないVRChat userID（秘密情報ではない）
const UNLIMITED_REGISTRATION_USER_ID = "usr_4fc7525d-2239-4eef-a0ce-fe0aeb2108e1";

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
    if (await isBanned(env, userId)) return reply(BANNED_MESSAGE, 403);
  } catch {
    return reply("ERROR: registration credential check failed", 503);
  }
  // 合言葉の確認とアクセス禁止の判定を通った後に限り、対象IDは登録回数を数えない
  let unlimited = userId === UNLIMITED_REGISTRATION_USER_ID;
  try {
    unlimited ||= !!await env.RATE_LIMIT_KV.get(UNLIMITED_PREFIX + userId);
  } catch { /* 読めないときは通常どおり制限する */ }
  if (!unlimited) {
    const rl = await checkRateLimit(request, env, userId);
    if (!rl.ok) return reply(rl.message, rl.status);
  }
  const rank = await checkTrustRank(env, name, userId, fetcher);
  if (!rank.ok) return reply(rank.message, rank.status);
  try {
    // BOOTHを読むのは、新しいショップか空欄があるときだけ
    const registry = await readGitHubDocument(env, fetcher, "shops.json");
    const known = registry?.shops?.find(s => normalizeShop(s?.shopUrl) === shop);
    let info = {}, debug;
    if (!known?.shopName || !known?.thumbnailUrl) {
      const fetched = await metadata(shop, fetcher);
      debug = fetched.debug;
      info = {
        shopName: fetched.fallbackName ? "" : cleanShopName(fetched.shopName),
        thumbnailUrl: normalizeThumbnail(fetched.thumbnailUrl) || "",
      };
    }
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
    if (await isBanned(env, userId)) return reply(BANNED_MESSAGE, 403);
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

function forwardToLedger(request, env) {
  const binding = env.VERIFICATION_CHALLENGES;
  if (!binding) return reply("ERROR: rating storage is not configured", 503);
  return binding.get(binding.idFromName("ratings")).fetch(request);
}

// 既存のDurable Objectバインディングを使うため、クラス名は変えない
export class VerificationChallengeStore extends ChallengeStore {
  constructor(state, env, fetcher = (...args) => fetch(...args)) {
    super(state);
    this.fetcher = fetcher;
    this.enqueue = createQueue();
    this.ledgerEnv = env?.RATE_LIMIT_KV
      ? { ...env, RATE_LIMIT_KV: consistentKv(env.RATE_LIMIT_KV, state.storage), RATING_SERIALIZED: true }
      : { ...env, RATING_SERIALIZED: true };
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (["/rate", "/register", "/anonymous"].includes(path) || path.startsWith("/admin/")) {
      // 外部サイトの応答がないときに列が止まらないようにする（GitHubへの書き込みは中断しない）
      const fetcher = (url, init = {}) => String(url).startsWith("https://api.github.com/")
        ? this.fetcher(url, init)
        : this.fetcher(url, { signal: AbortSignal.timeout(15000), ...init });
      return this.enqueue(() => handle(request, this.ledgerEnv, fetcher));
    }
    return super.fetch(request);
  }
}

export async function handle(request, env, fetcher = fetch) {
  // Cloudflareは第3引数にExecutionContextを渡すため、関数でなければfetchを使う
  if (typeof fetcher !== "function") fetcher = fetch;
  const url = new URL(request.url);
  if (request.method === "OPTIONS")
    return new Response(null, { status: 204, headers: responseHeaders() });
  if (url.pathname === "/admin" || url.pathname.startsWith("/admin/")) {
    if (!adminTokenConfigured(env)) return reply("ERROR: admin is not configured", 503);
    const failKey = `rl:admin:${request.headers.get("CF-Connecting-IP") || "unknown"}`;
    const failures = Number(await env.RATE_LIMIT_KV?.get(failKey)) || 0;
    if (failures >= 10) return reply("ERROR: too many attempts", 429);
    if (!adminAuthorized(request, env)) {
      if (request.headers.has("Authorization"))
        await env.RATE_LIMIT_KV?.put(failKey, String(failures + 1), { expirationTtl: 600 });
      return adminUnauthorized(env);
    }
    // ブラウザは認証情報を自動で付けるため、別サイトからの操作を拒否する
    if (request.method === "POST" && request.headers.get("Origin") !== url.origin)
      return reply("ERROR: cross-origin request", 403);
    if (/^\/admin\/(?:ratings|bans|limits)/.test(url.pathname) && !env.RATING_SERIALIZED)
      return forwardToLedger(request, env);
    if (url.pathname === "/admin") {
      if (request.method !== "GET") return reply("ERROR: GET required", 405);
      return adminPage();
    }
    if (url.pathname === "/admin/shops") {
      if (request.method !== "GET") return reply("ERROR: GET required", 405);
      return adminShopList(env, fetcher);
    }
    if (url.pathname === "/admin/shops/backup") {
      if (request.method !== "GET") return reply("ERROR: GET required", 405);
      return adminShopBackup(env, fetcher);
    }
    if (url.pathname === "/admin/bans") {
      if (request.method !== "GET") return reply("ERROR: GET required", 405);
      return adminBanList(env);
    }
    if (url.pathname === "/admin/bans/add") {
      if (request.method !== "POST") return reply("ERROR: POST required", 405);
      return adminBan(request, env, fetcher);
    }
    if (url.pathname === "/admin/bans/remove") {
      if (request.method !== "POST") return reply("ERROR: POST required", 405);
      return adminUnban(request, env);
    }
    if (url.pathname === "/admin/limits") {
      if (request.method !== "GET") return reply("ERROR: GET required", 405);
      return adminLimitList(env);
    }
    if (url.pathname === "/admin/limits/add") {
      if (request.method !== "POST") return reply("ERROR: POST required", 405);
      return adminLimitAdd(request, env, fetcher);
    }
    if (url.pathname === "/admin/limits/remove") {
      if (request.method !== "POST") return reply("ERROR: POST required", 405);
      return adminLimitRemove(request, env);
    }
    if (url.pathname === "/admin/ratings") {
      if (request.method !== "GET") return reply("ERROR: GET required", 405);
      return adminRatingList(request, env);
    }
    if (url.pathname === "/admin/ratings/delete") {
      if (request.method !== "POST") return reply("ERROR: POST required", 405);
      return adminDeleteRating(request, env, fetcher);
    }
    if (url.pathname === "/admin/ratings/backup") {
      if (request.method !== "POST") return reply("ERROR: POST required", 405);
      return adminBackup(env, fetcher);
    }
    if (url.pathname === "/admin/ratings/reset") {
      if (request.method !== "POST") return reply("ERROR: POST required", 405);
      return resetLegacyRatings(env, fetcher);
    }
    return reply("ERROR: not found", 404);
  }
  if (["/register", "/anonymous"].includes(url.pathname) && request.method === "POST" &&
      !env.RATING_SERIALIZED && env.VERIFICATION_CHALLENGES)
    return forwardToLedger(request, env);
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
    // BOOTHは読みに行かない。形式を確認して、空欄だけを埋める
    const body = await readJsonBody(request);
    const shop = normalizeShop(body?.shop);
    const rawName = body?.shopName ?? "";
    const shopName = cleanShopName(rawName);
    const thumbnailUrl = normalizeThumbnail(body?.thumbnail ?? "");
    if (!shop || typeof rawName !== "string" || (rawName.trim() && !shopName) ||
        thumbnailUrl === null || (!shopName && !thumbnailUrl))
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
    if (!env.RATING_SERIALIZED) return forwardToLedger(request, env);
    const body = await readJsonBody(request);
    const item = normalizeItem(body?.item);
    const stars = body?.stars;
    const kind = body?.kind;
    const action = body?.action || "submit";
    const variation = kind === "purchase" ? body?.variation ?? null : null;
    const userId = normalizeUserId(body?.userId);
    const secret = body?.secret;
    if (!item || !["submit", "delete"].includes(action) ||
        (action === "submit" && (!Number.isInteger(stars) || stars < 1 || stars > 5)) ||
        (action === "delete" && Object.hasOwn(body, "stars")) ||
        !["purchase", "gift"].includes(kind) ||
        !userId || !REGISTRATION_SECRET_PATTERN.test(secret || "") ||
        (variation !== null && !validVariation(variation)))
      return reply("ERROR: invalid item or stars", 400);
    if (!env.RATE_LIMIT_KV)
      return reply("現在書き込みを受け付けられません。レート制限用KVの設定を確認してください。", 503);
    if (await env.RATE_LIMIT_KV.get(RATING_MIGRATION_KEY) !== "complete")
      return reply("ERROR: rating migration is pending", 503);
    const credential = await checkRegistrationSecret(env, userId, secret);
    if (!credential.ok) return reply(credential.message, credential.status);
    if (await isBanned(env, userId)) return reply(BANNED_MESSAGE, 403);
    const rl = await checkRatingRateLimit(request, env, userId);
    if (!rl.ok) return reply(rl.message, rl.status);
    try {
      if (!await registeredShop(env, fetcher, item.shopUrl))
        return reply("ERROR: shop is not registered", 403);
      const identityHash = await ratingIdentityHash(userId);
      const voteKey = ratingVoteKey(identityHash, item.itemId, kind, variation);
      return await serializeRating(voteKey, async () => {
        const stored = await env.RATE_LIMIT_KV.get(voteKey);
        const previous = stored === null ? 0 : parseRatingVote(voteKey, stored).stars;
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
          await env.RATE_LIMIT_KV.put(voteKey, JSON.stringify({
            stars,
            shopUrl:item.shopUrl,
            updatedAt:Date.now(),
          }));
        }
        return reply(`OK ${previous}`, 200);
      });
    } catch { return reply("ERROR: rating failed", 503); }
  }
  if (request.method !== "GET") return reply("ERROR: GET required", 405);
  return reply("ERROR: not found", 404);
}
export default { fetch: handle };
