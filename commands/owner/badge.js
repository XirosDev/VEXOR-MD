import { proto } from '@whiskeysockets/baileys';

// ============================================
//  BADGE : change le "label" (tag de membre) du bot dans un groupe
//  .badge <texte>           -> définit le label
//  .badge <texte> --admin   -> label + badge Admin
//  .badge --admin           -> badge Admin seul (label vide)
//  .badge clear             -> retire le label (expérimental)
//  Nécessite une version de Baileys dont le proto contient memberLabel.
// ============================================

const MAX_LABEL = 30;
const INVALID_CHARS = /[^\p{L}\p{N} ]/gu;
const ADMIN_FLAG = /(^|\s)--admin(?=\s|$)/gi;
const CLEAR_FLAG = /(^|\s)--clear(?=\s|$)/gi;
const DELETE_WORDS = /^(clear|delete|del|remove|off|reset|supprimer|effacer)$/i;

const LABEL_CHANGE_TYPE =
  proto?.Message?.ProtocolMessage?.Type?.GROUP_MEMBER_LABEL_CHANGE ?? 30;

function cleanLabel(text) {
  return String(text || '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(INVALID_CHARS, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_LABEL)
    .trim();
}

const normalize = id => String(id || '').split(':')[0].split('@')[0];

// true / false si on peut le savoir, undefined sinon
async function isBotGroupAdmin(sock, chat) {
  try {
    const metadata = await sock.groupMetadata(chat);
    const botIds = [sock.user?.id, sock.user?.lid].filter(Boolean).map(normalize);
    const me = metadata.participants.find(p =>
      [p.id, p.jid, p.lid, p.phoneNumber].filter(Boolean).some(id => botIds.includes(normalize(id)))
    );
    if (!me) return undefined;
    return me.admin === 'admin' || me.admin === 'superadmin';
  } catch {
    return undefined;
  }
}

async function react(sock, m, emoji) {
  try {
    await sock.sendMessage(m.chat, { react: { text: emoji, key: m.key } });
  } catch {
    /* la réaction est facultative */
  }
}

export default {
  name: 'badge',
  category: 'owner',
  ownerOnly: true,
  groupOnly: true,

  async execute(sock, m, { args, prefix, toBoldSmallCaps, formatBox }) {
    const b = toBoldSmallCaps;
    const box = lines => m.reply(formatBox('ʙᴀᴅɢᴇ', lines));
    const p = prefix + 'badge';

    const raw = args.join(' ').trim();

    if (!raw) {
      return box([
        `${b('usage')} : ${p} <texte>`,
        `${b('avec admin')} : ${p} <texte> --admin`,
        `${b('admin seul')} : ${p} --admin`,
        `${b('retirer')} : ${p} clear`,
        `${b('exemple')} : ${p} Lord --admin`
      ]);
    }

    const wantAdmin = !!raw.match(ADMIN_FLAG);
    const wantClear = !!raw.match(CLEAR_FLAG);
    const rest = raw.replace(ADMIN_FLAG, ' ').replace(CLEAR_FLAG, ' ').trim();
    const isDelete = !wantAdmin && (wantClear || DELETE_WORDS.test(rest));
    const label = isDelete ? '' : cleanLabel(rest);

    if (!isDelete && !label && !wantAdmin) {
      return box([
        `${b('erreur')} : ${b('label invalide')}`,
        `${b('regles')} : lettres et chiffres, ${MAX_LABEL} caracteres max, pas de lien ni de symbole`
      ]);
    }

    try {
      const message = proto.Message.fromObject({
        protocolMessage: {
          type: LABEL_CHANGE_TYPE,
          memberLabel: {
            label,
            labelTimestamp: Math.floor(Date.now() / 1000),
            ...(wantAdmin ? { showAdminBadge: true } : {})
          }
        }
      });

      const memberLabel = message.protocolMessage?.memberLabel;
      if (!memberLabel) {
        throw new Error('Ta version de Baileys ne gere pas memberLabel. Mets Baileys a jour.');
      }
      if (wantAdmin && memberLabel.showAdminBadge !== true) {
        throw new Error('Ta version de Baileys ne gere pas showAdminBadge. Mets Baileys a jour.');
      }

      await sock.relayMessage(m.chat, message, {
        additionalNodes: [
          {
            tag: 'meta',
            attrs: {
              tag_reason: isDelete ? 'user_delete' : 'user_update',
              appdata: 'member_tag'
            },
            content: undefined
          }
        ]
      });

      await react(sock, m, isDelete ? '🗑️' : '🏷️');

      const lines = [
        `${b('status')} : ${b(isDelete ? 'label retire' : 'label mis a jour')}`
      ];
      if (!isDelete && label) lines.push(`${b('label')} : ${label}`);
      if (wantAdmin && (await isBotGroupAdmin(sock, m.chat)) === false) {
        lines.push(`${b('note')} : le bot n'est pas admin ici, le badge Admin peut ne pas s'afficher`);
      }
      await box(lines);
    } catch (err) {
      await react(sock, m, '❌');
      throw err; // le handler affiche l'erreur et la loggue
    }
  }
};
