import test from "node:test";
import assert from "node:assert/strict";
import { buildReadingResult, sessionPaysFor } from "../server/payments.js";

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

test("a paid Stripe session matches only its own reading", () => {
  const payment = {
    id: "pay-1",
    reading_id: "read-1",
    stripe_checkout_session_id: "cs_test_abc",
    amount: 8900,
    currency: "hkd",
  };
  const session = {
    id: "cs_test_abc",
    payment_status: "paid",
    amount_total: 8900,
    currency: "hkd",
    metadata: { payment_id: "pay-1", reading_id: "read-1", user_id: "user-1" },
  };
  assert.equal(sessionPaysFor(session, payment, "user-1"), true);
  assert.equal(sessionPaysFor({ ...session, payment_status: "unpaid" }, payment, "user-1"), false);
  assert.equal(sessionPaysFor({ ...session, id: "cs_test_other" }, payment, "user-1"), false);
  assert.equal(sessionPaysFor(session, payment, "user-2"), false);
  assert.equal(sessionPaysFor({ ...session, amount_total: 100 }, payment, "user-1"), false);
});

test("invalid service inputs are rejected before checkout", () => {
  assert.throws(() => buildReadingResult("unknown", {}, "en"), { status: 400 });
  assert.throws(() => buildReadingResult("single", { mobile: "123" }, "zh-TW"), { status: 400 });
  assert.throws(() => buildReadingResult("bundle", { mobiles: ["61234567"] }, "zh-TW"), { status: 400 });
  assert.throws(() => buildReadingResult("numerology", { input: "123" }, "en"), { status: 400 });
});
