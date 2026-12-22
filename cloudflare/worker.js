const SESSION_DAYS = 30;
const PBKDF2_ITERATIONS = 100000;
const ALLOWED_ORIGINS = new Set(["https://faezefaraji12.github.io"]);

function response(data, status, origin) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": origin || "https://faezefaraji12.github.io",
      "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type,Authorization"
    }
  });
}
function b64(bytes) {
  let s = "";
  for (const x of new Uint8Array(bytes)) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function fromB64(s) {
  const x = s.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(x + "=".repeat((4 - x.length % 4) % 4));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
async function digest(text) {
  return b64(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}
async function passwordHash(password, salt, iterations) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: fromB64(salt), iterations, hash: "SHA-256" }, key, 256);
  return b64(bits);
}
function equal(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
function token() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return b64(bytes);
}
async function getAuth(db) {
  return db.prepare("SELECT salt,password_hash,iterations FROM auth WHERE id=1").first();
}
async function createSession(db) {
  const raw = token(), hash = await digest(raw), expires = Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400;
  await db.prepare("INSERT INTO sessions(token_hash,expires_at) VALUES(?,?)").bind(hash, expires).run();
  return { token: raw, expiresAt: expires };
}
async function authorized(request, db) {
  const header = request.headers.get("Authorization") || "";
  const raw = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!raw) return false;
  const hash = await digest(raw), now = Math.floor(Date.now() / 1000);
  const row = await db.prepare("SELECT token_hash FROM sessions WHERE token_hash=? AND expires_at>?").bind(hash, now).first();
  return !!row;
}
async function loadSnapshot(db) {
  let row = await db.prepare("SELECT value FROM app_state WHERE key='dashboard_records'").first();
  if (!row) {
    row = await db.prepare("SELECT value FROM app_state WHERE key='notion_snapshot'").first();
    if (!row) return null;
    // One-way, non-destructive migration: keep the original snapshot untouched.
    await db.prepare("INSERT OR IGNORE INTO app_state(key,value,updated_at) VALUES('dashboard_records',?,?)")
      .bind(row.value, Date.now()).run();
  }
  try { return JSON.parse(row.value); } catch (_) { return null; }
}
async function saveSnapshot(db, snapshot) {
  await db.prepare("INSERT INTO app_state(key,value,updated_at) VALUES('dashboard_records',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at")
    .bind(JSON.stringify(snapshot), Date.now()).run();
}
function textTitle(value) {
  return [{ type: "text", text: { content: String(value || "") }, plain_text: String(value || ""), href: null }];
}
function propText(page, name) {
  const p = page && page.properties && page.properties[name];
  if (!p) return "";
  const t = p.type;
  if (t === "title" || t === "rich_text") return (p[t] || []).map(x => x.plain_text || x.text && x.text.content || "").join("");
  if (t === "date") return p.date && p.date.start || "";
  if (t === "checkbox") return !!p.checkbox;
  if (t === "select") return p.select && p.select.name || "";
  return "";
}
function basePage(parent, properties) {
  return {
    object: "page", id: crypto.randomUUID(), created_time: new Date().toISOString(),
    last_edited_time: new Date().toISOString(), created_by: { object: "user", id: "local-user" },
    last_edited_by: { object: "user", id: "local-user" }, cover: null, icon: null,
    parent: parent || { type: "workspace", workspace: true }, in_trash: false,
    is_archived: false, is_locked: false, properties: properties || {}, url: "", public_url: null
  };
}
async function readJson(request) {
  try { return await request.json(); } catch (_) { return {}; }
}

