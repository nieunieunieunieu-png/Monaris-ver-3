'use strict';

const { Events, SlashCommandBuilder, EmbedBuilder, MessageFlags } = require('discord.js');
const client = require('../client');
const { google } = require('../googleSheets/googleClient');
const { getGoogleAuthClient } = require('../googleSheets/auth');
const { checkMeaning, loadDictionary, randomStartingPhrase, hasAvailableContinuation } = require('./meaning');

const CHANNEL_ID = '1577614428604735568';
const OWNER_ID = '1398428399357268068';
const SHEET_ID = process.env.NOITU_SPREADSHEET_ID ||
  process.env.PHOBAN12_SPREADSHEET_ID ||
  '1gEIRbebFXvVrQ3zOHueHyzXDXySTBTO6B1MuGjcv_O8';
const TAB = 'NoiTu_State';
const ACCEPT = '✅', REJECT = '❌';
// Prevent a stalled Sheets request from blocking the entire message queue.
const SHEETS_TIMEOUT_MS = 12000;

const NOITU_SLASH_COMMANDS = [
  new SlashCommandBuilder().setName('reset-noitu')
    .setDescription('Chủ bot làm mới chuỗi nối từ tại kênh trò chơi').toJSON(),
  new SlashCommandBuilder().setName('ketthuc-noitu')
    .setDescription('Kết thúc chuỗi nối từ hiện tại khi không thể nối tiếp').toJSON(),
  new SlashCommandBuilder().setName('them-tu-noitu')
    .setDescription('Chủ bot bổ sung cụm 2 tiếng mà từ điển còn thiếu')
    .addStringOption(o=>o.setName('tu').setDescription('Ví dụ: tùy âm').setRequired(true)).toJSON(),
  new SlashCommandBuilder().setName('xoa-tu-noitu')
    .setDescription('Chủ bot gỡ cụm từ đã bổ sung thủ công')
    .addStringOption(o=>o.setName('tu').setDescription('Cụm từ cần gỡ').setRequired(true)).toJSON(),
  new SlashCommandBuilder().setName('kiemtra-noitu')
    .setDescription('Chủ bot kiểm tra phiên bản và bộ từ điển Nối Từ')
    .addStringOption(o=>o.setName('tu').setDescription('Cụm 2 tiếng cần kiểm tra').setRequired(false)).toJSON()
];

function emptyState() {
  return { status:'active', last:'', lastUser:'', used:[], count:0,
    lastAcceptedAt:Date.now(), pending:null, customWords:[] };
}
let state = emptyState(), loaded = false, loading = null, serial = Promise.resolve();

function enqueue(fn) {
  const next=serial.catch(()=>{}).then(fn);
  serial=next.catch(err=>console.error('[NoiTu]',err.message));
  return next;
}
function normalize(str) {
  return String(str||'').normalize('NFC').trim()
    .replace(/\s+/g,' ').toLocaleLowerCase('vi-VN');
}
function tokens(str) { return normalize(str).split(' ').filter(Boolean); }
function validPhrase(raw) {
  const phrase=normalize(raw);
  if(phrase.length>100 || phrase.length<3 || /[\n\r]/.test(raw))return null;
  if(!/^[\p{L}\p{M}\s-]+$/u.test(phrase))return null;
  const words=tokens(phrase);
  if(words.length!==2)return null;
  return phrase;
}
const lastWord=phrase=>tokens(phrase).at(-1)||'';
const firstWord=phrase=>tokens(phrase)[0]||'';

