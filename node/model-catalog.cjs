'use strict';

/**
 * Shared model catalog helpers for HTTP API mode.
 * Both the Node worker (published models for Cindy) and the ACP HTTP entry
 * (session config options) derive model ids from `/api/model/options`.
 */

const NON_CHAT = /(^bge|embed|rerank|^laya-|whisper|tts|image)/i;
const CINDY_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

function encodeModelId(provider, model) {
  return 'hermes-http:' + encodeURIComponent(String(provider || '')) + '|' + encodeURIComponent(String(model || ''));
}

function decodeModelId(id) {
  if (typeof id !== 'string' || !id.startsWith('hermes-http:')) return null;
  const rest = id.slice('hermes-http:'.length);
  const sep = rest.indexOf('|');
  if (sep < 0) return null;
  try {
    const provider = decodeURIComponent(rest.slice(0, sep));
    const model = decodeURIComponent(rest.slice(sep + 1));
    if (!provider || !model) return null;
    return { provider, model };
  } catch {
    return null;
  }
}

function modelString(item) {
  if (typeof item === 'string') return item.trim();
  if (!item || typeof item !== 'object') return '';
  return String(item.id || item.name || item.value || '').trim();
}

function catalogFromPayload(payload) {
  const data = payload && typeof payload === 'object' ? payload : {};
  const providers = Array.isArray(data.providers) ? data.providers : [];
  const currentProvider = typeof data.provider === 'string' ? data.provider : '';
  const currentModel = typeof data.model === 'string' ? data.model : '';
  const rows = [];
  let currentId = '';
  for (const p of providers) {
    if (!p || typeof p !== 'object') continue;
    const slug = String(p.slug || '').trim();
    const label = String(p.name || p.label || slug).trim() || slug;
    const models = Array.isArray(p.models) ? p.models : [];
    const caps = (p.capabilities && typeof p.capabilities === 'object') ? p.capabilities : {};
    for (const item of models) {
      const name = modelString(item);
      if (!name || NON_CHAT.test(name)) continue;
      const id = encodeModelId(slug, name);
      const cap = (caps[name] && typeof caps[name] === 'object') ? caps[name] : {};
      const efforts = Array.isArray(cap.reasoning_efforts)
        ? CINDY_EFFORTS.filter((level) => cap.reasoning_efforts.includes(level))
        : [];
      const entry = {
        id,
        name,
        description: label && label !== name ? label : undefined,
        group: label || undefined,
      };
      if (efforts.length) entry.efforts = efforts;
      rows.push(entry);
      if (slug === currentProvider && name === currentModel) currentId = id;
    }
  }
  if (!currentId && rows.length) {
    // If the server omitted the current pair, keep the first model as the effective default.
    currentId = rows[0].id;
  }
  if (currentId) {
    const index = rows.findIndex((r) => r.id === currentId);
    if (index > 0) rows.unshift(rows.splice(index, 1)[0]);
  }
  return { models: rows.slice(0, 200), currentId, currentModel, currentProvider };
}

module.exports = { NON_CHAT, CINDY_EFFORTS, encodeModelId, decodeModelId, catalogFromPayload };
