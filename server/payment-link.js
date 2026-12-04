import { PRODUCT_PRICES } from "./reading-products.js";

// Kevin's public Stripe test Payment Link. This is not a secret.
// The link is a fixed one-time price: Stripe product「易經數」, US$5.18.
// One Payment Link cannot charge both HK$89 and HK$390, so it pays 單個易經算 only.
export const DEFAULT_STRIPE_TEST_PAYMENT_LINK = "https://buy.stripe.com/test_dRm3cw3Mu4j8eoIcOC67S00";

const DEFAULT_LINK = {
  url: DEFAULT_STRIPE_TEST_PAYMENT_LINK,
  service: "single",
  amount: 518,
  currency: "usd",
  productName: "易經數",
};

const CLIENT_REFERENCE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function present(value) {
  return !(value == null || String(value).trim() === "");
}

function formatMoney(amount, currency) {
  const major = (Number(amount) / 100).toFixed(2);
  const code = String(currency || "").toLowerCase();
  if (code === "hkd") return `HK$${major}`;
  if (code === "usd") return `US$${major}`;
  return `${String(currency || "").toUpperCase()} ${major}`;
}

export function paymentLinkNote(link) {
  const catalog = PRODUCT_PRICES[link.service];
  const charged = formatMoney(link.amount, link.currency);
  const catalogMoney = formatMoney(catalog.amount, catalog.currency);
  const priceClause = link.amount === catalog.amount && link.currency === catalog.currency.toLowerCase()
    ? ""
    : `連結實收 ${charged}，與標價 ${catalogMoney} 不同。`;
  const other = link.service === "bundle" ? "單個易經算 HK$89" : "整合廿易經算 HK$390";
  return `此測試付款連結只適用於${catalog.label}（Stripe 商品「${link.productName}」，${charged}）。${priceClause}不能用以支付${other}。`;
}

export function paymentLinkSettings(env = process.env) {
  const url = present(env.STRIPE_PAYMENT_LINK_URL)
    ? String(env.STRIPE_PAYMENT_LINK_URL).trim()
    : DEFAULT_LINK.url;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.hostname !== "buy.stripe.com" || parsed.username || parsed.password) {
    return null;
  }
  if (!parsed.pathname || parsed.pathname === "/") return null;

  const service = present(env.STRIPE_PAYMENT_LINK_SERVICE)
    ? String(env.STRIPE_PAYMENT_LINK_SERVICE).trim()
    : DEFAULT_LINK.service;
  if (!PRODUCT_PRICES[service]) return null;

  const amount = present(env.STRIPE_PAYMENT_LINK_AMOUNT)
    ? Number(env.STRIPE_PAYMENT_LINK_AMOUNT)
    : DEFAULT_LINK.amount;
  if (!Number.isInteger(amount) || amount <= 0) return null;

  const currency = (present(env.STRIPE_PAYMENT_LINK_CURRENCY)
    ? String(env.STRIPE_PAYMENT_LINK_CURRENCY).trim()
    : DEFAULT_LINK.currency).toLowerCase();
  if (!/^[a-z]{3}$/.test(currency)) return null;

  const productName = present(env.STRIPE_PAYMENT_LINK_PRODUCT_NAME)
    ? String(env.STRIPE_PAYMENT_LINK_PRODUCT_NAME).trim()
    : DEFAULT_LINK.productName;
  if (!productName || productName.length > 120) return null;

  return {
    url: `${parsed.origin}${parsed.pathname}${parsed.search}`,
    service,
    amount,
    currency,
    productName,
  };
}

export function stripeCheckoutConfigured(env = process.env) {
  return present(env.STRIPE_SECRET_KEY) && present(env.STRIPE_WEBHOOK_SECRET) && present(env.APP_URL);
}

export function planCheckout(service, env = process.env) {
  const price = PRODUCT_PRICES[service];
  if (!price) return { ok: false, status: 400, message: "請選擇有效的測算服務。" };
  if (stripeCheckoutConfigured(env)) {
    return {
      ok: true,
      method: "checkout_session",
      service,
      amount: price.amount,
      currency: price.currency.toLowerCase(),
    };
  }

  const link = paymentLinkSettings(env);
  if (!link && present(env.STRIPE_PAYMENT_LINK_URL)) {
    return { ok: false, status: 503, message: "Stripe 付款連結設定不正確。" };
  }
  if (link?.service === service) {
    return {
      ok: true,
      method: "payment_link",
      service,
      amount: link.amount,
      currency: link.currency,
      url: link.url,
      productName: link.productName,
      catalogAmount: price.amount,
      catalogCurrency: price.currency,
      note: paymentLinkNote(link),
    };
  }
  if (link) {
    const covered = PRODUCT_PRICES[link.service];
    return {
      ok: false,
      status: 503,
      message: `此測試付款連結只適用於${covered.label}（Stripe 商品「${link.productName}」，${formatMoney(link.amount, link.currency)}），不能支付${price.label} ${formatMoney(price.amount, price.currency)}。`,
    };
  }
  return { ok: false, status: 503, message: "付款服務尚未設定，請確認 Stripe 金鑰及 APP_URL。" };
}

export function paymentLinkCheckoutUrl(linkUrl, { clientReferenceId, email } = {}) {
  if (!CLIENT_REFERENCE_ID.test(String(clientReferenceId || ""))) {
    throw fail("無法建立付款連結。", 500);
  }
  const url = new URL(linkUrl);
  url.searchParams.set("client_reference_id", clientReferenceId);
  const prefilled = typeof email === "string" ? email.trim() : "";
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(prefilled) && prefilled.length <= 200) {
    url.searchParams.set("prefilled_email", prefilled);
  }
  return url.toString();
}

export function checkoutAvailability({ hasDatabase = true, env = process.env } = {}) {
  const sessionReady = stripeCheckoutConfigured(env);
  const link = paymentLinkSettings(env);
  const useLink = Boolean(link) && !sessionReady;
  return {
    checkoutAvailable: Boolean(hasDatabase && (sessionReady || useLink)),
    sessionReady,
    paymentLink: useLink ? {
      service: link.service,
      productName: link.productName,
      amount: link.amount,
      currency: link.currency.toUpperCase(),
      catalogAmount: PRODUCT_PRICES[link.service].amount,
      catalogCurrency: PRODUCT_PRICES[link.service].currency,
      note: paymentLinkNote(link),
    } : null,
  };
}

// A Checkout Session is fulfilled only from a verified webhook whose payment_status is paid.
// A browser return such as ?checkout=success is not a Checkout Session and does not confirm payment.
export function shouldFulfillCheckoutSession(session) {
  return session?.object === "checkout.session" && session.payment_status === "paid";
}

export function checkoutSessionMatchesPayment(session, row) {
  if (!session || !row) return false;
  if (!Number.isFinite(Number(session.amount_total)) || Number(session.amount_total) !== Number(row.amount)) return false;
  if (String(session.currency || "").toLowerCase() !== String(row.currency || "").toLowerCase()) return false;
  if (session.metadata?.payment_id) {
    return session.metadata.payment_id === row.id && session.metadata.user_id === row.user_id;
  }
  // Payment Links accept client_reference_id on the URL. They cannot set per-payment metadata.
  return Boolean(session.client_reference_id) && session.client_reference_id === row.id;
}
