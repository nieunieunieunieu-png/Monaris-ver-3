
'use strict';

const {
  Events,
  SlashCommandBuilder,
  PermissionFlagsBits,
  MessageFlags,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  EmbedBuilder
} = require('discord.js');

const { google } = require('../googleSheets/googleClient');
const { getGoogleAuthClient } = require('../googleSheets/auth');
const client = require('../client');
const { isBong } = require('../utils/bongPermission');
const { parseRaidTime, CLOSE_EARLY_MS, REMIND_EARLY_MS } = require('./scheduleTime');

// ==========================================
// CAU HINH
// ==========================================

const SHEET_ID =
  process.env.PHOBAN12_SPREADSHEET_ID ||
  '1gEIRbebFXvVrQ3zOHueHyzXDXySTBTO6B1MuGjcv_O8';

const GUILD_ID =
  process.env.DISCORD_GUILD_ID ||
  '1566691700850688013';

const PREFIX = 'p12:';

const EPHEMERAL = {
  flags: MessageFlags.Ephemeral
};

const CLASSES = [
  'Tố Vấn',
  'Thiết Y',
  'Huyết Hà',
  'Thần Tương',
  'Cửu Linh',
  'Toái Mộng',
  'Long Ngâm'
];

const PHOBAN12_SLASH_COMMANDS = [
  new SlashCommandBuilder()
    .setName('phoban12')
    .setDescription('Tạo bảng báo danh phó bản 12 người')
    .toJSON()
];

// Khóa theo từng vote để tránh hai người
// cùng chiếm suất cuối cùng của một team.
const locks = new Map();

async function withVoteLock(voteId, task) {
  const previous = locks.get(voteId) || Promise.resolve();

  const current = previous
    .catch(() => {})
    .then(task);

  locks.set(voteId, current);

  try {
    return await current;
  } finally {
    if (locks.get(voteId) === current) {
      locks.delete(voteId);
    }
  }
}

function active(entry) {
  return (
    entry.status === 'ON' ||
    entry.status === 'LATE'
  );
}

function cleanInput(value, max = 100) {
  return String(value || '')
    .trim()
    .replace(/[\r\n]+/g, ' ')
    .slice(0, max);
}

// ==========================================
// GOOGLE SHEETS
// ==========================================

async function getApi() {
  const auth = await getGoogleAuthClient();

  if (!auth) {
    throw new Error(
      'Google Sheets chưa được xác thực'
    );
  }

  return google.sheets({
    version: 'v4',
    auth
  });
}

async function readRows(api, range) {
  const response = await api.spreadsheets.values.get({
    spreadsheetId: SHEET_ID,
    range
  });

  return response.data.values || [];
}

async function appendRow(api, sheet, values) {
  await api.spreadsheets.values.append({
    spreadsheetId: SHEET_ID,
    range: `'${sheet}'!A1`,
    valueInputOption: 'RAW',
    insertDataOption: 'INSERT_ROWS',
    requestBody: {
      values: [values]
    }
  });
}

async function updateEntry(api, entry) {
  const row = entry.rowNumber;

  if (!row || row < 2) {
    throw new Error(
      'Không xác định được dòng dữ liệu người chơi'
    );
  }

  await api.spreadsheets.values.update({
    spreadsheetId: SHEET_ID,
    range: `'Phoban12_Entries'!A${row}:I${row}`,
    valueInputOption: 'RAW',
    requestBody: {
      values: [entryValues(entry)]
    }
  });
}

function entryValues(entry) {
  return [
    entry.voteId,
    entry.userId,
    entry.userName,
    entry.characterName,
    entry.className,
    entry.status,
    entry.team,
    entry.updatedAt,
    entry.sequence
  ];
}

async function findVote(api, voteId) {
  const rows = await readRows(
    api,
    "'Phoban12_Votes'!A2:J2000"
  );

  const rowIndex = rows.findIndex(
    r => String(r[0] || '') === String(voteId)
  );

  if (rowIndex < 0) return null;
  const row = rows[rowIndex];

  return {
    rowNumber: rowIndex + 2,
    reminderSentAt: String(row[9] || ''),
    id: String(row[0] || ''),
    guildId: String(row[1] || ''),
    channelId: String(row[2] || ''),
    messageId: String(row[3] || ''),
    time: String(row[4] || ''),
    creatorId: String(row[5] || ''),
    createdAt: String(row[6] || ''),
    status: String(row[7] || ''),
    dungeonName:
      String(row[8] || 'Phó bản 12 người')
  };
}

async function loadEntries(api, voteId) {
  const rows = await readRows(
    api,
    "'Phoban12_Entries'!A2:I5000"
  );

  return rows
    .map((r, index) => ({
      rowNumber: index + 2,
      voteId: String(r[0] || ''),
      userId: String(r[1] || ''),
      userName: String(r[2] || ''),
      characterName: String(r[3] || ''),
      className: String(r[4] || ''),
      status: String(r[5] || ''),
      team: String(r[6] || ''),
      updatedAt: String(r[7] || ''),
      sequence: Number(r[8]) || 0
    }))
    .filter(entry => entry.voteId === voteId);
}

async function getCharacterProfile(api, userId) {
  const rows = await readRows(
    api,
    "'Character_Profiles'!A2:D1000"
  );

  const matches = rows.filter(
    row => String(row[0] || '') === String(userId)
  );

  const row = matches.reverse().find(
    r => String(r[3] || '').trim()
  );

  if (!row) return null;

  return {
    name: String(row[2] || '').slice(0, 80),
    className: String(row[3] || '').trim()
  };
}

// ==========================================
// XEP DOI
// ==========================================

// KHONG gioi han To Van / Thiet Y.
// Chi gioi han toi da 6 nguoi / team.
//
// Uu tien Team 1 truoc.
// Khi Team 1 du 6 nguoi, chuyen sang Team 2.

function findAvailableTeam(entries) {
  for (const team of ['1', '2']) {
    const members = entries.filter(
      entry =>
        active(entry) &&
        entry.team === team
    );

    if (members.length < 6) {
      return team;
    }
  }

  return null;
}

