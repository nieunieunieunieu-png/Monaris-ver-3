'use strict';

// Dedicated voice audit. Member message logs remain in memberLog.js.
// Each event sends one compact embed styled similarly to common Discord log bots.
const { Events, EmbedBuilder, ChannelType } = require('discord.js');
const client = require('../client');
const {
  ACTIVITY_LOG_ENABLED,
  MEMBER_LOG_ENABLED,
  MEMBER_LOG_VOICE,
  MEMBER_LOG_CHANNELS,
  MEMBER_VOICE_LOG_CHANNEL_ID
} = require('../config');

const enabled = ACTIVITY_LOG_ENABLED && MEMBER_LOG_ENABLED && Boolean(MEMBER_VOICE_LOG_CHANNEL_ID);
const isVoice = (channel) => channel && (
  channel.type === ChannelType.GuildVoice ||
  channel.type === ChannelType.GuildStageVoice
);
const safe = (value, max = 300) => String(value || '')
  .replace(/([\\*_~`|>])/g, '\\$1')
  .replace(/@/g, '@\u200b')
  .slice(0, max);

// Serialise sends so simultaneous joins don't trigger a burst of API calls.
let queue = Promise.resolve();
let errorLoggedAt = 0;
function send(embed) {
  queue = queue.catch(() => {}).then(async () => {
    try {
      const channel = await client.channels.fetch(MEMBER_VOICE_LOG_CHANNEL_ID);
      if (!channel?.send) throw new Error('Không lấy được kênh voice log');
      await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
    } catch (error) {
      if (Date.now() - errorLoggedAt > 60000) {
        errorLoggedAt = Date.now();
        console.error('[VoiceAudit] Không gửi được nhật ký voice:', error.message);
      }
    }
  });
}

function memberCard(user, title, description, color, id) {
  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle(title)
    .setDescription(description)
    .setTimestamp()
    .setFooter({ text: 'Discord ID: ' + id });
  if (user) {
    embed.setAuthor({
      name: String(user.tag || user.username || user.id).slice(0, 256),
      iconURL: user.displayAvatarURL({ size: 64 })
    });
  }
  return embed;
}

if (enabled && MEMBER_LOG_VOICE) {
  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    try {
      const user = newState.member?.user || oldState.member?.user;
      if (!user || user.bot) return;
      const oldId = oldState.channelId;
      const newId = newState.channelId;
      if (oldId !== newId) {
        if (!oldId) {
          send(memberCard(user, '🟢 Thành viên vào voice',
            '**' + safe(user.username) + '** đã vào <#' + newId + '>', 0x3ba76c, user.id));
        } else if (!newId) {
          send(memberCard(user, '🔴 Thành viên rời voice',
            '**' + safe(user.username) + '** đã rời <#' + oldId + '>', 0xdb6262, user.id));
        } else {
          send(memberCard(user, '🔵 Thành viên chuyển voice',
            '**' + safe(user.username) + '** chuyển từ <#' + oldId + '> sang <#' + newId + '>', 0x438ed6, user.id));
        }
        return;
      }
      if (!newId) return;
      // Only actual transitions, not every VoiceStateUpdate packet.
      const changes = [
        ['selfMute', '🔇', 'tự tắt micro', 'bật lại micro'],
        ['selfDeaf', '🎧', 'tự tắt âm thanh', 'bật lại âm thanh'],
        ['streaming', '📺', 'bắt đầu chia sẻ màn hình', 'dừng chia sẻ màn hình'],
        ['selfVideo', '📷', 'bật camera', 'tắt camera']
      ];
      for (const [field, icon, on, off] of changes) {
        if (oldState[field] === newState[field]) continue;
        send(memberCard(user, icon + ' Trạng thái voice',
          '**' + safe(user.username) + '** ' + (newState[field] ? on : off) +
          ' tại <#' + newId + '>', 0x8a79b9, user.id));
      }
    } catch (error) {
      console.error('[VoiceAudit] Lỗi xử lý VoiceStateUpdate:', error.message);
    }
  });
}

if (enabled && MEMBER_LOG_CHANNELS) {
  client.on(Events.ChannelCreate, (channel) => {
    if (!isVoice(channel)) return;
    send(memberCard(null, '➕ Tạo kênh voice',
      '**Tên:** ' + safe(channel.name) + '\n**Kênh:** <#' + channel.id + '>' +
      (channel.parentId ? '\n**Danh mục:** <#' + channel.parentId + '>' : ''),
      0x3ba76c, channel.id));
  });

  client.on(Events.ChannelDelete, (channel) => {
    if (!isVoice(channel)) return;
    send(memberCard(null, '🗑️ Xóa kênh voice',
      '**Tên:** ' + safe(channel.name) +
      '\n**Channel ID:** `' + channel.id + '`',
      0xdb6262, channel.id));
  });

  client.on(Events.ChannelUpdate, (before, after) => {
    if (!isVoice(after)) return;
    if (before.name !== after.name) {
      send(memberCard(null, '✏️ Đổi tên kênh voice',
        '**Kênh:** <#' + after.id + '>\n**Trước:** ' + safe(before.name) +
        '\n**Sau:** ' + safe(after.name),
        0xe0a35b, after.id));
    }
    if (before.userLimit !== after.userLimit) {
      send(memberCard(null, '⚙️ Đổi giới hạn voice',
        '**Kênh:** <#' + after.id + '>\n**Trước:** ' + (before.userLimit || 'Không giới hạn') +
        '\n**Sau:** ' + (after.userLimit || 'Không giới hạn'),
        0x8a79b9, after.id));
    }
  });
}

module.exports = { isVoice };
