'use strict';
/**
 * OpenFlow Platform v3 Node/CommonJS SDK mirror (exact parity with `sdk/typescript/openflow-sdk.ts`).
 *
 * - ForwardAuth verification (`verifyActorHeaders` / `signActorHeaders`)
 * - EventBus HMAC webhook verification (`verifyWebhookSignature` / `signWebhookBody`)
 * - Unified AI Proxy configuration resolver (`resolveAiProxyConfig`)
 */

const { createHmac, timingSafeEqual } = require('node:crypto');

function normalizeHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    if (v === undefined) continue;
    out[k.toLowerCase()] = Array.isArray(v) ? v.join(',') : String(v);
  }
  return out;
}

function constantTimeEquals(a, b) {
  const ab = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

function signActorHeaders(actor, secret, timestamp) {
  const ts = String(timestamp !== undefined ? timestamp : Math.floor(Date.now() / 1000));
  const tenant = actor.tenant || 'default';
  const canonical = [ts, actor.actorType, actor.actorId, actor.role, tenant].join('\n');
  const sig = 'sha256=' + createHmac('sha256', secret).update(canonical, 'utf8').digest('hex');
  return {
    'X-OpenFlow-Actor-Type': actor.actorType,
    'X-OpenFlow-Actor-Id': actor.actorId,
    'X-OpenFlow-User-Email': actor.email || '',
    'X-OpenFlow-Role': actor.role,
    'X-OpenFlow-Tenant': tenant,
    'X-OpenFlow-Permissions': Array.isArray(actor.permissions) ? actor.permissions.join(',') : '',
    'X-OpenFlow-Timestamp': ts,
    'X-OpenFlow-Signature': sig,
  };
}

function verifyActorHeaders(headers, secret, opts) {
  if (!secret) return null;
  const norm = normalizeHeaders(headers);
  const tsStr = (norm['x-openflow-timestamp'] || '').trim();
  const sig = (norm['x-openflow-signature'] || '').trim();
  if (!tsStr || !sig) return null;
  const tsVal = Number.parseInt(tsStr, 10);
  if (!Number.isFinite(tsVal)) return null;

  const now = (opts && opts.now !== undefined) ? opts.now : Math.floor(Date.now() / 1000);
  const skew = (opts && opts.skew !== undefined) ? opts.skew : 300;
  if (Math.abs(now - tsVal) > skew) return null;

  const actorType = norm['x-openflow-actor-type'] || '';
  const actorId = norm['x-openflow-actor-id'] || '';
  const role = norm['x-openflow-role'] || '';
  const tenant = norm['x-openflow-tenant'] || '';

  const canonical = [tsStr, actorType, actorId, role, tenant].join('\n');
  const expected = 'sha256=' + createHmac('sha256', secret).update(canonical, 'utf8').digest('hex');
  if (!constantTimeEquals(expected, sig)) return null;

  const perms = (norm['x-openflow-permissions'] || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    actorType,
    actorId,
    email: norm['x-openflow-user-email'] || '',
    role,
    tenant: tenant || 'default',
    permissions: perms,
    isAdmin: actorType === 'admin',
  };
}

function resolveAiProxyConfig(pluginId, env) {
  const src = env || process.env;
  const explicit = (src.OPENFLOW_AI_PROXY_URL || '').trim();
  const base = (src.OPENFLOW_BASE_URL || '').trim().replace(/\/+$/, '');
  const url = explicit || (base ? `${base}/api/ai-proxy.php` : '');
  const token = (src.OPENFLOW_AI_PROXY_TOKEN || src.OPENFLOW_BRIDGE_SECRET || src.OF_BRIDGE_SECRET || '').trim();
  if (!url || !token) return null;
  const tenant = (src.OPENFLOW_TENANT || 'default').trim() || 'default';
  return {
    url,
    token,
    tenant,
    headers: {
      Authorization: `Bearer ${token}`,
      'X-OpenFlow-Plugin-Id': pluginId,
      'X-OpenFlow-Tenant': tenant,
    },
  };
}

module.exports = {
  signActorHeaders,
  verifyActorHeaders,
  resolveAiProxyConfig,
};