function ukuText(value) {
  return String(value || "").replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi," ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi," ")
    .replace(/<[^>]+>/g," ").replace(/&nbsp;|&#160;/gi," ")
    .replace(/&amp;/gi,"&").replace(/&quot;/gi,'"').replace(/&#0*39;|&apos;/gi,"'")
    .replace(/&lt;/gi,"<").replace(/&gt;/gi,">")
    .replace(/\s+/g," ").trim();
}
function ukuMatch(html, pattern, group=1) {
  const match=html.match(pattern);
  return match ? ukuText(match[group]) : "";
}
async function parseUkuTabs(urlValue) {
  let target;
  try { target=new URL(String(urlValue || "")); } catch (_) { throw new Error("Enter a valid UkuTabs song URL."); }
  if (target.protocol!=="https:" || !["ukutabs.com","www.ukutabs.com"].includes(target.hostname) || !target.pathname.startsWith("/")) {
    throw new Error("Only HTTPS links from ukutabs.com are supported.");
  }
  target.search=""; target.hash="";
  const pageResponse=await fetch(target.toString(),{headers:{"Accept":"text/html","User-Agent":"Mozilla/5.0 (compatible; CozyLifeLessons/1.2)"}});
  if(!pageResponse.ok) throw new Error("UkuTabs returned HTTP "+pageResponse.status+".");
  const html=await pageResponse.text();
  if(html.length>3*1024*1024) throw new Error("The UkuTabs page is larger than the supported limit.");
  const plain=ukuText(html);
  const title=ukuMatch(html,/<h1\b[^>]*>([\s\S]*?)<\/h1>/i) || (plain.match(/^\s*(.*?)\s+(?:chords|ukulele chords)\s+by\s+/i)||[])[1] || "";
  const artist=(plain.match(/(?:chords|ukulele chords)\s+by\s+(.+?)\s+(?:Report|Difficulty:|Rookie|Beginner|Intermediate|Advanced)/i)||[])[1] || ukuMatch(html,/(?:chords\s+by|by)\s*<a\b[^>]*>([\s\S]*?)<\/a>/i);
  const difficulty=(plain.match(/Difficulty:\s*([^·|]+?)(?=\s*[·|]\s*Tuning:|$)/i)||[])[1]?.trim() || ukuMatch(html,/Difficulty:\s*(?:<[^>]+>\s*)?([^<·|]+)/i);
  const tuning=(plain.match(/Tuning:\s*([A-Ga-g](?:\s*[A-Ga-g]){3,5})\b/i)||[])[1]?.replace(/\s+/g," ").trim() || ukuMatch(html,/Tuning:\s*(?:<[^>]+>\s*)?([^<·|]+)/i);
  const howIndex=plain.toLowerCase().indexOf("how to play");
  const how=howIndex>=0?plain.slice(howIndex,howIndex+1200):plain;
  const bpm=how.match(/(?:around|about|at)\s*(\d{2,3}(?:\.\d+)?)\s*bpm/i);
  const key=how.match(/(?:original key of|key of|arrangement is in)\s*([A-G](?:#|b)?\s*(?:major|minor))/i);
  const chordLine=plain.match(/\d+\s+ukulele chords used in\s+["“]?.+?["”]?\s+by\s+.+?:\s*([A-G][A-Za-z0-9#b]*(?:,\s*[A-G][A-Za-z0-9#b]*)*)/i);
  const chords=chordLine?[...new Set(chordLine[1].split(/\s*,\s*/).filter(x=>/^[A-G](?:#|b)?(?:m|maj|min|dim|aug|sus|add|[0-9]|\/[A-G#b])*$/.test(x)))]:[];
  const strumming=(plain.match(/Suggested strum\s+(.+?)\s+hear it/i)||plain.match(/Strum fallback\s+(.+?)(?:\s{2,}|$)/i)||[])[1]?.trim() || "";
  const image=ukuMatch(html,/<meta\b[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i) || ukuMatch(html,/<meta\b[^>]*content=["']([^"']+)["'][^>]*property=["']og:image["']/i);
  if(!title) throw new Error("This link does not look like a readable UkuTabs song page.");
  if(!artist || !difficulty || !tuning) throw new Error("The page loaded, but artist, difficulty or tuning could not be recognized. Please retry; UkuTabs may have changed its layout.");
  return {title,artist:artist.trim(),difficulty,tuning,chords,strumming,tempo:bpm?bpm[1]:"",key:key?key[1]:"",cover:image,sourceUrl:target.toString()};
}
function findCollection(data, pageId) {
  for (const key of Object.keys(data || {})) {
    if (Array.isArray(data[key])) {
      const index = data[key].findIndex(p => p && p.id === pageId);
      if (index >= 0) return { key, index, page: data[key][index] };
    }
  }
  return null;
}
async function recordAttempt(db, ip) {
  const now = Date.now(), cutoff = now - 15 * 60 * 1000;
  await db.prepare("DELETE FROM login_attempts WHERE attempted_at<?").bind(cutoff).run();
  const row = await db.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE ip=? AND attempted_at>?").bind(ip, cutoff).first();
  if ((row && row.n || 0) >= 10) return false;
  await db.prepare("INSERT INTO login_attempts(ip,attempted_at) VALUES(?,?)").bind(ip, now).run();
  return true;
}
export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const allowed = ALLOWED_ORIGINS.has(origin);
    const corsOrigin = allowed ? origin : "https://faezefaraji12.github.io";
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: {
        "Access-Control-Allow-Origin": corsOrigin, "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type,Authorization", "Access-Control-Max-Age": "86400"
      }});
    }
    if (origin && !allowed) return response({ ok: false, error: "Origin not allowed." }, 403, corsOrigin);
    if (!env.DB) return response({ ok: false, error: "D1 database binding DB is missing." }, 500, corsOrigin);
    const db = env.DB, url = new URL(request.url), path = url.pathname;
    try {
      if (path === "/api/status" && request.method === "GET") {
        return response({ ok: true, setupRequired: !(await getAuth(db)) }, 200, corsOrigin);
      }
      if (path === "/api/setup" && request.method === "POST") {
        if (await getAuth(db)) return response({ ok: false, error: "Password setup has already been completed." }, 409, corsOrigin);
        const body = await readJson(request), password = String(body.password || "");
        if (!/^\d{8}$/.test(password)) return response({ ok: false, error: "Choose an exactly 8-digit numeric password." }, 400, corsOrigin);
        const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
        const hash = await passwordHash(password, salt, PBKDF2_ITERATIONS);
        await db.prepare("INSERT OR IGNORE INTO auth(id,salt,password_hash,iterations,created_at) VALUES(1,?,?,?,?)")
          .bind(salt, hash, PBKDF2_ITERATIONS, Date.now()).run();
        const auth = await getAuth(db);
        if (!auth) return response({ ok: false, error: "Could not initialize password." }, 500, corsOrigin);
        const check = await passwordHash(password, auth.salt, auth.iterations);
        if (!equal(check, auth.password_hash)) return response({ ok: false, error: "Password setup was completed by another request. Please log in." }, 409, corsOrigin);
        const session = await createSession(db);
        return response({ ok: true, token: session.token, expiresAt: session.expiresAt }, 200, corsOrigin);
      }
      if (path === "/api/login" && request.method === "POST") {
        const ip = request.headers.get("CF-Connecting-IP") || "unknown";
        if (!(await recordAttempt(db, ip))) return response({ ok: false, error: "Too many attempts. Wait 15 minutes and try again." }, 429, corsOrigin);
        const body = await readJson(request), password = String(body.password || ""), auth = await getAuth(db);
        if (!auth) return response({ ok: false, error: "Set up your password first." }, 400, corsOrigin);
        const check = await passwordHash(password, auth.salt, auth.iterations);
        if (!equal(check, auth.password_hash)) return response({ ok: false, error: "Incorrect password." }, 401, corsOrigin);
        const session = await createSession(db);
        await db.prepare("DELETE FROM login_attempts WHERE ip=?").bind(ip).run();
        return response({ ok: true, token: session.token, expiresAt: session.expiresAt }, 200, corsOrigin);
      }
      if (path === "/api/logout" && request.method === "POST") {
        const raw = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/, "");
        if (raw) await db.prepare("DELETE FROM sessions WHERE token_hash=?").bind(await digest(raw)).run();
        return response({ ok: true }, 200, corsOrigin);
      }
      if (!(await authorized(request, db))) return response({ ok: false, error: "Authentication required." }, 401, corsOrigin);

      // Future Memories: unlock dates follow the creator's saved device timezone.
      if (path.startsWith("/api/future-memories")) {
        await db.prepare("CREATE TABLE IF NOT EXISTS future_memories (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, unlock_date TEXT NOT NULL, created_at INTEGER NOT NULL)").run();
        const columns = await db.prepare("PRAGMA table_info(future_memories)").all();
        if (!(columns.results || []).some(column => column.name === "time_zone")) await db.prepare("ALTER TABLE future_memories ADD COLUMN time_zone TEXT NOT NULL DEFAULT 'UTC'").run();
        const localDate = zone => {
          try {
            const parts = new Intl.DateTimeFormat("en-CA", {timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date());
            const get = type => parts.find(part => part.type === type)?.value || "";
            return get("year")+"-"+get("month")+"-"+get("day");
          } catch (_) { return new Date().toISOString().slice(0,10); }
        };
        if (path === "/api/future-memories" && request.method === "GET") {
          const requestedZone = new URL(request.url).searchParams.get("timeZone") || "UTC";
          try { new Intl.DateTimeFormat("en-US",{timeZone:requestedZone}).format(new Date()); } catch (_) { return response({ok:false,error:"Invalid device timezone."},400,corsOrigin); }
          const rows = await db.prepare("SELECT id,title,body,unlock_date,created_at,time_zone FROM future_memories ORDER BY unlock_date ASC,created_at DESC").all();
          const items = (rows.results || []).map(row => {
            const zone = !row.time_zone || row.time_zone === "UTC" ? requestedZone : row.time_zone;
            const today = localDate(zone), unlocked = row.unlock_date <= today;
            return { id:row.id, title:row.title, unlockDate:row.unlock_date, createdAt:row.created_at, unlocked, unlockedToday:row.unlock_date === today, ...(unlocked ? {body:row.body} : {}) };
          });
          return response({ok:true,items},200,corsOrigin);
        }
        if (path === "/api/future-memories" && request.method === "POST") {
          const body = await readJson(request);
          const id = String(body.id || ""), title = String(body.title || "").trim(), note = String(body.body || "").trim(), unlockDate = String(body.unlockDate || ""), timeZone = String(body.timeZone || "UTC");
          if (!/^[a-zA-Z0-9-]{12,64}$/.test(id) || !title || title.length > 100 || !note || note.length > 10000 || !/^\d{4}-\d{2}-\d{2}$/.test(unlockDate)) return response({ok:false,error:"A valid ID, title, text, and unlock date are required."},400,corsOrigin);
          try { new Intl.DateTimeFormat("en-US",{timeZone}).format(new Date()); } catch (_) { return response({ok:false,error:"Invalid device timezone."},400,corsOrigin); }
          const parsed = new Date(unlockDate+"T00:00:00.000Z");
          if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0,10) !== unlockDate || unlockDate < localDate(timeZone)) return response({ok:false,error:"Choose today or a future date in your device timezone."},400,corsOrigin);
          await db.prepare("INSERT INTO future_memories(id,title,body,unlock_date,created_at,time_zone) VALUES(?,?,?,?,?,?)").bind(id,title,note,unlockDate,Date.now(),timeZone).run();
          return response({ok:true,id,title,unlockDate},201,corsOrigin);
        }
        if (path === "/api/future-memories" && request.method === "DELETE") {
          const body = await readJson(request), id = String(body.id || "");
          if (!/^[a-zA-Z0-9-]{12,64}$/.test(id)) return response({ok:false,error:"A valid memory ID is required."},400,corsOrigin);
          const result = await db.prepare("DELETE FROM future_memories WHERE id=?").bind(id).run();
          return response({ok:true,deleted:Number(result.meta && result.meta.changes || 0) > 0},200,corsOrigin);
        }
        return response({ok:false,error:"Method not allowed."},405,corsOrigin);
      }

      if (path === "/api/maintenance/preview" && request.method === "GET") {
        const rows = await db.prepare("SELECT key,value FROM app_state ORDER BY key").all();
        const keys = {};
        for (const row of rows.results || []) keys[row.key] = row.value;
        const parse = key => { try { return JSON.parse(keys[key] || "null"); } catch (_) { return null; } };
        const local = parse("cozy-life-data-v2") || {};
        const grace = parse("cozy-grace-days-v1") || {};
        const snapshotRow = keys.dashboard_records || keys.notion_snapshot || "";
        let snapshot = null; try { snapshot = snapshotRow ? JSON.parse(snapshotRow) : null; } catch (_) {}
        const collections = snapshot && snapshot.data && typeof snapshot.data === "object" ? snapshot.data : {};
        const countDates = value => value && typeof value === "object" && !Array.isArray(value) ? Object.keys(value).filter(k => /^\\d{4}-\\d{2}-\\d{2}$/.test(k)).length : 0;
        const counts = {};
        for (const name of ["habits","tasks","monthly","categoryXP","achievements","goals","finance","body","levels"]) {
          counts[name] = Array.isArray(collections[name]) ? collections[name].length : 0;
        }
        const inspect = (name, allowed) => (Array.isArray(collections[name])?collections[name]:[]).slice(0,30).map(item=>{
          const properties=item&&item.properties&&typeof item.properties==="object"?item.properties:{};
          const fields={};
          for(const field of allowed){
            const p=properties[field]; if(!p||typeof p!=="object")continue;
            const type=p.type||Object.keys(p).find(k=>p[k]&&typeof p[k]==="object")||"";
            let value=null;
            if(type==="title"||Array.isArray(p.title))value=(p.title||[]).map(x=>x.plain_text||x.text?.content||"").join("");
            else if(type==="rich_text"||Array.isArray(p.rich_text))value=(p.rich_text||[]).map(x=>x.plain_text||x.text?.content||"").join("");
            else if(type==="date")value=p.date?.start||null;
            else if(type==="number")value=p.number??null;
            else if(type==="select")value=p.select?.name||null;
            else if(type==="status")value=p.status?.name||null;
            else if(type==="checkbox")value=!!p.checkbox;
            else if(type==="formula")value=p.formula?.[p.formula?.type]??null;
            if(value!==null&&value!=="")fields[field]=value;
          }
          const fieldTypes={};
          for(const field of allowed){const p=properties[field];if(p&&typeof p==="object")fieldTypes[field]={type:p.type||"unknown",keys:Object.keys(p),formulaType:p.formula?.type||null,rollupType:p.rollup?.type||null};}
          return {id:item.id||null,created:item.created_time||null,fields,fieldTypes,propertyNames:Object.keys(properties)};
        });
        const details={
          habits:inspect("habits",["Date","Day","XP","Progress %"]),
          tasks:inspect("tasks",["Date","Task","Category","Done","Status","Earned XP","Base XP"]),
          monthly:inspect("monthly",["Start","Total XP","Task XP","Goal XP","Calculated Completion"]),
          categoryXP:inspect("categoryXP",["Category","Lifetime XP","Total XP","Reading Habit XP","Overall Month XP"]),
          goals:inspect("goals",["Goal","Name","Title","Category","Done","Completed","Status","Completion XP","Earned XP","XP","Archived","Target","Progress"])
        };
        return response({
          ok:true, backupRequired:true,
          local:{dayEntries:countDates(local.days),notes:countDates(local.notes),moods:countDates(local.moods),graceDays:countDates(grace),photos:Object.keys(local.photos||{}).filter(k=>!!local.photos[k]).length+(Array.isArray(local.gallery)?local.gallery.length:0)+Object.keys(local.notePhotos||{}).filter(k=>!!local.notePhotos[k]).length,questTemplates:Array.isArray(local.quests)?local.quests.length:0},
          cloud:counts, details, stateKeys:Object.keys(keys).filter(k=>k.startsWith("cozy-")).sort(),
          snapshotAvailable:!!snapshot, backupIdAvailable:true
        },200,corsOrigin);
      }
      // Full server-side safety copy before any maintenance operation.
      if (path === "/api/maintenance/backup" && request.method === "POST") {
        await db.prepare("CREATE TABLE IF NOT EXISTS cozy_maintenance_backups (backup_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, row_count INTEGER NOT NULL, byte_count INTEGER NOT NULL)").run();
        await db.prepare("CREATE TABLE IF NOT EXISTS cozy_maintenance_backup_records (backup_id TEXT NOT NULL, state_key TEXT NOT NULL, value TEXT NOT NULL, updated_at INTEGER, PRIMARY KEY (backup_id, state_key))").run();
        await db.prepare("CREATE TABLE IF NOT EXISTS future_memories (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, unlock_date TEXT NOT NULL, created_at INTEGER NOT NULL)").run();
        await db.prepare("CREATE TABLE IF NOT EXISTS cozy_maintenance_future_memory_records (backup_id TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, unlock_date TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (backup_id,id))").run();
        await db.prepare("CREATE TABLE IF NOT EXISTS cozy_maintenance_future_memory_backups (backup_id TEXT PRIMARY KEY, row_count INTEGER NOT NULL)").run();
        const backupId = crypto.randomUUID();
        const before = await db.prepare("SELECT COUNT(*) AS n FROM app_state").first();
        await db.prepare("INSERT INTO cozy_maintenance_backup_records (backup_id,state_key,value,updated_at) SELECT ?,key,value,updated_at FROM app_state").bind(backupId).run();
        const copied = await db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(length(value)),0) AS bytes FROM cozy_maintenance_backup_records WHERE backup_id=?").bind(backupId).first();
        await db.prepare("INSERT INTO cozy_maintenance_future_memory_records (backup_id,id,title,body,unlock_date,created_at) SELECT ?,id,title,body,unlock_date,created_at FROM future_memories").bind(backupId).run();
        const futureCopied = await db.prepare("SELECT COUNT(*) AS n FROM cozy_maintenance_future_memory_records WHERE backup_id=?").bind(backupId).first();
        await db.prepare("INSERT INTO cozy_maintenance_future_memory_backups (backup_id,row_count) VALUES(?,?)").bind(backupId,Number(futureCopied && futureCopied.n || 0)).run();
        const expected = Number(before && before.n || 0), actual = Number(copied && copied.n || 0);
        if (actual !== expected) {
          await db.prepare("DELETE FROM cozy_maintenance_backup_records WHERE backup_id=?").bind(backupId).run();
          return response({ok:false,error:"Backup verification failed. No dashboard data was changed.",expectedRows:expected,copiedRows:actual},500,corsOrigin);
        }
        await db.prepare("INSERT INTO cozy_maintenance_backups (backup_id,created_at,row_count,byte_count) VALUES(?,?,?,?)")
          .bind(backupId,Date.now(),actual,Number(copied && copied.bytes || 0)).run();
        return response({ok:true,backupId,rowCount:actual,byteCount:Number(copied && copied.bytes || 0),futureMemoryCount:Number(futureCopied && futureCopied.n || 0),verified:true},200,corsOrigin);
      }
      if (path === "/api/maintenance/fresh-start" && request.method === "POST") {
        const body = await readJson(request);
        if (body.confirm !== "START_FRESH_2026-12-22") return response({ok:false,error:"Explicit fresh-start confirmation is required."},400,corsOrigin);
        await db.prepare("CREATE TABLE IF NOT EXISTS cozy_maintenance_backups (backup_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, row_count INTEGER NOT NULL, byte_count INTEGER NOT NULL)").run();
        await db.prepare("CREATE TABLE IF NOT EXISTS cozy_maintenance_backup_records (backup_id TEXT NOT NULL, state_key TEXT NOT NULL, value TEXT NOT NULL, updated_at INTEGER, PRIMARY KEY (backup_id, state_key))").run();
        await db.prepare("CREATE TABLE IF NOT EXISTS future_memories (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, unlock_date TEXT NOT NULL, created_at INTEGER NOT NULL)").run();
        await db.prepare("CREATE TABLE IF NOT EXISTS cozy_maintenance_future_memory_records (backup_id TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, unlock_date TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (backup_id,id))").run();
        await db.prepare("CREATE TABLE IF NOT EXISTS cozy_maintenance_future_memory_backups (backup_id TEXT PRIMARY KEY, row_count INTEGER NOT NULL)").run();
        const backupId = crypto.randomUUID();
        const before = await db.prepare("SELECT COUNT(*) AS n FROM app_state").first();
        await db.prepare("INSERT INTO cozy_maintenance_backup_records (backup_id,state_key,value,updated_at) SELECT ?,key,value,updated_at FROM app_state").bind(backupId).run();
        const copied = await db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(length(value)),0) AS bytes FROM cozy_maintenance_backup_records WHERE backup_id=?").bind(backupId).first();
        await db.prepare("INSERT INTO cozy_maintenance_future_memory_records (backup_id,id,title,body,unlock_date,created_at) SELECT ?,id,title,body,unlock_date,created_at FROM future_memories").bind(backupId).run();
        const futureCopied = await db.prepare("SELECT COUNT(*) AS n FROM cozy_maintenance_future_memory_records WHERE backup_id=?").bind(backupId).first();
        await db.prepare("INSERT INTO cozy_maintenance_future_memory_backups (backup_id,row_count) VALUES(?,?)").bind(backupId,Number(futureCopied && futureCopied.n || 0)).run();
        const expected = Number(before && before.n || 0), actual = Number(copied && copied.n || 0);
        if (actual !== expected) {
          await db.prepare("DELETE FROM cozy_maintenance_backup_records WHERE backup_id=?").bind(backupId).run();
          return response({ok:false,error:"Safety backup verification failed. No dashboard data was changed.",expectedRows:expected,copiedRows:actual},500,corsOrigin);
        }
        await db.prepare("INSERT INTO cozy_maintenance_backups (backup_id,created_at,row_count,byte_count) VALUES(?,?,?,?)")
          .bind(backupId,Date.now(),actual,Number(copied && copied.bytes || 0)).run();
        const readState = async key => {
          const row = await db.prepare("SELECT value FROM app_state WHERE key=?").bind(key).first();
          if (!row) return null;
          try { return JSON.parse(row.value); } catch (_) { return null; }
        };
        const snapshot = await readState("dashboard_records") || await readState("notion_snapshot");
        if (!snapshot || !snapshot.data || typeof snapshot.data !== "object") return response({ok:false,error:"Snapshot structure not found. A verified backup was created; no cleanup was applied.",backupId},409,corsOrigin);
        const data = snapshot.data;
        const removed = {habits:Array.isArray(data.habits)?data.habits.length:0,tasks:Array.isArray(data.tasks)?data.tasks.length:0,monthly:Array.isArray(data.monthly)?data.monthly.length:0};
        data.habits = [];
        data.tasks = [];
        data.monthly = [];
        let xpFieldsReset = 0;
        // Goal records and their properties are intentionally never changed by fresh-start.
        if (Array.isArray(data.categoryXP)) {
          data.categoryXP = data.categoryXP.map(item => {
            if (!item || !item.properties || typeof item.properties !== "object") return item;
            const next = {...item,properties:{...item.properties}};
            for (const field of ["Lifetime XP","Total XP","Reading Habit XP","Overall Month XP"]) {
              const prop = next.properties[field];
              if (!prop) continue;
              if (prop.type === "number") {
                next.properties[field] = {...prop,number:0};
                xpFieldsReset++;
              } else if (prop.type === "formula" && prop.formula && prop.formula.type === "number") {
                next.properties[field] = {...prop,formula:{...prop.formula,number:0}};
                xpFieldsReset++;
              } else if (prop.type === "rollup" && prop.rollup && prop.rollup.type === "number") {
                next.properties[field] = {...prop,rollup:{...prop.rollup,number:0}};
                xpFieldsReset++;
              }
            }
            return next;
          });
        }
        const now = Date.now();
        const snapshotText = JSON.stringify(snapshot);
        await db.prepare("INSERT INTO app_state(key,value,updated_at) VALUES('dashboard_records',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at")
          .bind(snapshotText,now).run();
        const oldSnapshot = await db.prepare("SELECT key FROM app_state WHERE key='notion_snapshot'").first();
        if (oldSnapshot) await db.prepare("UPDATE app_state SET value=?,updated_at=? WHERE key='notion_snapshot'").bind(snapshotText,now).run();
        const local = await readState("cozy-life-data-v2");
        if (local && typeof local === "object") {
          local.days = {};
          local.notes = {};
          local.moods = {};
          await db.prepare("UPDATE app_state SET value=?,updated_at=? WHERE key='cozy-life-data-v2'").bind(JSON.stringify(local),now).run();
        }
        const grace = await readState("cozy-grace-days-v1");
        if (grace && typeof grace === "object") await db.prepare("UPDATE app_state SET value=?,updated_at=? WHERE key='cozy-grace-days-v1'").bind(JSON.stringify({}),now).run();
        await db.prepare("INSERT INTO app_state(key,value,updated_at) VALUES('cozy-fresh-start-xp-reset',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(JSON.stringify({resetAt:new Date().toISOString(),baseline:0}),Date.now()).run();
        return response({ok:true,backupId,verifiedBackupRows:actual,futureMemoryBackupCount:Number(futureCopied && futureCopied.n || 0),removed,goalsUntouched:true,categoryXPRecordsPreserved:Array.isArray(data.categoryXP)?data.categoryXP.length:0,xpFieldsReset,preserved:["goals","finance","body","levels","achievements","photos","gallery","quest templates","health and workout settings","themes and visual editor","cloud session"]},200,corsOrigin);
      }
      if (path === "/api/maintenance/restore" && request.method === "POST") {
        const body = await readJson(request), backupId = String(body.backupId || "");
        if (!backupId || body.confirm !== "RESTORE_CLOUD_BACKUP") return response({ok:false,error:"A backup ID and explicit restore confirmation are required."},400,corsOrigin);
        const backup = await db.prepare("SELECT row_count FROM cozy_maintenance_backups WHERE backup_id=?").bind(backupId).first();
        if (!backup) return response({ok:false,error:"Backup not found."},404,corsOrigin);
        const count = await db.prepare("SELECT COUNT(*) AS n FROM cozy_maintenance_backup_records WHERE backup_id=?").bind(backupId).first();
        if (Number(count && count.n || 0) !== Number(backup.row_count || 0)) return response({ok:false,error:"Backup verification failed. Current data was not changed."},409,corsOrigin);
        await db.prepare("DELETE FROM app_state").run();
        await db.prepare("INSERT INTO app_state(key,value,updated_at) SELECT state_key,value,updated_at FROM cozy_maintenance_backup_records WHERE backup_id=?").bind(backupId).run();
        await db.prepare("CREATE TABLE IF NOT EXISTS future_memories (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, unlock_date TEXT NOT NULL, created_at INTEGER NOT NULL)").run();
        await db.prepare("CREATE TABLE IF NOT EXISTS cozy_maintenance_future_memory_records (backup_id TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, unlock_date TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (backup_id,id))").run();
        await db.prepare("CREATE TABLE IF NOT EXISTS cozy_maintenance_future_memory_backups (backup_id TEXT PRIMARY KEY, row_count INTEGER NOT NULL)").run();
        const memoryBackup = await db.prepare("SELECT row_count FROM cozy_maintenance_future_memory_backups WHERE backup_id=?").bind(backupId).first();
        if (memoryBackup) {
          const memoryRows = await db.prepare("SELECT COUNT(*) AS n FROM cozy_maintenance_future_memory_records WHERE backup_id=?").bind(backupId).first();
          if (Number(memoryRows && memoryRows.n || 0) !== Number(memoryBackup.row_count || 0)) return response({ok:false,error:"Future Memories backup verification failed after app data restore."},409,corsOrigin);
          await db.prepare("DELETE FROM future_memories").run();
          await db.prepare("INSERT INTO future_memories(id,title,body,unlock_date,created_at) SELECT id,title,body,unlock_date,created_at FROM cozy_maintenance_future_memory_records WHERE backup_id=?").bind(backupId).run();
        }
        return response({ok:true,restoredRows:Number(backup.row_count),futureMemoriesRestored:Number(memoryBackup && memoryBackup.row_count || 0),backupId},200,corsOrigin);
      }

      if (path.startsWith("/api/books")) {
        await db.prepare("CREATE TABLE IF NOT EXISTS cozy_books (id TEXT PRIMARY KEY, name TEXT NOT NULL, size INTEGER NOT NULL, mime TEXT NOT NULL, language TEXT NOT NULL, created_at INTEGER NOT NULL)").run();
        await db.prepare("CREATE TABLE IF NOT EXISTS cozy_book_chunks (book_id TEXT NOT NULL, chunk_index INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(book_id,chunk_index), FOREIGN KEY(book_id) REFERENCES cozy_books(id) ON DELETE CASCADE)").run();
        if (path === "/api/books" && request.method === "GET") {
          const rows=await db.prepare("SELECT b.id,b.name,b.size,b.mime,b.language,b.created_at,(SELECT COUNT(*) FROM cozy_book_chunks c WHERE c.book_id=b.id) AS chunk_count FROM cozy_books b ORDER BY b.created_at DESC").all();
          return response({ok:true,books:rows.results||[]},200,corsOrigin);
        }
        if (path === "/api/books" && request.method === "POST") {
          const body=await readJson(request),id=String(body.id||""),name=String(body.name||"").slice(0,240),size=Number(body.size),mime=String(body.mime||"application/pdf"),language=String(body.language||"unknown");
          if(!/^[a-zA-Z0-9_-]{8,100}$/.test(id)||!name||!Number.isInteger(size)||size<1||size>20*1024*1024||mime!=="application/pdf"||!["fa","en","unknown"].includes(language)) return response({ok:false,error:"Invalid PDF details. Each book must be a PDF no larger than 20 MB."},400,corsOrigin);
          const exists=await db.prepare("SELECT id FROM cozy_books WHERE id=?").bind(id).first();
          if(exists)return response({ok:false,error:"A book with this ID already exists."},409,corsOrigin);
          const usage=await db.prepare("SELECT COUNT(*) AS count, COALESCE(SUM(size),0) AS total FROM cozy_books").first();
          if(Number(usage?.count||0)>=4)return response({ok:false,error:"Your library is limited to 4 books. Remove a book before adding another."},409,corsOrigin);
          if(Number(usage?.total||0)+size>60*1024*1024)return response({ok:false,error:"Your library storage limit is 60 MB in total."},413,corsOrigin);
          await db.prepare("INSERT INTO cozy_books(id,name,size,mime,language,created_at) VALUES(?,?,?,?,?,?)").bind(id,name,size,mime,language,Date.now()).run();
          return response({ok:true},201,corsOrigin);
        }
        const match=path.match(/^\/api\/books\/([a-zA-Z0-9_-]{8,100})(?:\/(chunks))?$/);
        if(match){
          const id=match[1],isChunks=!!match[2],book=await db.prepare("SELECT id,name,size,mime,language,created_at FROM cozy_books WHERE id=?").bind(id).first();
          if(!book)return response({ok:false,error:"Book not found."},404,corsOrigin);
          if(isChunks&&request.method==="POST"){
            const index=Number(url.searchParams.get("index")),data=await request.text();
            if(!Number.isInteger(index)||index<0||index>180||data.length<1||data.length>180000||!/^[A-Za-z0-9+/=]+$/.test(data))return response({ok:false,error:"Invalid PDF chunk."},400,corsOrigin);
            await db.prepare("INSERT INTO cozy_book_chunks(book_id,chunk_index,data) VALUES(?,?,?) ON CONFLICT(book_id,chunk_index) DO UPDATE SET data=excluded.data").bind(id,index,data).run();
            return response({ok:true},200,corsOrigin);
          }
          if(isChunks&&request.method==="GET"){
            const rows=await db.prepare("SELECT chunk_index,data FROM cozy_book_chunks WHERE book_id=? ORDER BY chunk_index").bind(id).all();
            return response({ok:true,book,chunks:rows.results||[]},200,corsOrigin);
          }
          if(!isChunks&&request.method==="DELETE"){
            await db.batch([db.prepare("DELETE FROM cozy_book_chunks WHERE book_id=?").bind(id),db.prepare("DELETE FROM cozy_books WHERE id=?").bind(id)]);
            return response({ok:true},200,corsOrigin);
          }
        }
        return response({ok:false,error:"Unsupported books API request."},405,corsOrigin);
      }

      if (path === "/api/ukutabs/parse" && request.method === "GET") {
        const songUrl=url.searchParams.get("url") || "";
        try {
          const song=await parseUkuTabs(songUrl);
          return response({ok:true,song},200,corsOrigin);
        } catch(error) {
          return response({ok:false,error:error.message || "Could not read this UkuTabs page."},422,corsOrigin);
        }
      }

      if (path === "/api/visual-editor-images" && request.method === "GET") {
        await db.prepare("CREATE TABLE IF NOT EXISTS cozy_visual_editor_images (asset_id TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)").run();
        const requested = (url.searchParams.get("ids") || "").split(",").filter(id => /^[a-f0-9]{64}$/.test(id)).slice(0,200);
        const rows = requested.length
          ? await db.prepare("SELECT asset_id,value FROM cozy_visual_editor_images WHERE asset_id IN ("+requested.map(()=>"?").join(",")+")").bind(...requested).all()
          : await db.prepare("SELECT asset_id,value FROM cozy_visual_editor_images").all();
        const images = {}; for (const row of rows.results || []) images[row.asset_id] = row.value;
        return response({ok:true,images},200,corsOrigin);
      }
      if (path === "/api/visual-editor-images" && request.method === "PUT") {
        const body = await readJson(request), id = String(body.id || ""), value = body.value;
        if (!/^[a-f0-9]{64}$/.test(id) || typeof value !== "string" || !value.startsWith("data:image/") || value.length > 4 * 1024 * 1024) return response({ok:false,error:"Invalid image asset. Each synced image must be an image under 4 MB."},400,corsOrigin);
        await db.prepare("CREATE TABLE IF NOT EXISTS cozy_visual_editor_images (asset_id TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)").run();
        await db.prepare("INSERT INTO cozy_visual_editor_images(asset_id,value,updated_at) VALUES(?,?,?) ON CONFLICT(asset_id) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(id,value,Date.now()).run();
        return response({ok:true,saved:true},200,corsOrigin);
      }
      if (path === "/api/state" && request.method === "GET") {
        const rows = await db.prepare("SELECT key,value,updated_at FROM app_state WHERE key LIKE 'cozy-%' ORDER BY key").all();
        const items = {};
        for (const row of rows.results || []) items[row.key] = { value: row.value, updatedAt: row.updated_at };
        return response({ ok: true, items }, 200, corsOrigin);
      }
      if (path === "/api/state" && request.method === "PUT") {
        const body = await readJson(request);
        const validKey = key => typeof key === "string" && key.startsWith("cozy-") && key !== "cozy-notion-connection" && key !== "cozy-cloud-session";
        if (body.items && typeof body.items === "object" && !Array.isArray(body.items)) {
          const entries = Object.entries(body.items).filter(([key,value]) => validKey(key) && typeof value === "string");
          if (!entries.length) return response({ ok: false, error: "No valid dashboard state items were provided." }, 400, corsOrigin);
          const totalBytes = entries.reduce((sum,[key,value]) => sum + key.length + value.length, 0);
          if (totalBytes > 5 * 1024 * 1024) return response({ ok: false, error: "Dashboard state batch is too large (5 MB maximum)." }, 413, corsOrigin);
          const now = Date.now();
          await db.batch(entries.map(([key,value]) => db.prepare("INSERT INTO app_state(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(key,value,now)));
          return response({ ok: true, saved: entries.length }, 200, corsOrigin);
        }
        const key = String(body.key || "");
        if (!validKey(key)) return response({ ok: false, error: "Invalid state key." }, 400, corsOrigin);
        if (body.value === null) {
          await db.prepare("DELETE FROM app_state WHERE key=?").bind(key).run();
        } else {
          if (typeof body.value !== "string") return response({ ok: false, error: "State value must be a string." }, 400, corsOrigin);
          if (body.value.length > 4 * 1024 * 1024) return response({ ok: false, error: "Dashboard state item is too large (4 MB maximum)." }, 413, corsOrigin);
          await db.prepare("INSERT INTO app_state(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at")
            .bind(key, body.value, Date.now()).run();
        }
        return response({ ok: true }, 200, corsOrigin);
      }
      if (path === "/api/state" && request.method === "DELETE") {
        const key = String(url.searchParams.get("key") || "");
        if (!key.startsWith("cozy-") || key === "cozy-notion-connection" || key === "cozy-cloud-session") return response({ ok: false, error: "Invalid state key." }, 400, corsOrigin);
        await db.prepare("DELETE FROM app_state WHERE key=?").bind(key).run();
        return response({ ok: true }, 200, corsOrigin);
      }
      if (path === "/api/import" && request.method === "POST") {
        const exists = await db.prepare("SELECT value FROM app_state WHERE key='migration_imported'").first();
        if (exists) return response({ ok: false, error: "A migration backup has already been imported. Refusing to overwrite it." }, 409, corsOrigin);
        const body = await readJson(request);
        if (body.format !== "cozy-life-full-migration-backup" || !body.localStorage || !body.notion || !body.notion.data) {
          return response({ ok: false, error: "This is not a valid Cozy Life full migration backup." }, 400, corsOrigin);
        }
        const entries = Object.entries(body.localStorage).filter(([k,v]) => k.startsWith("cozy-") && k !== "cozy-notion-connection" && k !== "cozy-cloud-session" && typeof v === "string");
        if (!entries.length) return response({ ok: false, error: "No local dashboard data was found in the backup." }, 400, corsOrigin);
        const batch = entries.map(([k,v]) => db.prepare("INSERT INTO app_state(key,value,updated_at) VALUES(?,?,?)").bind(k,v,Date.now()));
        batch.push(db.prepare("INSERT INTO app_state(key,value,updated_at) VALUES('notion_snapshot',?,?)").bind(JSON.stringify(body.notion),Date.now()));
        batch.push(db.prepare("INSERT INTO app_state(key,value,updated_at) VALUES('migration_imported',?,?)").bind(JSON.stringify({ importedAt: new Date().toISOString(), localKeys: entries.length }),Date.now()));
        await db.batch(batch);
        return response({ ok: true, localKeys: entries.length, collections: Object.keys(body.notion.data).length }, 200, corsOrigin);
      }
      if (path === "/api/dashboard-data" && request.method === "GET") {
        const snapshot = await loadSnapshot(db);
        if (!snapshot || !snapshot.data) return response({ ok: false, error: "Dashboard records are not available yet." }, 404, corsOrigin);
        const xpResetRow = await db.prepare("SELECT value FROM app_state WHERE key='cozy-fresh-start-xp-reset'").first();
        let xpReset = null;
        try { xpReset = xpResetRow ? JSON.parse(xpResetRow.value) : null; } catch (_) {}
        return response({ ok: true, fetchedAt: new Date().toISOString(), xpReset, data: snapshot.data }, 200, corsOrigin);
      }
      if (path === "/api/dashboard-records" && request.method === "POST") {
        const body = await readJson(request), snapshot = await loadSnapshot(db);
        if (!snapshot || !snapshot.data) return response({ ok:false, error:"Dashboard records are missing." },404,corsOrigin);
        if (body.collection !== "goals" || !body.properties) return response({ ok:false, error:"Unsupported dashboard collection." },400,corsOrigin);
        const rows = snapshot.data.goals = Array.isArray(snapshot.data.goals) ? snapshot.data.goals : [];
        const page = basePage(rows[0] && rows[0].parent, body.properties);
        rows.push(page);
        await saveSnapshot(db, snapshot);
        return response({ ok:true, page },200,corsOrigin);
      }
      if (path === "/api/dashboard-records" && request.method === "DELETE") {
        const body = await readJson(request), snapshot = await loadSnapshot(db);
        if (!snapshot || !snapshot.data) return response({ ok:false, error:"Dashboard records are missing." },404,corsOrigin);
        const pageId = String(body.pageId || "");
        if (!pageId) return response({ ok:false, error:"Record ID is required." },400,corsOrigin);
        const found = findCollection(snapshot.data, pageId);
        if (!found || found.key !== "goals") return response({ ok:false, error:"Goal not found." },404,corsOrigin);
        snapshot.data.goals.splice(found.index, 1);
        await saveSnapshot(db, snapshot);
        return response({ ok:true, deleted:true, pageId },200,corsOrigin);
      }
      if (path === "/api/dashboard-records" && request.method === "PATCH") {
        const body = await readJson(request), snapshot = await loadSnapshot(db);
        if (!snapshot || !snapshot.data) return response({ ok:false, error:"Dashboard records are missing." },404,corsOrigin);
        const found = findCollection(snapshot.data, String(body.pageId || ""));
        if (!found) return response({ ok:false, error:"Record not found." },404,corsOrigin);
        found.page.properties = { ...(found.page.properties || {}), ...(body.properties || {}) };
        found.page.last_edited_time = new Date().toISOString();
        await saveSnapshot(db, snapshot);
        return response({ ok:true, page:found.page },200,corsOrigin);
      }
      if (path === "/api/bootstrap" && request.method === "GET") {
        const snapshot = await loadSnapshot(db);
        if (!snapshot || !snapshot.data) return response({ ok: false, error: "No Notion migration snapshot has been imported." }, 404, corsOrigin);
        return response({ ok: true, fetchedAt: new Date().toISOString(), data: snapshot.data }, 200, corsOrigin);
      }
      if (path === "/api/daily-task" && request.method === "POST") {
        const body = await readJson(request), snapshot = await loadSnapshot(db);
        if (!snapshot || !snapshot.data) return response({ ok: false, error: "Migration snapshot is missing." }, 404, corsOrigin);
        const data = snapshot.data, day = String(body.day || ""), task = String(body.task || "").trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !task) return response({ ok: false, error: "A valid day and task are required." }, 400, corsOrigin);
        data.tasks = Array.isArray(data.tasks) ? data.tasks : [];
        let page = data.tasks.find(p => propText(p,"Task") === task && propText(p,"Date") === day);
        const props = { Task: { type:"title", title:textTitle(task) }, Date:{type:"date",date:{start:day,end:null,time_zone:null}}, Done:{type:"checkbox",checkbox:!!body.done}, Category:{type:"select",select:{name:["Life","Health","Work","Selfcare","Hobby"].includes(body.category)?body.category:"Life"}}, "Base XP":{type:"number",number:Math.max(0,Math.min(10000,Number(body.xp)||1))}, "Thought ID":{type:"rich_text",rich_text:textTitle(String(body.thoughtId||""))}, "Thought Task ID":{type:"rich_text",rich_text:textTitle(String(body.thoughtTaskId||""))}, "Thought Type":{type:"rich_text",rich_text:textTitle(String(body.thoughtType||""))} };
        if (page) { page.properties = { ...(page.properties||{}), ...props }; page.last_edited_time = new Date().toISOString(); }
        else { page = basePage(data.tasks[0] && data.tasks[0].parent, props); data.tasks.push(page); }
        await saveSnapshot(db, snapshot);
        return response({ ok:true, action:"saved", page }, 200, corsOrigin);
      }
      if (path === "/api/daily-task/delete" && request.method === "POST") {
 const body = await readJson(request), snapshot = await loadSnapshot(db);
 if (!snapshot || !snapshot.data) return response({ok:false,error:"Migration snapshot is missing."},404,corsOrigin);
 const day = String(body.day || ""), task = String(body.task || "").trim();
 if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !task) return response({ok:false,error:"A valid day and task are required."},400,corsOrigin);
 const tasks = snapshot.data.tasks = Array.isArray(snapshot.data.tasks) ? snapshot.data.tasks : [];
 const before = tasks.length;
 snapshot.data.tasks = tasks.filter(p => !(propText(p,"Task") === task && propText(p,"Date") === day));
 await saveSnapshot(db,snapshot);
 return response({ok:true,action:"deleted",deleted:before-snapshot.data.tasks.length},200,corsOrigin);
}
if (path === "/api/reset-day" && request.method === "POST") {
        const body = await readJson(request), snapshot = await loadSnapshot(db);
        if (!snapshot || !snapshot.data) return response({ ok:false, error:"Migration snapshot is missing." },404,corsOrigin);
        const day = String(body.day || "");
        snapshot.data.tasks = (snapshot.data.tasks || []).filter(p => propText(p,"Date") !== day);
        snapshot.data.habits = (snapshot.data.habits || []).filter(p => propText(p,"Day") !== day);
        await saveSnapshot(db,snapshot);
        return response({ ok:true },200,corsOrigin);
      }
      if (path === "/api/daily-checkin" && request.method === "POST") {
        const body = await readJson(request), snapshot = await loadSnapshot(db);
        if (!snapshot || !snapshot.data) return response({ ok:false,error:"Migration snapshot is missing." },404,corsOrigin);
        const day = String(body.day || "");
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return response({ok:false,error:"A valid day is required."},400,corsOrigin);
        const data = snapshot.data, rows = data.habits = Array.isArray(data.habits)?data.habits:[];
        const page = rows.find(p => propText(p,"Day") === day);
        const habits = body.habits || {};
        const props = { Day:{type:"title",title:textTitle(day)} };
        for (const [name,value] of Object.entries(habits)) props[name] = {type:"checkbox",checkbox:!!value};
        if (page) { page.properties = { ...(page.properties||{}), ...props }; page.last_edited_time = new Date().toISOString(); }
        else rows.push(basePage(rows[0] && rows[0].parent,props));
        await saveSnapshot(db,snapshot);
        return response({ok:true,action:page?"updated":"created"},200,corsOrigin);
      }
      if (path === "/api/pages" && request.method === "POST") {
        const body = await readJson(request), snapshot = await loadSnapshot(db);
        if (!snapshot || !snapshot.data) return response({ok:false,error:"Migration snapshot is missing."},404,corsOrigin);
        if (body.sourceKey !== "goals" || !body.properties) return response({ok:false,error:"Unsupported page collection."},400,corsOrigin);
        const rows = snapshot.data.goals = Array.isArray(snapshot.data.goals)?snapshot.data.goals:[];
        const page = basePage(rows[0] && rows[0].parent,body.properties);
        rows.push(page); await saveSnapshot(db,snapshot);
        return response({ok:true,page},200,corsOrigin);
      }
      if (path === "/api/pages" && request.method === "PATCH") {
        const body = await readJson(request), snapshot = await loadSnapshot(db);
        if (!snapshot || !snapshot.data) return response({ok:false,error:"Migration snapshot is missing."},404,corsOrigin);
        const found = findCollection(snapshot.data,String(body.pageId || ""));
        if (!found) return response({ok:false,error:"Record not found."},404,corsOrigin);
        found.page.properties = { ...(found.page.properties||{}), ...(body.properties||{}) };
        found.page.last_edited_time = new Date().toISOString();
        await saveSnapshot(db,snapshot);
        return response({ok:true,page:found.page},200,corsOrigin);
      }
      return response({ ok:false, error:"Not found." },404,corsOrigin);
    } catch (error) {
      return response({ ok:false, error: error && error.message || "Internal error." },500,corsOrigin);
    }
  }
};
