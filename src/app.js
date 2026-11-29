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

function mobileFields(name, count) {
  return Array.from({ length: count }, (_, index) => `<label class="number-cell"><span>${index + 1}</span><input name="${name}" type="tel" inputmode="numeric" autocomplete="tel" minlength="8" maxlength="20" required></label>`).join("");
}

function render() {
  app.innerHTML = `<section class="paid-products" id="yijing-products">
    <p class="eyebrow">HK$390</p>
    <h2>整合廿易經算</h2>
    <p class="muted-copy">輸入 20 個手機號碼。登入後付款入帳，二十個結果保存到帳戶。</p>
    ${state.notice ? `<p class="portal-error" role="alert">${escapeHtml(state.notice)}</p>` : ""}
    <form class="portal-panel" id="bundle-form">
      <div class="number-grid number-grid--twenty" aria-label="二十個手機號碼">${mobileFields("mobile", 20)}</div>
      <button class="button button--primary" type="submit">開始整合廿易經算 · HK$390</button>
    </form>
  </section>`;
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
