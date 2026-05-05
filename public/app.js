const state = {
  user: null,
  workouts: [],
  goals: [],
  stats: null,
  authMode: "login",
  view: "dashboard",
  filters: {
    sport: "",
    from: "",
    to: ""
  }
};

const els = {
  authPanel: document.querySelector("#authPanel"),
  workspace: document.querySelector("#workspace"),
  authForm: document.querySelector("#authForm"),
  authMessage: document.querySelector("#authMessage"),
  authSubmit: document.querySelector("#authSubmit"),
  navButtons: document.querySelectorAll(".nav-button"),
  viewTitle: document.querySelector("#viewTitle"),
  todayLabel: document.querySelector("#todayLabel"),
  logoutButton: document.querySelector("#logoutButton"),
  refreshButton: document.querySelector("#refreshButton"),
  exportButton: document.querySelector("#exportButton"),
  weatherButton: document.querySelector("#weatherButton"),
  weatherBox: document.querySelector("#weatherBox"),
  workoutForm: document.querySelector("#workoutForm"),
  workoutSubmit: document.querySelector("#workoutSubmit"),
  workoutCancel: document.querySelector("#workoutCancel"),
  workoutFilters: document.querySelector("#workoutFilters"),
  clearFilters: document.querySelector("#clearFilters"),
  goalForm: document.querySelector("#goalForm"),
  goalSubmit: document.querySelector("#goalSubmit"),
  goalCancel: document.querySelector("#goalCancel"),
  statWorkouts: document.querySelector("#statWorkouts"),
  statMinutes: document.querySelector("#statMinutes"),
  statAverage: document.querySelector("#statAverage"),
  sportBars: document.querySelector("#sportBars"),
  recentWorkouts: document.querySelector("#recentWorkouts"),
  workoutList: document.querySelector("#workoutList"),
  goalList: document.querySelector("#goalList"),
  profileName: document.querySelector("#profileName"),
  profileAvatar: document.querySelector("#profileAvatar"),
  profileEmail: document.querySelector("#profileEmail"),
  profileCity: document.querySelector("#profileCity"),
  profileSince: document.querySelector("#profileSince"),
  profileActivity: document.querySelector("#profileActivity"),
  profileTopSport: document.querySelector("#profileTopSport"),
  profileLongest: document.querySelector("#profileLongest"),
  profileAverage: document.querySelector("#profileAverage"),
  profileMiniChart: document.querySelector("#profileMiniChart"),
  profileGoalRings: document.querySelector("#profileGoalRings")
};

const viewTitles = {
  dashboard: "Обзор",
  workouts: "Тренировки",
  goals: "Цели",
  profile: "Профиль"
};

function setDefaultDates() {
  const today = new Date();
  const deadline = new Date();
  deadline.setDate(deadline.getDate() + 30);
  els.workoutForm.elements.date.max = localDateKey(today);
  if (!els.workoutForm.elements.date.value) els.workoutForm.elements.date.valueAsDate = today;
  if (!els.goalForm.elements.deadline.value) els.goalForm.elements.deadline.valueAsDate = deadline;
}

function localDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function setTodayLabel() {
  els.todayLabel.textContent = new Intl.DateTimeFormat("ru-RU", {
    weekday: "long",
    day: "numeric",
    month: "long"
  }).format(new Date());
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    },
    credentials: "same-origin",
    ...options
  });
  if (response.status === 204) return null;
  if (response.headers.get("content-type")?.includes("text/csv")) return response.text();
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Ошибка запроса");
  return data;
}

function formData(form) {
  return Object.fromEntries(new FormData(form).entries());
}

function queryFromFilters() {
  const params = new URLSearchParams();
  Object.entries(state.filters).forEach(([key, value]) => {
    if (value) params.set(key, value);
  });
  const query = params.toString();
  return query ? `?${query}` : "";
}

function intensityLabel(value) {
  return {
    low: "низкая",
    medium: "средняя",
    high: "высокая"
  }[value] || value;
}

