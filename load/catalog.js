// k6 load test (SPEC 23): catalog, search, cart and checkout against a running API.
//   docker run --rm -i --network host -e BASE_URL=http://localhost:3000 grafana/k6 run - < load/catalog.js
// Targets (thresholds below fail the run): p95 under 800 ms, fewer than 1 % failed requests.
// Use a test database: it registers users and places orders. For the assistant use a server started
// with LLM_PROVIDER=fake (test mode only) so the load does not spend real tokens.
import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE = __ENV.BASE_URL || 'http://localhost:3000';
const PASSWORD = 'Secreto#123';
const json = { headers: { 'Content-Type': 'application/json' } };

export const options = {
  scenarios: {
    browse: { executor: 'ramping-vus', exec: 'browse', startVUs: 0, stages: [{ duration: '30s', target: 50 }, { duration: '1m', target: 50 }, { duration: '15s', target: 0 }] },
    buy: { executor: 'constant-vus', exec: 'buy', vus: 5, duration: '1m45s' },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{scenario:browse}': ['p(95)<800'],
    'http_req_duration{scenario:buy}': ['p(95)<1500'],
  },
};

export function browse() {
  const list = http.get(`${BASE}/product?limit=20`);
  check(list, { 'catalog 200': (r) => r.status === 200 });
  const search = http.get(`${BASE}/product/search?q=tomate&limit=10`);
  check(search, { 'search 200 or 429': (r) => r.status === 200 || r.status === 429 });
  sleep(1);
}

export function buy() {
  const email = `k6-${__VU}-${__ITER}-${Date.now()}@example.com`;
  const reg = http.post(`${BASE}/auth/register`, JSON.stringify({ firstName: 'K', lastName: 'Six', email, password: PASSWORD, acceptTerms: true }), json);
  check(reg, { 'register 201': (r) => r.status === 201 });
  const login = http.post(`${BASE}/auth/login`, JSON.stringify({ email, password: PASSWORD }), json);
  check(login, { 'login 200': (r) => r.status === 200 });
  if (login.status !== 200) return;
  const auth = { headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${login.json('data.token')}` } };

  const products = http.get(`${BASE}/product?limit=5`).json('data');
  const item = Array.isArray(products) && products.length ? products[0] : null;
  if (!item) return;
  const add = http.post(`${BASE}/cart/add`, JSON.stringify({ productId: item.id, quantity: 1 }), auth);
  check(add, { 'add to cart 200': (r) => r.status === 200 });
  check(http.get(`${BASE}/cart`, auth), { 'cart 200': (r) => r.status === 200 });
  const order = http.post(`${BASE}/cart/checkout`, JSON.stringify({ fulfillment: 'pickup' }), auth);
  check(order, { 'checkout 201': (r) => r.status === 201 });
  sleep(1);
}