function teamMembers(entries, team) {
  return entries
    .filter(
      entry =>
        active(entry) &&
        entry.team === team
    )
    .sort(
      (a, b) =>
        a.sequence - b.sequence ||
        a.rowNumber - b.rowNumber
    );
}

function formatTeam(entries, team) {
  const members = teamMembers(entries, team);

  const lines = members.map((entry, index) => {
    const late =
      entry.status === 'LATE' ? ' 🕒' : '';

    return (
      `${index + 1}. <@${entry.userId}>` +
      ` — ${entry.className || 'Chưa rõ'}${late}`
    );
  });

  for (let i = members.length; i < 6; i++) {
    lines.push(`${i + 1}. *Trống*`);
  }

  return lines.join('\n');
}

// ==========================================
// BUTTON VOTE
// ==========================================

function voteButtons(voteId, closed = false) {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`${PREFIX}on:${voteId}`)
        .setLabel('Điểm danh')
        .setStyle(ButtonStyle.Success)
        .setDisabled(closed),

      new ButtonBuilder()
        .setCustomId(`${PREFIX}off:${voteId}`)
        .setLabel('Off')
        .setStyle(ButtonStyle.Danger)
        .setDisabled(closed),

      new ButtonBuilder()
        .setCustomId(`${PREFIX}late:${voteId}`)
        .setLabel('Onl muộn')
        .setStyle(ButtonStyle.Primary)
        .setDisabled(closed)
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`${PREFIX}manage:${voteId}`)
        .setLabel('Quản lý Team')
        .setEmoji('⚙️')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`${PREFIX}position:${voteId}`)
        .setLabel('Chỉnh vị trí')
        .setEmoji('↕️')
        .setStyle(ButtonStyle.Primary)
    )
  ];
}

// ==========================================
// GIAO DIEN BANG VOTE
// ==========================================

function renderVote(vote, entries) {
  const team1 = teamMembers(entries, '1');
  const team2 = teamMembers(entries, '2');

  const lateCount = entries.filter(
    entry => entry.status === 'LATE'
  ).length;

  const offList = entries
    .filter(entry => entry.status === 'OFF')
    .slice(-10)
    .map(entry => `<@${entry.userId}>`)
    .join(', ');

  const embed = new EmbedBuilder()
    .setColor(0x6387bc)
    .setTitle(
      `⏰ ${vote.time}`.slice(0, 256)
    )
    .setDescription(
      `🏯 **${vote.dungeonName}**\n` +
      '**BÁO DANH PHÓ BẢN 12 NGƯỜI**\n\n' +
      `👑 **Người tạo:** <@${vote.creatorId}>\n\n` +
      `📋 **Tổng báo danh:** ` +
      `**${team1.length + team2.length}/12**\n` +
      `🕒 **Onl muộn:** ${lateCount}\n` +
      (vote.status === 'OPEN' ? '🟢 **Đang mở báo danh**' : '🔒 **Đã đóng báo danh — chốt đội hình**')
    )
    .addFields(
      {
        name: `🔵 TEAM 1 (${team1.length}/6)`,
        value: formatTeam(entries, '1'),
        inline: true
      },
      {
        name: `🔴 TEAM 2 (${team2.length}/6)`,
        value: formatTeam(entries, '2'),
        inline: true
      }
    )
    .setFooter({
      text:
        'Mỗi team tối đa 6 người. ' +
        'Có thể Swap Team khi team còn lại còn chỗ.'
    });

  if (offList) {
    embed.addFields({
      name: '❌ Thành viên Off',
      value: offList.slice(0, 1000),
      inline: false
    });
  }

  return {
    embeds: [embed],
    components: voteButtons(vote.id, vote.status !== 'OPEN'),
    allowedMentions: {
      parse: []
    }
  };
}

// ==========================================
// QUYEN TAO VOTE
// ==========================================

function canCreate(interaction) {
  return isBong(interaction) ||
    Boolean(process.env.ADMIN_USER_ID && interaction.user?.id === process.env.ADMIN_USER_ID);
}

function canManage(interaction) {
  // Chỉ tài khoản ADMIN_USER_ID, không cấp quyền này theo role.
  const ownerId = String(process.env.ADMIN_USER_ID || '').trim();
  return Boolean(ownerId && interaction.user?.id === ownerId);
}

// ==========================================
// FORM TAO VOTE
// ==========================================

// Discord không có trục cuộn chọn ngày/giờ trong modal.
// Thay ô nhập thủ công bằng các menu chọn số: ngày, giờ, phút.
const creationDrafts = new Map(); // userId -> { dungeonName, day, hour, minute, guildId, channelId, nonce, at }
const DRAFT_TTL_MS = 15 * 60 * 1000;
const pad2 = number => String(number).padStart(2, '0');

function vietnamDateParts(ms = Date.now()) {
  const d = new Date(ms + 7 * 60 * 60 * 1000);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function selectableDays() {
  // 25 ngày sắp tới; ngày tính theo Việt Nam, không theo timezone của Render.
  const now = Date.now();
  const vnToday = vietnamDateParts(now);
  const base = Date.UTC(vnToday.year, vnToday.month - 1, vnToday.day);
  return Array.from({ length: 25 }, (_, index) => {
    const day = vietnamDateParts(base - 7 * 60 * 60 * 1000 + index * 86400000);
    const value = `${day.year}-${pad2(day.month)}-${pad2(day.day)}`;
    return { label: `${pad2(day.day)}/${pad2(day.month)}/${day.year}${index === 0 ? ' (Hôm nay)' : index === 1 ? ' (Ngày mai)' : ''}`, value };
  });
}

function draftControls(draft) {
  const days = selectableDays();
  const dayOptions = days.map(x => ({ ...x, default: draft.day === x.value }));
  const hourOptions = Array.from({ length: 24 }, (_, n) => ({
    label: pad2(n) + ' giờ', value: pad2(n), default: draft.hour === pad2(n)
  }));
  const minuteOptions = Array.from({ length: 12 }, (_, n) => ({
    label: pad2(n * 5) + ' phút', value: pad2(n * 5), default: draft.minute === pad2(n * 5)
  }));
  return [
    new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`${PREFIX}createDay:${draft.nonce}`)
      .setPlaceholder('📅 Chọn ngày đi phó bản')
      .addOptions(dayOptions)),
    new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`${PREFIX}createHour:${draft.nonce}`)
      .setPlaceholder('🕒 Chọn giờ (00–23)')
      .addOptions(hourOptions)),
    new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`${PREFIX}createMinute:${draft.nonce}`)
      .setPlaceholder('⏱️ Chọn phút (mỗi 5 phút)')
      .addOptions(minuteOptions)),
    new ActionRowBuilder().addComponents(new ButtonBuilder()
      .setCustomId(`${PREFIX}createConfirm:${draft.nonce}`)
      .setLabel('Tạo bảng phó bản')
      .setStyle(ButtonStyle.Success)
      .setDisabled(!draft.day || draft.hour === null || draft.minute === null))
  ];
}

