const app = document.querySelector("#app");

function loadTheme() {
  try {
    return localStorage.getItem("vekai-cal-theme") === "day" ? "day" : "night";
  } catch (error) {
    console.error("Saved color theme could not be loaded.", error);
    return "night";
  }
}

const state = { theme: loadTheme(), notice: "" };

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function applyTheme() {
  document.documentElement.dataset.theme = state.theme;
  const themeColor = document.querySelector('meta[name="theme-color"]');
  if (themeColor) themeColor.content = "#f4f1f1";
}

applyTheme();

function toggleTheme() {
  state.theme = state.theme === "night" ? "day" : "night";
  applyTheme();
  try {
    localStorage.setItem("vekai-cal-theme", state.theme);
  } catch (error) {
    console.error("Color theme preference could not be saved.", error);
  }
  window.dispatchEvent(new CustomEvent("vekai:theme-change", { detail: { theme: state.theme } }));
}

const DEMO_MOBILES = Array.from({ length: 20 }, () => "91234567");

if (!Array.isArray(state.mobiles)) state.mobiles = [...DEMO_MOBILES];

function pairTable(values) {
  return Array.from({ length: 10 }, (_, index) => {
    const left = values[index] ?? "";
    const right = values[index + 10] ?? "";
    const stripe = index % 3 === 0 ? " is-stripe" : "";
    return `<div class="pair-line${stripe}">
      <span>${index + 1}</span>
      <input name="mobile" type="tel" inputmode="numeric" autocomplete="off" maxlength="20" aria-label="號碼 ${index + 1}" value="${escapeHtml(left)}">
      <span>${index + 11}</span>
      <input name="mobile" type="tel" inputmode="numeric" autocomplete="off" maxlength="20" aria-label="號碼 ${index + 11}" value="${escapeHtml(right)}">
    </div>`;
  }).join("");
}

function render() {
  const values = state.mobiles.length === 20 ? state.mobiles : [...DEMO_MOBILES];
  app.innerHTML = `<form class="design-card design-card--bundle" id="bundle-form">
    <div class="design-card-inner">
      ${state.notice ? `<p class="portal-error" role="alert">${escapeHtml(state.notice)}</p>` : ""}
      <div class="bundle-entry">
        <p class="design-card-label" id="bundle-label">輸入數字</p>
        <input class="bundle-spot" type="text" inputmode="numeric" maxlength="15" aria-labelledby="bundle-label" autocomplete="off" value="${escapeHtml(state.spot || "")}">
      </div>
      <button class="design-submit design-submit--compact" type="submit"><span>測算</span><span>HK390</span></button>
      <div class="pair-table" aria-label="二十個手機號碼">${pairTable(values)}</div>
    </div>
  </form>`;
}

app.addEventListener("input", (event) => {
  if (event.target.classList.contains("bundle-spot")) {
    state.spot = event.target.value;
    const query = event.target.value.replace(/\D/g, "");
    app.querySelectorAll(".pair-line").forEach((row) => {
      const values = [...row.querySelectorAll("input")].map((input) => input.value.replace(/\D/g, ""));
      row.hidden = query.length > 0 && values.every((value) => !value.includes(query));
    });
    return;
  }
  if (event.target.name === "mobile") {
    state.mobiles = [...app.querySelectorAll("[name=mobile]")].map((input) => input.value);
  }
});

app.addEventListener("submit", (event) => {
  event.preventDefault();
  state.notice = "";
  if (event.target.id !== "bundle-form") return;
  const mobiles = [...event.target.querySelectorAll("[name=mobile]")].map((input) => input.value);
  state.mobiles = mobiles;
  const digits = mobiles.map((value) => value.replace(/\D/g, ""));
  if (digits.length !== 20 || digits.some((value) => value.length < 8 || value.length > 15)) {
    state.notice = "請輸入剛好 20 個 8 至 15 位手機號碼。";
    render();
    return;
  }
  window.dispatchEvent(new CustomEvent("vekai:request-checkout", {
    detail: { service: "bundle", input: { mobiles: digits }, locale: "zh-TW" },
  }));
});

window.addEventListener("vekai:checkout-error", (event) => {
  state.notice = event.detail?.message || "無法完成解讀。";
  render();
});

window.addEventListener("vekai:toggle-theme", toggleTheme);

document.addEventListener("DOMContentLoaded", () => {
  render();
  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
    navigator.serviceWorker.register("./service-worker.js").catch((error) => {
      console.error("Offline support could not be enabled.", error);
    });
  }
});
