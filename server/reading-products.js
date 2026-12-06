import { calculateNumerology } from "./calculation-service.js";

export const PRODUCT_PRICES = {
  single: { amount: 8900, currency: "HKD", label: "單個易經算" },
  bundle: { amount: 39000, currency: "HKD", label: "整合廿易經算" },
  numerology: { amount: 8100, currency: "HKD", label: "數字測算" },
};

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  error.expose = true;
  return error;
}

export function mobileDigits(value) {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (!/^\d{8,15}$/.test(digits)) {
    throw httpError("請輸入 8 至 15 位手機號碼。", 400);
  }
  return digits;
}

function readingForMobile(digits, locale) {
  const calculationLocale = locale === "zh-Hant" || locale === "zh-HK" ? "zh-TW" : locale;
  const result = calculateNumerology(digits, { locale: calculationLocale });
  delete result.groups;
  delete result.primary.split;
  delete result.secondary.split;
  return { mobile: digits, result };
}

export function buildSingleReading(input, locale) {
  const mobile = mobileDigits(input?.mobile ?? input?.input);
  return { service: "single", ...readingForMobile(mobile, locale) };
}

export function buildBundleReading(input, locale) {
  const values = Array.isArray(input?.mobiles) ? input.mobiles : [];
  if (values.length !== 20) throw httpError("請輸入剛好 20 個手機號碼。", 400);
  const readings = values.map((value) => readingForMobile(mobileDigits(value), locale));
  return { service: "bundle", readings };
}
