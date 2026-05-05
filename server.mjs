import http from "node:http";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(__dirname, "public");
const dataDir = path.join(__dirname, "data");
const dbPath = path.join(dataDir, "sportflow.sqlite");
const oldJsonPath = path.join(dataDir, "db.json");
const logPath = path.join(dataDir, "app.log");
const PORT = Number(process.env.PORT || 3000);
const TOKEN_SECRET = process.env.TOKEN_SECRET || "coursework-dev-secret-change-me";

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8"
};

let db;

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function initStorage() {
  await fs.mkdir(dataDir, { recursive: true });
  db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      city TEXT NOT NULL DEFAULT 'Москва',
      salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workouts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      sport TEXT NOT NULL,
      date TEXT NOT NULL,
      minutes INTEGER NOT NULL,
      intensity TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS goals (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      target INTEGER NOT NULL,
      metric TEXT NOT NULL,
      deadline TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS weather_requests (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      city TEXT NOT NULL,
      temperature REAL,
      wind REAL,
      precipitation REAL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);
  await migrateJsonIfNeeded();
}

async function migrateJsonIfNeeded() {
  const count = db.prepare("SELECT COUNT(*) AS count FROM users").get().count;
  if (count > 0) return;
  let transactionStarted = false;
  try {
    const raw = await fs.readFile(oldJsonPath, "utf8");
    const oldDb = JSON.parse(raw);
    if (!Array.isArray(oldDb.users) || oldDb.users.length === 0) return;
    const insertUser = db.prepare(`
      INSERT OR IGNORE INTO users (id, name, email, city, salt, password_hash, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const insertWorkout = db.prepare(`
      INSERT OR IGNORE INTO workouts (id, user_id, title, sport, date, minutes, intensity, notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertGoal = db.prepare(`
      INSERT OR IGNORE INTO goals (id, user_id, title, target, metric, deadline, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    db.exec("BEGIN");
    transactionStarted = true;
    for (const user of oldDb.users || []) {
      insertUser.run(user.id, user.name, user.email, user.city || "Moscow", user.salt, user.passwordHash, user.createdAt);
    }
    for (const workout of oldDb.workouts || []) {
      insertWorkout.run(
        workout.id,
        workout.userId,
        workout.title,
        workout.sport,
        workout.date,
        Number(workout.minutes),
        workout.intensity,
        workout.notes || "",
        workout.createdAt,
        workout.updatedAt || null
      );
    }
    for (const goal of oldDb.goals || []) {
      insertGoal.run(goal.id, goal.userId, goal.title, Number(goal.target), goal.metric, goal.deadline, goal.createdAt, goal.updatedAt || null);
    }
    db.exec("COMMIT");
    await logEvent("info", "json_migrated_to_sqlite", {});
  } catch {
    if (transactionStarted) db.exec("ROLLBACK");
  }
}

async function logEvent(level, message, meta = {}) {
  const entry = {
    time: new Date().toISOString(),
    level,
    message,
    meta
  };
  await fs.appendFile(logPath, `${JSON.stringify(entry)}\n`, "utf8");
}

function send(res, status, body, headers = {}) {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    ...headers
  });
  res.end(payload);
}

function sendJson(res, status, body) {
  send(res, status, body, { "Cache-Control": "no-store" });
}

function parseCookies(header = "") {
  return Object.fromEntries(
    header
      .split(";")
      .map((part) => part.trim().split("="))
      .filter(([key, value]) => key && value)
      .map(([key, value]) => [key, decodeURIComponent(value)])
  );
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw new ApiError(413, "Слишком большой запрос");
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new ApiError(400, "Некорректный JSON");
  }
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.pbkdf2Sync(password, salt, 120000, 64, "sha512").toString("hex");
  return { salt, hash };
}

function verifyPassword(password, user) {
  const { hash } = hashPassword(password, user.salt);
  return crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(user.passwordHash, "hex"));
}

function sign(payload) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = crypto.createHmac("sha256", TOKEN_SECRET).update(encoded).digest("base64url");
  return `${encoded}.${signature}`;
}

function verifyToken(token) {
  try {
    if (!token || !token.includes(".")) return null;
    const [encoded, signature] = token.split(".");
    const expected = crypto.createHmac("sha256", TOKEN_SECRET).update(encoded).digest("base64url");
    if (signature.length !== expected.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

function rowToUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    city: row.city,
    salt: row.salt,
    passwordHash: row.password_hash,
    createdAt: row.created_at
  };
}

function rowToWorkout(row) {
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    sport: row.sport,
    date: row.date,
    minutes: row.minutes,
    intensity: row.intensity,
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function rowToGoal(row) {
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    target: row.target,
    metric: row.metric,
    deadline: row.deadline,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function displayCity(city) {
  return {
    Moscow: "Москва",
    "Saint Petersburg": "Санкт-Петербург",
    Kazan: "Казань",
    Sochi: "Сочи",
    Novosibirsk: "Новосибирск"
  }[city] || city || "Москва";
}

async function requireUser(req) {
  const cookies = parseCookies(req.headers.cookie);
  const authHeader = req.headers.authorization || "";
  const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  const payload = verifyToken(cookies.session || bearer);
  if (!payload) throw new ApiError(401, "Нужно войти в аккаунт");
  const user = rowToUser(db.prepare("SELECT * FROM users WHERE id = ?").get(payload.sub));
  if (!user) throw new ApiError(401, "Пользователь не найден");
  return user;
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    city: displayCity(user.city),
    createdAt: user.createdAt
  };
}

function validateEmail(email) {
  return typeof email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function localDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function validateWorkout(input) {
  const title = String(input.title || "").trim();
  const sport = String(input.sport || "").trim();
  const date = String(input.date || "").trim();
  const minutes = Number(input.minutes);
  const intensity = String(input.intensity || "medium");
  const notes = String(input.notes || "").trim();
  if (title.length < 2) throw new ApiError(400, "Введите название тренировки");
  if (!sport) throw new ApiError(400, "Выберите вид спорта");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ApiError(400, "Введите дату");
  if (date > localDateKey()) throw new ApiError(400, "Нельзя добавить тренировку на будущую дату");
  if (!Number.isFinite(minutes) || minutes < 5 || minutes > 600) throw new ApiError(400, "Длительность должна быть от 5 до 600 минут");
  if (!["low", "medium", "high"].includes(intensity)) throw new ApiError(400, "Некорректная интенсивность");
  return { title, sport, date, minutes, intensity, notes };
}

function validateGoal(input) {
  const title = String(input.title || "").trim();
  const target = Number(input.target);
  const metric = String(input.metric || "minutes").trim();
  const deadline = String(input.deadline || "").trim();
  if (title.length < 3) throw new ApiError(400, "Введите цель");
  if (!Number.isFinite(target) || target <= 0) throw new ApiError(400, "Цель должна быть положительным числом");
  if (!["minutes", "workouts"].includes(metric)) throw new ApiError(400, "Некорректная метрика");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(deadline)) throw new ApiError(400, "Введите дедлайн");
  return { title, target, metric, deadline };
}

function userWorkouts(userId, filters = {}) {
  const where = ["user_id = ?"];
  const params = [userId];
  if (filters.sport) {
    where.push("sport = ?");
    params.push(filters.sport);
  }
  if (filters.from) {
    where.push("date >= ?");
    params.push(filters.from);
  }
  if (filters.to) {
    where.push("date <= ?");
    params.push(filters.to);
  }
  return db
    .prepare(`SELECT * FROM workouts WHERE ${where.join(" AND ")} ORDER BY date DESC, created_at DESC`)
    .all(...params)
    .map(rowToWorkout);
}

function userGoals(userId) {
  return db.prepare("SELECT * FROM goals WHERE user_id = ? ORDER BY deadline ASC, created_at DESC").all(userId).map(rowToGoal);
}

function calculateStats(workouts, goals) {
  const totalMinutes = workouts.reduce((sum, item) => sum + Number(item.minutes), 0);
  const totalWorkouts = workouts.length;
  const bySport = workouts.reduce((acc, item) => {
    acc[item.sport] = (acc[item.sport] || 0) + Number(item.minutes);
    return acc;
  }, {});
  return {
    totalMinutes,
    totalWorkouts,
    avgMinutes: totalWorkouts ? Math.round(totalMinutes / totalWorkouts) : 0,
    bySport,
    goals: goals.map((goal) => {
      const value = goal.metric === "minutes" ? totalMinutes : totalWorkouts;
      return {
        ...goal,
        progress: Math.min(100, Math.round((value / goal.target) * 100))
      };
    })
  };
}

async function weatherForCity(city) {
  const coordinates = {
    Москва: [55.7558, 37.6173],
    "Санкт-Петербург": [59.9311, 30.3609],
    Казань: [55.7961, 49.1064],
    Сочи: [43.5855, 39.7231],
    Новосибирск: [55.0084, 82.9357],
    Moscow: [55.7558, 37.6173],
    "Saint Petersburg": [59.9311, 30.3609],
    Kazan: [55.7961, 49.1064],
    Sochi: [43.5855, 39.7231],
    Novosibirsk: [55.0084, 82.9357]
  };
  const [latitude, longitude] = coordinates[city] || coordinates["Москва"];
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current=temperature_2m,wind_speed_10m,precipitation&timezone=auto`;
  const response = await fetch(url, { signal: AbortSignal.timeout(4000) });
  if (!response.ok) throw new Error(`Weather API status ${response.status}`);
  const data = await response.json();
  return {
    city: displayCity(city),
    temperature: data.current?.temperature_2m,
    wind: data.current?.wind_speed_10m,
    precipitation: data.current?.precipitation,
    source: "open-meteo.com"
  };
}

function saveWeatherRequest(userId, weather, status) {
  db.prepare(`
    INSERT INTO weather_requests (id, user_id, city, temperature, wind, precipitation, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    userId,
    displayCity(weather.city),
    weather.temperature ?? null,
    weather.wind ?? null,
    weather.precipitation ?? null,
    status,
    new Date().toISOString()
  );
}

function createSession(res, user) {
  const token = sign({ sub: user.id, exp: Date.now() + 1000 * 60 * 60 * 24 });
  res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Set-Cookie": `session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Max-Age=86400; Path=/`,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  res.end(JSON.stringify({ user: publicUser(user) }));
}

function csvEscape(value) {
  return `"${String(value ?? "").replaceAll('"', '""')}"`;
}

function formatDateRu(value) {
  const [year, month, day] = String(value).slice(0, 10).split("-");
  return `${day}.${month}.${year}`;
}

function intensityRu(value) {
  return {
    low: "низкая",
    medium: "средняя",
    high: "высокая"
  }[value] || value;
}

function exportWorkoutsCsv(workouts) {
  const rows = [
    ["Дата", "Вид спорта", "Название", "Минуты", "Интенсивность", "Комментарий"],
    ...workouts.map((item) => [formatDateRu(item.date), item.sport, item.title, item.minutes, intensityRu(item.intensity), item.notes])
  ];
  return rows.map((row) => row.map(csvEscape).join(";")).join("\r\n");
}

function htmlEscape(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function exportWorkoutsExcel(workouts) {
  const rows = [
    ["Дата", "Вид спорта", "Тренировка", "Минуты", "Интенсивность", "Комментарий"],
    ...workouts.map((item) => [formatDateRu(item.date), item.sport, item.title, item.minutes, intensityRu(item.intensity), item.notes])
  ];
  const tableRows = rows
    .map((row, index) => {
      const tag = index === 0 ? "th" : "td";
      return `<tr>${row.map((cell) => `<${tag}>${htmlEscape(cell)}</${tag}>`).join("")}</tr>`;
    })
    .join("");
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      table { border-collapse: collapse; font-family: Arial, sans-serif; }
      th, td { border: 1px solid #999; padding: 8px 10px; }
      th { background: #e7eee9; font-weight: 700; }
    </style>
  </head>
  <body>
    <table>${tableRows}</table>
  </body>
</html>`;
}

async function handleApi(req, res, url) {
  if (req.method === "POST" && url.pathname === "/api/register") {
    const body = await readBody(req);
    const name = String(body.name || "").trim();
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    const city = String(body.city || "Москва").trim();
    if (name.length < 2) throw new ApiError(400, "Введите имя");
    if (!validateEmail(email)) throw new ApiError(400, "Введите корректный email");
    if (password.length < 6) throw new ApiError(400, "Пароль должен быть не короче 6 символов");
    if (db.prepare("SELECT id FROM users WHERE email = ?").get(email)) throw new ApiError(409, "Email уже зарегистрирован");
    const { salt, hash } = hashPassword(password);
    const user = {
      id: crypto.randomUUID(),
      name,
      email,
      city,
      salt,
      passwordHash: hash,
      createdAt: new Date().toISOString()
    };
    db.prepare(`
      INSERT INTO users (id, name, email, city, salt, password_hash, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(user.id, user.name, user.email, user.city, user.salt, user.passwordHash, user.createdAt);
    await logEvent("info", "user_registered", { userId: user.id, email });
    return createSession(res, user);
  }

  if (req.method === "POST" && url.pathname === "/api/login") {
    const body = await readBody(req);
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    const user = rowToUser(db.prepare("SELECT * FROM users WHERE email = ?").get(email));
    if (!user || !verifyPassword(password, user)) {
      await logEvent("warn", "login_failed", { email });
      throw new ApiError(401, "Неверный email или пароль");
    }
    await logEvent("info", "user_login", { userId: user.id });
    return createSession(res, user);
  }

  if (req.method === "POST" && url.pathname === "/api/logout") {
    res.writeHead(204, {
      "Set-Cookie": "session=; HttpOnly; SameSite=Lax; Max-Age=0; Path=/"
    });
    return res.end();
  }

  if (req.method === "GET" && url.pathname === "/api/me") {
    const user = await requireUser(req);
    return sendJson(res, 200, { user: publicUser(user) });
  }

  if (req.method === "GET" && url.pathname === "/api/workouts") {
    const user = await requireUser(req);
    return sendJson(res, 200, {
      workouts: userWorkouts(user.id, {
        sport: url.searchParams.get("sport") || "",
        from: url.searchParams.get("from") || "",
        to: url.searchParams.get("to") || ""
      })
    });
  }

  if (req.method === "POST" && url.pathname === "/api/workouts") {
    const user = await requireUser(req);
    const workout = {
      id: crypto.randomUUID(),
      userId: user.id,
      ...validateWorkout(await readBody(req)),
      createdAt: new Date().toISOString(),
      updatedAt: null
    };
    db.prepare(`
      INSERT INTO workouts (id, user_id, title, sport, date, minutes, intensity, notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(workout.id, workout.userId, workout.title, workout.sport, workout.date, workout.minutes, workout.intensity, workout.notes, workout.createdAt, workout.updatedAt);
    await logEvent("info", "workout_created", { userId: user.id, workoutId: workout.id });
    return sendJson(res, 201, { workout });
  }

  if (req.method === "PUT" && url.pathname.startsWith("/api/workouts/")) {
    const user = await requireUser(req);
    const id = url.pathname.split("/").pop();
    const workout = validateWorkout(await readBody(req));
    const result = db.prepare(`
      UPDATE workouts
      SET title = ?, sport = ?, date = ?, minutes = ?, intensity = ?, notes = ?, updated_at = ?
      WHERE id = ? AND user_id = ?
    `).run(workout.title, workout.sport, workout.date, workout.minutes, workout.intensity, workout.notes, new Date().toISOString(), id, user.id);
    if (result.changes === 0) throw new ApiError(404, "Тренировка не найдена");
    await logEvent("info", "workout_updated", { userId: user.id, workoutId: id });
    return sendJson(res, 200, { workout: rowToWorkout(db.prepare("SELECT * FROM workouts WHERE id = ? AND user_id = ?").get(id, user.id)) });
  }

  if (req.method === "DELETE" && url.pathname.startsWith("/api/workouts/")) {
    const user = await requireUser(req);
    const id = url.pathname.split("/").pop();
    const result = db.prepare("DELETE FROM workouts WHERE id = ? AND user_id = ?").run(id, user.id);
    if (result.changes === 0) throw new ApiError(404, "Тренировка не найдена");
    await logEvent("info", "workout_deleted", { userId: user.id, workoutId: id });
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === "GET" && url.pathname === "/api/goals") {
    const user = await requireUser(req);
    return sendJson(res, 200, { goals: userGoals(user.id) });
  }

  if (req.method === "POST" && url.pathname === "/api/goals") {
    const user = await requireUser(req);
    const goal = {
      id: crypto.randomUUID(),
      userId: user.id,
      ...validateGoal(await readBody(req)),
      createdAt: new Date().toISOString(),
      updatedAt: null
    };
    db.prepare(`
      INSERT INTO goals (id, user_id, title, target, metric, deadline, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(goal.id, goal.userId, goal.title, goal.target, goal.metric, goal.deadline, goal.createdAt, goal.updatedAt);
    await logEvent("info", "goal_created", { userId: user.id, goalId: goal.id });
    return sendJson(res, 201, { goal });
  }

  if (req.method === "PUT" && url.pathname.startsWith("/api/goals/")) {
    const user = await requireUser(req);
    const id = url.pathname.split("/").pop();
    const goal = validateGoal(await readBody(req));
    const result = db.prepare(`
      UPDATE goals
      SET title = ?, target = ?, metric = ?, deadline = ?, updated_at = ?
      WHERE id = ? AND user_id = ?
    `).run(goal.title, goal.target, goal.metric, goal.deadline, new Date().toISOString(), id, user.id);
    if (result.changes === 0) throw new ApiError(404, "Цель не найдена");
    await logEvent("info", "goal_updated", { userId: user.id, goalId: id });
    return sendJson(res, 200, { goal: rowToGoal(db.prepare("SELECT * FROM goals WHERE id = ? AND user_id = ?").get(id, user.id)) });
  }

  if (req.method === "DELETE" && url.pathname.startsWith("/api/goals/")) {
    const user = await requireUser(req);
    const id = url.pathname.split("/").pop();
    const result = db.prepare("DELETE FROM goals WHERE id = ? AND user_id = ?").run(id, user.id);
    if (result.changes === 0) throw new ApiError(404, "Цель не найдена");
    await logEvent("info", "goal_deleted", { userId: user.id, goalId: id });
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === "GET" && url.pathname === "/api/stats") {
    const user = await requireUser(req);
    return sendJson(res, 200, { stats: calculateStats(userWorkouts(user.id), userGoals(user.id)) });
  }

  if (req.method === "GET" && url.pathname === "/api/export/workouts.csv") {
    const user = await requireUser(req);
    const csv = exportWorkoutsCsv(userWorkouts(user.id));
    res.writeHead(200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": "attachment; filename=\"sportflow-workouts.csv\"",
      "Cache-Control": "no-store"
    });
    await logEvent("info", "workouts_exported", { userId: user.id });
    return res.end(`\uFEFF${csv}`);
  }

  if (req.method === "GET" && url.pathname === "/api/export/workouts.xls") {
    const user = await requireUser(req);
    const excel = exportWorkoutsExcel(userWorkouts(user.id));
    res.writeHead(200, {
      "Content-Type": "application/vnd.ms-excel; charset=utf-8",
      "Content-Disposition": "attachment; filename=\"sportflow-workouts.xls\"",
      "Cache-Control": "no-store"
    });
    await logEvent("info", "workouts_exported_excel", { userId: user.id });
    return res.end(excel);
  }

  if (req.method === "GET" && url.pathname === "/api/weather") {
    const user = await requireUser(req);
    try {
      const weather = await weatherForCity(user.city || "Москва");
      saveWeatherRequest(user.id, weather, "success");
      await logEvent("info", "weather_loaded", { userId: user.id, city: weather.city });
      return sendJson(res, 200, { weather });
    } catch (error) {
      saveWeatherRequest(user.id, {
        city: user.city || "Москва",
        temperature: null,
        wind: null,
        precipitation: null
      }, "error");
      await logEvent("error", "weather_failed", { userId: user.id, error: error.message });
      return sendJson(res, 200, {
        weather: {
          city: user.city || "Москва",
          temperature: null,
          wind: null,
          precipitation: null,
          source: "fallback",
          error: "Внешний API временно недоступен"
        }
      });
    }
  }

  throw new ApiError(404, "Маршрут не найден");
}

async function serveStatic(req, res, url) {
  const requestedPath = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  const normalized = path.normalize(requestedPath).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(publicDir, normalized);
  if (!filePath.startsWith(publicDir)) return send(res, 403, "Forbidden");
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) throw new Error("Not a file");
    const ext = path.extname(filePath);
    res.writeHead(200, {
      "Content-Type": mimeTypes[ext] || "application/octet-stream",
      "X-Content-Type-Options": "nosniff"
    });
    return createReadStream(filePath).pipe(res);
  } catch {
    const index = await fs.readFile(path.join(publicDir, "index.html"));
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(index);
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
    } else {
      await serveStatic(req, res, url);
    }
  } catch (error) {
    const status = error instanceof ApiError ? error.status : 500;
    await logEvent(status >= 500 ? "error" : "warn", "request_failed", {
      method: req.method,
      path: url.pathname,
      error: error.message
    });
    sendJson(res, status, { error: error.message || "Ошибка сервера" });
  }
});

await initStorage();
server.listen(PORT, () => {
  console.log(`SportFlow запущен: http://localhost:${PORT}`);
});