function createVoteModal() {
  return new ModalBuilder()
    .setCustomId(`${PREFIX}create`)
    .setTitle('Tạo vote phó bản 12 người')
    .addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('dungeon')
        .setLabel('Tên phó bản')
        .setPlaceholder('Ví dụ: Thiên Cơ Mê Thành')
        .setStyle(TextInputStyle.Short)
        .setMaxLength(100)
        .setRequired(true)
    ));
}

async function handleSlashCommand(interaction) {
  if (!canCreate(interaction)) {
    return interaction.reply({ content: 'Bạn không có quyền tạo vote phó bản.', ...EPHEMERAL });
  }
  await interaction.showModal(createVoteModal());
}

function getDraft(interaction) {
  const nonce = interaction.customId.split(':')[2];
  const draft = creationDrafts.get(interaction.user.id);
  if (!draft || draft.nonce !== nonce || draft.guildId !== interaction.guildId ||
      draft.channelId !== interaction.channelId || Date.now() - draft.at > DRAFT_TTL_MS) {
    creationDrafts.delete(interaction.user.id);
    return null;
  }
  return draft;
}

async function handleCreatePicker(interaction) {
  if (!canCreate(interaction)) {
    return interaction.reply({ content: '❌ Không có quyền tạo bảng vote.', ...EPHEMERAL });
  }
  const draft = getDraft(interaction);
  if (!draft) {
    return interaction.reply({ content: '❌ Phiên tạo bảng hết hạn. Hãy dùng /phoban12 lại.', ...EPHEMERAL });
  }
  const operation = interaction.customId.split(':')[1];
  if (operation === 'createConfirm') {
    if (!draft.day || draft.hour === null || draft.minute === null) {
      return interaction.reply({ content: '❌ Vui lòng chọn ngày, giờ và phút.', ...EPHEMERAL });
    }
    const [year, month, day] = draft.day.split('-');
    const time = `${draft.hour}:${draft.minute} ngày ${day}/${month}/${year}`;
    const startAt = parseRaidTime(time, new Date().toISOString());
    if (!startAt || startAt <= Date.now() + CLOSE_EARLY_MS) {
      return interaction.reply({
        content: '❌ Đã qua hạn báo danh (trước giờ đi 30 phút). Hãy chọn thời gian khác.',
        ...EPHEMERAL
      });
    }
    creationDrafts.delete(interaction.user.id);
    await interaction.update({ content: '⏳ Đang tạo bảng phó bản…', components: [] });
    return finishCreateVote(interaction, draft.dungeonName, time);
  }
  const value = interaction.values?.[0];
  if (operation === 'createDay' && selectableDays().some(d => d.value === value)) draft.day = value;
  else if (operation === 'createHour' && /^(?:0\d|1\d|2[0-3])$/.test(value || '')) draft.hour = value;
  else if (operation === 'createMinute' && /^(?:00|05|10|15|20|25|30|35|40|45|50|55)$/.test(value || '')) draft.minute = value;
  else return interaction.reply({ content: '❌ Giá trị chọn không hợp lệ.', ...EPHEMERAL });
  draft.at = Date.now();
  await interaction.update({
    content: `🏯 **${draft.dungeonName}**\n📅 **Ngày:** ${draft.day ? draft.day.split('-').reverse().join('/') : 'Chưa chọn'}\n⏰ **Giờ:** ${draft.hour === null ? '--' : draft.hour}:${draft.minute === null ? '--' : draft.minute}\n\nChọn bằng menu rồi bấm **Tạo bảng phó bản**.`,
    components: draftControls(draft)
  });
}

// ==========================================
// XAC NHAN TAO VOTE
// ==========================================

async function handleCreateModal(interaction) {
  if (!canCreate(interaction)) {
    return interaction.reply({ content: 'Bạn không có quyền tạo vote.', ...EPHEMERAL });
  }
  const dungeonName = cleanInput(interaction.fields.getTextInputValue('dungeon'));
  if (!dungeonName) {
    return interaction.reply({ content: '❌ Hãy nhập tên phó bản.', ...EPHEMERAL });
  }
  const draft = {
    dungeonName, day: null, hour: null, minute: null,
    guildId: interaction.guildId, channelId: interaction.channelId,
    nonce: interaction.id, at: Date.now()
  };
  creationDrafts.set(interaction.user.id, draft);
  return interaction.reply({
    content: `🏯 **${dungeonName}**\n📅 **Ngày:** Chưa chọn\n⏰ **Giờ:** --:--\n\nChọn ngày, giờ và phút bằng menu rồi bấm **Tạo bảng phó bản**.`,
    components: draftControls(draft),
    ...EPHEMERAL
  });
}

