const portal = document.querySelector("#portal");
const calApp = document.querySelector("#app");
const copy = {
  "zh-TW": {
    navNumber: "單個易經算",
    navCal: "整合廿易經算",
    navResults: "我的結果",
    navProfile: "個人資料",
    navTransactions: "交易紀錄",
    account: "登入 / 註冊",
    numberEyebrow: "易經算",
    numberTitle: "易經數位智鑑",
    numberMotto: "",
    numberDescription: "以手機號碼做易經算",
    numberLabel: "手機號碼",
    numberHelp: "8 至 15 位數字。",
    calculate: "開始單個易經算 · HK$89",
    reading: "測算中…",
    result: "測算結果",
    empty: "結果會在付款後顯示。",
    inputError: "請輸入 8 至 15 位手機號碼。",
    buy: "前往安全付款 · HKD 81",
    login: "登入",
    setup: "建立帳戶",
    identifier: "電子郵件或 8 位香港手機號碼",
    password: "密碼（至少 12 個字元）",
    displayName: "顯示名稱（選填）",
    gender: "性別認同（選填）",
    choose: "不願透露",
    submit: "繼續",
    verify: "驗證帳戶",
    code: "六位數驗證碼",
    resend: "重新發送驗證碼",
    switchLogin: "已有帳戶？登入",
    switchSignup: "首次使用 Vekai？建立帳戶",
    profileSaved: "個人資料已儲存。",
    transactions: "付款紀錄",
    results: "已保存的結果",
    loading: "載入中…",
    noRows: "暫無紀錄。",
    serviceName: { numerology: "數字測算", single: "單個易經算", bundle: "整合廿易經算" },
    language: "解讀語言",
    signinRequired: "請先登入或建立帳戶，再購買解讀。",
    privacyNote: "前往付款時，測算資料會送至 Vekai。付款成功後結果和交易紀錄會保存於帳戶。",
  },
};

const state = {
  theme: document.documentElement.dataset.theme || localStorage.getItem("vekai-cal-theme") || "night",
  user: null,
  currentHash: location.hash || "#home",
  returnHash: "#home",
  authMode: "login",
  authIdentifier: "",
  awaitingVerification: false,
  pendingCalculation: null,
  notice: "",
  config: { billingRequired: false, checkoutAvailable: false },
  records: [],
  lens: "general",
  openReading: null,
  cachedRecord: null,
};

const t = () => copy["zh-TW"];

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

async function api(url, options = {}) {
  let response;
  try {
    response = await fetch(url, {
      credentials: "same-origin",
      ...options,
      headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) },
    });
  } catch (error) {
    const failed = new Error("無法連上 Vekai，請重新整理後再試。");
    failed.cause = error;
    throw failed;
  }
  const payload = response.status === 204 ? {} : await response.json();
  if (!response.ok) {
    const error = new Error(payload.error || payload.message || `操作未能完成（${response.status}）。`);
    error.status = response.status;
    error.verificationRequired = payload.verificationRequired;
    throw error;
  }
  return payload;
}

