const ALLOWED_ORIGIN = "https://faezefaraji12.github.io";
const NOTION_VERSION = "2026-03-11";

const SOURCES = {
  habits: "85c32528-b113-4e05-8777-a7be36e81dcd",
  tasks: "f6e4593e-02cf-4f3a-90c7-c5802b646c74",
  monthly: "98646938-d6c7-4c3c-8328-54cfbc6cff32",
  finance: "4754476e-1162-41a3-81a1-02feb1239234",
  body: "435f907c-acfc-812a-915e-000b784d08ac",
  achievements: "bfa40b30-7752-4351-a931-9a1b8d2f948d",
  levels: "169eae75-4ec0-445d-9dce-2b2a19726a5a",
  categoryXP: "435f907c-acfc-81c8-be55-000b32bd96d9",
  goals: "df758bda-2e6c-4f74-bf4c-034b6c29cb3b"
};

function headers(origin) {
  return {
    "Access-Control-Allow-Origin": origin === ALLOWED_ORIGIN ? ALLOWED_ORIGIN : "null",
    "Access-Control-Allow-Methods": "GET,POST,PATCH,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,Authorization",
    "Vary": "Origin"
  };
}
function json(data, status, origin) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...headers(origin), "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}
function pageId(value) {
  return String(value || "").replace(/-/g, "");
}
async function notion(env, path, method = "GET", body) {
  const response = await fetch("https://api.notion.com/v1" + path, {
    method,
    headers: {
      "Authorization": "Bearer " + env.NOTION_TOKEN,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json"
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    return { error: true, status: response.status, details: payload };
  }
  return payload;
}
async function querySource(env, id) {
  const results = [];
  let cursor;
  for (let page = 0; page < 100; page++) {
    const body = { page_size: 100 };
    if (cursor) body.start_cursor = cursor;
    const result = await notion(env, "/data_sources/" + id + "/query", "POST", body);
    if (result.error) throw new Error("Notion query failed (" + result.status + "): " + JSON.stringify(result.details));
    results.push(...(result.results || []));
    if (!result.has_more || !result.next_cursor) return results;
    cursor = result.next_cursor;
  }
  throw new Error("Notion data source exceeded the 10,000-row safety limit.");
}
export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: headers(origin) });
    }
    if (origin && origin !== ALLOWED_ORIGIN) return json({ error: "Origin not allowed" }, 403, origin);
    const url = new URL(request.url);
    if (url.pathname === "/api/health" && request.method === "GET") {
      return json({ ok: true, service: "cozy-life-notion-api" }, 200, origin);
    }
    if (!env.NOTION_TOKEN || !env.APP_PASSWORD) {
      return json({ error: "Worker secrets are not configured." }, 503, origin);
    }
    const auth = request.headers.get("Authorization") || "";
    if (auth !== "Bearer " + env.APP_PASSWORD) {
      return json({ error: "Unauthorized" }, 401, origin);
    }
    try {
      if (url.pathname === "/api/bootstrap" && request.method === "GET") {
        const entries = await Promise.all(Object.entries(SOURCES).map(async ([key, id]) => [key, await querySource(env, id)]));
        return json({ ok: true, fetchedAt: new Date().toISOString(), data: Object.fromEntries(entries) }, 200, origin);
      }
      if (url.pathname === "/api/daily-checkin" && request.method === "POST") {
        const body = await request.json();
        const day = String(body.day || "");
        const habits = body.habits;
        const allowed = ["🎸 Ukulele","🐍 Python","💊 Vitamins","📖 Reading","📵 Mindful Scrolling","🛏️ Sleep","🥗 Nutrition","🥣 1500 Calories","🧘 Movement","🧴 Skincare","🧺 Tidy Space","🪥 Brush Teeth"];
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !habits || typeof habits !== "object" ||
            allowed.some(name => typeof habits[name] !== "boolean") ||
            Object.keys(habits).some(name => !allowed.includes(name))) {
          return json({ error: "Invalid day or habit values." }, 400, origin);
        }
        const [existing, months] = await Promise.all([
          querySource(env, SOURCES.habits),
          querySource(env, SOURCES.monthly)
        ]);
        const matches = existing.filter(page => {
          const title = page.properties?.Day?.title || [];
          return title.map(item => item.plain_text || item.text?.content || "").join("") === day && !page.in_trash;
        }).sort((a,b) => String(b.created_time || "").localeCompare(String(a.created_time || "")));
        const month = months.find(page => (page.properties?.Start?.date?.start || "").slice(0, 7) === day.slice(0, 7));
        const properties = { Day: { title: [{ text: { content: day } }] } };
        for (const name of allowed) properties[name] = { checkbox: habits[name] };
        if (month) properties["Month Link"] = { relation: [{ id: month.id }] };
        if (matches.length) {
          const result = await notion(env, "/pages/" + pageId(matches[0].id), "PATCH", { properties });
          if (result.error) return json({ error: "Notion update failed", details: result.details }, result.status, origin);
          return json({ ok: true, action: "updated", page: result }, 200, origin);
        }
        const result = await notion(env, "/pages", "POST", {
          parent: { type: "data_source_id", data_source_id: SOURCES.habits },
          properties
        });
        if (result.error) return json({ error: "Notion create failed", details: result.details }, result.status, origin);
        return json({ ok: true, action: "created", page: result }, 201, origin);
      }
      if (url.pathname === "/api/reset-day" && request.method === "POST") {
        const body = await request.json();
        const day = String(body.day || "");
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
          return json({ error: "Invalid day." }, 400, origin);
        }
        const [tasks, habits, months] = await Promise.all([
          querySource(env, SOURCES.tasks),
          querySource(env, SOURCES.habits),
          querySource(env, SOURCES.monthly)
        ]);
        const dateOf = page => page.properties?.Date?.date?.start || "";
        const titleOf = page => (page.properties?.Day?.title || []).map(item => item.plain_text || item.text?.content || "").join("");
        const todaysTasks = tasks.filter(page => dateOf(page).slice(0, 10) === day && !page.in_trash);
        const archived = [];
        for (const page of todaysTasks) {
          const result = await notion(env, "/pages/" + pageId(page.id), "PATCH", { in_trash: true });
          if (result.error) {
            return json({ error: "Some tasks could not be archived in Notion.", details: result.details, archivedCount: archived.length }, result.status, origin);
          }
          archived.push(page.id);
        }
        const allowed = ["🎸 Ukulele","🐍 Python","💊 Vitamins","📖 Reading","📵 Mindful Scrolling","🛏️ Sleep","🥗 Nutrition","🥣 1500 Calories","🧘 Movement","🧴 Skincare","🧺 Tidy Space","🪥 Brush Teeth"];
        const existing = habits.filter(page => titleOf(page) === day && !page.in_trash)
          .sort((a,b) => String(b.created_time || "").localeCompare(String(a.created_time || "")));
        const month = months.find(page => (page.properties?.Start?.date?.start || "").slice(0, 7) === day.slice(0, 7));
        const properties = { Day: { title: [{ text: { content: day } }] } };
        for (const name of allowed) properties[name] = { checkbox: false };
        if (month) properties["Month Link"] = { relation: [{ id: month.id }] };
        let checkinAction = "none";
        if (existing.length) {
          const result = await notion(env, "/pages/" + pageId(existing[0].id), "PATCH", { properties });
          if (result.error) return json({ error: "Tasks archived, but habit check-ins could not be reset.", details: result.details, archivedCount: archived.length }, result.status, origin);
          checkinAction = "reset";
        }
        return json({ ok: true, day, archivedTasks: archived.length, checkinAction }, 200, origin);
      }
      if (url.pathname === "/api/daily-task" && request.method === "POST") {
        const body = await request.json();
        const day = String(body.day || "");
        const task = String(body.task || "").trim();
        const category = String(body.category || "Life");
        const done = body.done;
        const allowedCategories = ["Life", "Health", "Work", "Selfcare"];
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !task || task.length > 200 ||
            typeof done !== "boolean" || !allowedCategories.includes(category)) {
          return json({ error: "Invalid task, date, category, or done value." }, 400, origin);
        }
        const [tasks, months] = await Promise.all([
          querySource(env, SOURCES.tasks),
          querySource(env, SOURCES.monthly)
        ]);
        const titleOf = page => (page.properties?.Task?.title || []).map(item => item.plain_text || item.text?.content || "").join("");
        const dateOf = page => page.properties?.Date?.date?.start || "";
        const matches = tasks.filter(page => !page.in_trash && titleOf(page) === task && dateOf(page).slice(0, 10) === day)
          .sort((a, b) => String(b.created_time || "").localeCompare(String(a.created_time || "")));
        const month = months.find(page => (page.properties?.Start?.date?.start || "").slice(0, 7) === day.slice(0, 7));
        const properties = {
          Task: { title: [{ text: { content: task } }] },
          Date: { date: { start: day } },
          Done: { checkbox: done },
          Status: { status: { name: done ? "Completed" : "Not Started" } },
          Category: { select: { name: category } },
          "Base XP": { number: 1 }
        };
        if (month) properties["Month Link"] = { relation: [{ id: month.id }] };
        const target = matches[0];
        const result = target
          ? await notion(env, "/pages/" + pageId(target.id), "PATCH", { properties })
          : await notion(env, "/pages", "POST", {
              parent: { type: "data_source_id", data_source_id: SOURCES.tasks },
              properties
            });
        if (result.error) return json({ error: target ? "Notion task update failed" : "Notion task create failed", details: result.details }, result.status, origin);
        let monthTasksLinked = false;
        if (month && result.id) {
          const linkedTasks = month.properties?.Tasks?.relation || [];
          const linkedIds = new Set(linkedTasks.map(item => pageId(item.id)));
          linkedIds.add(pageId(result.id));
          const relationUpdate = await notion(env, "/pages/" + pageId(month.id), "PATCH", {
            properties: { Tasks: { relation: Array.from(linkedIds).map(id => ({ id })) } }
          });
          if (relationUpdate.error) {
            return json({ error: "Task saved, but Monthly Snapshot relation update failed", details: relationUpdate.details, taskPageId: result.id }, relationUpdate.status, origin);
          }
          monthTasksLinked = true;
        }
        return json({ ok: true, action: target ? "updated" : "created", page: result, monthLinked: !!month, monthTasksLinked }, target ? 200 : 201, origin);
      }
      if (url.pathname === "/api/pages" && request.method === "POST") {
        const body = await request.json();
        const sourceId = SOURCES[body.sourceKey];
        if (!sourceId || !body.properties || typeof body.properties !== "object") {
          return json({ error: "Invalid sourceKey or properties." }, 400, origin);
        }
        const result = await notion(env, "/pages", "POST", {
          parent: { type: "data_source_id", data_source_id: sourceId },
          properties: body.properties
        });
        if (result.error) return json({ error: "Notion create failed", details: result.details }, result.status, origin);
        return json({ ok: true, page: result }, 201, origin);
      }
      if (url.pathname === "/api/pages" && request.method === "PATCH") {
        const body = await request.json();
        const id = pageId(body.pageId);
        if (!/^[a-f0-9]{32}$/i.test(id) || !body.properties || typeof body.properties !== "object") {
          return json({ error: "Invalid pageId or properties." }, 400, origin);
        }
        const result = await notion(env, "/pages/" + id, "PATCH", { properties: body.properties });
        if (result.error) return json({ error: "Notion update failed", details: result.details }, result.status, origin);
        return json({ ok: true, page: result }, 200, origin);
      }
      return json({ error: "Not found" }, 404, origin);
    } catch (error) {
      return json({ error: "Sync request failed", message: String(error.message || error) }, 500, origin);
    }
  }
};