async function finishCreateVote(interaction, dungeonName, time) {
  // Confirmation button is already acknowledged via interaction.update().

  // Người đang Timeout không thể thao tác vote.
  let member;
  try {
    member = await interaction.guild.members.fetch({
      user: interaction.user.id,
      force: true
    });
  } catch (error) {
    error.phobanStep = 'fetch-member';
    throw error;
  }

  const restricted =
    member.roles.cache.has('1570679562873077852') ||
    (member.communicationDisabledUntilTimestamp || 0) >
      Date.now();

  if (restricted) {
    return interaction.editReply({
      content:
        '⛔ Bạn đang bị Timeout.\n' +
        'Trong thời gian này bạn không thể ' +
        'Điểm danh, Off, Onl muộn hoặc Swap Team.',
      components: []
    });
  }

  const vote = {
    id: interaction.id,
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    messageId: '',
    dungeonName,
    time,
    creatorId: interaction.user.id,
    createdAt: new Date().toISOString(),
    status: 'OPEN'
  };

  let sentMessage;
  let step = 'google-auth';

  try {
    const api = await getApi();
    step = 'discord-send';

    // Dang bang vote trong kenh hien tai.
    sentMessage = await interaction.channel.send(
      renderVote(vote, [])
    );

    vote.messageId = sentMessage.id;

    // Luu ten pho ban vao cot I.
    step = 'sheet-append';
    await appendRow(
      api,
      'Phoban12_Votes',
      [
        vote.id,
        vote.guildId,
        vote.channelId,
        vote.messageId,
        vote.time,
        vote.creatorId,
        vote.createdAt,
        vote.status,
        vote.dungeonName
      ]
    );

    step = 'confirm';
    await interaction.editReply({
      content:
        `✅ Đã tạo vote **${dungeonName}**!\n` +
        `⏰ ${time}\n` +
        `📌 ${sentMessage.url}`
    });
  } catch (error) {
    error.phobanStep = step;
    // Delete only if saving failed. A failed ephemeral confirmation must not
    // remove an otherwise valid and persisted vote panel.
    if (sentMessage && step !== 'confirm') {
      await sentMessage.delete().catch(() => {});
    }

    throw error;
  }
}

// ==========================================
// CAP NHAT BANG VOTE DISCORD
// ==========================================

async function updatePanel(vote, entries) {
  const channel = await client.channels.fetch(
    vote.channelId
  );

  if (!channel?.messages?.fetch) {
    throw new Error(
      'Không tìm thấy kênh chứa bảng vote'
    );
  }

  const message = await channel.messages.fetch(
    vote.messageId
  );

  if (message.author.id !== client.user.id) {
    throw new Error(
      'Bảng vote không thuộc Monaris'
    );
  }

  await message.edit(
    renderVote(vote, entries)
  );
}

// ==========================================
// LICH DONG BAO DANH & NHAC @raid
// ==========================================

const SCHEDULER_INTERVAL_MS = 30 * 1000;
// A short grace window covers normal scheduler drift, but never pings shortly
// before the raid or after it starts. One reminder per vote, not per tick.
const REMINDER_GRACE_MS = 90 * 1000;
const claimedReminders = new Set();
let schedulerBusy = false;
let lastScheduleError = 0;

async function updateVoteStatus(api, vote, status) {
  await api.spreadsheets.values.update({
    spreadsheetId: SHEET_ID,
    range: `'Phoban12_Votes'!H${vote.rowNumber}`,
    valueInputOption: 'RAW',
    requestBody: { values: [[status]] }
  });
  vote.status = status;
}

async function claimReminder(api, vote) {
  // Save a durable claim BEFORE sending to Discord. If Discord succeeds but
  // Sheets fails later, a send-then-save implementation would ping @Raid on
  // every scheduler tick. A failed send after claiming is intentionally NOT
  // retried automatically, because avoiding duplicate pings is the priority.
  const claim = 'CLAIMED:' + new Date().toISOString();
  await api.spreadsheets.values.update({
    spreadsheetId: SHEET_ID,
    range: `'Phoban12_Votes'!J${vote.rowNumber}`,
    valueInputOption: 'RAW',
    requestBody: { values: [[claim]] }
  });
  vote.reminderSentAt = claim;
}

async function raidRoleId(guild) {
  const configured = String(process.env.PHOBAN12_RAID_ROLE_ID || '1566700649851396096').trim();
  if (configured) {
    const role = await guild.roles.fetch(configured).catch(() => null);
    return role?.id || null;
  }
  await guild.roles.fetch();
  const role = guild.roles.cache.find(r => r.name.trim().replace(/^@/, '').toLowerCase() === 'raid');
  return role?.id || null;
}

async function closeAndRemind(api, voteId, start, now) {
  await withVoteLock(voteId, async () => {
    // Re-read state inside lock: manual updates and previous scheduler ticks
    // must not overwrite each other.
    const vote = await findVote(api, voteId);
    if (!vote || !['OPEN', 'CLOSED'].includes(vote.status)) return;
    if (vote.guildId !== GUILD_ID) return;

    if (vote.status === 'OPEN' && now >= start - CLOSE_EARLY_MS) {
      await updateVoteStatus(api, vote, 'CLOSED');
      const entries = await loadEntries(api, voteId);
      await updatePanel(vote, entries);
      console.log('[Phoban12] Đã đóng báo danh:', voteId);
    }

    const remindAt = start - REMIND_EARLY_MS;
    if (vote.reminderSentAt || claimedReminders.has(voteId) ||
        now < remindAt || now >= remindAt + REMINDER_GRACE_MS) return;

    const guild = await client.guilds.fetch(vote.guildId);
    const roleId = await raidRoleId(guild);
    if (!roleId) {
      console.warn('[Phoban12] Không tìm thấy role @raid. Đặt PHOBAN12_RAID_ROLE_ID trên Render:', voteId);
      return;
    }
    const channel = await client.channels.fetch(vote.channelId);
    if (!channel?.send) throw new Error('Không gửi được thông báo: kênh vote không tồn tại.');
    // Prevent another tick within this process and persist the claim first.
    // Never release a claim after an ambiguous Discord send failure.
    claimedReminders.add(voteId);
    await claimReminder(api, vote);
    await channel.send({
      content: `<@&${roleId}> 🔔 **Còn 15 phút đến giờ phó bản!**\n` +
        `🏯 **${vote.dungeonName}** — ⏰ **${vote.time}**\n` +
        '🔒 Đã chốt báo danh. Mọi người chuẩn bị vào đội và có mặt đúng giờ.\n' +
        `📋 [Xem đội hình](https://discord.com/channels/${vote.guildId}/${vote.channelId}/${vote.messageId})`,
      allowedMentions: { parse: [], roles: [roleId] }
    });
    console.log('[Phoban12] Đã nhắc @raid đúng một lần:', voteId);
  });
}

