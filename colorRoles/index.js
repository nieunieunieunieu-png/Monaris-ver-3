'use strict';

const {
  Events, SlashCommandBuilder, PermissionFlagsBits,
  EmbedBuilder, MessageFlags
} = require('discord.js');
const client = require('../client');

// Owner-only panel creation. Picking a color is open to everyone.
const OWNER_ID = '1398428399357268068';
const MARKER = 'MONARIS_COLOR_PICK_V1';
const PREFIX = '🎨 Màu • ';
const PALETTE = [
  { emoji: '🩷', label: 'Hồng Sakura', short: 'Sakura', color: 0xF48FB1 },
  { emoji: '🟥', label: 'Đỏ Ruby', short: 'Ruby', color: 0xE85D75 },
  { emoji: '🔴', label: 'Đỏ Rực', short: 'Đỏ Rực', color: 0xFF3030 },
  { emoji: '🟧', label: 'Cam San Hô', short: 'San Hô', color: 0xFF9A62 },
  { emoji: '🟨', label: 'Vàng Nắng', short: 'Nắng', color: 0xF5C95B },
  { emoji: '🟩', label: 'Xanh Mint', short: 'Mint', color: 0x52C9A5 },
  { emoji: '🩵', label: 'Xanh Băng', short: 'Băng', color: 0x7AD7E8 },
  { emoji: '🟦', label: 'Xanh Đại Dương', short: 'Ocean', color: 0x6498EB },
  { emoji: '🟪', label: 'Tím Lavender', short: 'Lavender', color: 0xA78BFA },
  { emoji: '💜', label: 'Tím Đậm', short: 'Tím Đậm', color: 0x6D28D9 },
  { emoji: '🟫', label: 'Nâu Cacao', short: 'Cacao', color: 0xB58B77 },
  { emoji: '⬜', label: 'Bạc Ánh Trăng', short: 'Moon', color: 0xD7E1EB }
];
const COLOR_SLASH_COMMANDS = [
  new SlashCommandBuilder()
    .setName('bangmau')
    .setDescription('Chủ bot tạo role màu và đăng bảng chọn màu trong kênh này')
    .toJSON(),
  new SlashCommandBuilder()
    .setName('capnhat-bangmau')
    .setDescription('Cập nhật bảng màu cũ, giữ nguyên reaction và role của thành viên')
    .addStringOption(option => option
      .setName('link')
      .setDescription('Link tin nhắn bảng màu hiện có')
      .setRequired(true))
    .toJSON()
];

const locks = new Map();
function roleName(item) { return item.emoji + ' ' + item.short; }
function findColorRole(guild,item) {
  // Earlier color roles did not all use the same leading emoji or separator.
  // Examples: "🎨 Màu • ⬜ Bạc Ánh Trăng" and "🌸 Màu • ⬜ Bạc Ánh Trăng".
  // Only match an old decorated role with the exact palette name at its end;
  // never reuse an unrelated role merely because its color looks similar.
  const names = [roleName(item), PREFIX + item.emoji + ' ' + item.label, PREFIX + item.label];
  return guild.roles.cache.find(r => names.includes(r.name)) ||
    guild.roles.cache.find(r =>
      r.permissions.bitfield === 0n &&
      r.name.endsWith(item.label) &&
      /Màu\s*[•·-]/u.test(r.name)
    ) || null;
}
async function withMemberLock(userId, task) {
  const before = locks.get(userId) || Promise.resolve();
  const running = before.catch(() => {}).then(task);
  locks.set(userId,running);
  try { return await running; }
  finally { if(locks.get(userId)===running) locks.delete(userId); }
}
function panelEmbed() {
  const lines = PALETTE.map(item => item.emoji + ' **' + item.label + '**');
  return new EmbedBuilder()
    .setColor(0xA78BFA)
    .setTitle('🎨 CHỌN MÀU TÊN CỦA BẠN')
    .setDescription(
      'Chạm vào **emoji** bên dưới để nhận role màu tương ứng.\n' +
      'Mỗi người chỉ giữ **1 role màu**. Chọn màu khác sẽ tự đổi màu cũ.\n' +
      'Bỏ reaction đang chọn để trở về màu mặc định.\n\n' +
      lines.join('\n') + '\n\n' +
      '✨ Role chỉ để trang trí tên — **không cấp bất kỳ quyền nào**.'
    )
    .setFooter({ text: MARKER });
}