function radarMarkup(radar) {
  if (!radar?.axes?.length) return "";
  const byKey = Object.fromEntries(radar.axes.map((axis) => [axis.key, axis]));
  const order = [
    { key: "wealth", label: "財富" },
    { key: "career", label: "事業" },
    { key: "relationship", label: "感情" },
    { key: "general", label: "感情" },
    { key: "health", label: "健康" },
  ];
  const axes = order.map((item) => ({
    ...item,
    value: Number(byKey[item.key]?.value ?? 0),
    score: Number(byKey[item.key]?.score ?? 0),
  }));
  const cx = 100;
  const cy = 100;
  const radius = 58;
  const point = (index, scale) => {
    const angle = -Math.PI / 2 + (index * 2 * Math.PI) / axes.length;
    return [cx + radius * scale * Math.cos(angle), cy + radius * scale * Math.sin(angle)];
  };
  const polygon = (scale) => axes.map((_, index) => point(index, scale).map((value) => value.toFixed(1)).join(",")).join(" ");
  const scores = axes.map((axis, index) => {
    const scale = Math.max(0.12, Math.min(1, axis.value / 90));
    return point(index, scale).map((value) => value.toFixed(1)).join(",");
  }).join(" ");
  const rings = [1, 0.72, 0.46].map((scale) => `<polygon points="${polygon(scale)}"></polygon>`).join("");
  const labels = axes.map((axis, index) => {
    const [x, y] = point(index, 1.28);
    return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="middle" dominant-baseline="middle" data-axis="${axis.key}">${escapeHtml(axis.label)}</text>`;
  }).join("");
  const spoken = axes.map((axis) => `${axis.key === "general" ? "概括" : axis.label} ${axis.score}`).join("，");
  return `<figure class="radar-wrap"><svg class="radar" viewBox="0 0 200 200" role="img" aria-label="五軸圖：${escapeHtml(spoken)}">
    <circle class="radar__disk" cx="100" cy="100" r="86"></circle>
    <g class="radar__grid">${rings}</g>
    <polygon class="radar__score" points="${scores}"></polygon>
    ${labels}
  </svg></figure>`;
}

function hexItem(hex, hot, direction) {
  const reading = hex?.reading || {};
  const name = reading.name || hex?.meaning?.[1] || hex?.number || "";
  const title = reading.title || "";
  const chevron = direction === "down" ? "▾" : "›";
  return `<div class="hex-item">
    <p class="hex-name">${escapeHtml(name)} <span class="hex-chevron" aria-hidden="true">${chevron}</span></p>
    <p class="hex-title${hot ? " hex-title--hot" : ""}">${escapeHtml(title)}</p>
  </div>`;
}

function hexColumn(label, base, changed) {
  return `<div class="result-side">
    <h3>${escapeHtml(label)}</h3>
    ${hexItem(base, true, "down")}
    <div class="hex-rule"></div>
    ${hexItem(changed, false, "right")}
  </div>`;
}

function storyCard(mobile, result, options = {}) {
  const back = options.back || "#numerology";
  const phone = mobile || "數字測算";
  const serviceLabel = options.serviceLabel || "單個易經算";
  const readingIndex = options.readingIndex ?? 0;
  const backControl = !options.backButton
    ? ""
    : options.listReturn
      ? `<button class="result-back" type="button" data-action="close-reading" aria-label="返回">‹</button>`
      : `<a class="result-back" href="${back}" aria-label="返回">‹</a>`;
  const moreAction = options.expanded ? "close-reading" : "open-reading";
  const phoneMarkup = `<p class="result-phone story-phone">${escapeHtml(phone)}</p>`;
  const head = options.backButton
    ? `<div class="story-head story-head--back"><div class="result-toolbar">${backControl}</div>${phoneMarkup}</div><p class="story-service">${escapeHtml(serviceLabel)}</p>`
    : `<div class="story-head"><p class="story-service">${escapeHtml(serviceLabel)}</p>${phoneMarkup}</div>`;
  return `<article class="mag-card mag-card--story">
    <div class="mag-card__inner">
      ${head}
      <h2 class="story-title">測算結果</h2>
      <div class="result-board">
        ${hexColumn("主卦", result?.primary?.base, result?.primary?.result)}
        ${radarMarkup(result?.radar)}
        ${hexColumn("變卦", result?.secondary?.base, result?.secondary?.result)}
      </div>
      <button class="mag-more" type="button" data-action="${moreAction}" data-reading-index="${readingIndex}" aria-expanded="${options.expanded ? "true" : "false"}">更多</button>
    </div>
  </article>`;
}

function proseCard(kicker, hex) {
  const reading = hex?.reading || {};
  const topics = [
    ["愛情運勢", reading.love],
    ["財政狀況", reading.finance],
    ["職業 / 學業", reading.career],
    ["健康狀態", reading.health],
  ];
  return `<article class="mag-card mag-card--prose">
    <div class="mag-card__inner">
      <p class="mag-kicker">${escapeHtml(kicker)}</p>
      <h2 class="prose-name">${escapeHtml(reading.name || "")} <span class="hex-title hex-title--hot">${escapeHtml(reading.title || "")}</span></h2>
      <div class="prose-grid">
        ${topics.map(([label, text]) => `<section><h3>${escapeHtml(label)}</h3><p>${escapeHtml(text || "")}</p></section>`).join("")}
      </div>
    </div>
  </article>`;
}

function detailMagazine(mobile, result, options = {}) {
  const blocks = [
    ["主卦 / 最初的五年卦像", result?.primary?.base],
    ["主卦 / 結果", result?.primary?.result],
    ["變卦 / 往後的五年卦像", result?.secondary?.base],
    ["變卦 / 結果", result?.secondary?.result],
  ];
  return `${storyCard(mobile, result, { ...options, backButton: true, expanded: true })}${blocks.map(([kicker, hex]) => proseCard(kicker, hex)).join("")}`;
}

function readingsMarkup(readings, options) {
  if (state.openReading != null && readings[state.openReading]) {
    const reading = readings[state.openReading];
    return detailMagazine(reading.mobile, reading.result, {
      ...options,
      listReturn: readings.length > 1,
      readingIndex: state.openReading,
    });
  }
  return readings.map((reading, index) => storyCard(reading.mobile, reading.result, {
    ...options,
    backButton: readings.length === 1,
    readingIndex: index,
  })).join("");
}

function chipMarkup() {
  const filled = state.lens === "general"
    ? new Set(["health", "wealth", "career", "relationship"])
    : new Set([state.lens]);
  const chips = [
    ["health", "健康"],
    ["wealth", "財富"],
    ["career", "事業"],
    ["relationship", "感情"],
    ["general", "概括"],
  ];
  return chips.map(([key, label]) => {
    const on = filled.has(key);
    return `<button class="design-chip${on ? " is-on" : " is-outline"}" type="button" data-lens="${key}" aria-pressed="${on ? "true" : "false"}">${label}</button>`;
  }).join("");
}

function pageBack() {
  return `<button class="page-back" type="button" data-action="back-page" aria-label="返回上一頁"><span aria-hidden="true">←</span><span>返回</span></button>`;
}

function renderShell() {
  const text = t();
  const hash = location.hash || "#home";
  const activeSection = hash === "#yijing" || hash === "#readings" ? "yijing" : hash === "#numerology" ? "number" : "";
  document.body.classList.add("design-shell");
  document.body.dataset.lens = state.lens;
  const accountLinks = state.user
    ? `<a href="#profile">${text.navProfile}</a><a href="#results">${text.navResults}</a><a href="#transactions">${text.navTransactions}</a><button type="button" data-action="sign-out">登出</button>`
    : `<a href="#account">${text.account}</a>`;
  portal.innerHTML = `<header class="design-bar">
    <a class="design-logo" href="#home" aria-label="Vekai"><img src="./logo.png" alt=""></a>
    <button class="design-menu" type="button" data-action="toggle-menu" aria-expanded="false" aria-label="選單"><span></span><span></span><span></span></button>
    <nav class="design-menu-panel" hidden>
      <a href="#home">主頁</a>
      <a href="#numerology">${text.navNumber}</a>
      <a href="#yijing">${text.navCal}</a>
      ${accountLinks}
      <a href="#admin">管理後台登入</a>
    </nav>
  </header>
  ${state.notice ? `<p class="portal-notice" role="status">${escapeHtml(state.notice)}</p>` : ""}
  <main class="portal-main design-main">
    <section class="design-intro">
      <div class="design-hero">
        <p class="design-title__service">${text.navNumber}</p>
        <h1 class="design-title"><span class="design-title__name">${text.numberTitle}</span><span class="design-title__motto">見微知著 啟迪睿智生活</span></h1>
      </div>
      <div class="design-chips">${chipMarkup()}</div>
      <nav class="design-tabs" aria-label="易經算">
        <a href="#numerology" ${activeSection === "number" ? 'aria-current="page"' : ""}>${text.navNumber}</a>
        <a href="#yijing" ${activeSection === "yijing" ? 'aria-current="page"' : ""}>${text.navCal}</a>
      </nav>
    </section>
    <a class="service-home" href="#home"><span aria-hidden="true">←</span><span>返回主頁</span></a>
    <section class="number-product" id="number-product">
      <form class="design-card design-card--single" id="single-form">
        <p class="design-card-label">${text.numberDescription}</p>
        <label class="visually-hidden" for="single-mobile">${text.numberLabel}</label>
        <input id="single-mobile" name="mobile" type="tel" inputmode="numeric" autocomplete="tel" minlength="8" maxlength="20" placeholder="98765432" required>
        <p class="portal-error" id="number-error" role="alert" hidden></p>
        <button class="design-submit" type="submit"><span>測算</span><span>HK89</span></button>
      </form>
    </section>
    <section id="portal-page" class="mag-page" hidden></section>
  </main>`;
}

function renderAuth() {
  const text = t();
  const mode = state.awaitingVerification ? "verify" : state.authMode;
  const isSignup = mode === "signup";
  const identifier = state.authIdentifier;
  document.querySelector("#portal-page").innerHTML = `${pageBack()}<section class="portal-page-card mag-card mag-card--split">
    <div class="mag-split__hero">
      <p class="eyebrow">VEKAI</p>
      <h1>${mode === "verify" ? text.verify : isSignup ? text.setup : text.login}</h1>
    </div>
    <div class="mag-split__form">
    <form id="auth-form" data-mode="${mode}">
      ${mode !== "verify" ? `<label class="field-label" for="auth-identifier">${text.identifier}</label>
        <input id="auth-identifier" name="identifier" type="text" autocomplete="username" value="${escapeHtml(identifier)}" required>
        <label class="field-label" for="auth-password">${text.password}</label>
        <input id="auth-password" name="password" type="password" autocomplete="${isSignup ? "new-password" : "current-password"}" minlength="12" maxlength="256" required>
        ${isSignup ? `<label class="field-label" for="auth-display-name">${text.displayName}</label><input id="auth-display-name" name="displayName" maxlength="80">
          <label class="field-label" for="auth-gender">${text.gender}</label><select id="auth-gender" name="genderIdentity">
            <option value="">${text.choose}</option><option value="woman">女性</option><option value="man">男性</option>
            <option value="non-binary">非二元</option>
            <option value="prefer-not-to-say">${text.choose}</option></select>` : ""}`
        : `<p>驗證碼已發送至 ${escapeHtml(identifier)}。</p><input type="hidden" name="identifier" value="${escapeHtml(identifier)}">
          <label class="field-label" for="auth-code">${text.code}</label><input id="auth-code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required>`}
      <button class="button button--primary" type="submit">${mode === "verify" ? text.verify : text.submit}</button>
      ${isSignup ? `<label class="portal-consent"><input type="checkbox" name="consent" value="yes" required>
        <span>我同意 Vekai 保存帳戶資料、已付款的解讀結果及交易紀錄；性別認同為選填。</span></label>` : ""}
      <p class="portal-error" id="auth-error" role="alert" hidden></p>
    </form>
    <button class="text-button portal-switch" data-action="${mode === "verify" ? "resend-code" : isSignup ? "login-mode" : "signup-mode"}" type="button">${mode === "verify" ? text.resend : isSignup ? text.switchLogin : text.switchSignup}</button>
    </div>
  </section>`;
}

async function renderProfile() {
  const text = t();
  document.querySelector("#portal-page").innerHTML = `${pageBack()}<section class="portal-page-card mag-card mag-card--split">
    <div class="mag-split__hero"><p class="eyebrow">VEKAI</p><h1>${text.navProfile}</h1><p class="mag-contact">${escapeHtml(state.user.email || state.user.phone || "")}</p></div>
    <div class="mag-split__form">
    <a class="portal-profile-results" href="#results">${text.results} ↗</a>
    <form id="profile-form"><label class="field-label" for="profile-name">${text.displayName}</label>
      <input id="profile-name" name="displayName" maxlength="80" value="${escapeHtml(state.user.displayName)}">
      <label class="field-label" for="profile-gender">${text.gender}</label>
      <select id="profile-gender" name="genderIdentity">
        <option value="">${text.choose}</option>
        <option value="woman" ${state.user.genderIdentity === "woman" ? "selected" : ""}>女性</option>
        <option value="man" ${state.user.genderIdentity === "man" ? "selected" : ""}>男性</option>
        <option value="non-binary" ${state.user.genderIdentity === "non-binary" ? "selected" : ""}>非二元</option>
        <option value="prefer-not-to-say" ${state.user.genderIdentity === "prefer-not-to-say" ? "selected" : ""}>${text.choose}</option>
      </select>
      <button class="button button--primary" type="submit">${text.submit}</button><p class="portal-error" id="profile-message" role="status" hidden></p>
    </form><button class="text-button" data-action="sign-out" type="button">登出</button>
    </div></section>`;
}

async function renderResults() {
  const text = t();
  const page = document.querySelector("#portal-page");
  page.innerHTML = `${pageBack()}<article class="mag-card mag-card--ink mag-card--lead"><div class="mag-card__inner"><p class="mag-kicker">典藏</p><h1>${text.results}</h1><p>${text.loading}</p></div></article>`;
  const { records } = await api("/api/records");
  page.innerHTML = `${pageBack()}<article class="mag-card mag-card--ink mag-card--lead"><div class="mag-card__inner"><p class="mag-kicker">典藏</p><h1>${text.results}</h1></div></article>
    ${records.length ? `<div class="mag-index">${records.map((record) => `<button class="portal-record" data-record-id="${escapeHtml(record.id)}">
      <span>${escapeHtml(text.serviceName[record.service] || record.service)}</span>
      <strong>${new Date(record.createdAt).toLocaleString("zh-TW")}</strong></button>`).join("")}</div>` : `<article class="mag-card mag-card--paper"><div class="mag-card__inner"><p>${text.noRows}</p></div></article>`}`;
}

async function renderTransactions() {
  const text = t();
  const page = document.querySelector("#portal-page");
  page.innerHTML = `${pageBack()}<article class="mag-card mag-card--ink mag-card--lead"><div class="mag-card__inner"><p class="mag-kicker">付款紀錄</p><h1>${text.transactions}</h1><p>${text.loading}</p></div></article>`;
  const { records } = await api("/api/transactions");
  page.innerHTML = `${pageBack()}<article class="mag-card mag-card--ink mag-card--lead"><div class="mag-card__inner"><p class="mag-kicker">付款紀錄</p><h1>${text.transactions}</h1></div></article>
    ${records.length ? `<div class="mag-index">${records.map((record) => `<article class="receipt-card">
      <p>${escapeHtml(text.serviceName[record.service] || record.service)}</p>
      <strong>HK$${(record.amount / 100).toFixed(0)}</strong>
      <span>${escapeHtml(paymentStatus(record.status))} · ${escapeHtml(record.currency)}</span>
      <time>${new Date(record.createdAt).toLocaleString("zh-TW")}</time>
    </article>`).join("")}</div>` : `<article class="mag-card mag-card--paper"><div class="mag-card__inner"><p>${text.noRows}</p></div></article>`}`;
}

function paymentStatus(status) {
  return ({ pending: "處理中", paid: "已付款", failed: "失敗", expired: "已逾期" })[status] || status;
}

function serviceName(service) {
  return ({ numerology: "數字測算", single: "單個易經算", bundle: "整合廿易經算" })[service] || service;
}

function adminPerson(row) {
  return escapeHtml(row.displayName || row.email || row.phone || "未提供");
}

function adminContact(row) {
  return escapeHtml(row.email || row.phone || "—");
}

async function renderAdminDashboard() {
  const page = document.querySelector("#portal-page");
  page.innerHTML = `${pageBack()}<article class="mag-card mag-card--ink mag-card--lead"><div class="mag-card__inner"><p class="mag-kicker">管理後台</p><h1>營運概覽</h1><p>載入中…</p></div></article>`;
  let dashboard;
  try {
    dashboard = await api("/api/admin/dashboard");
  } catch (error) {
    const message = error.status === 403
      ? "此帳戶沒有管理員權限。"
      : error.status === 401
        ? "登入已逾期，請重新登入。"
        : error.message;
    page.innerHTML = `${pageBack()}<article class="mag-card mag-card--paper"><div class="mag-card__inner"><p class="mag-kicker">管理後台</p><h1>無法載入管理資料</h1><p role="alert">${escapeHtml(message)}</p><a class="button button--primary" href="/api/auth/github">使用 GitHub 管理員登入</a></div></article>`;
    return;
  }
  const { metrics } = dashboard;
  const metricCards = [
    ["帳戶總數", metrics.totalUsers],
    ["解讀總數", metrics.totalReadings],
    ["已付款解讀", metrics.paidReadings],
    ["待處理付款", metrics.pendingPayments],
    ["已收款總額", `${(metrics.paidAmount / 100).toFixed(2)} HKD`],
  ];
  const table = (title, headings, rows) => `<article class="mag-card mag-card--paper admin-table-section"><div class="mag-card__inner"><h2>${title}</h2>
    ${rows.length ? `<div class="portal-table-wrap"><table><thead><tr>${headings.map((heading) => `<th>${heading}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div>` : `<p>暫無紀錄。</p>`}
  </div></article>`;
  const date = (value) => value ? new Date(value).toLocaleString("zh-TW") : "—";
  page.innerHTML = `${pageBack()}<article class="mag-card mag-card--ink mag-card--lead">
    <div class="mag-card__inner admin-dashboard-heading"><div><p class="mag-kicker">管理後台</p><h1>營運概覽</h1></div><button class="text-button" type="button" data-action="refresh-admin">重新整理</button></div>
  </article>
  <div class="mag-index">${metricCards.map(([label, value]) => `<article class="admin-metric mag-stat"><span>${label}</span><strong>${escapeHtml(value)}</strong></article>`).join("")}</div>
  ${table("近期帳戶", ["名稱", "帳戶", "建立日期"], dashboard.users.map((row) => `<tr><td>${adminPerson(row)}</td><td>${adminContact(row)}</td><td>${date(row.createdAt)}</td></tr>`).join(""))}
  ${table("近期付款", ["帳戶", "服務", "金額", "狀態", "日期"], dashboard.payments.map((row) => `<tr><td>${adminPerson(row)}<small>${adminContact(row)}</small></td><td>${serviceName(row.service)}</td><td>${(row.amount / 100).toFixed(2)} ${escapeHtml(row.currency)}</td><td>${paymentStatus(row.status)}</td><td>${date(row.createdAt)}</td></tr>`).join(""))}
  ${table("近期解讀", ["帳戶", "服務", "狀態", "日期"], dashboard.readings.map((row) => `<tr><td>${adminPerson(row)}<small>${adminContact(row)}</small></td><td>${serviceName(row.service)}</td><td>${paymentStatus(row.status)}</td><td>${date(row.createdAt)}</td></tr>`).join(""))}`;
}

function renderAdminLogin() {
  document.querySelector("#portal-page").innerHTML = `${pageBack()}<article class="mag-card mag-card--ink"><div class="mag-card__inner">
    <p class="mag-kicker">管理後台</p><h1>管理員登入</h1>
    <p>使用已驗證電郵列於管理員名單的 GitHub 帳戶繼續。</p>
    <a class="button button--primary" href="/api/auth/github">使用 GitHub 管理員登入</a>
  </div></article>`;
}

function paintRecord(record) {
  const page = document.querySelector("#portal-page");
  if (record?.status !== "paid") {
    page.innerHTML = `${pageBack()}<article class="mag-card mag-card--paper"><div class="mag-card__inner"><h1>付款尚未確認</h1><p>Stripe 正在確認交易，請稍後到「我的結果」重新查看。</p><a href="#transactions">查看交易紀錄</a></div></article>`;
    return;
  }
  const payload = record.result;
  if (record.service === "bundle") {
    page.innerHTML = `${pageBack()}${readingsMarkup(payload.readings || [], { back: "#yijing", serviceLabel: "整合廿易經算" })}`;
  } else if (record.service === "single") {
    page.innerHTML = `${pageBack()}${readingsMarkup([{ mobile: payload.mobile, result: payload.result }], { back: "#numerology", serviceLabel: "單個易經算" })}`;
  } else {
    page.innerHTML = `${pageBack()}${readingsMarkup([{ mobile: "", result: payload.result }], { back: "#numerology", serviceLabel: serviceName(record.service) })}`;
  }
  if (state.openReading != null) page.querySelector(".mag-card")?.scrollIntoView({ block: "start" });
}

async function renderRecord(id) {
  const page = document.querySelector("#portal-page");
  if (state.cachedRecord?.id === id && state.cachedRecord.status === "paid") {
    paintRecord(state.cachedRecord);
    return;
  }
  page.innerHTML = `${pageBack()}<article class="mag-card mag-card--paper"><div class="mag-card__inner"><p>${t().loading}</p></div></article>`;
  let record;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const response = await api(`/api/records/${encodeURIComponent(id)}`);
    record = response.record;
    if (record.status !== "pending") break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  state.cachedRecord = record ? { ...record, id } : null;
  paintRecord(state.cachedRecord);
}

async function routePage() {
  const hash = location.hash.replace(/^#\/?/, "");
  const numberProduct = document.querySelector("#number-product");
  const page = document.querySelector("#portal-page");
  const onHome = hash === "home" || hash === "";
  const showReadings = hash === "yijing" || hash === "readings";
  const showNumber = hash === "numerology";
  const onResult = hash.startsWith("result/");
  document.body.dataset.portalView = onResult ? "result" : onHome ? "home" : showReadings ? "yijing" : showNumber ? "number" : "page";
  document.body.dataset.lens = state.lens;
  const showIntro = onHome;
  document.querySelector(".design-intro")?.toggleAttribute("hidden", !showIntro);
  document.querySelector(".design-navline")?.toggleAttribute("hidden", !showIntro);
  document.querySelector(".design-chips")?.toggleAttribute("hidden", !showIntro);
  if (onResult) {
    const resultId = hash.slice("result/".length);
    if (state.activeResultId !== resultId) {
      state.openReading = null;
      state.activeResultId = resultId;
    }
  } else {
    state.openReading = null;
    state.activeResultId = "";
  }
  document.querySelector(".design-menu-panel")?.setAttribute("hidden", "");
  document.querySelector(".design-menu")?.setAttribute("aria-expanded", "false");
  document.querySelectorAll(".design-tabs a").forEach((link) => {
    link.removeAttribute("aria-current");
  });
  numberProduct.hidden = !showNumber;
  calApp.hidden = !showReadings;
  page.hidden = onHome || showNumber || showReadings;
  if (state.scrollToSection && (showReadings || showNumber || onHome || onResult)) window.scrollTo({ top: 0 });
  state.scrollToSection = false;
  if (onHome || showNumber || showReadings) return;
  if (hash === "account") return renderAuth();
  if (hash === "admin") {
    return state.user ? renderAdminDashboard() : renderAdminLogin();
  }
  if (!state.user) {
    state.authMode = "login";
    return renderAuth();
  }
  if (hash === "profile") return renderProfile();
  if (hash === "results") return renderResults();
  if (hash === "transactions") return renderTransactions();
  if (hash === "admin") return renderAdminDashboard();
  if (hash.startsWith("result/")) return renderRecord(hash.slice("result/".length));
  page.innerHTML = `${pageBack()}<section class="portal-page-card"><h1>Vekai</h1><p>${t().signinRequired}</p></section>`;
}

async function safeRoutePage() {
  try {
    await routePage();
  } catch (error) {
    console.error("Vekai page could not be loaded.", error);
    const page = document.querySelector("#portal-page");
    page.hidden = false;
    page.innerHTML = `${pageBack()}<section class="portal-page-card"><h1>無法載入頁面</h1><p>${escapeHtml(error.message)}</p></section>`;
  }
}

async function startCheckout(service, input, locale) {
  if (!state.user) {
    state.pendingCalculation = { service, input, locale };
    location.hash = "#account";
    return;
  }
  const payload = await api("/api/billing/checkout", {
    method: "POST",
    body: JSON.stringify({ service, input, locale }),
  });
  if (payload.checkoutUrl) {
    location.assign(payload.checkoutUrl);
    return;
  }
  location.hash = `#result/${encodeURIComponent(payload.readingId)}`;
}

async function completeSignIn(user) {
  state.user = user;
  state.awaitingVerification = false;
  if (state.pendingCalculation) {
    const pending = state.pendingCalculation;
    state.pendingCalculation = null;
    try {
      await startCheckout(pending.service, pending.input, pending.locale);
      return;
    } catch (error) {
      state.notice = error.message;
    }
    location.hash = pending.service === "bundle" ? "#yijing" : "#numerology";
  } else if (location.hash !== "#admin") {
    location.hash = "#profile";
  }
  renderShell();
  if (location.hash === "#admin") await safeRoutePage();
}

async function loadAccount() {
  const params = new URLSearchParams(location.search);
  const loginError = params.get("adminLogin");
  if (loginError) {
    const messages = {
      "not-configured": "GitHub 管理員登入尚未設定，請稍後再試。",
      "invalid-state": "GitHub 登入驗證失敗，請重新嘗試。",
      "github-error": "GitHub 登入未能完成，請稍後再試。",
      "email-unverified": "請先在 GitHub 驗證你的電子郵件地址。",
      "not-admin": "此 GitHub 帳戶不在管理員名單中。",
      "account-required": "請先以此電郵建立並驗證 Vekai 帳戶。",
    };
    state.notice = messages[loginError] || "GitHub 登入未能完成，請稍後再試。";
    history.replaceState(null, "", `${location.pathname}#admin`);
  }
  try {
    state.config = await api("/api/config");
  } catch (error) {
    console.error("Vekai configuration could not be loaded.", error);
  }
  try {
    state.user = (await api("/api/me")).user;
  } catch (error) {
    if (error.status !== 401 && error.status !== 503) console.error("Vekai account could not be loaded.", error);
  }
  renderShell();
  await safeRoutePage();
  await handleCheckoutReturn();
}

async function handleCheckoutReturn() {
  const params = new URLSearchParams(location.search);
  const checkout = params.get("checkout");
  const readingId = params.get("readingId");
  if (checkout === "cancel") {
    alert("付款已取消，尚未收取費用。");
        history.replaceState(null, "", `${location.pathname}#yijing`);
  } else if (checkout === "success" && readingId) {
    const sessionId = params.get("session_id");
    if (sessionId) {
      try {
        await api("/api/billing/confirm", {
          method: "POST",
          body: JSON.stringify({ readingId, sessionId }),
        });
      } catch (error) {
        state.notice = error.message;
      }
    }
    history.replaceState(null, "", `${location.pathname}#result/${encodeURIComponent(readingId)}`);
    await safeRoutePage();
  }
}

portal.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  if (form.id === "single-form") {
    const error = document.querySelector("#number-error");
    error.hidden = true;
    const mobile = form.elements.mobile.value.replace(/\D/g, "");
    if (mobile.length < 8 || mobile.length > 15) {
      error.textContent = t().inputError;
      error.hidden = false;
      return;
    }
    const submit = form.querySelector("button[type=submit]");
    const label = submit.querySelector("span");
    submit.disabled = true;
    if (label) label.textContent = t().reading;
    try {
      await startCheckout("single", { mobile }, "zh-TW");
    } catch (requestError) {
      if (requestError.status === 401) location.hash = "#account";
      else {
        error.textContent = requestError.message;
        error.hidden = false;
      }
    } finally {
      submit.disabled = false;
      if (label) label.textContent = "測算";
    }
  } else if (form.id === "auth-form") {
    const error = document.querySelector("#auth-error");
    error.hidden = true;
    const data = Object.fromEntries(new FormData(form));
    try {
      if (form.dataset.mode === "verify") {
        const result = await api("/api/auth/verify", { method: "POST", body: JSON.stringify(data) });
        await completeSignIn(result.user);
      } else if (form.dataset.mode === "signup") {
        state.authIdentifier = data.identifier;
        const result = await api("/api/auth/signup", { method: "POST", body: JSON.stringify(data) });
        if (result.user) {
          await completeSignIn(result.user);
        } else {
          state.awaitingVerification = true;
          await safeRoutePage();
        }
      } else {
        const result = await api("/api/auth/login", { method: "POST", body: JSON.stringify(data) });
        await completeSignIn(result.user);
      }
    } catch (requestError) {
      if (requestError.verificationRequired) {
        state.authIdentifier = data.identifier;
        state.awaitingVerification = true;
        await safeRoutePage();
      } else {
        error.textContent = requestError.message;
        error.hidden = false;
      }
    }
  } else if (form.id === "profile-form") {
    const message = document.querySelector("#profile-message");
    message.hidden = true;
    try {
      state.user = (await api("/api/profile", {
        method: "PATCH",
        body: JSON.stringify(Object.fromEntries(new FormData(form))),
      })).user;
      message.textContent = t().profileSaved;
      message.hidden = false;
    } catch (requestError) {
      message.textContent = requestError.message;
      message.hidden = false;
    }
  }
});

function paintChips() {
  const filled = state.lens === "general"
    ? new Set(["health", "wealth", "career", "relationship"])
    : new Set([state.lens]);
  document.body.dataset.lens = state.lens;
  document.querySelectorAll(".design-chip").forEach((chip) => {
    const on = filled.has(chip.dataset.lens);
    chip.classList.toggle("is-on", on);
    chip.classList.toggle("is-outline", !on);
    chip.setAttribute("aria-pressed", on ? "true" : "false");
  });
}

portal.addEventListener("click", async (event) => {
  const lensButton = event.target.closest(".design-chip");
  if (lensButton) {
    state.lens = state.lens === lensButton.dataset.lens ? "general" : lensButton.dataset.lens;
    paintChips();
    return;
  }
  const button = event.target.closest("[data-action]");
  if (button) {
    if (button.dataset.action === "toggle-menu") {
      const panel = document.querySelector(".design-menu-panel");
      if (!panel) return;
      panel.hidden = !panel.hidden;
      button.setAttribute("aria-expanded", String(!panel.hidden));
      return;
    }
    if (button.dataset.action === "refresh-admin") {
      await renderAdminDashboard();
      return;
    }
    if (button.dataset.action === "open-reading" || button.dataset.action === "close-reading") {
      state.openReading = button.dataset.action === "open-reading" ? Number(button.dataset.readingIndex) : null;
      const hash = location.hash.replace(/^#\/?/, "");
      if (hash.startsWith("result/")) await renderRecord(hash.slice("result/".length));
      return;
    }
    if (button.dataset.action === "signup-mode") state.authMode = "signup";
    if (button.dataset.action === "login-mode") state.authMode = "login";
    if (button.dataset.action === "resend-code") {
      try {
        await api("/api/auth/resend-verification", {
          method: "POST",
          body: JSON.stringify({ identifier: state.authIdentifier }),
        });
      } catch (error) {
        const target = document.querySelector("#auth-error");
        target.textContent = error.message;
        target.hidden = false;
      }
    }
    if (button.dataset.action === "back-page") {
      const target = state.returnHash && state.returnHash !== location.hash ? state.returnHash : "#home";
      location.hash = target;
      return;
    }
    if (button.dataset.action === "sign-out") {
      await api("/api/auth/logout", { method: "POST" });
      state.user = null;
      renderShell();
      location.hash = "#home";
    }
    if (button.dataset.action !== "sign-out") {
      renderShell();
      await safeRoutePage();
    }
    return;
  }
  const recordButton = event.target.closest("[data-record-id]");
  if (recordButton) location.hash = `#result/${encodeURIComponent(recordButton.dataset.recordId)}`;
});

window.addEventListener("hashchange", () => {
  const next = location.hash || "#home";
  if (next !== state.currentHash) {
    state.returnHash = state.currentHash || "#home";
    state.currentHash = next;
  }
  state.scrollToSection = true;
  void safeRoutePage();
});
window.addEventListener("vekai:theme-change", (event) => {
  state.theme = event.detail.theme;
  const button = document.querySelector(".portal-theme-toggle");
  const themeIsNight = state.theme !== "day";
  if (!button) return;
  button.setAttribute("aria-label", `切換至${themeIsNight ? "日間" : "夜間"}模式`);
  button.setAttribute("aria-pressed", String(!themeIsNight));
  button.innerHTML = `<span aria-hidden="true">${themeIsNight ? "☀" : "☾"}</span><span>${themeIsNight ? "日間" : "夜間"}</span>`;
});
window.addEventListener("vekai:login-required", () => { location.hash = "#account"; });
window.addEventListener("vekai:request-checkout", async (event) => {
  try {
    await startCheckout(event.detail.service, event.detail.input, event.detail.locale || "zh-TW");
  } catch (error) {
    window.dispatchEvent(new CustomEvent("vekai:checkout-error", { detail: { message: error.message } }));
  }
});

document.addEventListener("DOMContentLoaded", () => { void loadAccount(); });