async function checkRaidSchedule() {
  if (schedulerBusy) return;
  schedulerBusy = true;
  try {
    const api = await getApi();
    const rows = await readRows(api, "'Phoban12_Votes'!A2:J2000");
    const now = Date.now();
    for (const row of rows) {
      if (!row[0] || !['OPEN', 'CLOSED'].includes(String(row[7] || ''))) continue;
      if (row[1] !== GUILD_ID) continue;
      const start = parseRaidTime(row[4], row[6]);
      if (start === null) continue;
      // Never process expired raids. Reminder will only be sent inside
      // the small window beginning exactly 15 minutes before start.
      if (now < start - CLOSE_EARLY_MS || now >= start) continue;
      if (row[7] === 'CLOSED' && row[9]) continue;
      try {
        await closeAndRemind(api, String(row[0]), start, now);
      } catch (error) {
        console.error('[Phoban12] Lỗi lịch vote', String(row[0]), error.message);
      }
    }
  } catch (error) {
    if (Date.now() - lastScheduleError > 60000) {
      lastScheduleError = Date.now();
      console.error('[Phoban12] Scheduler:', error.message);
    }
  } finally {
    schedulerBusy = false;
  }
}

client.once(Events.ClientReady, () => {
  // Persist reminder state in Google Sheets, not Render's ephemeral filesystem.
  getApi().then(api => api.spreadsheets.values.update({
    spreadsheetId: SHEET_ID,
    range: "'Phoban12_Votes'!J1",
    valueInputOption: 'RAW',
    requestBody: { values: [['ReminderSentAt']] }
  })).catch(error => console.warn('[Phoban12] Không đặt được tiêu đề lịch nhắc:', error.message));
  checkRaidSchedule().catch(() => {});
  const timer = setInterval(() => checkRaidSchedule().catch(() => {}), SCHEDULER_INTERVAL_MS);
  timer.unref?.();
});

// ==========================================
// XU LY DIEM DANH / OFF / ONL MUON / SWAP
// ==========================================

async function changeRegistration(
  voteId,
  interaction,
  status,
  selectedClass = null
) {
  return withVoteLock(voteId, async () => {
    const api = await getApi();
    const vote = await findVote(api, voteId);

    if (!vote || vote.status !== 'OPEN' ||
        (parseRaidTime(vote.time, vote.createdAt) !== null &&
         Date.now() >= parseRaidTime(vote.time, vote.createdAt) - CLOSE_EARLY_MS)) {
      return {
        message: '🔒 Đã hết hạn báo danh hoặc bảng vote đã đóng.'
      };
    }

    if (vote.guildId !== interaction.guildId) {
      return {
        message:
          '❌ Bảng vote không thuộc server này.'
      };
    }

    const entries = await loadEntries(api, voteId);
    const userId = interaction.user.id;

    const existing = entries.find(
      entry => entry.userId === userId
    );

    // =====================================
    // 1. SWAP TEAM
    // =====================================

    if (status === 'SWAP') {
      if (!existing || !active(existing)) {
        return {
          message:
            '❌ Bạn chưa báo danh vào team nào.'
        };
      }

      if (!['1', '2'].includes(existing.team)) {
        return {
          message:
            '❌ Không xác định được team hiện tại.'
        };
      }

      const currentTeam = existing.team;

      const targetTeam =
        currentTeam === '1' ? '2' : '1';

      const targetMembers = teamMembers(
        entries,
        targetTeam
      );

      if (targetMembers.length >= 6) {
        return {
          message:
            `❌ Team ${targetTeam} đã đủ 6 người.\n` +
            'Bạn chưa thể Swap Team.'
        };
      }

      existing.team = targetTeam;
      existing.sequence = Date.now();
      existing.updatedAt = new Date().toISOString();

      // Luu Team moi vao Google Sheets.
      await updateEntry(api, existing);

      // Cap nhat lai 2 team tren Discord.
      await updatePanel(vote, entries);

      return {
        message:
          '✅ **Swap Team thành công!**\n' +
          `🔄 Team ${currentTeam} → Team ${targetTeam}\n` +
          `⚔️ Môn phái: ${existing.className}\n` +
          `📌 Trạng thái: ${
            existing.status === 'LATE'
              ? 'Onl muộn'
              : 'Điểm danh'
          }`
      };
    }

    // =====================================
    // 2. OFF
    // =====================================

    if (status === 'OFF') {
      if (!existing || existing.status === 'OFF') {
        return {
          message:
            '❌ Bạn chưa có suất báo danh.'
        };
      }

      existing.status = 'OFF';
      existing.team = '';
      existing.updatedAt = new Date().toISOString();

      await updateEntry(api, existing);
      await updatePanel(vote, entries);

      return {
        message:
          '✅ Đã chuyển sang **Off**.\n' +
          'Suất trong team đã được giải phóng.'
      };
    }

    // =====================================
    // 3. DA BAO DANH, CHI DOI TRANG THAI
    // =====================================

    if (existing && active(existing)) {
      if (existing.status === status) {
        return {
          message:
            `Bạn đã báo danh Team ${existing.team} rồi.`
        };
      }

      existing.status = status;
      existing.updatedAt = new Date().toISOString();

      // Giu nguyen Team khi doi ON <-> LATE.
      await updateEntry(api, existing);
      await updatePanel(vote, entries);

      return {
        message:
          `✅ Đã cập nhật trạng thái tại ` +
          `**Team ${existing.team}**.\n` +
          (
            status === 'LATE'
              ? '🕒 Onl muộn — vẫn giữ chỗ.'
              : '✅ Điểm danh bình thường.'
          )
      };
    }

    // =====================================
    // 4. DANG KY MOI
    // =====================================

    let profile;

    if (selectedClass) {
      if (!CLASSES.includes(selectedClass)) {
        return {
          message:
            '❌ Môn phái không hợp lệ.'
        };
      }

      profile = {
        name: '',
        className: selectedClass
      };
    } else {
      profile = await getCharacterProfile(
        api,
        userId
      );
    }

    // Chua co ho so -> hoi mon phai.
    if (!profile?.className) {
      return {
        needClass: true,
        status
      };
    }

    // Khong con gioi han To Van / Thiet Y.
    const team = findAvailableTeam(entries);

    if (!team) {
      return {
        message:
          '❌ Cả Team 1 và Team 2 đều đã đủ 6 người.\n' +
          'Hiện chưa còn suất báo danh.'
      };
    }

    const record = {
      rowNumber: existing?.rowNumber || null,
      voteId,
      userId,
      userName: cleanInput(
        interaction.member?.displayName ||
        interaction.user.username
      ),
      characterName: profile.name,
      className: profile.className,
      status,
      team,
      updatedAt: new Date().toISOString(),
      sequence: Date.now()
    };

    if (existing) {
      // Nguoi da Off nay dang ky lai.
      await updateEntry(api, record);
      Object.assign(existing, record);
    } else {
      // Nguoi bao danh lan dau.
      await appendRow(
        api,
        'Phoban12_Entries',
        entryValues(record)
      );

      entries.push(record);
    }

    await updatePanel(vote, entries);

    return {
      message:
        '✅ **Báo danh thành công!**\n' +
        `🔵 Team: **${team}**\n` +
        `⚔️ Môn phái: **${record.className}**\n` +
        (
          status === 'LATE'
            ? '🕒 Trạng thái: Onl muộn'
            : '✅ Trạng thái: Điểm danh'
        )
    };
  });
}

