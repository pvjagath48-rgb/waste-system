/* global bootstrap, Chart */
"use strict";

const state = {
  user: null,
  dashboard: null,
  chart: null,
  requestModal: null,
  collectionModal: null,
  requestImagePath: null,
  confirmationImagePath: null,
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

function escapeHtml(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function formatNumber(value, decimals = 0) {
  return Number(value || 0).toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function formatDate(value, options = { month: "short", day: "numeric", year: "numeric" }) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleDateString(undefined, options);
}

function humanStatus(status) {
  return ({
    pending: "Pending",
    assigned: "Assigned",
    in_progress: "In progress",
    collected: "Collected",
    cancelled: "Cancelled",
  })[status] || status || "Unknown";
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers: {
      ...(options.body && !(options.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });
  const contentType = response.headers.get("content-type") || "";
  if (!response.ok) {
    let message = "Something went wrong. Please try again.";
    if (contentType.includes("application/json")) {
      const body = await response.json();
      message = body.error || message;
    }
    throw new Error(message);
  }
  if (contentType.includes("application/json")) return response.json();
  return response;
}

function toast(message, type = "success") {
  const element = document.createElement("div");
  element.className = `app-toast${type === "error" ? " error" : ""}`;
  element.innerHTML = `<i class="bi ${type === "error" ? "bi-exclamation-circle" : "bi-check-circle"}"></i><span>${escapeHtml(message)}</span>`;
  $("#toast-region").append(element);
  window.setTimeout(() => element.remove(), 4300);
}

function setFormError(element, message) {
  element.textContent = message;
  element.classList.remove("d-none");
  element.classList.remove("success");
}

function setFormMessage(element, message, success = false) {
  element.textContent = message;
  element.classList.toggle("success", success);
  element.classList.remove("d-none");
}

function clearFormError(element) {
  element.textContent = "";
  element.classList.add("d-none");
}

function setButtonBusy(button, busy, busyText = "Please wait...") {
  if (!button.dataset.defaultHtml) button.dataset.defaultHtml = button.innerHTML;
  button.disabled = busy;
  button.innerHTML = busy ? `<span class="spinner-border spinner-border-sm" aria-hidden="true"></span> ${escapeHtml(busyText)}` : button.dataset.defaultHtml;
}

function showAuth() {
  $("#auth-view").classList.remove("d-none");
  $("#app-view").classList.add("d-none");
}

function showApp() {
  $("#auth-view").classList.add("d-none");
  $("#app-view").classList.remove("d-none");
}

function switchAuthTab(tab) {
  const login = tab === "login";
  $("#login-tab").classList.toggle("active", login);
  $("#register-tab").classList.toggle("active", !login);
  $("#login-tab").setAttribute("aria-selected", String(login));
  $("#register-tab").setAttribute("aria-selected", String(!login));
  $("#login-form").classList.toggle("d-none", !login);
  $("#register-form").classList.toggle("d-none", login);
  $("#auth-title").textContent = login ? "Welcome back" : "Create your account";
  $("#auth-subtitle").textContent = login ? "Sign in to pick up where you left off." : "Join your community in making a difference.";
  $("#auth-error").classList.add("d-none");
}

function openSection(name) {
  const allowedSections = ["overview", "requests", "collectors", "reports"];
  if (!allowedSections.includes(name)) name = "overview";
  $$(".dashboard-section").forEach((section) => section.classList.remove("active"));
  const section = $(`#section-${name}`);
  if (!section || section.classList.contains("d-none")) name = "overview";
  $(`#section-${name}`).classList.add("active");
  $$(".side-link[data-section]").forEach((link) => link.classList.toggle("active", link.dataset.section === name));
  $("#breadcrumb-current").textContent = ({
    overview: "Overview",
    requests: state.user.role === "admin" ? "All requests" : state.user.role === "collector" ? "Assigned requests" : "My requests",
    collectors: "Collectors",
    reports: "Reports",
  })[name];
  $("#sidebar").classList.remove("open");
  $("#sidebar-overlay").classList.remove("open");
}

function metricCard(label, value, icon, tone, caption, unit = "") {
  return `<article class="metric-card"><div class="metric-top"><span class="metric-label">${escapeHtml(label)}</span><span class="metric-icon ${tone}"><i class="bi ${icon}"></i></span></div><div class="metric-value">${escapeHtml(value)}${unit ? `<small>${escapeHtml(unit)}</small>` : ""}</div><div class="metric-caption">${escapeHtml(caption)}</div></article>`;
}

function renderMetrics(metrics) {
  const role = state.user.role;
  let cards;
  if (role === "admin") {
    cards = [
      metricCard("Plastic collected", formatNumber(metrics.total_collected_kg, 1), "bi-recycle", "green", "Verified collection weight", "kg"),
      metricCard("Collection requests", formatNumber(metrics.total_requests), "bi-inboxes", "blue", "Requests received"),
      metricCard("Pending requests", formatNumber(metrics.pending_requests), "bi-hourglass-split", "amber", "Waiting for a collector"),
      metricCard("Completed collections", formatNumber(metrics.completed_collections), "bi-check2-circle", "green", "Successfully collected"),
      metricCard("Community members", formatNumber(metrics.total_users), "bi-people", "sage", "Registered citizens"),
    ];
  } else if (role === "collector") {
    cards = [
      metricCard("Assigned requests", formatNumber(metrics.total_requests), "bi-inboxes", "blue", "Your collection queue"),
      metricCard("In progress", formatNumber(state.dashboard.requests.filter((item) => item.status === "in_progress").length), "bi-truck", "amber", "Pickups underway"),
      metricCard("Completed collections", formatNumber(metrics.completed_collections), "bi-check2-circle", "green", "Successfully collected"),
      metricCard("Plastic collected", formatNumber(metrics.total_collected_kg, 1), "bi-recycle", "sage", "Verified collection weight", "kg"),
    ];
  } else {
    cards = [
      metricCard("Plastic collected", formatNumber(metrics.total_collected_kg, 1), "bi-recycle", "green", "Verified collection weight", "kg"),
      metricCard("My requests", formatNumber(metrics.total_requests), "bi-inboxes", "blue", "Collection requests submitted"),
      metricCard("Pending requests", formatNumber(metrics.pending_requests), "bi-hourglass-split", "amber", "Waiting for a collector"),
      metricCard("Completed collections", formatNumber(metrics.completed_collections), "bi-check2-circle", "sage", "Successfully collected"),
    ];
  }
  $("#metric-grid").innerHTML = cards.join("");
}

function renderChart(chartData) {
  const canvas = $("#collection-chart");
  if (!window.Chart || !canvas) return;
  if (state.chart) state.chart.destroy();
  const context = canvas.getContext("2d");
  const gradient = context.createLinearGradient(0, 0, 0, 220);
  gradient.addColorStop(0, "rgba(89, 143, 96, .19)");
  gradient.addColorStop(1, "rgba(89, 143, 96, 0)");
  const total = chartData.values.reduce((sum, value) => sum + Number(value || 0), 0);
  $("#chart-total").textContent = `${formatNumber(total, 1)} kg`;
  state.chart = new Chart(context, {
    type: "line",
    data: {
      labels: chartData.labels,
      datasets: [{
        data: chartData.values,
        borderColor: "#56895e",
        backgroundColor: gradient,
        fill: true,
        tension: 0.38,
        borderWidth: 2,
        pointRadius: 3,
        pointHoverRadius: 5,
        pointBackgroundColor: "#fff",
        pointBorderColor: "#56895e",
        pointBorderWidth: 2,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { displayColors: false, callbacks: { label: (contextItem) => `${formatNumber(contextItem.raw, 1)} kg` } } },
      scales: {
        x: { grid: { display: false }, border: { display: false }, ticks: { color: "#909b92", font: { family: "DM Sans", size: 10 } } },
        y: { beginAtZero: true, border: { display: false, dash: [3, 4] }, grid: { color: "#eff2ef" }, ticks: { color: "#909b92", font: { family: "DM Sans", size: 9 }, maxTicksLimit: 5, callback: (value) => `${value} kg` } },
      },
    },
  });
}

function renderRecent(rows) {
  const list = $("#recent-list");
  if (!rows.length) {
    list.innerHTML = `<div class="empty-state"><span class="empty-icon"><i class="bi bi-inboxes"></i></span><strong>Nothing to show just yet</strong><p>Your collection updates will appear here.</p></div>`;
    return;
  }
  list.innerHTML = rows.slice(0, 5).map((row) => {
    const waste = escapeHtml(row.waste_type);
    const owner = state.user.role === "admin" ? row.citizen?.full_name || "Community member" : "";
    const caption = [humanStatus(row.status), owner].filter(Boolean).join(" · ");
    return `<div class="recent-item"><span class="recent-item-icon"><i class="bi ${row.status === "collected" ? "bi-check2-circle" : "bi-recycle"}"></i></span><div class="recent-item-copy"><strong>${waste}</strong><span>${escapeHtml(caption)}</span></div><span class="recent-item-time">${escapeHtml(formatDate(row.created_at, { month: "short", day: "numeric" }))}</span></div>`;
  }).join("");
}

function locationCell(row) {
  const address = escapeHtml(row.address || "—");
  if (row.latitude != null && row.longitude != null) {
    const lat = Number(row.latitude);
    const lon = Number(row.longitude);
    const mapUrl = `https://www.openstreetmap.org/?mlat=${encodeURIComponent(lat)}&mlon=${encodeURIComponent(lon)}#map=16/${encodeURIComponent(lat)}/${encodeURIComponent(lon)}`;
    return `<a class="request-secondary" href="${mapUrl}" target="_blank" rel="noopener noreferrer" title="${address}">${address} <i class="bi bi-box-arrow-up-right"></i></a>`;
  }
  return `<span class="request-secondary" title="${address}">${address}</span>`;
}

function renderRequests() {
  const role = state.user.role;
  const requests = state.dashboard.requests || [];
  const columns = role === "admin"
    ? ["Request", "Citizen", "Waste type", "Approx. weight", "Location", "Submitted", "Status", "Assign"]
    : role === "collector"
      ? ["Request", "Citizen", "Waste type", "Approx. weight", "Location", "Status", "Collection"]
      : ["Request", "Waste type", "Approx. weight", "Location", "Submitted", "Status", "Photo", "Collected"];
  $("#request-head-row").innerHTML = columns.map((column) => `<th>${escapeHtml(column)}</th>`).join("");
  $("#request-nav-label").textContent = role === "admin" ? "All requests" : role === "collector" ? "Assigned requests" : "My requests";
  $("#requests-title").textContent = role === "admin" ? "All requests" : role === "collector" ? "Assigned requests" : "My requests";
  $("#requests-description").textContent = role === "admin"
    ? "Review incoming pickups and connect each request with a collector."
    : role === "collector"
      ? "See your assigned collection locations and update each pickup."
      : "Follow your collection requests from pickup to completion.";
  $("#new-request-button").classList.toggle("d-none", role !== "citizen");
  $("#requests-new-button").classList.toggle("d-none", role !== "citizen");
  const pending = requests.filter((item) => item.status === "pending").length;
  $("#request-count").textContent = String(pending);
  $("#request-count").classList.toggle("d-none", !pending);

  const search = ($("#request-search").value || "").trim().toLowerCase();
  const status = $("#status-filter").value;
  const filtered = requests.filter((row) => {
    const text = [
      row.id, row.waste_type, row.address, row.citizen?.full_name, row.status,
    ].join(" ").toLowerCase();
    return (!search || text.includes(search)) && (!status || row.status === status);
  });
  const collectors = state.dashboard.collectors || [];
  $("#request-table-body").innerHTML = filtered.map((row) => {
    const id = escapeHtml(row.id);
    const idShort = escapeHtml(row.id.slice(0, 8).toUpperCase());
    const waste = escapeHtml(row.waste_type);
    const citizen = escapeHtml(row.citizen?.full_name || "—");
    const statusPill = `<span class="status-pill status-${escapeHtml(row.status)}">${escapeHtml(humanStatus(row.status))}</span>`;
    const weight = `${formatNumber(row.quantity_kg, 1)} kg`;
    const location = locationCell(row);
    const date = escapeHtml(formatDate(row.created_at));
    if (role === "admin") {
      let action = `<span class="request-secondary">Already assigned</span>`;
      if (row.status === "pending") {
        const options = collectors.map((collector) => {
          const user = Array.isArray(collector.users) ? collector.users[0] : collector.users;
          const name = user?.full_name || "Collector";
          return `<option value="${escapeHtml(collector.id)}">${escapeHtml(name)}</option>`;
        }).join("");
        action = `<select class="assign-select" data-request-id="${id}" aria-label="Assign collector for request ${idShort}"><option value="">Assign...</option>${options}</select>`;
      } else {
        const assignedProfile = Array.isArray(row.collector?.users) ? row.collector.users[0] : row.collector?.users;
        const assignedName = assignedProfile?.full_name || "Assigned";
        action = `<span class="request-primary">${escapeHtml(assignedName)}</span><span class="request-secondary">Collection worker</span>`;
      }
      return `<tr><td><span class="request-id">#${idShort}</span></td><td><span class="request-primary">${citizen}</span><span class="request-secondary">${escapeHtml(row.citizen?.phone || "Citizen")}</span></td><td><span class="request-primary">${waste}</span></td><td>${escapeHtml(weight)}</td><td>${location}</td><td>${date}</td><td>${statusPill}</td><td>${action}</td></tr>`;
    }
    if (role === "collector") {
      const progressButton = row.status === "assigned"
        ? `<button class="table-action start-collection" type="button" data-request-id="${id}"><i class="bi bi-play-fill"></i> Start</button>`
        : "";
      const completeButton = row.status === "in_progress"
        ? `<button class="table-action complete-collection" type="button" data-request-id="${id}" data-waste="${waste}" data-quantity="${escapeHtml(row.quantity_kg)}"><i class="bi bi-check2"></i> Complete</button>`
        : row.status === "collected" ? `<span class="request-secondary">${formatNumber(row.collected_quantity_kg, 1)} kg recorded</span>` : "";
      return `<tr><td><span class="request-id">#${idShort}</span><span class="request-secondary">${date}</span></td><td><span class="request-primary">${citizen}</span><span class="request-secondary">${escapeHtml(row.citizen?.phone || "Citizen")}</span></td><td><span class="request-primary">${waste}</span></td><td>${escapeHtml(weight)}</td><td>${location}</td><td>${statusPill}</td><td>${progressButton}${completeButton}</td></tr>`;
    }
    const collected = row.collected_quantity_kg == null ? "—" : `${formatNumber(row.collected_quantity_kg, 1)} kg`;
    const image = row.image_url ? `<a class="table-action" href="${escapeHtml(row.image_url)}" target="_blank" rel="noopener noreferrer"><i class="bi bi-image"></i> View</a>` : `<span class="request-secondary">Not provided</span>`;
    return `<tr><td><span class="request-id">#${idShort}</span><span class="request-secondary">${date}</span></td><td><span class="request-primary">${waste}</span></td><td>${escapeHtml(weight)}</td><td>${location}</td><td>${date}</td><td>${statusPill}</td><td>${image}</td><td>${collected}</td></tr>`;
  }).join("");
  const empty = $("#empty-requests");
  empty.classList.toggle("d-none", filtered.length > 0);
  if (filtered.length === 0 && requests.length) {
    $("strong", empty).textContent = "No matching requests";
    $("p", empty).textContent = "Try changing the search or status filter.";
  } else {
    $("strong", empty).textContent = role === "admin" ? "No collection requests yet" : role === "collector" ? "No collections assigned yet" : "No collection requests yet";
    $("p", empty).textContent = role === "citizen" ? "Submit a collection request and it will appear here." : "When requests are available, they will appear here.";
  }
}

function renderCollectors(collectors) {
  $("#collector-count").textContent = `${collectors.length} ${collectors.length === 1 ? "member" : "members"}`;
  $("#collector-list").innerHTML = collectors.length ? collectors.map((collector) => {
    const profile = Array.isArray(collector.users) ? collector.users[0] : collector.users;
    const name = profile?.full_name || "Collector";
    const details = [profile?.phone, collector.vehicle_details].filter(Boolean).join(" · ") || "Collection team member";
    return `<div class="collector-card"><span class="collector-avatar"><i class="bi bi-person"></i></span><div class="collector-info"><strong>${escapeHtml(name)}</strong><span>${escapeHtml(details)}</span></div><span class="collector-status">Active</span></div>`;
  }).join("") : `<div class="empty-state"><span class="empty-icon"><i class="bi bi-people"></i></span><strong>No collectors yet</strong><p>Add a collector to start assigning collection requests.</p></div>`;
}

function renderReports(reports, requests) {
  const requestMap = new Map(requests.map((row) => [row.id, row]));
  const rows = reports.map((report) => {
    const row = requestMap.get(report.request_id);
    if (!row) return null;
    const proof = report.confirmation_image_url
      ? `<a class="report-photo" href="${escapeHtml(report.confirmation_image_url)}" target="_blank" rel="noopener noreferrer"><i class="bi bi-image"></i> View photo</a>`
      : "—";
    return `<tr><td><span class="request-id">#${escapeHtml(row.id.slice(0, 8).toUpperCase())}</span></td><td><span class="request-primary">${escapeHtml(row.citizen?.full_name || "Community member")}</span></td><td>${escapeHtml(row.waste_type)}</td><td><span class="request-primary">${formatNumber(report.collected_quantity_kg, 1)} kg</span><span class="request-secondary">${formatNumber(row.quantity_kg, 1)} kg estimated</span></td><td>${escapeHtml(formatDate(report.collected_at))}</td><td>${proof}</td></tr>`;
  }).filter(Boolean);
  $("#report-table-body").innerHTML = rows.join("");
  $("#empty-reports").classList.toggle("d-none", rows.length > 0);
}

function renderDashboard(data) {
  state.user = data.user;
  state.dashboard = data;
  showApp();
  const name = data.user.full_name || "Welcome";
  const firstName = name.split(/\s+/)[0];
  const roleLabel = ({ admin: "Administrator", collector: "Waste collector", citizen: "Community member" })[data.user.role] || "Member";
  $("#user-name").textContent = name;
  $("#user-role").textContent = roleLabel;
  $("#user-avatar").textContent = name.slice(0, 1).toUpperCase();
  $("#today-label").textContent = new Date().toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  $("#footer-year").textContent = String(new Date().getFullYear());
  $("#dashboard-title").textContent = `Good to have you here, ${firstName}.`;
  $("#dashboard-subtitle").textContent = data.user.role === "admin"
    ? "Here's what's happening across your community."
    : data.user.role === "collector"
      ? "Here's the latest on your assigned collections."
      : "Here's the latest on your collection activity.";
  $("#dashboard-eyebrow").textContent = data.user.role === "admin" ? "COMMUNITY OVERVIEW" : data.user.role === "collector" ? "YOUR COLLECTION ROUTE" : "YOUR COMMUNITY DASHBOARD";
  $("#collectors-nav").classList.toggle("d-none", data.user.role !== "admin");
  $("#reports-nav").classList.toggle("d-none", data.user.role !== "admin");
  $("#new-request-button").classList.toggle("d-none", data.user.role !== "citizen");
  $("#requests-new-button").classList.toggle("d-none", data.user.role !== "citizen");
  renderMetrics(data.metrics);
  renderChart(data.chart);
  renderRecent(data.recent || []);
  renderRequests();
  renderCollectors(data.collectors || []);
  renderReports(data.reports || [], data.requests || []);
}

async function refreshDashboard(showError = true) {
  try {
    renderDashboard(await api("/api/dashboard"));
  } catch (error) {
    if (error.message.includes("session has expired")) {
      showAuth();
      toast("Your session has expired. Please sign in again.", "error");
      return;
    }
    if (showError) toast(error.message, "error");
    throw error;
  }
}

async function uploadImage(file) {
  if (!file) return null;
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("Use a JPG, PNG or WebP image.");
  }
  if (file.size > 5 * 1024 * 1024) throw new Error("Choose an image smaller than 5 MB.");
  const form = new FormData();
  form.append("image", file);
  const result = await api("/api/upload", { method: "POST", body: form });
  return result.path;
}

function openRequestModal() {
  clearFormError($("#request-form-error"));
  state.requestImagePath = null;
  $("#request-form").reset();
  $("#request-image-name").textContent = "Choose an image to upload";
  $("#request-image-preview").classList.add("d-none");
  $("#location-status").textContent = "Location pin is optional";
  state.requestModal.show();
}

function openCollectionModal(button) {
  clearFormError($("#collection-form-error"));
  state.confirmationImagePath = null;
  $("#collection-form").reset();
  $("#collection-request-id").value = button.dataset.requestId;
  $("#collection-request-summary").textContent = `${button.dataset.waste} · ${formatNumber(button.dataset.quantity, 1)} kg estimated`;
  $("#confirmation-image-name").textContent = "Choose a confirmation image";
  $("#confirmation-image-preview").classList.add("d-none");
  state.collectionModal.show();
}

function setupFilePicker(inputSelector, nameSelector, previewSelector) {
  $(inputSelector).addEventListener("change", (event) => {
    const file = event.target.files[0];
    if (!file) {
      $(nameSelector).textContent = inputSelector === "#request-image" ? "Choose an image to upload" : "Choose a confirmation image";
      $(previewSelector).classList.add("d-none");
      return;
    }
    $(nameSelector).textContent = file.name;
    const preview = $(previewSelector);
    const objectUrl = URL.createObjectURL(file);
    preview.innerHTML = `<img src="${objectUrl}" alt="Selected image preview">`;
    preview.classList.remove("d-none");
  });
}

function bindEvents() {
  $("#login-tab").addEventListener("click", () => switchAuthTab("login"));
  $("#register-tab").addEventListener("click", () => switchAuthTab("register"));
  $("#login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = $("button[type=submit]", event.currentTarget);
    setButtonBusy(button, true, "Signing in");
    $("#auth-error").classList.add("d-none");
    try {
      await api("/api/auth/login", { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(event.currentTarget))) });
      await refreshDashboard();
    } catch (error) {
      setFormError($("#auth-error"), error.message);
    } finally {
      setButtonBusy(button, false);
    }
  });
  $("#register-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = $("button[type=submit]", event.currentTarget);
    setButtonBusy(button, true, "Creating account");
    $("#auth-error").classList.add("d-none");
    try {
      const result = await api("/api/auth/register", { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(event.currentTarget))) });
      if (result.user) await refreshDashboard();
      else {
        const registeredEmail = $("#register-email").value;
        switchAuthTab("login");
        $("#login-email").value = registeredEmail;
        $("#register-form").reset();
        setFormMessage($("#auth-error"), result.message, true);
      }
    } catch (error) {
      setFormError($("#auth-error"), error.message);
    } finally {
      setButtonBusy(button, false);
    }
  });
  $("#logout-button").addEventListener("click", async () => {
    try { await api("/api/auth/logout", { method: "POST" }); } catch (error) { toast(error.message, "error"); }
    state.user = null;
    state.dashboard = null;
    showAuth();
    switchAuthTab("login");
    $("#login-form").reset();
  });
  $("#new-request-button").addEventListener("click", openRequestModal);
  $("#requests-new-button").addEventListener("click", openRequestModal);
  $("#request-search").addEventListener("input", renderRequests);
  $("#status-filter").addEventListener("change", renderRequests);
  $("#mobile-menu").addEventListener("click", () => {
    $("#sidebar").classList.toggle("open");
    $("#sidebar-overlay").classList.toggle("open");
  });
  $("#sidebar-overlay").addEventListener("click", () => {
    $("#sidebar").classList.remove("open");
    $("#sidebar-overlay").classList.remove("open");
  });
  $$(".side-link[data-section]").forEach((link) => link.addEventListener("click", (event) => {
    event.preventDefault();
    openSection(link.dataset.section);
  }));
  $$("[data-go]").forEach((button) => button.addEventListener("click", () => openSection(button.dataset.go)));
  $("#request-table-body").addEventListener("change", async (event) => {
    const select = event.target.closest(".assign-select");
    if (!select || !select.value) return;
    select.disabled = true;
    try {
      await api("/api/admin/assignments", {
        method: "POST",
        body: JSON.stringify({ request_id: select.dataset.requestId, collector_id: select.value }),
      });
      toast("Collector assigned successfully.");
      await refreshDashboard();
    } catch (error) {
      toast(error.message, "error");
      select.disabled = false;
      select.value = "";
    }
  });
  $("#request-table-body").addEventListener("click", async (event) => {
    const start = event.target.closest(".start-collection");
    const complete = event.target.closest(".complete-collection");
    if (start) {
      start.disabled = true;
      try {
        await api(`/api/requests/${encodeURIComponent(start.dataset.requestId)}/start`, { method: "POST" });
        toast("Collection marked in progress.");
        await refreshDashboard();
      } catch (error) {
        toast(error.message, "error");
        start.disabled = false;
      }
    }
    if (complete) openCollectionModal(complete);
  });
  $("#request-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = $("button[type=submit]", event.currentTarget);
    clearFormError($("#request-form-error"));
    setButtonBusy(button, true, "Submitting");
    try {
      const form = new FormData(event.currentTarget);
      const file = $("#request-image").files[0];
      if (file) state.requestImagePath = await uploadImage(file);
      const body = Object.fromEntries(form);
      body.quantity_kg = Number(body.quantity_kg);
      body.image_path = state.requestImagePath;
      await api("/api/requests", { method: "POST", body: JSON.stringify(body) });
      state.requestModal.hide();
      toast("Your collection request has been submitted.");
      await refreshDashboard();
      openSection("requests");
    } catch (error) {
      setFormError($("#request-form-error"), error.message);
    } finally {
      setButtonBusy(button, false);
    }
  });
  $("#use-location").addEventListener("click", () => {
    const status = $("#location-status");
    if (!navigator.geolocation) {
      status.textContent = "Location sharing is not available in this browser.";
      return;
    }
    const button = $("#use-location");
    button.disabled = true;
    status.textContent = "Finding your location...";
    navigator.geolocation.getCurrentPosition((position) => {
      $("#latitude").value = position.coords.latitude;
      $("#longitude").value = position.coords.longitude;
      status.textContent = "Location pin added to your request.";
      button.disabled = false;
    }, () => {
      status.textContent = "Couldn't access your location. You can enter the address instead.";
      button.disabled = false;
    }, { enableHighAccuracy: true, timeout: 10000 });
  });
  $("#collection-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = $("button[type=submit]", event.currentTarget);
    clearFormError($("#collection-form-error"));
    setButtonBusy(button, true, "Saving collection");
    try {
      const file = $("#confirmation-image").files[0];
      if (!file) throw new Error("Choose a collection confirmation image.");
      state.confirmationImagePath = await uploadImage(file);
      await api(`/api/requests/${encodeURIComponent($("#collection-request-id").value)}/complete`, {
        method: "POST",
        body: JSON.stringify({
          collected_quantity_kg: Number($("#collected-quantity").value),
          confirmation_image_path: state.confirmationImagePath,
        }),
      });
      state.collectionModal.hide();
      toast("Collection completed and recorded.");
      await refreshDashboard();
    } catch (error) {
      setFormError($("#collection-form-error"), error.message);
    } finally {
      setButtonBusy(button, false);
    }
  });
  $("#collector-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = $("button[type=submit]", event.currentTarget);
    setButtonBusy(button, true, "Creating account");
    try {
      await api("/api/admin/collectors", { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(event.currentTarget))) });
      event.currentTarget.reset();
      toast("Collector account created.");
      await refreshDashboard();
    } catch (error) {
      toast(error.message, "error");
    } finally {
      setButtonBusy(button, false);
    }
  });
  $("#download-report").addEventListener("click", async () => {
    const params = new URLSearchParams();
    if ($("#report-start").value) params.set("start", $("#report-start").value);
    if ($("#report-end").value) params.set("end", $("#report-end").value);
    try {
      const response = await api(`/api/reports.csv?${params.toString()}`);
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "plastic-collection-report.csv";
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      toast(error.message, "error");
    }
  });
  $("#request-image").addEventListener("change", (event) => {
    const file = event.target.files[0];
    if (!file) return;
    $("#request-image-name").textContent = file.name;
    const preview = $("#request-image-preview");
    preview.innerHTML = `<img src="${URL.createObjectURL(file)}" alt="Selected request image preview">`;
    preview.classList.remove("d-none");
  });
  $("#confirmation-image").addEventListener("change", (event) => {
    const file = event.target.files[0];
    if (!file) return;
    $("#confirmation-image-name").textContent = file.name;
    const preview = $("#confirmation-image-preview");
    preview.innerHTML = `<img src="${URL.createObjectURL(file)}" alt="Selected confirmation image preview">`;
    preview.classList.remove("d-none");
  });
}

async function initialize() {
  state.requestModal = new bootstrap.Modal($("#request-modal"));
  state.collectionModal = new bootstrap.Modal($("#collection-modal"));
  bindEvents();
  $("#footer-year").textContent = String(new Date().getFullYear());
  showAuth();
  try {
    await refreshDashboard(false);
  } catch (_error) {
    showAuth();
  }
}

document.addEventListener("DOMContentLoaded", initialize);