async function createColorRoles(guild) {
  const me = await guild.members.fetchMe();
  if (!me.permissions.has(PermissionFlagsBits.ManageRoles)) {
    throw new Error('Monaris cần quyền Manage Roles để tạo và gán role màu.');
  }
  await guild.roles.fetch();
  const created = [];
  for (const item of PALETTE) {
    let role = findColorRole(guild,item);
    if (!role) {
      role = await guild.roles.create({
        name: roleName(item),
        color: item.color,
        permissions: 0n,
        hoist: false,
        mentionable: false,
        reason: 'Monaris: role màu trang trí, không có quyền'
      });
      created.push(role.name);
    } else {
      // Never silently reuse a privileged role.
      if (role.permissions.bitfield !== 0n) {
        throw new Error('Role "' + role.name + '" đã có quyền; không tự sử dụng role này.');
      }
      if (role.name !== roleName(item) || role.color !== item.color || role.hoist || role.mentionable) {
        if (!role.editable) throw new Error('Không thể chỉnh role ' + role.name);
        await role.edit({
          name: roleName(item), color: item.color,
          permissions: 0n, hoist: false, mentionable: false,
          reason: 'Monaris: đồng bộ tên, emoji và màu role trang trí'
        });
      }
    }
    if (!role.editable) {
      throw new Error('Role "' + role.name + '" cao hơn hoặc bằng role bot, không thể gán.');
    }
    // Place decorative color roles just below Monaris's highest role, so
    // they can color names unless a member has an even higher colored role.
    const highest = me.roles.highest.position;
    const targetPosition = Math.max(1, highest - 1);
    if (role.position < targetPosition) {
      await role.setPosition(targetPosition, { reason: 'Monaris: uu tien hien mau ten cho role mau' });
    }
  }
  return created;
}

// Rename already-created color roles on each Render deploy, without
// creating new roles or affecting any member assignment / role ID.
async function renameExistingColorRoles(guild) {
  await guild.roles.fetch();
  let changed = 0;
  for (const item of PALETTE) {
    const role = findColorRole(guild,item);
    if (!role || role.name === roleName(item)) continue;
    if (role.permissions.bitfield !== 0n || !role.editable) {
      console.warn('[ColorRoles] Không thể đổi tên role:', role?.name);
      continue;
    }
    await role.edit({ name: roleName(item), reason: 'Monaris: rút gọn tên role màu hiện tại' });
    changed++;
  }
  console.log('[ColorRoles] Đã rút gọn tên role màu:',changed,'guild:',guild.id);
}
client.once(Events.ClientReady,async()=>{
  for(const guild of client.guilds.cache.values()) {
    try { await renameExistingColorRoles(guild); }
    catch(e) { console.error('[ColorRoles] Đồng bộ tên role:',e.message); }
  }
});

