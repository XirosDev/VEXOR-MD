import { getGroupConfig, setGroupConfig } from './db.js';
import { toBoldSmallCaps, formatBox } from './font.js';
import { logger } from './logger.js';

// ─────────────────────────────────────────────
//  Détection des liens
//  (http/https, www, invitations WhatsApp, wa.me, t.me, domaines courants...)
// ─────────────────────────────────────────────
const TLDS =
  'com|net|org|io|me|co|xyz|gg|tv|app|link|info|fr|tk|cc|ly|to|site|online|shop|store|club|top|vip|dev';

const LINK_SOURCE =
  String.raw`(?:https?:\/\/|www\.)\S+` +
  String.raw`|\b(?:chat\.whatsapp\.com|whatsapp\.com\/channel|wa\.me|t\.me|telegram\.me|discord\.gg|bit\.ly)\/\S+` +
  String.raw`|(?<![@\w-])(?:[a-z0-9-]+\.)+(?:${TLDS})\b(?:\/\S*)?`;

const LINK_REGEX = new RegExp(LINK_SOURCE, 'i');
const LINK_REGEX_ALL = new RegExp(LINK_SOURCE, 'gi');

// "https://www.YouTube.com/xyz?a=1" -> "youtube.com" (on ne garde que le domaine)
export function normalizeUrl(url = '') {
  const cleaned = String(url)
    .trim()
    .toLowerCase()
    .replace(/^(?:https?|ftp):\/\//, '')
    .replace(/^www\./, '');
  return cleaned.split(/[/?#]/)[0].replace(/[.,;:!)]+$/, '');
}

export function extractUrls(text = '') {
  return (String(text).match(LINK_REGEX_ALL) || []).map(normalizeUrl);
}

export function matchesWildcard(url, pattern) {
  if (!pattern.includes('*')) return url === pattern;
  const re = '^' + pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$';
  return new RegExp(re).test(url);
}

// Retourne les liens NON autorisés d'un texte
export function findForbiddenUrls(text, allowed = []) {
  return extractUrls(text).filter(u => !allowed.some(a => matchesWildcard(u, a)));
}

// ─────────────────────────────────────────────
//  Identifiants (gère @s.whatsapp.net ET @lid)
// ─────────────────────────────────────────────
export function normalizeId(jid = '') {
  return String(jid).split(':')[0].split('@')[0];
}

export function getSenderIds(m) {
  return [
    m.sender,
    m.key?.participant,
    m.key?.participantAlt,
    m.key?.participantPn,
    m.key?.participantLid
  ]
    .filter(Boolean)
    .map(normalizeId);
}

export function getBotIds(sock) {
  return [
    sock.user?.id,
    sock.user?.lid,
    sock.authState?.creds?.me?.id,
    sock.authState?.creds?.me?.lid
  ]
    .filter(Boolean)
    .map(normalizeId);
}

function participantIds(p) {
  return [p.id, p.jid, p.phoneNumber, p.lid].filter(Boolean).map(normalizeId);
}

export function getRoles(meta, senderIds, botIds) {
  const find = ids =>
    meta.participants.find(p => participantIds(p).some(x => ids.includes(x)));
  const sender = find(senderIds);
  return {
    isAdmin: Boolean(sender?.admin),
    isBotAdmin: Boolean(find(botIds)?.admin),
    senderJid: sender?.id
  };
}

// ─────────────────────────────────────────────
//  Cache des métadonnées de groupe (évite un appel réseau à chaque message)
// ─────────────────────────────────────────────
const META_TTL = 30_000;
const metaCache = new Map(); // jid -> { data, exp }
const inflight = new Map(); // jid -> Promise
const generation = new Map(); // jid -> n (invalide les réponses arrivées trop tard)

export function invalidateMeta(jid) {
  generation.set(jid, (generation.get(jid) || 0) + 1);
  metaCache.delete(jid);
  inflight.delete(jid);
}

export function getMeta(sock, jid, force = false) {
  const hit = metaCache.get(jid);
  if (!force && hit && hit.exp > Date.now()) return Promise.resolve(hit.data);
  if (!force && inflight.has(jid)) return inflight.get(jid);

  const gen = generation.get(jid) || 0;
  const p = sock
    .groupMetadata(jid)
    .then(data => {
      if ((generation.get(jid) || 0) === gen) {
        metaCache.set(jid, { data, exp: Date.now() + META_TTL });
      }
      return data;
    })
    .catch(err => {
      logger.error('GUARD', 'Impossible de lire groupMetadata', err);
      return hit?.data || null;
    })
    .finally(() => {
      if (inflight.get(jid) === p) inflight.delete(jid);
    });

  inflight.set(jid, p);
  return p;
}

// ─────────────────────────────────────────────
//  Détection d'une mention de groupe en statut
// ─────────────────────────────────────────────
const WRAPPERS = [
  'ephemeralMessage',
  'viewOnceMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension',
  'documentWithCaptionMessage'
];

export function isStatusMentionMessage(message, depth = 0) {
  if (!message || typeof message !== 'object' || depth > 4) return false;

  if (message.groupStatusMentionMessage || message.statusMentionMessage) return true;

  const pType = message.protocolMessage?.type;
  if (pType === 25 || pType === 'STATUS_MENTION_MESSAGE') return true;

  for (const w of WRAPPERS) {
    if (message[w]?.message && isStatusMentionMessage(message[w].message, depth + 1)) {
      return true;
    }
  }
  return false;
}

function getText(m) {
  return [m.body, m.msg?.matchedText, m.msg?.canonicalUrl].filter(Boolean).join(' ');
}

// ─────────────────────────────────────────────
//  Actions après suppression
// ─────────────────────────────────────────────
async function kickUser(sock, chat, jid) {
  try {
    await sock.groupParticipantsUpdate(chat, [jid], 'remove');
    return true;
  } catch (err) {
    logger.error('GUARD', 'Expulsion impossible', err);
    return false;
  }
}

async function applyAntilinkAction(sock, m, cfg, senderJid) {
  const action = cfg.antilinkAction || 'delete';
  const limit = Number(cfg.antilinkWarnLimit) || 3;
  const user = `@${normalizeId(senderJid)}`;
  const mentions = [senderJid];
  const say = lines =>
    sock.sendMessage(m.chat, { text: formatBox('antilink', lines), mentions });

  if (action === 'kick') {
    const ok = await kickUser(sock, m.chat, senderJid);
    return say([
      `${toBoldSmallCaps('user')} : ${user}`,
      `${toBoldSmallCaps('action')} : ${toBoldSmallCaps(ok ? 'expulse' : 'expulsion impossible')}`
    ]);
  }

  if (action === 'warn') {
    const warns = { ...(cfg.antilinkWarns || {}) };
    const key = normalizeId(senderJid);
    warns[key] = (warns[key] || 0) + 1;
    const count = warns[key];

    if (count >= limit) {
      delete warns[key];
      setGroupConfig(m.chat, 'antilinkWarns', warns);
      const ok = await kickUser(sock, m.chat, senderJid);
      return say([
        `${toBoldSmallCaps('user')} : ${user}`,
        `${toBoldSmallCaps('warn')} : ${count}/${limit}`,
        `${toBoldSmallCaps('action')} : ${toBoldSmallCaps(ok ? 'expulse' : 'expulsion impossible')}`
      ]);
    }

    setGroupConfig(m.chat, 'antilinkWarns', warns);
    return say([
      `${toBoldSmallCaps('user')} : ${user}`,
      `${toBoldSmallCaps('warn')} : ${count}/${limit}`,
      `${toBoldSmallCaps('action')} : ${toBoldSmallCaps('lien supprime')}`
    ]);
  }

  // delete (par défaut)
  return say([
    `${toBoldSmallCaps('user')} : ${user}`,
    `${toBoldSmallCaps('action')} : ${toBoldSmallCaps('lien supprime')}`
  ]);
}

// ─────────────────────────────────────────────
//  GARDE IMMÉDIAT : appelé en tout premier dans handleMessage
//  Retourne true si le message a été traité (supprimé).
// ─────────────────────────────────────────────
export async function runGuards(sock, m, isOwner) {
  if (!m.isGroup || m.fromMe) return false;

  const cfg = getGroupConfig(m.chat);
  if (!cfg.antilink && !cfg.antistatus) return false;

  if (process.env.GUARD_DEBUG) {
    logger.debug('GUARD', 'message reçu', {
      type: m.type,
      keys: Object.keys(m.message || {}),
      body: String(m.body || '').slice(0, 60)
    });
  }

  let reason = null;
  if (cfg.antistatus && isStatusMentionMessage(m.message)) reason = 'antistatus';
  else if (cfg.antilink && findForbiddenUrls(getText(m), cfg.antilinkAllowed || []).length) {
    reason = 'antilink';
  }

  // Pas de violation : on réchauffe le cache en arrière-plan pour la suite
  if (!reason) {
    getMeta(sock, m.chat).catch(() => {});
    return false;
  }

  const senderIds = getSenderIds(m);

  if (isOwner) {
    logger.info('GUARD', `${reason} détecté mais l'expéditeur est le owner (épargné)`, { senderIds });
    return false;
  }

  const meta = await getMeta(sock, m.chat);
  if (!meta) return false;

  const botIds = getBotIds(sock);
  const { isAdmin, isBotAdmin, senderJid } = getRoles(meta, senderIds, botIds);

  // Ligne de diagnostic : visible dans les logs à chaque violation détectée
  logger.info('GUARD', `${reason} détecté`, { senderIds, isAdmin, isBotAdmin });

  if (isAdmin) return false; // les admins sont épargnés

  if (!isBotAdmin) {
    logger.info('GUARD', `${reason} : le bot n'est pas admin, suppression impossible`, {
      botIds,
      admins: meta.participants.filter(p => p.admin).map(p => p.id)
    });
    return false;
  }

  // 1) Suppression IMMÉDIATE
  await sock.sendMessage(m.chat, { delete: m.key });
  logger.info('GUARD', `${reason} déclenché : message supprimé`, { chat: m.chat, sender: m.sender });

  // 2) Action configurée
  const target = senderJid || m.sender;
  if (reason === 'antilink') {
    await applyAntilinkAction(sock, m, cfg, target);
  } else {
    const box = formatBox('antistatus', [
      `${toBoldSmallCaps('user')} : @${normalizeId(target)}`,
      `${toBoldSmallCaps('action')} : ${toBoldSmallCaps('mention statut supprimee')}`
    ]);
    await sock.sendMessage(m.chat, { text: box, mentions: [target] });
  }

  return true;
    }
  
