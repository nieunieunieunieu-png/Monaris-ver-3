'use strict';

// Extract one evidenced DPS figure from a single Discord image with Gemini vision.
// Fail closed: screenshots with multiple candidates or unreadable digits are not ranked.
const { GEMINI_API_KEY, GEMINI_MODELS } = require('../config');
const MAX_BYTES = 8 * 1024 * 1024;

async function extractDps(attachment) {
  if (!GEMINI_API_KEY) return { error: 'Chưa cấu hình GEMINI_API_KEY trên Render.' };
  const type = String(attachment.contentType || '').split(';')[0].toLowerCase();
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(type)) {
    return { error: 'Chỉ hỗ trợ ảnh PNG, JPG, WEBP.' };
  }
  if (Number(attachment.size) > MAX_BYTES) return { error: 'Ảnh quá 8 MB.' };
  const url = new URL(attachment.url);
  if (url.protocol !== 'https:' || !['cdn.discordapp.com','media.discordapp.net'].includes(url.hostname)) {
    return { error: 'Nguồn ảnh không hợp lệ.' };
  }
  const imageResponse = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: 'error' });
  if (!imageResponse.ok) throw new Error('Không tải được ảnh gốc.');
  if (Number(imageResponse.headers.get('content-length') || 0) > MAX_BYTES) {
    return { error: 'Ảnh quá 8 MB.' };
  }
  const bytes = Buffer.from(await imageResponse.arrayBuffer());
  if (bytes.length > MAX_BYTES) return { error: 'Ảnh quá 8 MB.' };
  const prompt = [
    'Đây là ảnh chụp bảng sát thương test cọc trong game Nghịch Thủy Hàn.',
    'CHỈ đọc 2 thông tin: (1) TÊN NHÂN VẬT ở đầu bảng thống kê, (2) DPS là số sát thương trên mỗi giây, nằm cạnh chữ / giây hoặc /giây.',
    'Ví dụ ảnh: tên Rinz, tổng sát thương 41M, dòng 274221 / giây. Kết quả phải là name Rinz, dps 274221.',
    'Không nhầm tổng sát thương (41M) với DPS. Không lấy số từ danh sách kỹ năng, chí mạng, chính xác, cấp hoặc thời gian.',
    'Giữ nguyên tên nhân vật theo ảnh (phân biệt chữ hoa, dấu, khoảng trắng).',
    'Nếu không nhìn rõ tên HOẶC DPS, không suy đoán: name:null hoặc dps:null, confident:false.',
    'Trả về duy nhất JSON {"name":string|null,"dps":number|null,"confident":boolean}.',
    'DPS phải là số nguyên tuyệt đối, không có dấu phân cách hàng nghìn.'
  ].join(' ');
  const models = (GEMINI_MODELS || []).slice(0, 3);
  for (const model of models) {
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
          signal: AbortSignal.timeout(45000),
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [
              { text: prompt },
              { inlineData: { mimeType: type, data: bytes.toString('base64') } }
            ] }],
            generationConfig: { temperature: 0, responseMimeType: 'application/json' }
          })
        }
      );
      if (!response.ok) {
        if ([429, 404, 503].includes(response.status)) continue;
        return { error: 'Gemini không đọc được ảnh (HTTP ' + response.status + ').' };
      }
      const data = await response.json();
      const raw = data.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
      const result = JSON.parse(raw.replace(/^```json\s*|\s*```$/g, '').trim());
      const number = typeof result.dps === 'number' ? result.dps : NaN;
      const name = typeof result.name === 'string' ? result.name.trim() : '';
      if (result.confident !== true || !Number.isSafeInteger(number) ||
          number <= 0 || number >= 100000000000000 || !name ||
          name.length > 80 || /[\r\n<>]/.test(name)) {
        return { error: 'Không đọc rõ tên nhân vật hoặc DPS. Hãy gửi ảnh rõ phần tên và số / giây.' };
      }
      return { name, dps: number };
    } catch (error) {
      console.warn('[DpsVision] Không đọc được ảnh:', error.message);
    }
  }
  return { error: 'Không thể đọc ảnh lúc này. Hãy gửi lại ảnh rõ hơn.' };
}

module.exports = { extractDps };
