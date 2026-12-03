'use strict';
const { PermissionFlagsBits } = require('discord.js');
const GUILD_ID='1566691700850688013';
const PLAYER_ROLE_ID='1566701282369077380';

// Player role is granted only after successful Ingame + class registration.
async function grantPlayer(member) {
  if(!member?.guild || member.guild.id!==GUILD_ID || member.user?.bot)return false;
  const bot=await member.guild.members.fetchMe();
  if(!bot.permissions.has(PermissionFlagsBits.ManageRoles))
    throw new Error('Monaris thiếu quyền Manage Roles.');
  const role=await member.guild.roles.fetch(PLAYER_ROLE_ID);
  if(!role || !role.editable)throw new Error('Role Người Chơi không tồn tại hoặc cao hơn bot.');
  if(!member.roles.cache.has(role.id))
    await member.roles.add(role,'Monaris: hoàn thành báo danh nhân vật');
  return true;
}
module.exports={PLAYER_ROLE_ID,grantPlayer};