async function sheets() {
  const auth=await getGoogleAuthClient();
  if(!auth)throw new Error('Thiếu Google Sheets credentials');
  return google.sheets({version:'v4',auth});
}
async function initialize() {
  const api=await sheets();
  const meta=await api.spreadsheets.get({
    spreadsheetId:SHEET_ID,fields:'sheets.properties.title'
  }, {timeout:SHEETS_TIMEOUT_MS});
  const has=(meta.data.sheets||[]).some(s=>s.properties.title===TAB);
  if(!has) {
    await api.spreadsheets.batchUpdate({spreadsheetId:SHEET_ID,
      requestBody:{requests:[{addSheet:{properties:{title:TAB}}}]}
    }, {timeout:SHEETS_TIMEOUT_MS});
    await api.spreadsheets.values.update({
      spreadsheetId:SHEET_ID,range:"'"+TAB+"'!A1:B2",
      valueInputOption:'RAW',
      requestBody:{values:[['ChannelId','StateJSON'],[CHANNEL_ID,JSON.stringify(emptyState())]]}
    }, {timeout:SHEETS_TIMEOUT_MS});
  }
  const r=await api.spreadsheets.values.get({
    spreadsheetId:SHEET_ID,range:"'"+TAB+"'!A2:B2"
  }, {timeout:SHEETS_TIMEOUT_MS});
  const row=r.data.values?.[0];
  if(row?.[0]===CHANNEL_ID && row[1]) {
    const data=JSON.parse(row[1]);
    if(data && ['active','ended'].includes(data.status) &&
       Array.isArray(data.used)) {
      state={...emptyState(),...data,pending:null,
        customWords:Array.isArray(data.customWords)?data.customWords.filter(v=>typeof v==='string').slice(0,500):[]}; // bỏ lượt vote kiểu cũ
    }
  }
  loaded=true;
}
async function ready() {
  if(loaded)return;
  if(!loading)loading=initialize().catch(err=>{loading=null;throw err;});
  return loading;
}
async function save() {
  const api=await sheets();
  await api.spreadsheets.values.update({
    spreadsheetId:SHEET_ID,range:"'"+TAB+"'!A2:B2",
    valueInputOption:'RAW',
    requestBody:{values:[[CHANNEL_ID,JSON.stringify(state)]]}
  }, {timeout:SHEETS_TIMEOUT_MS});
}
async function channel() {
  const c=await client.channels.fetch(CHANNEL_ID);
  if(!c?.send)throw new Error('Không thấy kênh nối từ');
  return c;
}
async function announce(text) {
  const c=await channel();
  await c.send({content:text,allowedMentions:{parse:[]}});
}
// Called after a valid word (and at startup). No inactivity timeout exists.
// Only a confirmed absence of unused dictionary continuations ends a chain.
async function rotateIfExhausted() {
  if (state.status !== 'active' || !state.last) return false;
  const more = await hasAvailableContinuation(state.last, state.used, state.customWords);
  if (more !== false) return false; // true: playable; null: dictionary unavailable
  const finishedLast = state.last, finishedCount = state.count;
  const seed = await randomStartingPhrase();
  if (!seed) {
    console.warn('[NoiTu] Hết từ nối tiếp nhưng không chọn được từ mở đầu mới');
    return false;
  }
  state = {
    ...emptyState(), customWords:[...state.customWords],
    last:seed, lastUser:'', used:[seed], count:0
  };
  await save();
  await announce('🏁 **HẾT TỪ NỐI TIẾP** cho **'+finishedLast+'**.\n' +
    '📊 Chuỗi vừa rồi: **'+finishedCount+' lượt**.\n' +
    '🎲 **CHUỖI MỚI:** **'+seed+'**\n' +
    '➡️ Hãy nối cụm **2 tiếng** bắt đầu bằng **'+lastWord(seed)+'**.');
  return true;
}
async function receive(message) {
  if(message.channelId!==CHANNEL_ID || message.author.bot || message.webhookId ||
      !message.guild || !message.content?.trim())return;
  await enqueue(async()=>{
    await ready();
    if(state.status!=='active')return;
    const phrase=validPhrase(message.content);
    const reject=async reason=>{
      await message.react(REJECT).catch(()=>{});
      if(reason)await message.reply({content:'❌ '+reason,
        allowedMentions:{repliedUser:false}}).catch(()=>{});
    };
    if(!phrase)return reject('Chỉ nhận cụm từ gồm **đúng 2 tiếng**, ví dụ **hoa hồng**.');
    if(state.used.includes(phrase))return reject('Từ **'+phrase+'** đã được dùng trong chuỗi này.');
    if(state.last && firstWord(phrase)!==lastWord(state.last)) {
      return reject('Cần bắt đầu bằng **'+lastWord(state.last)+'** (từ cuối của **'+state.last+'**).');
    }
    if(state.lastUser===message.author.id) {
      return reject('Không được tự nối hai lượt liên tiếp.');
    }
    // Monaris is the sole referee; nobody needs to react.
    const verdict=state.customWords.includes(phrase)
      ? {status:'valid',reason:'Đã được chủ bot duyệt bổ sung.'}
      : await checkMeaning(phrase);
    if(verdict.status==='unknown') {
      await message.react('⚠️').catch(()=>{});
      await message.reply({content:'⚠️ Monaris chưa xác minh được nghĩa của **'+phrase+
        '**. Từ này chưa được tính; hãy gửi cụm khác.'+
        (verdict.reason?' ('+verdict.reason+')':''),
        allowedMentions:{repliedUser:false}}).catch(()=>{});
      return;
    }
    if(verdict.status==='invalid') {
      return reject('Cụm từ **'+phrase+'** không được công nhận.'+
        (verdict.reason?' '+verdict.reason:''));
    }
    state.used.push(phrase);
    state.last=phrase;
    state.lastUser=message.author.id;
    state.count+=1;
    state.lastAcceptedAt=Date.now();
    await save();
    // Chỉ đánh dấu ✅ lên tin gốc; không gửi tin nhắn xác nhận riêng.
    await message.react(ACCEPT).catch(()=>{});
    await rotateIfExhausted();
  });
}
async function resetCommand(i) {
  if(i.user.id!==OWNER_ID)return i.reply({
    content:'⛔ Chỉ chủ bot được reset chuỗi.',
    flags:MessageFlags.Ephemeral
  });
  await i.deferReply({flags:MessageFlags.Ephemeral});
  const result=await enqueue(async()=>{
    await ready();
    const seed=await randomStartingPhrase();
    if(!seed)return '⚠️ Từ điển chưa sẵn sàng hoặc không tìm được từ khởi đầu. Chuỗi hiện tại được giữ nguyên.';
    state={...emptyState(),customWords:[...state.customWords],last:seed,lastUser:'',used:[seed],count:0};
    await save();
    await announce('🔄 **ĐÃ RESET NỐI TỪ**\n' +
      '🎲 Từ mở đầu: **'+seed+'**\n' +
      '➡️ Hãy nối tiếp bằng cụm **đúng 2 tiếng** bắt đầu với **'+lastWord(seed)+'**.');
    console.log('[NoiTu] reset v2-auto-seed:',seed);
    return '✅ Đã tự mở chuỗi bằng **'+seed+'** tại <#'+CHANNEL_ID+'>. (Nối Từ v2)';
  });
  await i.editReply(result);
}
async function endCommand(i) {
  if(i.channelId!==CHANNEL_ID)return i.reply({
    content:'Hãy dùng lệnh này tại <#'+CHANNEL_ID+'>.',
    flags:MessageFlags.Ephemeral
  });
  await i.deferReply({flags:MessageFlags.Ephemeral});
  const result=await enqueue(async()=>{
    await ready();
    const seed=await randomStartingPhrase();
    if(!seed)return '⚠️ Từ điển chưa sẵn sàng hoặc không tìm được từ khởi đầu. Chuỗi hiện tại được giữ nguyên.';
    const previousCount=state.count;
    // Replace old chain atomically; the selected seed becomes the only used
    // phrase. It is not counted as a player's accepted turn.
    state={...emptyState(),customWords:[...state.customWords],last:seed,lastUser:'',used:[seed],count:0};
    await save();
    await announce('🏁 **KẾT THÚC CHUỖI CŨ** — '+previousCount+' lượt hợp lệ.\n' +
      '🎲 **CHUỖI MỚI BẮT ĐẦU!**\n' +
      '🌱 Từ khởi đầu: **'+seed+'**\n' +
      '➡️ Hãy nối tiếp bằng cụm **đúng 2 tiếng** bắt đầu với **'+lastWord(seed)+'**.');
    return '✅ Đã kết thúc chuỗi cũ và mở chuỗi mới bằng **'+seed+'**.';
  });
  await i.editReply(result);
}
async function modifyDictionaryCommand(i) {
  if(i.user.id!==OWNER_ID)return i.reply({content:'⛔ Chỉ chủ bot được chỉnh danh sách từ.',
    flags:MessageFlags.Ephemeral});
  const term=validPhrase(i.options.getString('tu',true));
  if(!term)return i.reply({content:'❌ Cụm từ phải có đúng 2 tiếng tiếng Việt.',
    flags:MessageFlags.Ephemeral});
  await i.deferReply({flags:MessageFlags.Ephemeral});
  const adding=i.commandName==='them-tu-noitu';
  const result=await enqueue(async()=>{
    await ready();
    if(adding) {
      if(state.customWords.length>=500 && !state.customWords.includes(term))
        return '❌ Danh sách ngoại lệ đã đủ 500 cụm.';
      if(!state.customWords.includes(term))state.customWords.push(term);
    } else {
      state.customWords=state.customWords.filter(word=>word!==term);
    }
    await save();
    return (adding?'✅ Đã bổ sung **':'✅ Đã gỡ ngoại lệ **')+term+
      '**. '+(adding?'Monaris sẽ công nhận từ này ở các lượt tiếp theo.':
      'Từ này sẽ được kiểm tra theo từ điển gốc.');
  });
  await i.editReply(result);
}
async function inspectDictionaryCommand(i) {
  if (i.user.id!==OWNER_ID) return i.reply({
    content:'⛔ Chỉ chủ bot được kiểm tra từ điển.',
    flags:MessageFlags.Ephemeral
  });
  await i.deferReply({flags:MessageFlags.Ephemeral});
  const requested=(i.options.getString('tu') || 'điểm danh').trim();
  const terms=await loadDictionary();
  const report=[
    '🔎 **Nối Từ v3 — Viet74K + Wiktionary**',
    'Từ điển: '+(terms?'✅ '+terms.size.toLocaleString('vi-VN')+' mục từ':'❌ Không tải được'),
    '“điểm danh”: '+(terms?.has('điểm danh')?'✅':'❌'),
    '“điểm huyệt”: '+(terms?.has('điểm huyệt')?'✅':'❌'),
    '“điểm tâm”: '+(terms?.has('điểm tâm')?'✅':'❌'),
    '“điểm xuyết”: '+(terms?.has('điểm xuyết')?'✅':'❌'),
    '“mixi gaming”: '+(terms?.has('mixi gaming')?'⚠️ có trong danh mục':'✅ không có'),
    'Từ cần kiểm tra: **'+requested.replace(/[\\r\\n@*_`]/g,' ').slice(0,75)+'**',
    'Kết quả: '+JSON.stringify(await checkMeaning(requested))
  ];
  await i.editReply(report.join('\n'));
}
client.on(Events.MessageCreate,m=>{
  receive(m).catch(async e=>{
    console.error('[NoiTu] Xử lý tin',m.id,'tại kênh',m.channelId,':',e.message);
    if(m.channelId!==CHANNEL_ID || m.author?.bot)return;
    await m.react('⚠️').catch(()=>{});
    await m.reply({
      content:'⚠️ Monaris chưa xử lý được từ này do lỗi đồng bộ dữ liệu. Từ chưa được tính; vui lòng gửi lại sau.',
      allowedMentions:{repliedUser:false}
    }).catch(()=>{});
  });
});
client.on(Events.InteractionCreate,async i=>{
  if(!i.isChatInputCommand() || !['reset-noitu','ketthuc-noitu','them-tu-noitu','xoa-tu-noitu','kiemtra-noitu'].includes(i.commandName))return;
  try {
    if(i.commandName==='kiemtra-noitu')await inspectDictionaryCommand(i);
    else if(i.commandName==='reset-noitu')await resetCommand(i);
    else if(i.commandName==='ketthuc-noitu')await endCommand(i);
    else await modifyDictionaryCommand(i);
  } catch(e) {
    console.error('[NoiTu] Lệnh:',e.message);
    if(i.deferred||i.replied)await i.editReply('❌ Không cập nhật được chuỗi: '+e.message).catch(()=>{});
    else await i.reply({content:'❌ Không cập nhật được chuỗi.',flags:MessageFlags.Ephemeral}).catch(()=>{});
  }
});
client.once(Events.ClientReady,()=>{
  // Discord native slowmode: 5 seconds per member in the word-chain channel.
  // Keep this separate from word validation; the chain has no inactivity timeout.
  client.channels.fetch(CHANNEL_ID).then(async ch => {
    if (!ch || typeof ch.setRateLimitPerUser !== 'function') {
      console.warn('[NoiTu] Không thể bật slowmode: kênh không hỗ trợ.');
      return;
    }
    if (ch.rateLimitPerUser !== 5) {
      await ch.setRateLimitPerUser(5, 'Monaris: slowmode nối từ 5 giây');
    }
    console.log('[NoiTu] Slowmode 5s:', CHANNEL_ID);
  }).catch(error => console.error('[NoiTu] Không đặt được slowmode 5s:', error.message));
  console.log('[NoiTu] v3-dictionary active: Viet74K + Wiktionary, /kiemtra-noitu');
  loadDictionary().catch(e=>console.error('[NoiTu] Từ điển:',e.message));
  ready().then(()=>enqueue(()=>rotateIfExhausted())).catch(e=>console.error('[NoiTu] Khởi tạo:',e.message));
});
module.exports={NOITU_SLASH_COMMANDS,normalize,validPhrase};