async function openColorPanel(interaction) {
  if(interaction.user.id !== OWNER_ID) {
    return interaction.reply({
      content:'⛔ Chỉ chủ bot được tạo bảng màu.',
      flags:MessageFlags.Ephemeral
    });
  }
  await interaction.deferReply({flags:MessageFlags.Ephemeral});
  if(!interaction.channel?.send || !interaction.channel?.messages?.fetch) {
    return interaction.editReply('❌ Kênh này không hỗ trợ đăng bảng chọn màu.');
  }
  const created = await createColorRoles(interaction.guild);
  // Reuse a recent panel when re-running /bangmau in the same channel.
  const recent = await interaction.channel.messages.fetch({limit:100});
  let message = recent.find(m => m.author.id === client.user.id &&
    m.embeds?.some(e => e.footer?.text === MARKER));
  if (message) {
    await message.edit({embeds:[panelEmbed()]});
  } else {
    message = await interaction.channel.send({embeds:[panelEmbed()]});
  }
  for(const item of PALETTE) {
    if(!message.reactions.cache.some(r => r.emoji.name === item.emoji)) {
      await message.react(item.emoji);
    }
  }
  const ownerMember = await interaction.guild.members.fetch({
    user: interaction.user.id,force:true
  }).catch(()=>null);
  const activeColor = ownerMember && PALETTE
    .map(item=>findColorRole(interaction.guild,item))
    .find(role=>role && ownerMember.roles.cache.has(role.id));
  const blockers = activeColor ? await ensureColorPriority(ownerMember,activeColor) : null;
  return interaction.editReply(
    '✅ Bảng màu đã sẵn sàng! ' +
    (created.length ? 'Đã tạo **' + created.length + '** role màu. ' : 'Các role màu đã có sẵn. ') +
    '\n' + message.url +
    (blockers ? '\n⚠️ **Màu tên của bé vẫn bị role cao hơn ghi đè:** ' + blockers +
      '. Vào **Server Settings → Roles**, kéo nhóm **🎨 Màu** lên phía trên role đó. ' +
      'Discord không cho bot vượt role cao nhất của chính bot.' : '')
  );
}
// Edit the exact existing message: Discord preserves every old reaction,
// message ID and already assigned color role. Never delete/repost the panel.
async function updateExistingPanel(interaction) {
  if(interaction.user.id !== OWNER_ID) {
    return interaction.reply({content:'⛔ Chỉ chủ bot được cập nhật bảng màu.',flags:MessageFlags.Ephemeral});
  }
  const link=interaction.options.getString('link',true).trim();
  const match=/^https?:\\/\\/(?:www\\.)?(?:discord(?:app)?\\.com)\\/channels\\/(\\d{17,20})\\/(\\d{17,20})\\/(\\d{17,20})(?:\\/?(?:\\?.*)?)?$/.exec(link);
  if(!match || match[1] !== interaction.guildId) {
    return interaction.reply({content:'❌ Link tin nhắn Discord không hợp lệ hoặc không thuộc server hiện tại.',flags:MessageFlags.Ephemeral});
  }
  await interaction.deferReply({flags:MessageFlags.Ephemeral});
  const channel=await interaction.guild.channels.fetch(match[2]).catch(()=>null);
  if(!channel?.messages?.fetch) {
    return interaction.editReply('❌ Monaris không đọc được kênh chứa bảng màu.');
  }
  const message=await channel.messages.fetch(match[3]).catch(()=>null);
  if(!message || message.author?.id !== client.user.id ||
      !message.embeds?.some(e=>e.footer?.text===MARKER)) {
    return interaction.editReply('❌ Link không trỏ đến bảng chọn màu do Monaris tạo.');
  }
  const created=await createColorRoles(interaction.guild);
  await message.edit({embeds:[panelEmbed()]});
  // Only append missing color reactions; never remove existing reactions.
  for(const item of PALETTE) {
    if(!message.reactions.cache.some(reaction=>reaction.emoji.name===item.emoji)) {
      await message.react(item.emoji);
    }
  }
  return interaction.editReply(
    '✅ **Đã cập nhật bảng màu cũ** ngay trên tin nhắn gốc.\\n' +
    '🎨 Hiện có **'+PALETTE.length+' màu**.'+
    (created.length?' Đã thêm '+created.length+' role màu mới.':'')+
    '\\n✅ Reaction cũ và role đã gán vẫn giữ nguyên.\\n'+message.url
  );
}

async function getPanelReaction(reaction) {
  if(reaction.partial) await reaction.fetch();
  const message = reaction.message;
  if(message.partial) await message.fetch();
  if(message.author?.id !== client.user?.id) return false;
  if(!message.embeds?.some(e => e.footer?.text === MARKER)) return false;
  return Boolean(message.guild);
}

