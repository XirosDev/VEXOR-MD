import axios from 'axios';
import yts from 'yt-search';
import config from '../../config.js';

// ============================================
//  PLAY : télécharge l'audio d'une vidéo YouTube (titre ou lien)
//  API principale : WhiteShadow (token dans la variable WHITESHADOW_TOKEN)
//  Secours : anciennes APIs gratuites
// ============================================

const WHITESHADOW_URL =
  process.env.WHITESHADOW_URL || 'https://whiteshadow-x-api.onrender.com/api/download/yt';
const YT_LINK = /^(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com\/|youtu\.be\/)\S+$/i;

// Choisit le meilleur MP3 dans la liste "formats" de l'API WhiteShadow
function pickBestAudio(formats = []) {
  const audios = formats.filter(f => f?.type === 'audio' && f.downloadUrl);
  if (!audios.length) return null;
  const kbps = f => parseInt(String(f.quality || '').match(/(\d+)\s*kbps/i)?.[1] || '0', 10);
  return audios.reduce((best, f) => (kbps(f) > kbps(best) ? f : best));
}

async function fromWhiteShadow(videoUrl, logger) {
  const token = process.env.WHITESHADOW_TOKEN;
  if (!token) {
    logger.info('PLAY', 'WHITESHADOW_TOKEN absent : API WhiteShadow ignorée');
    return null;
  }

  // 2 essais : le serveur gratuit peut mettre du temps à se réveiller
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await axios.get(WHITESHADOW_URL, {
        params: { url: videoUrl, mode: 'all', apitoken: token },
        timeout: 60000
      });
      const result = res.data?.result;
      const best = pickBestAudio(result?.formats);
      if (res.data?.success && best) {
        return { audioUrl: best.downloadUrl, title: result.title, thumbnail: result.thumbnail };
      }
      logger.info('PLAY', 'WhiteShadow : aucun audio dans la réponse', res.data?.error || '');
      return null;
    } catch (err) {
      logger.error('PLAY', `WhiteShadow en échec (essai ${attempt}/2)`, err);
    }
  }
  return null;
}

async function fromBackupApis(videoUrl, logger) {
  const endpoints = [
    `https://api.siputzx.my.id/api/d/ytmp3?url=${encodeURIComponent(videoUrl)}`,
    `https://api.ryzendesu.vip/api/downloader/ytmp3?url=${encodeURIComponent(videoUrl)}`
  ];
  for (const endpoint of endpoints) {
    try {
      const res = await axios.get(endpoint, { timeout: 20000 });
      const audioUrl = res.data?.data?.dl || res.data?.url || res.data?.downloadUrl;
      if (audioUrl) return { audioUrl };
    } catch (err) {
      logger.error('PLAY', `API de secours en échec : ${endpoint.split('/')[2]}`, err);
    }
  }
  return null;
}

export default {
  name: 'play',
  aliases: ['song', 'music', 'ytmp3'],
  category: 'download',

  async execute(sock, m, { text, toBoldSmallCaps, formatBox, t, logger }) {
    if (!text) {
      return m.reply(formatBox('vexor play', [toBoldSmallCaps(t('play_no_query'))]));
    }

    await sock.sendMessage(m.chat, { react: { text: '🎵', key: m.key } });

    // 1. Lien YouTube direct, ou recherche par titre
    let video;
    if (YT_LINK.test(text.trim())) {
      video = { url: text.trim().startsWith('http') ? text.trim() : `https://${text.trim()}` };
    } else {
      const search = await yts(text);
      video = search.videos?.[0];
    }

    if (!video) {
      logger.debug('PLAY', 'Aucun résultat yts pour :', text);
      return m.reply(formatBox('vexor play', [toBoldSmallCaps(t('play_not_found'))]));
    }

    logger.info('PLAY', `Cible : ${video.title || '(lien direct)'} (${video.url})`);

    // 2. WhiteShadow d'abord, anciennes APIs ensuite
    const found =
      (await fromWhiteShadow(video.url, logger)) || (await fromBackupApis(video.url, logger));

    if (!found) {
      return m.reply(formatBox('vexor play', [toBoldSmallCaps(t('play_api_error'))]));
    }

    const title = found.title || video.title || 'audio';

    await sock.sendMessage(
      m.chat,
      {
        audio: { url: found.audioUrl },
        mimetype: 'audio/mpeg',
        fileName: `${title}.mp3`,
        contextInfo: {
          externalAdReply: {
            title,
            body: `${video.timestamp ? video.timestamp + ' • ' : ''}${config.edition}`,
            thumbnailUrl: video.thumbnail || found.thumbnail || config.benimaruPic,
            sourceUrl: video.url,
            mediaType: 1,
            renderLargerThumbnail: false
          }
        }
      },
      { quoted: m
    }
    );
  }
};
