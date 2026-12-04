import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Stripe from "stripe";

process.env.VEKAI_LOCAL_DB = join(mkdtempSync(join(tmpdir(), "vekai-pay-")), "vekai.sqlite");
process.env.NODE_ENV = "development";
delete process.env.DATABASE_URL;
delete process.env.STRIPE_SECRET_KEY;
delete process.env.STRIPE_WEBHOOK_SECRET;
delete process.env.APP_URL;
delete process.env.STRIPE_PAYMENT_LINK_URL;

const { createCheckout, getReading, handleStripeWebhook } = await import("../server/payments.js");
const { pool } = await import("../server/db.js");

function jsonResponse() {
  const response = {
    statusCode: 200,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.payload = body;
      return this;
    },
  };
  return response;
}

function signedWebhook(secret, event) {
  const payload = JSON.stringify(event);
  return {
    body: Buffer.from(payload),
    headers: {
      "stripe-signature": Stripe.webhooks.generateTestHeaderString({ payload, secret }),
    },
  };
}

test("single checkout uses the test payment link and stays unpaid until a matching webhook", async () => {
  const userId = "11111111-2222-4333-8444-555555555555";
  await pool.query(
    "insert into users (id, email, password_hash, display_name, email_verified) values ($1, $2, 'hash', 'Payer', 1)",
    [userId, "payer@example.com"],
  );
  const request = {
    user: { id: userId, email: "payer@example.com" },
    body: { service: "single", locale: "zh-TW", input: { mobile: "6123-4567" } },
  };
  const checkout = jsonResponse();
  await createCheckout(request, checkout);

  const checkoutUrl = new URL(checkout.payload.checkoutUrl);
  assert.equal(checkout.statusCode, 201);
  assert.equal(`${checkoutUrl.origin}${checkoutUrl.pathname}`, "https://buy.stripe.com/test_dRm3cw3Mu4j8eoIcOC67S00");
  assert.equal(checkout.payload.currency, "USD");
  assert.equal(checkout.payload.amount, 518);
  assert.equal(checkout.payload.paymentLink.service, "single");
  assert.equal(checkout.payload.paymentLink.productName, "易經數");
  assert.match(checkout.payload.paymentLink.note, /不能用以支付整合廿易經算/);
  assert.doesNotMatch(checkout.payload.checkoutUrl, /sk_|whsec_/);

  const payment = await pool.query("select * from payments where reading_id = $1", [checkout.payload.readingId]);
  const row = payment.rows[0];
  assert.equal(row.status, "pending");
  assert.equal(row.amount, 518);
  assert.equal(row.currency, "usd");
  assert.equal(row.product, "single");
  assert.equal(row.stripe_checkout_session_id, null);
  assert.equal(checkoutUrl.searchParams.get("client_reference_id"), row.id);

  const pending = jsonResponse();
  await getReading({ user: request.user, params: { id: checkout.payload.readingId } }, pending);
  assert.equal(pending.payload.record.status, "pending");
  assert.equal(pending.payload.record.result, null);

  const bundle = jsonResponse();
  const mobiles = Array.from({ length: 20 }, (_, index) => `612345${String(index).padStart(2, "0")}`);
  await assert.rejects(
    () => createCheckout({
      user: request.user,
      body: { service: "bundle", locale: "zh-TW", input: { mobiles } },
    }, bundle),
    (error) => error.status === 503 && /不能支付整合廿易經算/.test(error.message) && /單個易經算/.test(error.message),
  );
  assert.equal(bundle.payload, null);

  const secret = "whsec_placeholder";
  process.env.STRIPE_WEBHOOK_SECRET = secret;
  const mismatch = jsonResponse();
  await assert.rejects(
    () => handleStripeWebhook(signedWebhook(secret, {
      id: "evt_test_mismatch",
      object: "event",
      type: "checkout.session.completed",
      data: {
        object: {
          object: "checkout.session",
          id: "cs_test_wrong_amount",
          payment_status: "paid",
          amount_total: 8900,
          currency: "hkd",
          client_reference_id: row.id,
          metadata: null,
          payment_intent: "pi_test_wrong",
        },
      },
    }), mismatch),
    { status: 400 },
  );
  const stillPending = await pool.query("select status from readings where id = $1", [checkout.payload.readingId]);
  assert.equal(stillPending.rows[0].status, "pending");
  assert.equal(mismatch.payload, null);

  const confirmed = jsonResponse();
  await handleStripeWebhook(signedWebhook(secret, {
    id: "evt_test_paid",
    object: "event",
    type: "checkout.session.completed",
    data: {
      object: {
        object: "checkout.session",
        id: "cs_test_from_link",
        payment_status: "paid",
        amount_total: 518,
        currency: "usd",
        client_reference_id: row.id,
        metadata: null,
        payment_intent: "pi_test_from_link",
      },
    },
  }), confirmed);
  assert.deepEqual(confirmed.payload, { received: true });

  const paid = await pool.query("select status, stripe_checkout_session_id, stripe_payment_intent_id from payments where id = $1", [row.id]);
  assert.equal(paid.rows[0].status, "paid");
  assert.equal(paid.rows[0].stripe_checkout_session_id, "cs_test_from_link");
  assert.equal(paid.rows[0].stripe_payment_intent_id, "pi_test_from_link");
  const revealed = jsonResponse();
  await getReading({ user: request.user, params: { id: checkout.payload.readingId } }, revealed);
  assert.equal(revealed.payload.record.status, "paid");
  assert.equal(revealed.payload.record.result.mobile, "61234567");
  await pool.end();
});
