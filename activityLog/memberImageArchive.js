'use strict';

// Preserve a copy of user-posted images in the restricted member audit channel.
// Text create/edit/delete events are handled by activityLog/memberLog.js.
// Never copy DMs, bot messages, configured private channels or log channels.
const { Events, AttachmentBuilder, EmbedBuilder } = require('discord.js');
const client = require('../client');
const { MEMBER_LOG_CHANNEL_ID } = require('../config');
const { skipChannel } = require('./memberLog');

const ENABLED = !/^(false|off|0|no)$/i.test(process.env.MEMBER_LOG_SAVE_IMAGES || 'true');
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_IMAGES_PER_MESSAGE = 4;
const MAX_PENDING = 150;
const pending = [];
let sending = false;

const escape = (value) => String(value || '').replace(/([\\*_~`|>])/g, '\\$1').replace(/@/g, '@\u200b');
const imageSuffix = /\.(?:png|jpe?g|gif|webp|avif)$/i;

function isImage(attachment) {
  const type = String(attachment.contentType || '').toLowerCase().split(';')[0];
  return type.startsWith('image/') && (
    ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'].includes(type)
  ) || (!type && imageSuffix.test(String(attachment.name || '')));
}

function trustedCdnUrl(raw) {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' &&
      ['cdn.discordapp.com', 'media.discordapp.net'].includes(u.hostname) ? u.href : null;
  } catch {
    return null;
  }
}

async function readImage(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  timer.unref?.();
  try {
    const response = await fetch(url, { signal: controller.signal, redirect: 'error' });
    if (!response.ok) throw new Error('Discord CDN responded ' + response.status);
    const size = Number(response.headers.get('content-length') || 0);
    if (size > MAX_IMAGE_BYTES) throw new Error('Image is larger than 8 MB');
    const type = (response.headers.get('content-type') || '').toLowerCase();
    if (type && !type.startsWith('image/')) throw new Error('CDN did not return an image');
    const reader = response.body?.getReader();
    if (!reader) throw new Error('No image response body');
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_IMAGE_BYTES) {
        await reader.cancel();
        throw new Error('Image exceeded 8 MB');
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, total);
  } finally {
    clearTimeout(timer);
  }
}

async function archive(job) {
  const channel = await client.channels.fetch(MEMBER_LOG_CHANNEL_ID).catch(() => null);
  if (!channel?.send) {
    console.warn('[MemberImageArchive] Không tìm thấy kênh log hoặc bot không có quyền xem kênh.');
    return;
  }

  for (const image of job.images) {
    const safeName = String(image.name || 'image.png').replace(/[^\w.\-]/g, '_').slice(-90);
    const title = '🖼️ Thành viên gửi ảnh';
    const embed = new EmbedBuilder()
      .setColor(0x8e75cc)
      .setTitle(title)
      .setDescription(
        '👤 **Người gửi:** <@' + job.userId + '> (' + escape(job.userName) + ')\n' +
        '📍 **Kênh:** <#' + job.channelId + '>\n' +
        '🔗 [Xem tin nhắn gốc](' + job.link + ')\n' +
        '📝 **Nội dung:** ' + escape(job.content.slice(0, 600) || '(chỉ có ảnh)') + '\n' +
        '📎 **Tên file:** ' + escape(safeName)
      )
      .setTimestamp(job.createdAt);

    const source = trustedCdnUrl(image.url);
    if (!source) continue;
    try {
      const bytes = await readImage(source);
      const attachment = new AttachmentBuilder(bytes, { name: safeName });
      embed.setImage('attachment://' + safeName);
      await channel.send({
        embeds: [embed], files: [attachment],
        allowedMentions: { parse: [] }
      });
    } catch (error) {
      // A link is not a durable backup, but still records the event if re-upload fails.
      embed.addFields({ name: 'Lưu ảnh thất bại', value: escape(error.message).slice(0, 180) });
      await channel.send({
        embeds: [embed], allowedMentions: { parse: [] }
      }).catch(() => {});
      console.warn('[MemberImageArchive] Không lưu được bản sao ảnh:', error.message);
    }
  }
}

async function drain() {
  if (sending) return;
  sending = true;
  try {
    while (pending.length) {
      const job = pending.shift();
      try { await archive(job); }
      catch (error) { console.warn('[MemberImageArchive]', error.message); }
    }
  } finally {
    sending = false;
  }
}

if (ENABLED && MEMBER_LOG_CHANNEL_ID) {
  client.on(Events.MessageCreate, (message) => {
    if (!message.guildId || !message.author || message.author.bot ||
        message.webhookId || skipChannel(message.channelId)) return;
    const images = [...(message.attachments?.values() || [])]
      .filter(isImage)
      .slice(0, MAX_IMAGES_PER_MESSAGE)
      .map((a) => ({ name: a.name, url: a.url }));
    if (!images.length) return;
    if (pending.length >= MAX_PENDING) {
      console.warn('[MemberImageArchive] Hàng đợi lưu ảnh đã đầy.');
      return;
    }
    pending.push({
      userId: message.author.id,
      userName: message.author.username,
      channelId: message.channelId,
      content: String(message.content || ''),
      createdAt: new Date(message.createdTimestamp),
      link: `https://discord.com/channels/${message.guildId}/${message.channelId}/${message.id}`,
      images
    });
    drain().catch((error) => console.warn('[MemberImageArchive]', error.message));
  });
}

module.exports = { isImage, trustedCdnUrl };