// ==========================================
// CHON MON PHAI NEU CHUA CO HO SO
// ==========================================

function classPicker(voteId, status) {
  return [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(
          `${PREFIX}pick:${voteId}:${status}`
        )
        .setPlaceholder('Chọn môn phái của bạn')
        .addOptions(
          CLASSES.map(name => ({
            label: name,
            value: name
          }))
        )
    )
  ];
}

// ==========================================
// XU LY NUT BAM
// ==========================================

async function handleRegistration(interaction) {
  const parts = interaction.customId.split(':');

  const operation = parts[1];
  const voteId = parts[2];

  if (!voteId) return;

  await interaction.deferReply(EPHEMERAL);

  let status;
  let selectedClass = null;

  if (operation === 'pick') {
    status = parts[3];
    selectedClass = interaction.values?.[0];

    if (!['ON', 'LATE'].includes(status)) {
      return interaction.editReply(
        '❌ Trạng thái không hợp lệ.'
      );
    }
  } else {
    status =
      operation === 'on' ? 'ON' :
      operation === 'late' ? 'LATE' :
      operation === 'swap' ? 'SWAP' :
      operation === 'off' ? 'OFF' :
      null;
  }

  if (!status) {
    return interaction.editReply(
      '❌ Thao tác không hợp lệ.'
    );
  }
  // Không cho người chơi tự đổi Team/vị trí, kể cả nút Swap trên bảng cũ.
  if (status === 'SWAP' && !canManage(interaction)) {
    return interaction.editReply('❌ Chỉ chủ bot được chỉnh đội hình.');
  }

  const result = await changeRegistration(
    voteId,
    interaction,
    status,
    selectedClass
  );

  if (result.needClass) {
    return interaction.editReply({
      content:
        '⚔️ Bạn chưa có môn phái trong hồ sơ nhân vật.\n' +
        'Hãy chọn môn phái để Monaris xếp đội:',
      components: classPicker(
        voteId,
        result.status
      )
    });
  }

  await interaction.editReply({
    content: result.message,
    components: []
  });
}


// ==========================================
// QUAN LY TEAM: CHI CHU BOT / ROLE BONG
// ==========================================

// Management is ephemeral: no player can click another person's controls.
async function handleManagePanel(interaction) {
  if (!canManage(interaction)) {
    return interaction.reply({ content: '❌ Chỉ chủ bot được quyền quản lý đội hình.', ...EPHEMERAL });
  }

  await interaction.deferReply(EPHEMERAL);
  const voteId = interaction.customId.split(':')[2];
  const api = await getApi();
  const vote = await findVote(api, voteId);
  if (!vote || !['OPEN', 'CLOSED'].includes(vote.status) || vote.guildId !== interaction.guildId ||
      vote.channelId !== interaction.channelId || vote.messageId !== interaction.message?.id) {
    return interaction.editReply('❌ Bảng vote không tồn tại, đã đóng hoặc không đúng kênh.');
  }

  const entries = (await loadEntries(api, voteId)).filter(active);
  if (!entries.length) return interaction.editReply('Chưa có thành viên nào báo danh để quản lý.');

  const options = entries.slice(0, 12).map(entry => ({
    label: cleanInput(entry.characterName || entry.userName || entry.userId, 90),
    description: `Team ${entry.team} · ${cleanInput(entry.className || 'Chưa rõ phái', 60)}`,
    value: entry.userId
  }));

  return interaction.editReply({
    content: '⚙️ Chọn thành viên cần chuyển team hoặc loại khỏi đội hình:',
    components: [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`${PREFIX}target:${voteId}`)
          .setPlaceholder('Chọn thành viên')
          .addOptions(options)
      )
    ]
  });
}

