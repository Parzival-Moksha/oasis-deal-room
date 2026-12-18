// Which coin does the desk owe? One coin per approved offer, oldest first.
// Run: npm test
import test from "node:test";
import assert from "node:assert/strict";
import { coinPlan } from "./coin.mjs";

const offer = (id, status = "approved") => ({ id, status });

test("no approved offer: nothing owed, nothing to ask again", () => {
  assert.deepEqual(coinPlan([offer(7, "waiting")], null), { owed: null, retry: null });
});

test("first approved offer and no rite yet: that offer is owed its coin", () => {
  assert.equal(coinPlan([offer(7)], null).owed.id, 7);
});

test("the coin of offer 7 exists: nothing owed", () => {
  const last = { offerId: 7, coin: { mint: "x" }, live: false };
  assert.deepEqual(coinPlan([offer(7)], last), { owed: null, retry: null });
});

test("a second client's offer still waits: the old approval starts no second coin", () => {
  const last = { offerId: 7, coin: { mint: "x" }, live: false };
  assert.deepEqual(coinPlan([offer(7), offer(13, "waiting")], last), { owed: null, retry: null });
});

test("the second offer is approved: it is owed its own coin", () => {
  const last = { offerId: 7, coin: { mint: "x" }, live: false };
  assert.equal(coinPlan([offer(7), offer(13)], last).owed.id, 13);
});

test("two approved offers without a coin: the oldest goes first", () => {
  assert.equal(coinPlan([offer(13), offer(7)], null).owed.id, 7);
});

test("nobody came to the red stone: the same offer may ask again", () => {
  const last = { offerId: 13, coin: null, live: false };
  const plan = coinPlan([offer(7), offer(13)], last);
  assert.equal(plan.owed, null);
  assert.equal(plan.retry.id, 13);
});

test("a rite is running: nothing new is owed and nothing is asked again", () => {
  const last = { offerId: 13, coin: null, live: true };
  assert.deepEqual(coinPlan([offer(7), offer(13)], last), { owed: null, retry: null });
});
