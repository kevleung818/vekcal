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
  if (themeColor) themeColor.content = "#0c0c0b";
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

if (!Array.isArray(state.mobiles) || state.mobiles.length !== 20) state.mobiles = Array.from({ length: 20 }, () => "");

function numberSheet(values, start) {
  return `<div class="pair-sheet">${Array.from({ length: 10 }, (_, index) => {
    const number = start + index;
    const value = values[number - 1] ?? "";
    return `<label class="pair-line"><span>${number}</span><input name="mobile" type="tel" inputmode="numeric" autocomplete="off" maxlength="20" aria-label="號碼 ${number}" value="${escapeHtml(value)}"></label>`;
  }).join("")}</div>`;
}

function render() {
  const values = state.mobiles.length === 20 ? state.mobiles : Array.from({ length: 20 }, () => "");
  app.innerHTML = `<form class="design-card design-card--bundle" id="bundle-form">
    ${state.notice ? `<p class="portal-error" role="alert">${escapeHtml(state.notice)}</p>` : ""}
    <p class="design-card-label">以手機號碼做易經算</p>
    <div class="pair-sheets" aria-label="二十個手機號碼">${numberSheet(values, 1)}${numberSheet(values, 11)}</div>
    <button class="design-submit" type="submit"><span>測算</span><span>HK390</span></button>
  </form>`;
}

app.addEventListener("input", (event) => {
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