function renderShell() {
  const isAuth = Boolean(state.user);
  els.authPanel.classList.toggle("hidden", isAuth);
  els.workspace.classList.toggle("hidden", !isAuth);
  els.logoutButton.classList.toggle("hidden", !isAuth);
  els.exportButton.classList.toggle("hidden", !isAuth);
  els.navButtons.forEach((button) => {
    button.classList.toggle("active", button.dataset.view === state.view);
  });
  document.querySelectorAll(".view").forEach((view) => {
    view.classList.toggle("hidden", view.id !== `${state.view}View`);
  });
  els.viewTitle.textContent = viewTitles[state.view];
  if (state.user) {
    els.profileName.textContent = state.user.name;
    els.profileAvatar.textContent = state.user.name.trim().slice(0, 1).toUpperCase() || "S";
    els.profileEmail.textContent = state.user.email;
    els.profileCity.textContent = state.user.city;
    els.profileSince.textContent = formatDate(state.user.createdAt);
    const stats = state.stats || { totalWorkouts: 0, totalMinutes: 0, goals: [] };
    els.profileActivity.textContent = `В дневнике ${stats.totalWorkouts} тренировок, ${stats.totalMinutes} минут активности и ${stats.goals.length} целей`;
    renderProfileAnalytics();
  }
}

function renderAuthMode() {
  document.querySelectorAll("[data-auth-mode]").forEach((button) => {
    button.classList.toggle("active", button.dataset.authMode === state.authMode);
  });
  document.querySelectorAll(".register-only").forEach((item) => {
    item.classList.toggle("hidden", state.authMode !== "register");
  });
  els.authSubmit.textContent = state.authMode === "login" ? "Войти" : "Создать аккаунт";
}

function emptyItem(text) {
  return `<div class="item"><p class="meta">${text}</p></div>`;
}

function renderStats() {
  const stats = state.stats || { totalWorkouts: 0, totalMinutes: 0, avgMinutes: 0, bySport: {} };
  els.statWorkouts.textContent = stats.totalWorkouts;
  els.statMinutes.textContent = stats.totalMinutes;
  els.statAverage.textContent = `${stats.avgMinutes} мин`;

  const max = Math.max(...Object.values(stats.bySport), 1);
  const rows = Object.entries(stats.bySport).map(([sport, minutes]) => {
    const width = Math.round((minutes / max) * 100);
    return `
      <div class="bar-row">
        <strong>${escapeHtml(sport)}</strong>
        <span class="bar-track"><span class="bar-fill" style="width:${width}%"><span>${minutes}</span></span></span>
      </div>
    `;
  });
  els.sportBars.innerHTML = rows.length ? rows.join("") : emptyItem("Добавьте тренировки, чтобы увидеть распределение нагрузки");
}

function workoutMarkup(workout, withActions = true) {
  return `
    <article class="item">
      <div>
        <h4>${escapeHtml(workout.title)} <span class="tag">${escapeHtml(workout.sport)}</span></h4>
        <p class="meta">${formatDateShort(workout.date)} · ${workout.minutes} мин · ${intensityLabel(workout.intensity)}</p>
        ${workout.notes ? `<p class="meta">${escapeHtml(workout.notes)}</p>` : ""}
      </div>
      ${
        withActions
          ? `<div class="item-actions">
              <button class="ghost" type="button" data-edit-workout="${workout.id}">Изменить</button>
              <button class="danger" type="button" data-delete-workout="${workout.id}">Удалить</button>
            </div>`
          : ""
      }
    </article>
  `;
}

function goalMarkup(goal) {
  const progress = state.stats?.goals?.find((item) => item.id === goal.id)?.progress || 0;
  const metric = goal.metric === "minutes" ? "минут" : "тренировок";
  return `
    <article class="item">
      <div class="progress">
        <h4>${escapeHtml(goal.title)}</h4>
        <p class="meta">Цель: ${goal.target} ${metric} до ${formatDateShort(goal.deadline)}</p>
        <span class="progress-track"><span class="progress-fill" style="width:${progress}%"></span></span>
        <p class="meta">Выполнено: ${progress}%</p>
      </div>
      <div class="item-actions">
        <button class="ghost" type="button" data-edit-goal="${goal.id}">Изменить</button>
        <button class="danger" type="button" data-delete-goal="${goal.id}">Удалить</button>
      </div>
    </article>
  `;
}