// Discord displays the color of the highest colored role. A role can be
// managed but still be overridden by a role ABOVE the bot's own top role.
function overridingColorRoles(member, desired) {
  return member.roles.cache
    .filter(role => role.id !== desired.id && role.color !== 0 &&
      role.comparePositionTo(desired) > 0)
    .sort((a,b)=>b.comparePositionTo(a));
}
async function ensureColorPriority(member, desired) {
  const blockers = overridingColorRoles(member, desired);
  if (!blockers.size) return null;
  const bot = await member.guild.members.fetchMe();
  // Never move existing non-color roles or strip their permissions.
  if (desired.editable && blockers.every(role => bot.roles.highest.comparePositionTo(role) > 0)) {
    try {
      const highestBlocker = blockers.first();
      await desired.setPosition(highestBlocker.position + 1, {
        reason:'Monaris: role mau phai uu tien hon role dang ghi de mau'
      });
      if (!overridingColorRoles(member, desired).size) return null;
    } catch (error) {
      console.warn('[ColorRoles] Không thể nâng role màu:', error.message);
    }
  }
  return overridingColorRoles(member, desired).map(role=>role.name).join(', ');
}

async function handleAddedReaction(reaction,user) {
  if(user.bot || !PALETTE.some(x => x.emoji===reaction.emoji.name)) return;
  if(!await getPanelReaction(reaction)) return;
  const chosen = PALETTE.find(x => x.emoji===reaction.emoji.name);
  const guild = reaction.message.guild;
  await withMemberLock(user.id,async()=>{
    await guild.roles.fetch();
    const member = await guild.members.fetch({user:user.id,force:true});
    const desired = findColorRole(guild,chosen);
    if(!desired?.editable) return;
    const allColorRoles = PALETTE.map(x=>findColorRole(guild,x)).filter(Boolean);
    const old = allColorRoles.filter(role => role.id!==desired.id && member.roles.cache.has(role.id));
    if(old.length) await member.roles.remove(old,'Monaris: chuyển sang màu khác');
    if(!member.roles.cache.has(desired.id)) {
      await member.roles.add(desired,'Monaris: người chơi chọn màu ' + chosen.label);
    }
    const blockers=await ensureColorPriority(member,desired);
    if (blockers) {
      console.warn('[ColorRoles] Role màu của user ' + user.id +
        ' bị role cao hơn ghi đè: ' + blockers);
    }
    // Match reaction display to the one active color when Manage Messages is granted.
    for(const item of PALETTE) {
      if(item.emoji===chosen.emoji) continue;
      const other = reaction.message.reactions.cache.find(r=>r.emoji.name===item.emoji);
      if(other) await other.users.remove(user.id).catch(()=>{});
    }
  });
}
async function handleRemovedReaction(reaction,user) {
  if(user.bot || !PALETTE.some(x=>x.emoji===reaction.emoji.name)) return;
  if(!await getPanelReaction(reaction)) return;
  const chosen=PALETTE.find(x=>x.emoji===reaction.emoji.name);
  await withMemberLock(user.id,async()=>{
    const member=await reaction.message.guild.members.fetch({user:user.id,force:true}).catch(()=>null);
    const role=findColorRole(reaction.message.guild,chosen);
    if(member && role?.editable && member.roles.cache.has(role.id)) {
      await member.roles.remove(role,'Monaris: bỏ chọn màu');
    }
  });
}

client.on(Events.InteractionCreate,async interaction=>{
  if(!interaction.isChatInputCommand() || !interaction.inGuild() ||
      !['bangmau','capnhat-bangmau'].includes(interaction.commandName))return;
  try {
    if(interaction.commandName==='capnhat-bangmau')await updateExistingPanel(interaction);
    else await openColorPanel(interaction);
  }
  catch(error){
    console.error('[ColorRoles] Lỗi tạo bảng:',error);
    const content='❌ Không thể tạo bảng màu: '+String(error.message||'Lỗi không xác định').slice(0,350);
    if(interaction.deferred||interaction.replied)await interaction.editReply(content).catch(()=>{});
    else await interaction.reply({content,flags:MessageFlags.Ephemeral}).catch(()=>{});
  }
});
client.on(Events.MessageReactionAdd,(reaction,user)=>{
  handleAddedReaction(reaction,user).catch(e=>console.error('[ColorRoles] Chọn màu:',e.message));
});
client.on(Events.MessageReactionRemove,(reaction,user)=>{
  handleRemovedReaction(reaction,user).catch(e=>console.error('[ColorRoles] Bỏ màu:',e.message));
});

module.exports={COLOR_SLASH_COMMANDS,PALETTE};