async function handleManageTarget(interaction) {
  if (!canManage(interaction)) {
    return interaction.reply({ content: '❌ Bạn không có quyền quản lý team.', ...EPHEMERAL });
  }
  const voteId = interaction.customId.split(':')[2];
  const userId = interaction.values?.[0];
  if (!/^\d{17,20}$/.test(userId || '')) {
    return interaction.reply({ content: '❌ Thành viên không hợp lệ.', ...EPHEMERAL });
  }
  await interaction.deferUpdate();
  const api = await getApi();
  const vote = await findVote(api, voteId);
  if (!vote || !['OPEN', 'CLOSED'].includes(vote.status) || vote.guildId !== interaction.guildId) {
    return interaction.editReply({ content: '❌ Vote đã đóng hoặc không tồn tại.', components: [] });
  }
  const member = (await loadEntries(api, voteId)).find(e => e.userId === userId && active(e));
  if (!member) return interaction.editReply({ content: '❌ Thành viên đã rời danh sách.', components: [] });

  const slots = ['1', '2'].flatMap(team => Array.from({ length: 6 }, (_, i) => ({
    label: `Team ${team} — vị trí ${i + 1}`,
    value: `${team}:${i + 1}`
  })));
  return interaction.editReply({
    content: `⚙️ Quản lý <@${userId}> — hiện tại Team ${member.team}. Chọn vị trí hoặc thao tác:`,
    components: [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`${PREFIX}slot:${voteId}:${userId}`)
          .setPlaceholder('Xếp người chơi vào vị trí 1–6 của Team 1 / Team 2')
          .addOptions(slots)
      ),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`${PREFIX}admin:${voteId}:${userId}:1`).setLabel('Chuyển Team 1').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`${PREFIX}admin:${voteId}:${userId}:2`).setLabel('Chuyển Team 2').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`${PREFIX}admin:${voteId}:${userId}:remove`).setLabel('Loại khỏi team').setStyle(ButtonStyle.Danger)
      )
    ],
    allowedMentions: { parse: [] }
  });
}

async function manageMember(voteId, userId, action, interaction) {
  return withVoteLock(voteId, async () => {
    const api = await getApi();
    const vote = await findVote(api, voteId);
    if (!vote || !['OPEN', 'CLOSED'].includes(vote.status) || vote.guildId !== interaction.guildId) {
      return '❌ Bảng vote không tồn tại hoặc đã đóng.';
    }

    const entries = await loadEntries(api, voteId);
    const entry = entries.find(e => e.userId === userId && active(e));
    if (!entry) return '❌ Người chơi chưa báo danh hoặc đã rời team.';

    if (action === 'remove') {
      entry.status = 'OFF';
      entry.team = '';
    } else {
      if (!['1', '2'].includes(action)) return '❌ Team không hợp lệ.';
      if (entry.team === action) return `Thành viên đã ở Team ${action}.`;
      if (teamMembers(entries, action).length >= 6) return `❌ Team ${action} đã đủ 6 người.`;
      entry.team = action;
      entry.sequence = Date.now();
    }

    entry.updatedAt = new Date().toISOString();
    await updateEntry(api, entry);
    await updatePanel(vote, entries);
    console.log('[Phoban12] Team management', {
      voteId, actorId: interaction.user.id, targetId: userId, action
    });
    return action === 'remove'
      ? `✅ Đã loại <@${userId}> khỏi đội hình. Người chơi có thể đăng ký lại nếu vote vẫn mở.`
      : `✅ Đã chuyển <@${userId}> sang Team ${action}.`;
  });
}

async function moveMemberToSlot(voteId, userId, destination, interaction) {
  return withVoteLock(voteId, async () => {
    const [targetTeam, rawPosition] = String(destination).split(':');
    const position = Number(rawPosition);
    if (!['1', '2'].includes(targetTeam) || !Number.isInteger(position) ||
        position < 1 || position > 6) return '❌ Vị trí không hợp lệ.';

    const api = await getApi();
    const vote = await findVote(api, voteId);
    if (!vote || !['OPEN', 'CLOSED'].includes(vote.status) ||
        vote.guildId !== interaction.guildId) return '❌ Không tìm thấy bảng vote.';

    const entries = await loadEntries(api, voteId);
    const member = entries.find(e => e.userId === userId && active(e));
    if (!member) return '❌ Thành viên không còn trong đội hình.';

    const origin = member.team;
    const groups = {
      '1': teamMembers(entries, '1').filter(e => e.userId !== userId),
      '2': teamMembers(entries, '2').filter(e => e.userId !== userId)
    };
    if (origin !== targetTeam && groups[targetTeam].length >= 6) {
      return `❌ Team ${targetTeam} đã đủ 6 người. Không thể xếp thêm.`;
    }

    // Chèn vào vị trí yêu cầu; người còn lại dịch xuống, không bị mất suất.
    groups[targetTeam].splice(Math.min(position - 1, groups[targetTeam].length), 0, member);
    const changed = [];
    const sequenceBase = Date.now();
    for (const team of ['1', '2']) {
      groups[team].forEach((entry, index) => {
        const nextSequence = sequenceBase + (team === '2' ? 100 : 0) + index;
        if (entry.team !== team || entry.sequence !== nextSequence) {
          entry.team = team;
          entry.sequence = nextSequence;
          entry.updatedAt = new Date().toISOString();
          changed.push(entry);
        }
      });
    }
    if (changed.length) {
      await api.spreadsheets.values.batchUpdate({
        spreadsheetId: SHEET_ID,
        requestBody: {
          valueInputOption: 'RAW',
          data: changed.map(entry => ({
            range: `'Phoban12_Entries'!A${entry.rowNumber}:I${entry.rowNumber}`,
            values: [entryValues(entry)]
          }))
        }
      });
      await updatePanel(vote, entries);
    }
    console.log('[Phoban12] Owner repositioned member', {
      voteId, actorId: interaction.user.id, userId, targetTeam, position
    });
    return `✅ Đã xếp <@${userId}> vào Team ${targetTeam}, vị trí ${Math.min(position, groups[targetTeam].length)}.`;
  });
}

async function handleManageSlot(interaction) {
  if (!canManage(interaction)) {
    return interaction.reply({ content: '❌ Chỉ chủ bot được xếp vị trí.', ...EPHEMERAL });
  }
  const [, , voteId, userId] = interaction.customId.split(':');
  if (!/^\\d{17,20}$/.test(userId || '')) {
    return interaction.reply({ content: '❌ Người chơi không hợp lệ.', ...EPHEMERAL });
  }
  await interaction.deferUpdate();
  const message = await moveMemberToSlot(voteId, userId, interaction.values?.[0], interaction);
  return interaction.editReply({ content: message, components: [], allowedMentions: { parse: [] } });
}

