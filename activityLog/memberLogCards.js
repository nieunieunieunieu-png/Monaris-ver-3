'use strict';

// Compact, separate message audit cards for Discord. Keeps the detailed
// historical record in Google Sheets (memberLog.js) unchanged.
const { EmbedBuilder } = require('discord.js');
const client = require('../client');
const { MEMBER_LOG_CHANNEL_ID, MEMBER_LOG_MAX_CHARS } = require('../config');

const MAX_QUEUE = 500;
const queue = [];
let draining = false;
let lastWarning = 0;
const clean = (v, max = MEMBER_LOG_MAX_CHARS) => {
  const text = String(v == null ? '' : v).trim();
  return (text.length > max ? text.slice(0, max) + '…' : text)
    .replace(/@/g, '@\u200b');
};

function card(event) {
  const color = { create: 0x589cc5, edit: 0xe3a35c, delete: 0xd8606e }[event.type] || 0x8794a6;
  const title = { create: '💬 Tin nhắn mới', edit: '✏️ Đã chỉnh sửa tin nhắn', delete: '🗑️ Đã xóa tin nhắn' }[event.type] || 'Nhật ký tin nhắn';
  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle(title)
    .setDescription('**Kênh:** <#' + event.channelId + '>')
    .setTimestamp();
  if (event.userId && /^\d{17,20}$/.test(String(event.userId))) {
    // Avoid pinging members in log messages; text remains readable.
    embed.setAuthor({
      name: clean(event.userName || event.userId, 80),
      ...(event.avatar ? { iconURL: event.avatar } : {})
    });
  } else {
    embed.setAuthor({ name: clean(event.userName || 'Không rõ người gửi', 80) });
  }

  const content = clean(event.content, 1000);
  const before = clean(event.before, 1000);
  if (event.type === 'edit') {
    embed.addFields(
      { name: 'Trước', value: before || '*(Không có bản lưu)*' },
      { name: 'Sau', value: content || '*(Không có nội dung)*' }
    );
  } else {
    embed.addFields({
      name: event.type === 'delete' ? 'Nội dung đã xóa' : 'Nội dung',
      value: content || (event.type === 'create' ? '*(Tin không có chữ)*' : '*(Không có bản lưu)*')
    });
  }

  const filesCount = Number(event.filesCount) || 0;
  if (filesCount) embed.addFields({
    name: 'Đính kèm',
    value: filesCount + ' tệp' + (event.hasImages ? ' · Ảnh được lưu riêng bên dưới' : ''),
    inline: false
  });
  if (event.type === 'delete' && event.deletedBy) {
    embed.addFields({ name: 'Xóa bởi', value: clean(event.deletedBy, 150) });
  }
  if (event.link && event.type !== 'delete') embed.setURL(event.link);
  return embed;
}

function publish(event) {
  if (!MEMBER_LOG_CHANNEL_ID) return;
  if (queue.length >= MAX_QUEUE) {
    queue.shift();
    if (Date.now() - lastWarning > 60000) {
      lastWarning = Date.now();
      console.warn('[MemberLogCards] Quá nhiều log, đã bỏ bản ghi cũ nhất trong hàng chờ.');
    }
  }
  queue.push(event);
  if (!draining) void drain();
}

async function drain() {
  draining = true;
  try {
    while (queue.length) {
      const event = queue.shift();
      try {
        const channel = await client.channels.fetch(MEMBER_LOG_CHANNEL_ID);
        if (!channel?.send) throw new Error('Không lấy được kênh log');
        await channel.send({
          embeds: [card(event)],
          allowedMentions: { parse: [] }
        });
      } catch (error) {
        if (Date.now() - lastWarning > 60000) {
          lastWarning = Date.now();
          console.error('[MemberLogCards] Không gửi được nhật ký:', error.message);
        }
      }
    }
  } finally {
    draining = false;
  }
}

module.exports = { publish };
