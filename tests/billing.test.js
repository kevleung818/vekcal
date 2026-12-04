import test from "node:test";
import assert from "node:assert/strict";
import { buildReadingResult, handleStripeWebhook } from "../server/payments.js";
import {
  DEFAULT_STRIPE_TEST_PAYMENT_LINK,
  checkoutAvailability,
  checkoutSessionMatchesPayment,
  paymentLinkCheckoutUrl,
  planCheckout,
  shouldFulfillCheckoutSession,
} from "../server/payment-link.js";

test("saved number-reading results omit the original digit sequence", () => {
  const reading = buildReadingResult("numerology", { input: "13800138000" }, "en");
  assert.equal(reading.service, "numerology");
  assert.equal(reading.result.inputLength, 11);
  assert.equal("groups" in reading.result, false);
  assert.equal("split" in reading.result.primary, false);
  assert.equal(reading.result.numbers.length, 4);
});

test("a single mobile number becomes a numerology reading", () => {
  const reading = buildReadingResult("single", { mobile: "6123-4567" }, "zh-TW");
  assert.equal(reading.service, "single");
  assert.equal(reading.mobile, "61234567");
  assert.equal(reading.result.inputLength, 8);
  assert.ok(reading.result.summary);
  assert.equal("groups" in reading.result, false);
});

test("twenty mobile numbers each get a reading", () => {
  const mobiles = Array.from({ length: 20 }, (_, index) => `612345${String(index).padStart(2, "0")}`);
  const reading = buildReadingResult("bundle", { mobiles }, "zh-TW");
  assert.equal(reading.service, "bundle");
  assert.equal(reading.readings.length, 20);
  assert.equal(reading.readings[0].mobile, "61234500");
  assert.ok(reading.readings[19].result.summary);
});

test("invalid service inputs are rejected before checkout", () => {
  assert.throws(() => buildReadingResult("unknown", {}, "en"), { status: 400 });
  assert.throws(() => buildReadingResult("single", { mobile: "123" }, "zh-TW"), { status: 400 });
  assert.throws(() => buildReadingResult("bundle", { mobiles: ["61234567"] }, "zh-TW"), { status: 400 });
  assert.throws(() => buildReadingResult("numerology", { input: "123" }, "en"), { status: 400 });
});

const paymentId = "6f1b9c2e-1111-4222-8333-444455556666";
const userId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

test("without Stripe secrets the test payment link pays only the single reading", () => {
  const env = {};
  const single = planCheckout("single", env);
  assert.equal(single.ok, true);
  assert.equal(single.method, "payment_link");
  assert.equal(single.service, "single");
  assert.equal(single.url, DEFAULT_STRIPE_TEST_PAYMENT_LINK);
  assert.equal(single.amount, 518);
  assert.equal(single.currency, "usd");
  assert.equal(single.productName, "易經數");
  assert.equal(single.catalogAmount, 8900);
  assert.equal(single.catalogCurrency, "HKD");
  assert.match(single.note, /單個易經算/);
  assert.match(single.note, /易經數/);
  assert.match(single.note, /US\$5\.18/);
  assert.match(single.note, /整合廿易經算/);

  const bundle = planCheckout("bundle", env);
  assert.equal(bundle.ok, false);
  assert.equal(bundle.status, 503);
  assert.match(bundle.message, /單個易經算/);
  assert.match(bundle.message, /易經數/);
  assert.match(bundle.message, /不能支付整合廿易經算/);
  assert.equal(bundle.checkoutUrl, undefined);

  const availability = checkoutAvailability({ hasDatabase: true, env });
  assert.equal(availability.checkoutAvailable, true);
  assert.equal(availability.paymentLink.service, "single");
  assert.equal(availability.paymentLink.amount, 518);
  assert.equal(availability.paymentLink.currency, "USD");
});

test("configured Checkout still charges both catalog prices", () => {
  const env = {
    STRIPE_SECRET_KEY: "sk_test_placeholder",
    STRIPE_WEBHOOK_SECRET: "whsec_placeholder",
    APP_URL: "https://vekai.example",
  };
  const single = planCheckout("single", env);
  const bundle = planCheckout("bundle", env);
  assert.equal(single.method, "checkout_session");
  assert.equal(single.amount, 8900);
  assert.equal(single.currency, "hkd");
  assert.equal(bundle.method, "checkout_session");
  assert.equal(bundle.amount, 39000);
  assert.equal(bundle.currency, "hkd");
  assert.equal(checkoutAvailability({ hasDatabase: true, env }).paymentLink, null);
});

