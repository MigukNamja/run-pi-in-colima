import { test } from "node:test";
import assert from "node:assert/strict";
import { leafCache, LEAF_REMINT_AHEAD_MS } from "../../src/vitoproxy/vitoproxy-leaf.mjs";
import { LEAF_DAYS, RUN_CA_DAYS } from "../../src/vitoproxy/vitoproxy-ca.mjs";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const LEAF_LIFE_MS = LEAF_DAYS * DAY_MS;

function fakeClock() {
  const clock = { t: 0 };
  clock.now = () => clock.t;
  return clock;
}

function fakeMint() {
  const mints = [];
  let serial = 0;
  const mint = (args) => {
    serial += 1;
    mints.push(args);
    return { key: `KEY-${serial}`, cert: `CERT-${serial}` };
  };
  return { mints, mint };
}

test("the leaf life is shorter than the CA life, so a re-minted leaf still chains", () => {
  assert.ok(LEAF_DAYS < RUN_CA_DAYS, `a leaf living ${LEAF_DAYS} days under a CA living ${RUN_CA_DAYS} days cannot re-mint while the CA outlives it`);
  assert.ok(LEAF_REMINT_AHEAD_MS > 0 && LEAF_REMINT_AHEAD_MS < LEAF_LIFE_MS);
});

test("the first leaf for a host is minted once and served again from cache", () => {
  const { mints, mint } = fakeMint();
  const clock = fakeClock();
  const serve = leafCache({ caCert: "/ca/ca.crt", caKey: "/ca/ca.key", mint, now: clock.now });
  const first = serve("api.one.test");
  assert.equal(serve("api.one.test"), first);
  assert.deepEqual(mints, [{ host: "api.one.test", caCert: "/ca/ca.crt", caKey: "/ca/ca.key" }]);
});

test("a leaf just short of the re-mint window is served from cache", () => {
  const { mints, mint } = fakeMint();
  const clock = fakeClock();
  const serve = leafCache({ caCert: "/ca/ca.crt", caKey: "/ca/ca.key", mint, now: clock.now });
  const first = serve("api.one.test");
  clock.t = LEAF_LIFE_MS - LEAF_REMINT_AHEAD_MS - 1;
  assert.equal(serve("api.one.test"), first);
  assert.equal(mints.length, 1);
});

test("a leaf at or past the re-mint window is re-minted fresh, never the expiring one", () => {
  const { mints, mint } = fakeMint();
  const clock = fakeClock();
  const serve = leafCache({ caCert: "/ca/ca.crt", caKey: "/ca/ca.key", mint, now: clock.now });
  const first = serve("api.one.test");
  clock.t = LEAF_LIFE_MS - LEAF_REMINT_AHEAD_MS;
  const reminted = serve("api.one.test");
  assert.notEqual(reminted, first);
  assert.notEqual(reminted.cert, first.cert);
  assert.equal(reminted.cert, "CERT-2");
  assert.equal(mints.length, 2);
  clock.t += LEAF_REMINT_AHEAD_MS;
  assert.equal(serve("api.one.test"), reminted, "the fresh leaf is now the cached one, so the window does not re-mint twice in a row");
  assert.equal(mints.length, 2);
});

test("a re-minted leaf is what the cache serves again after the window passes", () => {
  const { mints, mint } = fakeMint();
  const clock = fakeClock();
  const serve = leafCache({ caCert: "/ca/ca.crt", caKey: "/ca/ca.key", mint, now: clock.now });
  serve("api.one.test");
  clock.t = LEAF_LIFE_MS + HOUR_MS;
  const fresh = serve("api.one.test");
  assert.equal(fresh.cert, "CERT-2");
  assert.deepEqual(mints[1], { host: "api.one.test", caCert: "/ca/ca.crt", caKey: "/ca/ca.key" });
});

test("hosts keep their own leaf and their own re-mint clock", () => {
  const { mints, mint } = fakeMint();
  const clock = fakeClock();
  const serve = leafCache({ caCert: "/ca/ca.crt", caKey: "/ca/ca.key", mint, now: clock.now });
  const a = serve("api.one.test");
  const b = serve("api.two.test");
  assert.notEqual(a, b);
  clock.t = LEAF_LIFE_MS - LEAF_REMINT_AHEAD_MS - 1;
  assert.equal(serve("api.one.test"), a);
  assert.equal(serve("api.two.test"), b);
  clock.t += LEAF_REMINT_AHEAD_MS + 1;
  assert.notEqual(serve("api.one.test"), a);
  assert.notEqual(serve("api.two.test"), b);
  assert.equal(mints.length, 4);
});

test("leafCache refuses a minter or a clock that is not a function", () => {
  assert.throws(() => leafCache({ caCert: "/ca/ca.crt", caKey: "/ca/ca.key", mint: "nope" }), /minter/);
  assert.throws(() => leafCache({ caCert: "/ca/ca.crt", caKey: "/ca/ca.key", now: "nope" }), /monotonic/);
});

test("the default clock leaves a just-minted leaf alone, so back-to-back serves reuse it", () => {
  const { mints, mint } = fakeMint();
  const serve = leafCache({ caCert: "/ca/ca.crt", caKey: "/ca/ca.key", mint });
  const first = serve("api.one.test");
  assert.equal(serve("api.one.test"), first);
  assert.equal(mints.length, 1);
});
