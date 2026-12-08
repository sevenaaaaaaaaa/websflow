'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const tmpDb = path.join(os.tmpdir(), `wf-of-proto-${process.pid}.db`);
process.env.WF_DB_PATH = tmpDb;

const db = require('../db');
const openflowSdk = require('../lib/openflow-sdk');
const auth = require('../auth');
const ai = require('../lib/ai');

test.before(async () => {
  await db.initDatabase();
});

test.after(() => {
  try { fs.unlinkSync(tmpDb); } catch (_) {}
});

test('ForwardAuth middleware authenticates valid OpenFlow admin headers and blocks tampered headers', () => {
  const prevSecret = process.env.OPENFLOW_BRIDGE_SECRET;
  process.env.OPENFLOW_BRIDGE_SECRET = 'wf_test_bridge_secret';
  try {
    const hdrs = openflowSdk.signActorHeaders({
      actorType: 'admin',
      actorId: 'admin:1',
      role: 'admin',
      email: 'ops@example.com',
      tenant: 'acme',
    }, 'wf_test_bridge_secret');

    const req = { headers: hdrs };
    let nextCalled = false;
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      json(body) { this.body = body; return this; },
    };
    auth.authMiddleware(req, res, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
    assert.equal(req.user.is_admin, 1);
    assert.equal(req.openflowActor.tenant, 'acme');

    // Tampered signature must be rejected with 401
    const badReq = { headers: Object.assign({}, hdrs, { 'X-OpenFlow-Role': 'superadmin' }) };
    let badNext = false;
    const badRes = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      json(body) { this.body = body; return this; },
    };
    auth.authMiddleware(badReq, badRes, () => { badNext = true; });
    assert.equal(badNext, false);
    assert.equal(badRes.statusCode, 401);
  } finally {
    if (prevSecret === undefined) delete process.env.OPENFLOW_BRIDGE_SECRET;
    else process.env.OPENFLOW_BRIDGE_SECRET = prevSecret;
  }
});

test('loadProvider routes AI calls through OpenFlow AI Proxy with plugin/tenant headers', async () => {
  let received = null;
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      received = {
        url: req.url,
        headers: req.headers,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'chatcmpl-test',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: 'AI Proxy OK' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }));
    });
  });

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  const prevBase = process.env.OPENFLOW_BASE_URL;
  const prevSec = process.env.OPENFLOW_BRIDGE_SECRET;
  const prevTenant = process.env.OPENFLOW_TENANT;
  process.env.OPENFLOW_BASE_URL = `http://127.0.0.1:${port}`;
  process.env.OPENFLOW_BRIDGE_SECRET = 'wf_ai_proxy_tok';
  process.env.OPENFLOW_TENANT = 'acme';

  try {
    const prov = ai.loadProvider();
    assert.equal(prov.source, 'openflow-ai-proxy');
    assert.equal(prov.endpoint, `http://127.0.0.1:${port}/api/ai-proxy.php`);

    const reply = await ai.chatOnce([{ role: 'user', content: 'hello' }], { scene: 'chat', userId: 'u1' });
    assert.equal(reply, 'AI Proxy OK');
    assert.equal(received.url, '/api/ai-proxy.php');
    assert.equal(received.headers.authorization, 'Bearer wf_ai_proxy_tok');
    assert.equal(received.headers['x-openflow-plugin-id'], 'websflow-builder');
    assert.equal(received.headers['x-openflow-tenant'], 'acme');
  } finally {
    srv.close();
    if (prevBase === undefined) delete process.env.OPENFLOW_BASE_URL; else process.env.OPENFLOW_BASE_URL = prevBase;
    if (prevSec === undefined) delete process.env.OPENFLOW_BRIDGE_SECRET; else process.env.OPENFLOW_BRIDGE_SECRET = prevSec;
    if (prevTenant === undefined) delete process.env.OPENFLOW_TENANT; else process.env.OPENFLOW_TENANT = prevTenant;
  }
});