function renderLists() {
  els.recentWorkouts.innerHTML = state.workouts.slice(0, 4).map((item) => workoutMarkup(item, false)).join("") || emptyItem("Пока нет тренировок");
  els.workoutList.innerHTML = state.workouts.map((item) => workoutMarkup(item)).join("") || emptyItem("По выбранным условиям тренировок нет");
  els.goalList.innerHTML = state.goals.map((item) => goalMarkup(item)).join("") || emptyItem("Пока нет целей");
}

function renderProfileAnalytics() {
  const workouts = state.workouts;
  const stats = state.stats || { avgMinutes: 0, goals: [], bySport: {} };
  const topSport = Object.entries(stats.bySport).sort((a, b) => b[1] - a[1])[0];
  const longest = workouts.reduce((max, item) => Number(item.minutes) > Number(max.minutes || 0) ? item : max, {});

  els.profileTopSport.textContent = topSport ? `${topSport[0]} · ${topSport[1]} мин` : "Нет данных";
  els.profileLongest.textContent = longest.title ? `${longest.minutes} мин` : "0 мин";
  els.profileAverage.textContent = `${stats.avgMinutes || 0} мин`;

  renderMiniChart(workouts);
  renderGoalRings(stats.goals || []);
}

function renderMiniChart(workouts) {
  const recent = [...workouts].sort((a, b) => a.date.localeCompare(b.date)).slice(-7);
  const max = Math.max(...recent.map((item) => Number(item.minutes)), 1);
  els.profileMiniChart.innerHTML = recent.length
    ? recent.map((item) => {
        const height = Math.max(18, Math.round((Number(item.minutes) / max) * 100));
        const label = formatDateShort(item.date);
        return `
          <div class="mini-column">
            <span class="mini-value">${item.minutes}</span>
            <span class="mini-bar" style="height:${height}%"></span>
            <span class="mini-label">${label}</span>
          </div>
        `;
      }).join("")
    : emptyItem("Нет тренировок для графика");
}

function renderGoalRings(goals) {
  els.profileGoalRings.innerHTML = goals.length
    ? goals.slice(0, 3).map((goal) => {
        const progress = Math.min(100, Number(goal.progress) || 0);
        return `
          <article class="goal-ring" style="--progress:${progress * 3.6}deg">
            <strong>${progress}%</strong>
            <span>${escapeHtml(goal.title)}</span>
          </article>
        `;
      }).join("")
    : emptyItem("Пока нет активных целей");
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  }[char]));
}

function formatDate(value) {
  if (!value) return "сегодня";
  return formatDateShort(value);
}

function formatDateShort(value) {
  if (!value) return "";
  const date = new Date(`${String(value).slice(0, 10)}T00:00:00`);
  return new Intl.DateTimeFormat("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric"
  }).format(date);
}

function fillForm(form, item) {
  Object.entries(item).forEach(([key, value]) => {
    if (form.elements[key]) form.elements[key].value = value ?? "";
  });
}

function resetWorkoutForm() {
  els.workoutForm.reset();
  els.workoutForm.elements.id.value = "";
  els.workoutSubmit.textContent = "Добавить";
  els.workoutCancel.classList.add("hidden");
  setDefaultDates();
}

function resetGoalForm() {
  els.goalForm.reset();
  els.goalForm.elements.id.value = "";
  els.goalSubmit.textContent = "Сохранить";
  els.goalCancel.classList.add("hidden");
  setDefaultDates();
}

async function loadAll() {
  const [workouts, goals, stats] = await Promise.all([
    api(`/api/workouts${queryFromFilters()}`),
    api("/api/goals"),
    api("/api/stats")
  ]);
  state.workouts = workouts.workouts;
  state.goals = goals.goals;
  state.stats = stats.stats;
  renderStats();
  renderLists();
  renderShell();
}