async function handleManageAction(interaction) {
  if (!canManage(interaction)) {
    return interaction.reply({ content: '❌ Bạn không có quyền quản lý team.', ...EPHEMERAL });
  }
  const [, , voteId, userId, action] = interaction.customId.split(':');
  await interaction.deferUpdate();
  const message = await manageMember(voteId, userId, action, interaction);
  return interaction.editReply({ content: message, components: [], allowedMentions: { parse: [] } });
}

// ==========================================
// DISCORD INTERACTIONS
// ==========================================

client.on(
  Events.InteractionCreate,
  async interaction => {
    if (!interaction.inGuild()) return;
    if (interaction.guildId !== GUILD_ID) return;

    const isSlash =
      interaction.isChatInputCommand() &&
      interaction.commandName === 'phoban12';

    const isCreateModal =
      interaction.isModalSubmit() &&
      interaction.customId === `${PREFIX}create`;
    const isCreatePicker = (interaction.isStringSelectMenu() || interaction.isButton()) &&
      /^p12:create(?:Day|Hour|Minute|Confirm):/.test(interaction.customId || '');

    const isManagePanel = interaction.isButton() &&
      (interaction.customId?.startsWith(`${PREFIX}manage:`) ||
       interaction.customId?.startsWith(`${PREFIX}position:`));
    const isManageSlot = interaction.isStringSelectMenu() && interaction.customId?.startsWith(`${PREFIX}slot:`);
    const isManageTarget = interaction.isStringSelectMenu() && interaction.customId?.startsWith(`${PREFIX}target:`);
    const isManageAction = interaction.isButton() && interaction.customId?.startsWith(`${PREFIX}admin:`);

    const isRegistration =
      (
        interaction.isButton() ||
        interaction.isStringSelectMenu()
      ) &&
      interaction.customId?.startsWith(PREFIX) &&
      [
        'on',
        'off',
        'late',
        'swap',
        'pick'
      ].includes(
        interaction.customId.split(':')[1]
      );

    if (
      !isSlash &&
      !isCreateModal &&
      !isCreatePicker &&
      !isRegistration &&
      !isManagePanel &&
      !isManageTarget &&
      !isManageSlot &&
      !isManageAction
    ) {
      return;
    }

    const phase = isSlash ? 'open-modal' : isCreateModal ? 'create-vote' :
      (isManagePanel || isManageTarget || isManageSlot || isManageAction) ? 'manage-team' : 'register';
    try {
      if (isSlash) {
        await handleSlashCommand(interaction);
      } else if (isCreateModal) {
        await handleCreateModal(interaction);
      } else if (isCreatePicker) {
        await handleCreatePicker(interaction);
      } else if (isManagePanel) {
        await handleManagePanel(interaction);
      } else if (isManageTarget) {
        await handleManageTarget(interaction);
      } else if (isManageSlot) {
        await handleManageSlot(interaction);
      } else if (isManageAction) {
        await handleManageAction(interaction);
      } else {
        await handleRegistration(interaction);
      }
    } catch (error) {
      // Print a stable error code and phase; users on Render do not have CMD logs.
      const code = String(error?.code || error?.status || error?.response?.status || 'unknown').slice(0, 40);
      const step = String(error?.phobanStep || phase).slice(0, 40);
      console.error('[Phoban12]', {
        phase,
        step,
        code,
        interactionId: interaction.id,
        guildId: interaction.guildId,
        commandName: interaction.commandName || null,
        customId: interaction.isChatInputCommand() ? null : interaction.customId,
        alreadyAcknowledged: interaction.deferred || interaction.replied,
        message: error?.message,
        stack: error?.stack
      });

      const hint =
        step === 'fetch-member' ? 'Không lấy được thông tin thành viên Discord.' :
        step === 'google-auth' ? 'Không khởi tạo được Google Sheets API. Kiểm tra credentials trên Render.' :
        step === 'discord-send' ? 'Không gửi được bảng vote vào kênh. Kiểm tra quyền View Channel, Send Messages và Embed Links.' :
        step === 'sheet-append' ? 'Đã gửi được bảng vote nhưng không lưu được vào Google Sheet. Kiểm tra quyền Editor của service account và PHOBAN12_SPREADSHEET_ID.' :
        step === 'confirm' ? 'Vote đã tạo, nhưng không gửi được xác nhận riêng tư. Kiểm tra bảng vote trong kênh.' :
        code === '40060' ? 'Interaction đã được phản hồi bởi một handler khác.' :
        code === '10062' ? 'Interaction đã hết hạn hoặc Discord không nhận kịp.' :
        code === '50013' ? 'Bot thiếu quyền thao tác trong kênh.' :
        code === '50035' ? 'Discord từ chối nội dung form/tin nhắn.' :
        phase === 'create-vote' ? 'Kiểm tra kết nối Google Sheets, quyền ghi Sheet và quyền gửi tin.' :
        phase === 'open-modal' ? 'Không mở được biểu mẫu Discord.' :
        'Không xử lý được thao tác trên bảng vote.';

      const payload = {
        content: `❌ Lỗi /phoban12 [${step}] (mã: ${code}).\n${hint}\nXem chi tiết tại Render → Logs → [Phoban12].`,
        components: []
      };

      if (interaction.deferred || interaction.replied) {
        await interaction.editReply(payload).catch(replyError => {
          console.error('[Phoban12] Cannot edit error response:', replyError.message);
        });
      } else {
        await interaction.reply({ ...payload, ...EPHEMERAL }).catch(replyError => {
          console.error('[Phoban12] Cannot send error response:', replyError.message);
        });
      }
    }
  }
);

// ==========================================
// EXPORT
// ==========================================

module.exports = {
  PHOBAN12_SLASH_COMMANDS,
  findAvailableTeam,
  renderVote,
  createVoteModal
};