test("the payment link URL carries client_reference_id and no secret", () => {
  const url = new URL(paymentLinkCheckoutUrl(DEFAULT_STRIPE_TEST_PAYMENT_LINK, {
    clientReferenceId: paymentId,
    email: "ada@example.com",
  }));
  assert.equal(`${url.origin}${url.pathname}`, DEFAULT_STRIPE_TEST_PAYMENT_LINK);
  assert.equal(url.searchParams.get("client_reference_id"), paymentId);
  assert.equal(url.searchParams.get("prefilled_email"), "ada@example.com");
  assert.equal(url.searchParams.get("metadata"), null);
  assert.doesNotMatch(url.toString(), /sk_|whsec_|rk_live|rk_test/);

  const withoutEmail = new URL(paymentLinkCheckoutUrl(DEFAULT_STRIPE_TEST_PAYMENT_LINK, {
    clientReferenceId: paymentId,
    email: "+85291234567",
  }));
  assert.equal(withoutEmail.searchParams.get("prefilled_email"), null);
  assert.throws(() => paymentLinkCheckoutUrl(DEFAULT_STRIPE_TEST_PAYMENT_LINK, {
    clientReferenceId: "not-a-payment-id",
  }), { status: 500 });
});

test("a browser return does not confirm payment", () => {
  assert.equal(shouldFulfillCheckoutSession({ checkout: "success", readingId: paymentId }), false);
  assert.equal(shouldFulfillCheckoutSession({ object: "checkout.session", payment_status: "unpaid" }), false);
  assert.equal(shouldFulfillCheckoutSession({ object: "checkout.session", payment_status: "paid" }), true);
});

test("a later webhook can match the payment link by client_reference_id and the charged amount", () => {
  const row = { id: paymentId, user_id: userId, amount: 518, currency: "usd" };
  const paidLink = {
    object: "checkout.session",
    id: "cs_test_payment_link",
    payment_status: "paid",
    amount_total: 518,
    currency: "usd",
    client_reference_id: paymentId,
    metadata: null,
  };
  assert.equal(checkoutSessionMatchesPayment(paidLink, row), true);
  assert.equal(checkoutSessionMatchesPayment({ ...paidLink, amount_total: 8900, currency: "hkd" }, row), false);
  assert.equal(checkoutSessionMatchesPayment(paidLink, { ...row, amount: 8900, currency: "hkd" }), false);
  assert.equal(checkoutSessionMatchesPayment(paidLink, { ...row, id: userId }), false);

  const checkoutSession = {
    object: "checkout.session",
    amount_total: 39000,
    currency: "hkd",
    client_reference_id: userId,
    metadata: { payment_id: paymentId, user_id: userId },
  };
  assert.equal(checkoutSessionMatchesPayment(checkoutSession, {
    id: paymentId,
    user_id: userId,
    amount: 39000,
    currency: "hkd",
  }), true);
  assert.equal(checkoutSessionMatchesPayment(checkoutSession, row), false);
});

test("webhook does not confirm payment without a configured webhook secret", async () => {
  const previousSecret = process.env.STRIPE_WEBHOOK_SECRET;
  const previousKey = process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_WEBHOOK_SECRET;
  delete process.env.STRIPE_SECRET_KEY;
  let confirmed = false;
  try {
    await assert.rejects(
      () => handleStripeWebhook(
        { body: "{}", headers: {} },
        { json() { confirmed = true; } },
      ),
      { status: 503 },
    );
    assert.equal(confirmed, false);
    assert.equal(process.env.STRIPE_WEBHOOK_SECRET, undefined);

    process.env.STRIPE_WEBHOOK_SECRET = "whsec_placeholder";
    confirmed = false;
    await assert.rejects(
      () => handleStripeWebhook(
        { body: Buffer.from("{}"), headers: { "stripe-signature": "t=1,v1=deadbeef" } },
        { json() { confirmed = true; } },
      ),
      { status: 400 },
    );
    assert.equal(confirmed, false);
  } finally {
    if (previousSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = previousSecret;
    if (previousKey === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = previousKey;
  }
});