async function init() {
  setTodayLabel();
  setDefaultDates();
  renderAuthMode();
  try {
    const data = await api("/api/me");
    state.user = data.user;
    await loadAll();
  } catch {
    renderShell();
  }
}

document.querySelectorAll("[data-auth-mode]").forEach((button) => {
  button.addEventListener("click", () => {
    state.authMode = button.dataset.authMode;
    els.authMessage.textContent = "";
    renderAuthMode();
  });
});

els.authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  els.authMessage.textContent = "";
  try {
    const data = await api(`/api/${state.authMode}`, {
      method: "POST",
      body: JSON.stringify(formData(els.authForm))
    });
    state.user = data.user;
    await loadAll();
  } catch (error) {
    els.authMessage.textContent = error.message;
  }
});

els.navButtons.forEach((button) => {
  button.addEventListener("click", () => {
    state.view = button.dataset.view;
    renderShell();
    window.scrollTo(0, 0);
  });
});

els.refreshButton.addEventListener("click", loadAll);

els.exportButton.addEventListener("click", () => {
  window.location.href = "/api/export/workouts.xls";
});

els.logoutButton.addEventListener("click", async () => {
  await api("/api/logout", { method: "POST" });
  state.user = null;
  state.workouts = [];
  state.goals = [];
  state.stats = null;
  renderShell();
});

els.weatherButton.addEventListener("click", async () => {
  els.weatherBox.textContent = "Запрос к внешнему API";
  const { weather } = await api("/api/weather");
  if (weather.error) {
    els.weatherBox.textContent = `${weather.city}: ${weather.error}`;
    return;
  }
  els.weatherBox.innerHTML = `
    <strong>${escapeHtml(weather.city)}</strong>
    <span>Температура: ${weather.temperature} C</span>
    <span>Ветер: ${weather.wind} км/ч</span>
    <span>Осадки: ${weather.precipitation} мм</span>
  `;
});

els.workoutForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = formData(els.workoutForm);
  const id = data.id;
  delete data.id;
  await api(id ? `/api/workouts/${id}` : "/api/workouts", {
    method: id ? "PUT" : "POST",
    body: JSON.stringify(data)
  });
  resetWorkoutForm();
  await loadAll();
});

els.workoutCancel.addEventListener("click", resetWorkoutForm);

els.workoutFilters.addEventListener("submit", async (event) => {
  event.preventDefault();
  state.filters = formData(els.workoutFilters);
  await loadAll();
});

els.clearFilters.addEventListener("click", async () => {
  els.workoutFilters.reset();
  state.filters = { sport: "", from: "", to: "" };
  await loadAll();
});

els.goalForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = formData(els.goalForm);
  const id = data.id;
  delete data.id;
  await api(id ? `/api/goals/${id}` : "/api/goals", {
    method: id ? "PUT" : "POST",
    body: JSON.stringify(data)
  });
  resetGoalForm();
  await loadAll();
});

els.goalCancel.addEventListener("click", resetGoalForm);

document.addEventListener("click", async (event) => {
  const workoutId = event.target.dataset.deleteWorkout;
  const editWorkoutId = event.target.dataset.editWorkout;
  const goalId = event.target.dataset.deleteGoal;
  const editGoalId = event.target.dataset.editGoal;

  if (editWorkoutId) {
    const workout = state.workouts.find((item) => item.id === editWorkoutId);
    if (!workout) return;
    fillForm(els.workoutForm, workout);
    els.workoutSubmit.textContent = "Сохранить";
    els.workoutCancel.classList.remove("hidden");
    els.workoutForm.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  if (workoutId) {
    await api(`/api/workouts/${workoutId}`, { method: "DELETE" });
    await loadAll();
  }

  if (editGoalId) {
    const goal = state.goals.find((item) => item.id === editGoalId);
    if (!goal) return;
    fillForm(els.goalForm, goal);
    els.goalSubmit.textContent = "Сохранить изменения";
    els.goalCancel.classList.remove("hidden");
    els.goalForm.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  if (goalId) {
    await api(`/api/goals/${goalId}`, { method: "DELETE" });
    await loadAll();
  }
});

init();
