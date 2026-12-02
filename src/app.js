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
  if (themeColor) themeColor.content = state.theme === "day" ? "#f3efe6" : "#11110f";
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

const DEMO_MOBILES = [
  "51234567", "52345678", "53456789", "54567890", "55678901",
  "61234567", "62345678", "63456789", "64567890", "65678901",
  "66789012", "67890123", "68901234", "69012345", "60123456",
  "91234567", "92345678", "93456789", "94567890", "95678901",
];

function mobileColumn(name, values, start) {
  return values.map((value, index) => `<label class="pair-row"><span>${start + index}</span><input name="${name}" type="tel" inputmode="numeric" autocomplete="off" minlength="8" maxlength="20" value="${escapeHtml(value)}" required></label>`).join("");
}

function render() {
  app.innerHTML = `<form class="design-card" id="bundle-form">
    ${state.notice ? `<p class="portal-error" role="alert">${escapeHtml(state.notice)}</p>` : ""}
    <p class="design-card-label">輸入數字</p>
    <button class="design-submit" type="submit"><span>測算</span><span>HK$390</span></button>
    <div class="pair-grid" aria-label="二十個手機號碼">
      <div>${mobileColumn("mobile", DEMO_MOBILES.slice(0, 10), 1)}</div>
      <div>${mobileColumn("mobile", DEMO_MOBILES.slice(10), 11)}</div>
    </div>
  </form>`;
}

app.addEventListener("submit", (event) => {
  event.preventDefault();
  state.notice = "";
  if (event.target.id === "bundle-form") {
    window.dispatchEvent(new CustomEvent("vekai:request-checkout", {
      detail: {
        service: "bundle",
        input: { mobiles: [...event.target.querySelectorAll("[name=mobile]")].map((input) => input.value) },
        locale: "zh-TW",
      },
    }));
  }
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
