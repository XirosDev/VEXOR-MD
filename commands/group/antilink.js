import { getGroupConfig, setGroupConfig } from '../../utils/db.js';
import { normalizeUrl } from '../../utils/guard.js';

const ACTIONS = ['delete', 'warn', 'kick'];

export default {
  name: 'antilink',
  category: 'group',
  groupOnly: true,
  adminOnly: true,
  botAdminOnly: true,

  async execute(sock, m, { args, prefix, toBoldSmallCaps, formatBox }) {
    const cfg = getGroupConfig(m.chat);
    const sub = args[0]?.toLowerCase();
    const value = args.slice(1).join(' ').trim();
    const b = toBoldSmallCaps;
    const box = lines => m.reply(formatBox('ᴀɴᴛɪʟɪɴᴋ', lines));

    const action = cfg.antilinkAction || 'delete';
    const limit = Number(cfg.antilinkWarnLimit) || 3;
    const allowed = cfg.antilinkAllowed || [];

    // .antilink  -> affiche la configuration
    if (!sub) {
      return box([
        `${b('status')} : ${b(cfg.antilink ? 'on' : 'off')}`,
        `${b('action')} : ${b(action === 'warn' ? `warn (max ${limit})` : action)}`,
        `${b('autorises')} : ${allowed.length ? allowed.join(', ') : b('aucun')}`,
        `${b('aide')} : ${prefix}antilink on/off | action delete/warn/kick | allow <url> | disallow <url> | clear`
      ]);
    }

    // .antilink on / off
    if (sub === 'on' || sub === 'off') {
      setGroupConfig(m.chat, 'antilink', sub === 'on');
      return box([`${b('protection')} : ${b(sub === 'on' ? 'enabled' : 'disabled')}`]);
    }

    // .antilink action delete | warn [nb] | kick
    if (sub === 'action') {
      const [type, nb] = value.toLowerCase().split(/\s+/);
      if (!ACTIONS.includes(type)) {
        return box([`${b('usage')} : ${prefix}antilink action delete/warn/kick`]);
      }
      setGroupConfig(m.chat, 'antilinkAction', type);
      if (type === 'warn') {
        const n = parseInt(nb, 10);
        setGroupConfig(m.chat, 'antilinkWarnLimit', Number.isNaN(n) || n < 1 ? limit : n);
      }
      const newLimit = type === 'warn' ? getGroupConfig(m.chat).antilinkWarnLimit : null;
      return box([
        `${b('action')} : ${b(type)}${newLimit ? ` (max ${newLimit})` : ''}`
      ]);
    }

    // .antilink allow <url>
    if (sub === 'allow') {
      if (!value) return box([`${b('usage')} : ${prefix}antilink allow <url>`]);
      const url = normalizeUrl(value);
      if (!allowed.includes(url)) setGroupConfig(m.chat, 'antilinkAllowed', [...allowed, url]);
      return box([`${b('autorise')} : ${url}`]);
    }

    // .antilink disallow <url>
    if (sub === 'disallow') {
      if (!value) return box([`${b('usage')} : ${prefix}antilink disallow <url>`]);
      const url = normalizeUrl(value);
      setGroupConfig(m.chat, 'antilinkAllowed', allowed.filter(u => u !== url));
      return box([`${b('interdit')} : ${url}`]);
    }

    // .antilink clear
    if (sub === 'clear') {
      setGroupConfig(m.chat, 'antilinkAllowed', []);
      return box([`${b('liste autorisee')} : ${b('reinitialisee')}`]);
    }

    return box([`${b('usage')} : ${prefix}antilink on/off | action | allow | disallow | clear
      `]);
  }
};
