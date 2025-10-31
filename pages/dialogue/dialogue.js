/**
 * 对话页面（微信小程序）
 * - 按角色隔离会话与消息
 * - 文本消息接入流式 SSE 接口 (/api/conversation/stream)
 * - 历史记录查询带 ai_character 参数，确保后端按角色过滤
 * - 支持下拉刷新同步历史
 * 说明：本文件在保持功能不变基础上进行了格式与注释增强
 */

///////////////////////////////
// 常量与工具
///////////////////////////////

/** 后端基地址 */
const BASE_URL = 'http://10.7.83.253:8082';
const DEBUG = false;

/** 安全读取对象属性 */
function get(obj, path, dft = undefined) {
  try {
    return path.split('.').reduce((o, k) => (o && o[k] !== undefined ? o[k] : undefined), obj) ?? dft;
  } catch (_) {
    return dft;
  }
}

/** 延时工具 */
function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** 将 base64 音频保存为临时文件，返回本地路径 */
function saveBase64ToTempFile(base64, ext = 'wav') {
  try {
    const fs = wx.getFileSystemManager();
    const filePath = `${wx.env.USER_DATA_PATH}/ai_${Date.now()}.${ext || 'wav'}`;
    fs.writeFileSync(filePath, base64, 'base64');
    return filePath;
  } catch (e) {
    console.warn('saveBase64ToTempFile error:', e);
    return '';
  }
}

///////////////////////////////
// SSE Streaming Utilities
///////////////////////////////

/**
 * 将 ArrayBuffer 解码为 UTF-8 文本
 */
function decodeBufferToText(ab) {
  try {
    if (typeof TextDecoder !== 'undefined') {
      return new TextDecoder('utf-8').decode(ab);
    }
  } catch (_) {}

  const u = new Uint8Array(ab);
  let r = '';
  const CHUNK = 0x8000;

  for (let i = 0; i < u.length; i += CHUNK) {
    r += String.fromCharCode.apply(null, u.subarray(i, i + CHUNK));
  }

  try {
    // 兜底：处理多字节
    return decodeURIComponent(escape(r));
  } catch (_) {
    return r;
  }
}

/**
 * 解析 SSE 文本块，兼容 \n\n / \r\n\r\n
 */
function parseSSEChunk(text, remainder) {
  const all = (remainder || '') + text;
  const blocks = all.split(/\r?\n\r?\n/);
  const lastPartial = !all.endsWith('\n\n') && !all.endsWith('\r\n\r\n');

  const completeBlocks = lastPartial ? blocks.slice(0, -1) : blocks;
  const newRemainder = lastPartial ? blocks[blocks.length - 1] : '';

  const pieces = [];
  let end = false;
  let error = null;

  for (const b of completeBlocks) {
    const lines = b.split(/\r?\n/);

    for (const line of lines) {
      const t = String(line || '').trim();
      let data = '';
      if (t.startsWith('data:')) {
        data = t.slice(5).trimStart();
      } else if (t.startsWith('{') || t.startsWith('[')) {
        // 兼容非SSE前缀的纯JSON行
        data = t;
      } else {
        continue;
      }

      if (data === '[STREAM_END]') {
        end = true;
        break;
      }
      if (data.startsWith('[ERROR]')) {
        error = data;
        break;
      }
      if (data) pieces.push(data);
    }

    if (end || error) break;
  }

  return { pieces, end, error, remainder: newRemainder };
}

/**
 * 发起流式请求（SSE）
 * - 使用 wx.request + enableChunked + onChunkReceived
 * - onHeaders: 可获取响应头（例如后端返回 X-Conversation-ID）
 */
function streamConversation({ baseURL, body, onHeaders, onDelta, onEnd, onError, onVoice }) {
  const url = `${baseURL}/api/send-message-stream`;
  let fullText = '';
  let remainder = '';
  let jsonBuffer = '';

  const reqTask = wx.request({
    url,
    method: 'POST',
    header: { 'Content-Type': 'application/json' },
    enableChunked: true,
    responseType: 'arraybuffer',
    data: body,

    success(res) {
      // 若非分块场景（被网关缓冲），success 会一次性拿到全部
      try {
        const text = decodeBufferToText(res.data);
        if (DEBUG) { try { console.log('stream success, head=', (text || '').slice(0, 200)); } catch(_) {} }
        // 逐行解析 data: {...} 或纯JSON行
        const lines = text.split(/\r?\n/);
        for (const line of lines) {
          const t = String(line || '').trim();
          let jsonStr = '';
          if (t.startsWith('data:')) {
            jsonStr = t.slice(5).trim();
          } else if (t.startsWith('{') || t.startsWith('[')) {
            // 兼容非SSE前缀的纯JSON行
            jsonStr = t;
          } else {
            continue;
          }
          try {
            const payload = JSON.parse(jsonStr);
            if (payload.chunk) {
              fullText += payload.chunk;
              onDelta && onDelta(payload.chunk, fullText);
            } else if (payload.complete) {
              // 文本完成：不主动中断，继续接收后续类型包
              onEnd && onEnd(fullText);
            } else if (payload.error) {
              onError && onError(payload.error);
            } else if (payload.type === 'voice_audio' || payload.voice || payload.voice_audio || payload.audio_base64) {
              try {
                const voiceObj = payload.voice || payload.voice_audio || {};
                const b64 = String(voiceObj.audio_base64 || payload.audio_base64 || '');
                const fmt = (voiceObj.audio_format || payload.audio_format || 'wav');
                console.log('voice_audio(success path): format=', fmt, 'size=', b64.length);
                if (!b64) {
                  wx.showToast({ title: 'AI语音为空', icon: 'none' });
                } else {
                  writeVoiceToTemp({ audio_base64: b64, audio_format: fmt }, (filePath) => {
                    try { onVoice && onVoice(filePath); } catch(_) {}
                    try { wx.showToast({ title: '收到AI语音', icon: 'none' }); } catch(_) {}
                  });
            }
          } catch (_) {}
            } else if (payload.type === 'clue_detected' && payload.clue) {
              try {
                const app = getApp();
                const characterId = get(app, 'globalData.currentCharacterId', '');
                const msgs = getMessagesFor(characterId);
                const sysMsg = {
                  id: Date.now() + '_clue',
                  type: 'system',
                  content: `线索：${payload.clue.content || ''}（关联角色：${payload.clue.ai_character || payload.clue.role_key || ''}）`
                };
                const newMsgs = [...msgs, sysMsg];
                setMessagesFor(characterId, newMsgs);
                
                // 保存线索到证物页面
                const clue = payload.clue;
                
                // 先获取characterName，优先根据名称判断（因为characterId可能是中文或英文）
                const characters = app.globalData.characters || [];
                const currentCharacter = characters.find(c => c.id === characterId);
                const characterName = currentCharacter ? currentCharacter.name : characterId;
                
                // 根据characterName判断类型（最可靠，支持中文）
                let evidenceType = null;
                if (characterName === '维多利亚' || characterName.includes('维多利亚')) {
                  evidenceType = 'transcript';
                } else if (characterName === '伊莎贝拉' || characterName.includes('伊莎贝拉')) {
                  evidenceType = 'document';
                } else if (characterName === '塞巴斯蒂安' || characterName.includes('塞巴斯蒂安')) {
                  evidenceType = 'physical';
                } else {
                  // 如果名称判断失败，尝试用characterId判断（可能是英文ID）
                  const charIdLower = String(characterId || '').toLowerCase().trim();
                  if (charIdLower === 'victoria' || charIdLower.includes('victoria')) {
                    evidenceType = 'transcript';
                  } else if (charIdLower === 'isabella' || charIdLower.includes('isabella')) {
                    evidenceType = 'document';
                  } else if (charIdLower === 'sebastian' || charIdLower.includes('sebastian')) {
                    evidenceType = 'physical';
                  }
                }
                
                // 如果还是无法判断，使用源信息作为备用
                if (!evidenceType) {
                  try { console.warn('[警告] 无法判断线索类型，characterId:', characterId, 'characterName:', characterName, '使用备用逻辑'); } catch(_) {}
                  // 从source信息判断
                  const sourceLower = (clue.role_key || clue.character_id || '').toLowerCase();
                  if (sourceLower.includes('victoria') || sourceLower.includes('维多利亚')) {
                    evidenceType = 'transcript';
                  } else if (sourceLower.includes('isabella') || sourceLower.includes('伊莎贝拉')) {
                    evidenceType = 'document';
                  } else if (sourceLower.includes('sebastian') || sourceLower.includes('塞巴斯蒂安')) {
                    evidenceType = 'physical';
                  } else {
                    // 最后才用默认值，但记录警告
                    evidenceType = 'physical';
                    try { console.warn('[警告] 使用默认类型physical，characterId:', characterId, 'characterName:', characterName); } catch(_) {}
                  }
                }
                
                // 调试日志 - 强制输出所有关键信息
                try { 
                  console.log('========== 线索类型判断 success ==========');
                  console.log('characterId:', characterId);
                  console.log('characterName:', characterName);
                  console.log('evidenceType:', evidenceType);
                  console.log('线索内容:', clue.content?.substring(0, 30));
                  console.log('==========================================');
                } catch(_) {}
                
                // 创建线索对象
                const evidenceItem = {
                  id: clue.clue_id || `clue_${Date.now()}`,
                  name: clue.content || '线索',
                  type: evidenceType,
                  description: clue.content || '',
                  source: `来自：${characterName}`,
                  isNew: clue.is_new !== false,
                  level: clue.level || 1,
                  relevance: clue.relevance || '一般',
                  relatedCharacters: characterId ? [characterId] : [],
                  clueData: clue // 保存完整的线索数据
                };
                
                // 验证保存前的类型
                try { 
                  const expectedType = characterName === '维多利亚' ? 'transcript' : (characterName === '伊莎贝拉' ? 'document' : 'physical');
                  if (evidenceType !== expectedType) {
                    console.error('========== [严重错误] 类型不匹配！==========');
                    console.error('characterId:', characterId);
                    console.error('characterName:', characterName);
                    console.error('evidenceType:', evidenceType);
                    console.error('expectedType:', expectedType);
                    console.error('线索内容:', clue.content?.substring(0, 30));
                    console.error('==========================================');
                    // 强制修正类型
                    evidenceItem.type = expectedType;
                    console.error('[已自动修正] 将类型改为:', expectedType);
                  } else {
                    console.log('[验证通过] type:', evidenceType, 'characterName:', characterName);
                  }
                } catch(_) {}
                
                // 添加到证物列表（避免重复）
                if (!app.globalData.evidence) {
                  app.globalData.evidence = [];
                }
                const existingIndex = app.globalData.evidence.findIndex(e => e.id === evidenceItem.id);
                if (existingIndex >= 0) {
                  app.globalData.evidence[existingIndex] = evidenceItem;
                  try { console.log('[更新线索] 已更新线索:', evidenceItem.id, 'type:', evidenceItem.type); } catch(_) {}
                } else {
                  app.globalData.evidence.push(evidenceItem);
                  try { console.log('[新增线索] 已添加线索:', evidenceItem.id, 'type:', evidenceItem.type, '总数:', app.globalData.evidence.length); } catch(_) {}
                }
                
                // 自动保存线索到当前存档
                saveEvidenceToCurrentSave();
                
                try { wx.showToast({ title: '恭喜你，发现了一条线索', icon: 'success', duration: 2000 }); } catch(_) {}
      } catch (e) {
                try { console.error('处理线索失败:', e); } catch(_) {}
              }
            } else if (payload.type === 'game_status' && payload.status) {
              try {
                const app = getApp();
                const characterId = get(app, 'globalData.currentCharacterId', '');
                const msgs = getMessagesFor(characterId);
                const sysMsg = {
                  id: Date.now() + '_status',
                  type: 'system',
                  content: `${payload.status.message || '状态更新'}${payload.status.verdict ? ' · 判定：' + payload.status.verdict : ''}`
                };
                const newMsgs = [...msgs, sysMsg];
                setMessagesFor(characterId, newMsgs);
                try { wx.showToast({ title: '状态更新', icon: 'none' }); } catch(_) {}
              } catch (_) {}
            } else if (payload.type === 'game_end' && payload.final_result) {
              try {
                const app = getApp();
                const characterId = get(app, 'globalData.currentCharacterId', '');
                const msgs = getMessagesFor(characterId);
                const sysMsg = {
                  id: Date.now() + '_end',
                  type: 'system',
                  content: `${payload.final_result.message || '游戏结束'}${payload.final_result.next_action ? ' · 下一步：' + payload.final_result.next_action : ''}`
                };
                const newMsgs = [...msgs, sysMsg];
                setMessagesFor(characterId, newMsgs);
                try { wx.showToast({ title: '游戏结束', icon: 'none' }); } catch(_) {}
          } catch (_) {}
        }
      } catch (e) {
            if (DEBUG) { try { console.warn('parse json failed:', e && e.message, 'raw=', jsonStr && jsonStr.slice(0,200)); } catch(_) {} }
          }
        }
      } catch (e) {
        try { console.error('stream success decode_error:', e && e.message); } catch(_) {}
        onError && onError('decode_error: ' + (e && e.message));
      }
    },

    fail(err) {
      try { console.error('stream request fail:', err); wx.showToast({ title: '网络失败', icon: 'none' }); } catch(_) {}
      onError && onError(err && err.errMsg ? err.errMsg : 'network_error');
    }
  });

  // 响应头（可用于携带新会话ID）
  if (reqTask && typeof reqTask.onHeadersReceived === 'function') {
    reqTask.onHeadersReceived((res) => {
      if (DEBUG) { try { console.log('headers=', res && res.header); } catch(_) {} }
      try {
        onHeaders && onHeaders(res.header || {});
      } catch (_) {}
    });
  }

  // 分块接收
  if (reqTask && typeof reqTask.onChunkReceived === 'function') {
    reqTask.onChunkReceived((chunk) => {
      try {
        const text = decodeBufferToText(chunk.data);
        if (DEBUG) { try { console.log('chunk bytes=', (chunk && chunk.data && chunk.data.byteLength) || 0, 'head=', (text || '').slice(0, 200)); } catch(_) {} }
        const lines = text.split(/\r?\n/);
        for (const line of lines) {
          const t = String(line || '').trim();
          if (!t) continue;
          if (t.startsWith('data:')) {
            // 新的 data: 消息，重置缓冲
            jsonBuffer = t.slice(5).trim();
          } else {
            // 续行（包括纯JSON起始或base64续包）
            jsonBuffer += t;
          }
          // 尝试解析
          try {
            const payload = JSON.parse(jsonBuffer);
            jsonBuffer = '';
            if (DEBUG) { try { console.log('payload.type=', payload && payload.type); } catch(_) {} }
            if (payload.error) {
              onError && onError(payload.error);
              try { reqTask.abort(); } catch (_) {}
              return;
            }
            if (payload.chunk) {
              fullText += payload.chunk;
              onDelta && onDelta(payload.chunk, fullText);
            }
            if (payload.complete) {
              // 文本完成：不主动中断，继续接收后续类型包
              onEnd && onEnd(fullText);
            }
            if (payload.type === 'voice_audio' || payload.voice || payload.voice_audio || payload.audio_base64) {
              try {
                const voiceObj = payload.voice || payload.voice_audio || {};
                const b64 = String(voiceObj.audio_base64 || payload.audio_base64 || '');
                const fmt = (voiceObj.audio_format || payload.audio_format || 'wav');
                console.log('voice_audio(chunk path): format=', fmt, 'size=', b64.length);
                if (!b64) {
                  wx.showToast({ title: 'AI语音为空', icon: 'none' });
                } else {
                  writeVoiceToTemp({ audio_base64: b64, audio_format: fmt }, (filePath) => {
                    try { onVoice && onVoice(filePath); } catch(_) {}
                    try { wx.showToast({ title: '收到AI语音', icon: 'none' }); } catch(_) {}
                  });
            }
          } catch (_) {}
            }
            if (payload.type === 'clue_detected' && payload.clue) {
              try {
                const app = getApp();
                const characterId = get(app, 'globalData.currentCharacterId', '');
                const msgs = getMessagesFor(characterId);
                const sysMsg = {
                  id: Date.now() + '_clue',
                  type: 'system',
                  content: `线索：${payload.clue.content || ''}（关联角色：${payload.clue.ai_character || payload.clue.role_key || ''}）`
                };
                const newMsgs = [...msgs, sysMsg];
                setMessagesFor(characterId, newMsgs);
                
                // 保存线索到证物页面
                const clue = payload.clue;
                
                // 先获取characterName，优先根据名称判断（因为characterId可能是中文或英文）
                const characters = app.globalData.characters || [];
                const currentCharacter = characters.find(c => c.id === characterId);
                const characterName = currentCharacter ? currentCharacter.name : characterId;
                
                // 根据characterName判断类型（最可靠，支持中文）
                let evidenceType = null;
                if (characterName === '维多利亚' || characterName.includes('维多利亚')) {
                  evidenceType = 'transcript';
                } else if (characterName === '伊莎贝拉' || characterName.includes('伊莎贝拉')) {
                  evidenceType = 'document';
                } else if (characterName === '塞巴斯蒂安' || characterName.includes('塞巴斯蒂安')) {
                  evidenceType = 'physical';
                } else {
                  // 如果名称判断失败，尝试用characterId判断（可能是英文ID）
                  const charIdLower = String(characterId || '').toLowerCase().trim();
                  if (charIdLower === 'victoria' || charIdLower.includes('victoria')) {
                    evidenceType = 'transcript';
                  } else if (charIdLower === 'isabella' || charIdLower.includes('isabella')) {
                    evidenceType = 'document';
                  } else if (charIdLower === 'sebastian' || charIdLower.includes('sebastian')) {
                    evidenceType = 'physical';
                  }
                }
                
                // 如果还是无法判断，使用源信息作为备用
                if (!evidenceType) {
                  try { console.warn('[警告] 无法判断线索类型，characterId:', characterId, 'characterName:', characterName, '使用备用逻辑'); } catch(_) {}
                  // 从source信息判断
                  const sourceLower = (clue.role_key || clue.character_id || '').toLowerCase();
                  if (sourceLower.includes('victoria') || sourceLower.includes('维多利亚')) {
                    evidenceType = 'transcript';
                  } else if (sourceLower.includes('isabella') || sourceLower.includes('伊莎贝拉')) {
                    evidenceType = 'document';
                  } else if (sourceLower.includes('sebastian') || sourceLower.includes('塞巴斯蒂安')) {
                    evidenceType = 'physical';
                  } else {
                    // 最后才用默认值，但记录警告
                    evidenceType = 'physical';
                    try { console.warn('[警告] 使用默认类型physical，characterId:', characterId, 'characterName:', characterName); } catch(_) {}
                  }
                }
                
                // 调试日志 - 强制输出所有关键信息
                try { 
                  console.log('========== 线索类型判断 chunk ==========');
                  console.log('characterId:', characterId);
                  console.log('characterName:', characterName);
                  console.log('evidenceType:', evidenceType);
                  console.log('线索内容:', clue.content?.substring(0, 30));
                  console.log('========================================');
                } catch(_) {}
                
                // 创建线索对象
                const evidenceItem = {
                  id: clue.clue_id || `clue_${Date.now()}`,
                  name: clue.content || '线索',
                  type: evidenceType,
                  description: clue.content || '',
                  source: `来自：${characterName}`,
                  isNew: clue.is_new !== false,
                  level: clue.level || 1,
                  relevance: clue.relevance || '一般',
                  relatedCharacters: characterId ? [characterId] : [],
                  clueData: clue // 保存完整的线索数据
                };
                
                // 验证保存前的类型
                try { 
                  const expectedType = characterName === '维多利亚' ? 'transcript' : (characterName === '伊莎贝拉' ? 'document' : 'physical');
                  if (evidenceType !== expectedType) {
                    console.error('========== [严重错误] 类型不匹配！==========');
                    console.error('characterId:', characterId);
                    console.error('characterName:', characterName);
                    console.error('evidenceType:', evidenceType);
                    console.error('expectedType:', expectedType);
                    console.error('线索内容:', clue.content?.substring(0, 30));
                    console.error('==========================================');
                    // 强制修正类型
                    evidenceItem.type = expectedType;
                    console.error('[已自动修正] 将类型改为:', expectedType);
                  } else {
                    console.log('[验证通过] type:', evidenceType, 'characterName:', characterName);
                  }
                } catch(_) {}
                
                // 添加到证物列表（避免重复）
                if (!app.globalData.evidence) {
                  app.globalData.evidence = [];
                }
                const existingIndex = app.globalData.evidence.findIndex(e => e.id === evidenceItem.id);
                if (existingIndex >= 0) {
                  app.globalData.evidence[existingIndex] = evidenceItem;
                  try { console.log('[更新线索] 已更新线索:', evidenceItem.id, 'type:', evidenceItem.type); } catch(_) {}
                } else {
                  app.globalData.evidence.push(evidenceItem);
                  try { console.log('[新增线索] 已添加线索:', evidenceItem.id, 'type:', evidenceItem.type, '总数:', app.globalData.evidence.length); } catch(_) {}
                }
                
                // 自动保存线索到当前存档
                saveEvidenceToCurrentSave();
                
                try { wx.showToast({ title: '恭喜你，发现了一条线索', icon: 'success', duration: 2000 }); } catch(_) {}
              } catch (e) {
                try { console.error('处理线索失败:', e); } catch(_) {}
              }
            }
            if (payload.type === 'game_status' && payload.status) {
              try {
                const app = getApp();
                const characterId = get(app, 'globalData.currentCharacterId', '');
                const msgs = getMessagesFor(characterId);
                const sysMsg = {
                  id: Date.now() + '_status',
                  type: 'system',
                  content: `${payload.status.message || '状态更新'}${payload.status.verdict ? ' · 判定：' + payload.status.verdict : ''}`
                };
                const newMsgs = [...msgs, sysMsg];
                setMessagesFor(characterId, newMsgs);
                try { wx.showToast({ title: '状态更新', icon: 'none' }); } catch(_) {}
              } catch (_) {}
            }
            if (payload.type === 'game_end' && payload.final_result) {
              try {
                const app = getApp();
                const characterId = get(app, 'globalData.currentCharacterId', '');
                const msgs = getMessagesFor(characterId);
                const sysMsg = {
                  id: Date.now() + '_end',
                  type: 'system',
                  content: `${payload.final_result.message || '游戏结束'}${payload.final_result.next_action ? ' · 下一步：' + payload.final_result.next_action : ''}`
                };
                const newMsgs = [...msgs, sysMsg];
                setMessagesFor(characterId, newMsgs);
                try { wx.showToast({ title: '游戏结束', icon: 'none' }); } catch(_) {}
          } catch (_) {}
            }
          } catch (e) {
            if (DEBUG) { try { console.warn('parse json failed:', e && e.message, 'raw=', jsonStr && jsonStr.slice(0,200)); } catch(_) {} }
          }
        }
      } catch (e) {
        onError && onError('chunk_decode_error: ' + (e && e.message));
        try {
          reqTask.abort();
        } catch (_) {}
      }
    });
  }

  return reqTask;
}

// 处理后端语音：base64 -> 本地临时文件 -> 播放
function handleVoiceAudioPayload(voice, attachToAI = false) {
  try {
    const base64 = String(voice.audio_base64 || '');
    if (!base64) return;
    const format = (voice.audio_format || 'wav').toLowerCase();
    const filePath = `${wx.env.USER_DATA_PATH}/ai_voice_${Date.now()}.${format}`;
    const fsm = wx.getFileSystemManager();
    fsm.writeFile({
      filePath,
      data: base64,
      encoding: 'base64',
      success: () => {
        try {
          if (attachToAI) {
            // 将音频路径挂到当前角色最后一条 AI 消息上
            const app = getApp();
            const characterId = get(app, 'globalData.currentCharacterId', '');
            const msgs = getMessagesFor(characterId);
            // 找到最后一条 AI 消息
            for (let i = msgs.length - 1; i >= 0; i--) {
              if (msgs[i].type === 'ai') {
                msgs[i].voicePath = filePath;
                msgs[i].progress = 0;
                msgs[i].playing = false;
                msgs[i].currentTime = 0;
                break;
              }
            }
            setMessagesFor(characterId, msgs);
          }
        } catch (_) {}
      }
    });
  } catch (_) {}
}

// 暴露为全局，便于替换/Mock
// 简单的TTS兜底函数：请提供真实TTS接口后再完善
function fetchTTSAudio(text, { user_id, ai_character, voice_type = 'zh_female_cancan_mars_bigtts', emotion = 'neutral' } = {}) {
  try {
    console.warn('fetchTTSAudio 未配置真实接口，跳过。text.len=', (text || '').length);
    try { wx.showToast({ title: '触发TTS兜底(未配置接口)', icon: 'none' }); } catch(_) {}
    // TODO: 提供后端 TTS: URL/方法/入参/出参 后，改为真正请求，并在成功后：writeVoiceToTemp -> onVoice(filePath)
  } catch(_) {}
}

wx.__streamConversation = streamConversation;

// 将后端语音base64写入本地临时文件
function writeVoiceToTemp(voice, onReady) {
  try {
    const base64 = String(voice.audio_base64 || '');
    if (!base64) return;
    const format = (voice.audio_format || 'wav').toLowerCase();
    const filePath = `${wx.env.USER_DATA_PATH}/ai_voice_${Date.now()}.${format}`;
    const fsm = wx.getFileSystemManager();
    fsm.writeFile({
      filePath,
      data: base64,
      encoding: 'base64',
      success: () => { try { onReady && onReady(filePath); } catch(_) {} }
    });
  } catch (_) {}
}

///////////////////////////////
// 每角色独立的会话与消息存储
///////////////////////////////

function getConversationIdFor(charId) {
  const app = getApp();
  app.globalData = app.globalData || {};
  app.globalData.conversationIdByCharacter = app.globalData.conversationIdByCharacter || {};
  return app.globalData.conversationIdByCharacter[charId] || '';
}

function setConversationIdFor(charId, convId) {
  if (!charId || !convId) return;
  const app = getApp();
  app.globalData = app.globalData || {};
  app.globalData.conversationIdByCharacter = app.globalData.conversationIdByCharacter || {};
  app.globalData.conversationIdByCharacter[charId] = convId;
}

function getMessagesFor(charId) {
  const app = getApp();
  app.globalData = app.globalData || {};
  app.globalData.messagesByCharacter = app.globalData.messagesByCharacter || {};
  let msgs = app.globalData.messagesByCharacter[charId];
  if (!Array.isArray(msgs) || msgs.length === 0) {
    try {
      const stored = wx.getStorageSync('messagesByCharacter') || {};
      const fromStore = stored && stored[charId];
      if (Array.isArray(fromStore) && fromStore.length) {
        app.globalData.messagesByCharacter[charId] = fromStore;
        msgs = fromStore;
      }
    } catch (_) {}
  }
  return Array.isArray(msgs) ? msgs : [];
}

function setMessagesFor(charId, msgs) {
  if (!charId) return;
  const app = getApp();
  app.globalData = app.globalData || {};
  app.globalData.messagesByCharacter = app.globalData.messagesByCharacter || {};
  const finalMsgs = Array.isArray(msgs) ? msgs : [];
  app.globalData.messagesByCharacter[charId] = finalMsgs;
  // 同步到本地存储，避免返回页面或重载后丢失临时语音路径
  try {
    const stored = wx.getStorageSync('messagesByCharacter') || {};
    stored[charId] = finalMsgs;
    wx.setStorageSync('messagesByCharacter', stored);
  } catch (_) {}
}

/**
 * 保存线索到当前存档
 * 每次添加线索时自动调用，确保线索持久化
 */
function saveEvidenceToCurrentSave() {
  try {
    const app = getApp();
    const currentSaveId = wx.getStorageSync('currentSaveId');
    
    // 获取用户名，与 game-menu.js 的逻辑保持一致
    const cu = wx.getStorageSync('currentUser');
    let username = '';
    if (typeof cu === 'string') {
      username = cu;
    } else if (cu && typeof cu === 'object') {
      username = cu.username || cu.nickname || cu.name || cu.openid || String(cu.user_id || '');
    }
    
    // 如果从 currentUser 获取不到，尝试从 app.globalData 获取
    if (!username) {
      const currentUser = app.globalData.currentUser || {};
      username = typeof currentUser === 'string' ? currentUser : 
                (currentUser.username || currentUser.nickname || currentUser.name || currentUser.openid || String(currentUser.user_id || ''));
    }
    
    username = String(username || '').trim();
    
    if (!currentSaveId || !username) {
      // 如果没有存档ID或用户名，无法保存
      console.warn('[保存线索] 缺少存档ID或用户名，currentSaveId:', currentSaveId, 'username:', username);
      return;
    }
    
    // 读取当前存档
    const saves = wx.getStorageSync(`saves_${username}`) || [];
    const normalizedSaves = Array.isArray(saves) ? saves : (typeof saves === 'string' ? JSON.parse(saves) : []);
    const saveIndex = normalizedSaves.findIndex(s => s.id === currentSaveId);
    
    if (saveIndex >= 0) {
      // 更新存档中的线索
      normalizedSaves[saveIndex].gameState = normalizedSaves[saveIndex].gameState || {};
      const evidence = Array.isArray(app.globalData.evidence) ? app.globalData.evidence : [];
      normalizedSaves[saveIndex].gameState.evidence = evidence;
      normalizedSaves[saveIndex].lastPlayed = new Date(); // 更新最后游玩时间
      
      // 保存回本地存储
      wx.setStorageSync(`saves_${username}`, normalizedSaves);
      console.log('[线索已保存到存档] 存档ID:', currentSaveId, '线索数量:', evidence.length);
      if (evidence.length > 0) {
        console.log('[线索已保存到存档] 线索示例:', JSON.stringify(evidence[0]).substring(0, 100));
      }
    } else {
      console.warn('[保存线索] 未找到存档，currentSaveId:', currentSaveId);
    }
  } catch (e) {
    console.error('[保存线索到存档失败]', e);
  }
}

///////////////////////////////
// 页面定义
///////////////////////////////

// 角色名称映射（中文到英文），用于正确加载立绘图片
const characterNameMap = {
  '伊莎贝拉': 'isabella',
  '维多利亚': 'victoria',
  '塞巴斯蒂安': 'sebastian',
  '法官': 'judge'
};

// 获取角色的英文名称（用于图片路径）
function getCharacterEnglishName(characterName) {
  // 增强健壮性：确保输入有效
  if (!characterName || typeof characterName !== 'string') {
    return '';
  }
  
  // 首先检查直接映射
  if (characterNameMap[characterName]) {
    return characterNameMap[characterName];
  }
  
  // 根据常见名称模式进行匹配
  const nameLower = characterName.toLowerCase();
  if (nameLower.includes('伊莎贝拉') || nameLower.includes('isabella')) return 'isabella';
  if (nameLower.includes('维多利亚') || nameLower.includes('victoria')) return 'victoria';
  if (nameLower.includes('塞巴斯蒂安') || nameLower.includes('sebastian')) return 'sebastian';
  if (nameLower.includes('法官') || nameLower.includes('judge')) return 'judge';
  
  // 如果没有映射，尝试直接使用（可能已经是英文）
  return characterName || '';
}

Page({
  data: {
    character: null,         // 当前角色数据
    messages: [],            // 当前角色消息（UI展示用）
    inputText: '',           // 输入框内容
    canSend: false,          // 发送按钮可用性
    characterLocation: '',   // 角色位置展示
    lastMessageDomId: '',     // 指向最新消息的DOM id，供 scroll-into-view 使用
    defaultIllustration: false, // 控制是否显示默认占位图
    englishCharacterName: '',  // 角色英文名称，用于图片路径
    isVoiceMode: false,      // 是否处于语音模式
    isRecording: false       // 是否正在录音
  },

  ///////////////////////////////
  // 生命周期
  ///////////////////////////////

  onLoad() {
    this.sendingText = false;   // 文本发送并发保护
    this.uploadingVoice = false;// 语音上传并发保护

    // 初始化录音器
    this.recorderManager = wx.getRecorderManager();
    this.setupRecorderManager();
  },

  onShow() {
    const app = getApp();
    const characterId = get(app, 'globalData.currentCharacterId', '');

    if (!characterId) {
      console.warn('onShow: 无有效角色，跳转地图页');
      wx.switchTab({ url: '/pages/map/map' });
      return;
    }

    // 若是"开始新游戏"，清空所有消息（包括本地存储）
    const isNewGame = get(app, 'globalData.isNewGame', false);
    if (isNewGame) {
      // 清空当前角色的消息（内存和本地存储）
      setMessagesFor(characterId, []);
      // 清空全局所有角色的消息（确保新游戏时完全清空）
      app.globalData.messagesByCharacter = {};
      try {
        wx.setStorageSync('messagesByCharacter', {});
      } catch(_) {}
      app.globalData.isNewGame = false;
      // 加载角色数据（此时消息为空）
      this.loadCharacterData(characterId);
    } else {
      // 非新游戏：先加载本地数据快速展示，然后从后端获取最新历史
      this.loadCharacterData(characterId);
      
      // 记录上次加载的角色ID，如果切换了角色，强制重新获取历史
      const lastCharacterId = this.lastCharacterId || '';
      const isCharacterChanged = lastCharacterId !== characterId;
      this.lastCharacterId = characterId;
      
      // 每次打开对话页或切换角色时，都从后端获取历史记录
      // 确保显示的是正确的NPC对话内容
      // 使用 setTimeout 确保 loadCharacterData 完成后再调用 fetchHistory
      setTimeout(() => {
        this.fetchHistory().catch((err) => {
          console.warn('fetchHistory error onShow:', err);
        });
      }, 100);
    }
  },

  onUnload() {
    // 中止未完成的流式请求
    if (this.currentRequestTask && typeof this.currentRequestTask.abort === 'function') {
      try { this.currentRequestTask.abort(); } catch (_) {}
    }

    // 释放音频
    if (this.audioCtx) {
      try {
        this.audioCtx.stop && this.audioCtx.stop();
        this.audioCtx.destroy && this.audioCtx.destroy();
      } catch (_) {}
      this.audioCtx = null;
    }
  },

  // 下拉刷新：同步历史
  onPullDownRefresh() {
    this.fetchHistory()
      .catch((err) => {
        console.error('onPullDownRefresh fetchHistory failed:', err);
        wx.showToast({ title: '刷新失败', icon: 'none' });
      })
      .finally(() => {
        wx.stopPullDownRefresh();
      });
  },

  ///////////////////////////////
  // 数据加载与展示
  ///////////////////////////////

  /**
   * 根据角色ID加载本地数据（不触发网络）
   */
  loadCharacterData(characterId) {
    const app = getApp();
    const character = app.getCharacter(characterId);

    const locationNames = {
      rest: '休息区',
      lab: '实验室',
      medical: '医疗站',
      greenhouse: '温室',
      security: '安保中心'
    };

    const msgs = getMessagesFor(characterId);
    // 计算角色的英文名称，用于图片路径
    const characterName = character && character.name ? character.name : '';
    const englishCharacterName = getCharacterEnglishName(characterName);
    
    // 不要在这里触发网络history覆盖本地，先展示本地（本地可能含AI语音的临时文件路径）
    this.setData({
      character,
      characterLocation: locationNames[character.location] || character.location || '',
      messages: msgs,
      lastMessageDomId: (msgs && msgs.length) ? ('msg_' + msgs[msgs.length - 1].id) : '',
      englishCharacterName,
      defaultIllustration: false // 重置默认插图状态
    });

    this.scrollToBottom();
  },

  /**
   * 图片加载错误处理
   */
  onImageError(e) {
    const characterName = this.data.character && this.data.character.name ? this.data.character.name : '未知角色';
    console.error(`立绘图片加载失败 - 角色: ${characterName}, 错误:`, e.detail);
    
    // 尝试记录具体的错误路径以帮助调试
    try {
      const englishName = getCharacterEnglishName(characterName);
      const imagePath = `/images/${englishName}lihui.png`;
      console.error(`尝试加载的图片路径: ${imagePath}`);
      
      // 当图片加载失败时，尝试使用通用占位图片
      this.setData({
        defaultIllustration: true
      });
    } catch (err) {
      console.error('错误处理过程中出现异常:', err);
    }
  },

  /**
   * 获取对话历史（POST /api/history）
   * - 必带 ai_character 以按角色过滤
   * - 若后端返回 conversation_id，则写入该角色会话ID
   */
  fetchHistory(limit = 50) {
    return new Promise((resolve, reject) => {
      const app = getApp();
      const currentUser = get(app, 'globalData.currentUser', '');
      const userId = app.globalData.openid || (typeof currentUser === 'object' ? (currentUser.openid || currentUser.user_id || '') : (currentUser || ''));
      const characterId = get(app, 'globalData.currentCharacterId', '');
      
      // 优先从角色列表中获取角色名称（最可靠的方法）
      let character = null;
      let characterName = '';
      
      if (characterId) {
        // 先尝试从 app.getCharacter 获取（最直接）
        character = app.getCharacter && app.getCharacter(characterId);
        if (character && character.name) {
          characterName = character.name;
        } else {
          // 如果 getCharacter 获取不到，从角色列表中查找
          const characters = app.globalData.characters || [];
          character = characters.find(c => c.id === characterId);
          characterName = character && character.name ? character.name : '';
        }
      }
      
      // 如果还是获取不到，尝试从已加载的数据中获取
      if (!characterName) {
        characterName = get(this, 'data.character.name', '');
      }

      if (!userId || !characterId) {
        console.warn('fetchHistory: 缺少必要参数', { userId, characterId });
        return resolve();
      }
      
      if (!characterName) {
        console.error('fetchHistory: 缺少角色名称，无法获取历史', { 
          characterId, 
          character: character,
          dataCharacter: get(this, 'data.character', null),
          allCharacters: app.globalData.characters
        });
        return resolve();
      }
      
      try { console.log('fetchHistory: 开始获取历史记录', { userId, characterId, characterName }); } catch(_) {}
      wx.request({
        url: `${BASE_URL}/api/history`,
        method: 'POST',
        header: { 'Content-Type': 'application/json' },
        timeout: 15000,
        data: {
          user_id: userId,
          ai_character: characterName || '',
          limit
        },

        success: (res) => {
          if (!res || res.statusCode !== 200) {
            console.warn('fetchHistory status != 200', res && res.statusCode);
            return resolve();
          }

          const body = res.data || {};
          if (!body || body.success !== true) {
            console.warn('fetchHistory body unsuccessful', body && body.error);
            return resolve();
          }

          const data = body.data || {};
          const list = Array.isArray(data.history) ? data.history : [];
          const msgs = list.map((item) => {
            const isUser = item.message_type === 'user';
            // 兼容语音消息（按需拓展）
            if (item.is_voice) {
              return {
                id: item.id || (Date.now() + '_voice'),
                type: isUser ? 'player' : 'ai',
                msgType: 'voice',
                voiceUrl: item.voice_url || '',
                duration: item.voice_duration || null,
                content: item.message_content || ''
              };
            }
            return {
              id: item.id || (Date.now() + '_text'),
              type: isUser ? 'player' : 'ai',
              content: item.message_content || ''
            };
          });

          const existing = getMessagesFor(characterId);
          if ((existing && existing.length) === 0 && msgs.length > 0) {
            // 仅在本地无消息时用后端历史填充，避免覆盖当前会话中的临时语音文件路径(voicePath)
            setMessagesFor(characterId, msgs);
            this.setData({ 
              messages: msgs,
              lastMessageDomId: 'msg_' + msgs[msgs.length - 1].id
            });
          } else {
            // 已有本地消息（可能包含AI语音的本地临时路径），不覆盖，仅保持滚动到底部
          }

          this.scrollToBottom();
          resolve();
        },

        fail: (err) => {
          console.error('fetchHistory network error:', err);
          reject(err);
        }
      });
    });
  },

  ///////////////////////////////
  // UI 事件
  ///////////////////////////////

  onInputChange(e) {
    const value = (get(e, 'detail.value', '') + '').trimStart(); // 避免 undefined
    this.setData({
      inputText: value,
      canSend: value.trim().length > 0
    });
  },

  /**
   * 切换语音模式
   */
  onVoiceModeToggle() {
    this.setData({
      isVoiceMode: !this.data.isVoiceMode
    });
  },

  /**
   * 开始录音（长按触发）
   */
  onRecordStart() {
    if (this.data.isRecording || this.uploadingVoice) return;
    
    wx.getSetting({
      success: (res) => {
        if (!res.authSetting['scope.record']) {
          wx.authorize({
            scope: 'scope.record',
            success: () => {
              this.startRecorder();
            },
            fail: () => {
              wx.showToast({ title: '需要录音权限', icon: 'none' });
            }
          });
        } else {
          this.startRecorder();
        }
      }
    });
  },

  /**
   * 实际开始录音
   */
  startRecorder() {
    const options = {
      duration: 60000, // 最长录音时间60秒
      sampleRate: 16000, // 采样率16kHz，符合接口文档要求
      numberOfChannels: 1, // 单声道
      encodeBitRate: 96000,
      format: 'wav', // 使用 wav 格式，符合接口文档要求（wav/pcm/amr/m4a）
      frameSize: 50
    };
    
    this.recorderManager.start(options);
    this.setData({ isRecording: true });
    wx.showToast({ title: '开始录音', icon: 'none' });
  },

  /**
   * 停止录音（松开长按触发）
   */
  onRecordStop() {
    if (!this.data.isRecording) return;
    
    this.recorderManager.stop();
    this.setData({ isRecording: false });
  },

  /**
   * 设置录音管理器
   */
  setupRecorderManager() {
    this.recorderManager.onStart(() => {
      console.log('录音开始');
    });
    
    this.recorderManager.onPause(() => {
      console.log('录音暂停');
    });
    
    this.recorderManager.onStop((res) => {
      console.log('录音停止', res);
      this.setData({ isRecording: false });
      
      if (res.tempFilePath && res.duration > 1000) { // 录音时长至少1秒
        this.uploadVoiceMessage(res.tempFilePath, res.duration);
      } else {
        wx.showToast({ title: '录音时间太短', icon: 'none' });
      }
    });
    
    this.recorderManager.onError((err) => {
      console.error('录音错误', err);
      this.setData({ isRecording: false });
      wx.showToast({ title: '录音失败', icon: 'none' });
    });
  },

  /**
   * 上传语音消息
   */
  uploadVoiceMessage(filePath, duration) {
    if (this.uploadingVoice) return;
    
    this.uploadingVoice = true;
    const app = getApp();
    const characterId = get(app, 'globalData.currentCharacterId', '');
    const character = this.data.character;
    
    if (!characterId || !character) {
      this.uploadingVoice = false;
      wx.showToast({ title: '请先选择对话角色', icon: 'none' });
      return;
    }
    
    const currentUser = get(app, 'globalData.currentUser', '');
    const userId = app.globalData.openid || (typeof currentUser === 'object' ? (currentUser.openid || currentUser.user_id || '') : (currentUser || ''));
    
    if (!userId) {
      this.uploadingVoice = false;
      wx.showToast({ title: '未登录或用户标识缺失', icon: 'none' });
      return;
    }
    
    // 先在本地添加语音消息占位
    const currentMessages = getMessagesFor(characterId);
    const voiceMessage = { 
      id: Date.now() + '_voice_player', 
      type: 'player', 
      msgType: 'voice',
      voiceUrl: filePath,
      duration: Math.ceil(duration / 1000),
      content: '[语音消息]'
    };
    const aiPlaceholder = { 
      id: Date.now() + '_voice_ai', 
      type: 'ai', 
      content: '', 
      showText: false, 
      waiting: true 
    };
    const newMessages = [...currentMessages, voiceMessage, aiPlaceholder];
    const aiIndex = newMessages.length - 1; // AI消息索引
    
    setMessagesFor(characterId, newMessages);
    this.setData({ 
      messages: newMessages, 
      lastMessageDomId: 'msg_' + newMessages[newMessages.length - 1].id
    });
    
    // 读取语音文件并转换为base64
    const fsm = wx.getFileSystemManager();
    fsm.readFile({
      filePath: filePath,
      encoding: 'base64',
      success: (res) => {
        const base64Audio = res.data;
        
        // 调用 /api/send-voice-stream 接口（根据实际录音格式发送）
        // 接口文档要求格式：wav/pcm/amr/m4a，默认 wav
        let audioFormat = 'wav'; // 默认使用 wav
        const ext = (filePath.split('.').pop() || '').toLowerCase();
        if (['wav', 'pcm', 'amr', 'm4a'].includes(ext)) {
          audioFormat = ext;
        } else {
          // 如果格式不在支持列表中，使用 wav
          try { console.warn('不支持的录音格式:', ext, '，使用默认格式 wav'); } catch(_) {}
        }
        this.sendVoiceStream(userId, base64Audio, audioFormat, 16000, newMessages, aiIndex, characterId);
      },
      fail: () => {
        this.uploadingVoice = false;
        wx.showToast({ title: '读取语音文件失败', icon: 'none' });
      }
    });
  },

  /**
   * 发送语音流式请求
   */
  sendVoiceStream(userId, audioData, audioFormat, sampleRate, currentMessages, aiIndex, characterId) {
    const url = `${BASE_URL}/api/send-voice-stream`;
    let fullText = '';
    const that = this; // 保存this引用
    
    // 更新AI消息为"请等待..."
    const msgs = [...currentMessages];
    msgs[aiIndex].content = '请等待...';
    msgs[aiIndex].waiting = true;
    that.setData({ messages: msgs });
    setMessagesFor(characterId, msgs);

    const reqTask = wx.request({
      url,
      method: 'POST',
      header: { 'Content-Type': 'application/json', 'Accept': 'text/event-stream' },
      enableChunked: true,
      responseType: 'arraybuffer',
      data: {
        user_id: userId,
        audio_data: audioData,
        audio_format: audioFormat || 'wav', // 确保格式在 wav/pcm/amr/m4a 中
        sample_rate: sampleRate || 16000
        // 严格按照接口文档，只发送必需参数
      },

      success: (res) => {
        try {
          const text = decodeBufferToText(res.data);
          const lines = text.split(/\r?\n/);
          for (const line of lines) {
            const t = String(line || '').trim();
            if (!t.startsWith('data:')) continue;
            const jsonStr = t.slice(5).trim();
            try {
              const payload = JSON.parse(jsonStr);
              if (payload.chunk) {
                fullText += payload.chunk;
                const updated = [...currentMessages];
                updated[aiIndex].content = fullText;
                updated[aiIndex].waiting = false;
                that.setData({ messages: updated });
                setMessagesFor(characterId, updated);
              } else if (payload.complete) {
                that.uploadingVoice = false;
                const updated = [...currentMessages];
                updated[aiIndex].waiting = false;
                that.setData({ messages: updated });
                setMessagesFor(characterId, updated);
                that.scrollToBottom();
              } else if (payload.error) {
                that.uploadingVoice = false;
                wx.showToast({ title: payload.error || '语音识别失败', icon: 'none' });
                const updated = [...currentMessages];
                updated[aiIndex].content = '语音识别失败';
                updated[aiIndex].waiting = false;
                that.setData({ messages: updated });
              } else if (payload.type === 'voice_audio' && payload.voice) {
                writeVoiceToTemp(payload.voice, (filePath) => {
                  try {
                    const updated = [...currentMessages];
                    updated[aiIndex].voicePath = filePath;
                    updated[aiIndex].progress = 0;
                    updated[aiIndex].playing = false;
                    updated[aiIndex].currentTime = 0;
                    that.setData({ messages: updated });
                    setMessagesFor(characterId, updated);
                  } catch(_) {}
                });
              }
            } catch (_) {}
          }
        } catch (e) {
          that.uploadingVoice = false;
          wx.showToast({ title: '解析响应失败', icon: 'none' });
        }
      },

      fail: (err) => {
        that.uploadingVoice = false;
        wx.showToast({ title: '网络错误', icon: 'none' });
        const updated = [...currentMessages];
        updated[aiIndex].content = '发送失败';
        updated[aiIndex].waiting = false;
        that.setData({ messages: updated });
      }
    });

    // 分块接收
    if (reqTask && typeof reqTask.onChunkReceived === 'function') {
      reqTask.onChunkReceived((chunk) => {
        try {
          const text = decodeBufferToText(chunk.data);
          const lines = text.split(/\r?\n/);
          for (const line of lines) {
            const t = String(line || '').trim();
            if (!t.startsWith('data:')) continue;
            const jsonStr = t.slice(5).trim();
            try {
              const payload = JSON.parse(jsonStr);
              if (payload.chunk) {
                fullText += payload.chunk;
                const updated = [...currentMessages];
                updated[aiIndex].content = fullText;
                updated[aiIndex].waiting = false;
                that.setData({ messages: updated });
                setMessagesFor(characterId, updated);
              } else if (payload.complete) {
                that.uploadingVoice = false;
                const updated = [...currentMessages];
                updated[aiIndex].waiting = false;
                that.setData({ messages: updated });
                setMessagesFor(characterId, updated);
                that.scrollToBottom();
              } else if (payload.error) {
                that.uploadingVoice = false;
                wx.showToast({ title: payload.error || '语音识别失败', icon: 'none' });
                const updated = [...currentMessages];
                updated[aiIndex].content = '语音识别失败';
                updated[aiIndex].waiting = false;
                that.setData({ messages: updated });
              } else if (payload.type === 'voice_audio' && payload.voice) {
                writeVoiceToTemp(payload.voice, (filePath) => {
                  try {
                    const updated = [...currentMessages];
                    updated[aiIndex].voicePath = filePath;
                    updated[aiIndex].progress = 0;
                    updated[aiIndex].playing = false;
                    updated[aiIndex].currentTime = 0;
                    that.setData({ messages: updated });
                    setMessagesFor(characterId, updated);
                  } catch(_) {}
                });
              }
            } catch (_) {}
          }
        } catch (e) {
          that.uploadingVoice = false;
          wx.showToast({ title: '解析响应失败', icon: 'none' });
        }
      });
    }
    
    that.currentVoiceRequestTask = reqTask;
  },

  goBack() {
    wx.switchTab({ url: '/pages/map/map' });
  },

  scrollToBottom() {
    // 页面简单滚动到底部，确保新消息可见
    setTimeout(() => {
      try {
        wx.pageScrollTo({ scrollTop: 99999, duration: 300 });
      } catch (_) {}
    }, 100);
  },

  ///////////////////////////////
  // 核心动作：发送文本消息（流式）
  ///////////////////////////////

  sendMessage() {
    const inputText = (this.data.inputText || '').trim();
    if (!inputText || this.sendingText) return;

    const app = getApp();
    const characterId = get(app, 'globalData.currentCharacterId', '');
    const character = this.data.character;

    if (!characterId || !character) {
      wx.showToast({ title: '请先选择对话角色', icon: 'none' });
      return;
    }

    const currentUser = get(app, 'globalData.currentUser', '');
    const userId = app.globalData.openid || (typeof currentUser === 'object' ? (currentUser.openid || currentUser.user_id || '') : (currentUser || ''));
    const aiCharacter = character.name || '未知角色';
    if (!userId) {
      wx.showToast({ title: '未登录或用户标识缺失，请先登录并加载游戏', icon: 'none' });
      this.sendingText = false;
      // 回滚本地占位消息
      setMessagesFor(characterId, currentMessages);
      this.setData({ messages: currentMessages, lastMessageDomId: (currentMessages && currentMessages.length) ? ('msg_' + currentMessages[currentMessages.length - 1].id) : '' });
      return;
    }

    // 先落本地：玩家消息 + AI 占位
    const currentMessages = getMessagesFor(characterId);
    const playerMessage = { id: Date.now() + '_player', type: 'player', content: inputText };
    const aiPlaceholder = { id: Date.now() + '_ai', type: 'ai', content: '', showText: false, waiting: true };
    const newMessages = [...currentMessages, playerMessage, aiPlaceholder];

    setMessagesFor(characterId, newMessages);
    this.setData({ 
      messages: newMessages, 
      inputText: '', 
      canSend: false,
      lastMessageDomId: 'msg_' + newMessages[newMessages.length - 1].id
    });
    this.sendingText = true;

    const aiIndex = newMessages.length - 1;

    // 发起流式请求
    try { console.log('stream start ->', { userId, aiCharacter }); } catch(_) {}
    this.didReceiveVoice = false;
    this.currentRequestTask = wx.__streamConversation({
      baseURL: BASE_URL,
      body: {
        user_id: userId,
        ai_character: aiCharacter,
        message: inputText,
        want_voice: true,
        return_audio: true,
        enable_voice: true,
        stream_audio: true,
        voice_type: 'zh_female_cancan_mars_bigtts',
        emotion: 'neutral'
      },

      // 若后端通过响应头返回新会话ID（例如 X-Conversation-ID），即时写入
      onHeaders: (headers) => {
        try {
          const hid = headers || {};
          const newConv =
            hid['X-Conversation-ID'] ||
            hid['x-conversation-id'] ||
            hid['X-conversation-id'] ||
            hid['x-Conversation-Id'];

          if (newConv && !getConversationIdFor(characterId)) {
            setConversationIdFor(characterId, String(newConv));
          }
        } catch (_) {}
      },

      // 增量文本
      onDelta: (delta, full) => {
        this.setData({ 
          [`messages[${aiIndex}].content`]: full,
          lastMessageDomId: (this.data.messages && this.data.messages.length) ? ('msg_' + this.data.messages[this.data.messages.length - 1].id) : ''
        });
        const finalMessages = this.data.messages || [];
        if (finalMessages[aiIndex]) {
          finalMessages[aiIndex].content = full;
          setMessagesFor(characterId, finalMessages);
        }
      },

      // 结束
      onEnd: () => {
        this.sendingText = false;
        this.scrollToBottom();
        // 若文本完成后仍未收到语音，则走兜底TTS
        try {
          if (!this.didReceiveVoice) {
            const fullText = (this.data.messages && this.data.messages.length) ? (this.data.messages[this.data.messages.length - 1].content || '') : '';
            if (fullText) {
              this.fetchTTSAudio(fullText, { 
                user_id: userId,
                ai_character: aiCharacter,
                voice_type: 'zh_female_cancan_mars_bigtts',
                emotion: 'neutral'
              });
            }
          }
        } catch(_) {}
      },

      // 错误
      onError: (err) => {
        console.error('stream onError:', err);
        this.sendingText = false;

        // 回滚占位消息
        this.setData({ 
          messages: currentMessages,
          lastMessageDomId: (currentMessages && currentMessages.length) ? ('msg_' + currentMessages[currentMessages.length - 1].id) : ''
        });
        setMessagesFor(characterId, currentMessages);

        wx.showToast({ title: '发送失败', icon: 'none' });
      },

      // 语音就绪：将本地语音路径挂到最后一条AI消息，并刷新UI
      onVoice: (filePath) => {
        try {
          this.didReceiveVoice = true;
          const messages = (this.data.messages || []).slice();
          let attached = false;
          for (let i = messages.length - 1; i >= 0; i--) {
            if (messages[i] && messages[i].type === 'ai') {
              messages[i].voicePath = filePath;
              messages[i].waiting = false;
              messages[i].progress = 0;
              messages[i].playing = false;
              messages[i].currentTime = 0;
              attached = true;
              break;
            }
          }
          if (!attached) {
            messages.push({ id: Date.now() + '_ai_voice', type: 'ai', content: '', voicePath: filePath, progress: 0, playing: false, currentTime: 0 });
          }
          // 将本地临时语音路径持久化到内存存储，避免返回页面后被历史记录覆盖
          try { setMessagesFor(getApp().globalData.currentCharacterId, messages); } catch(_) {}
          const lastId = messages.length ? ('msg_' + messages[messages.length - 1].id) : '';
          this.setData({ messages, lastMessageDomId: lastId });
          const app = getApp();
          setMessagesFor(app.globalData.currentCharacterId, messages);
          this.scrollToBottom();
          try { wx.showToast({ title: '语音就绪', icon: 'none' }); } catch(_) {}
        } catch (_) {}
      }
    });
  },

  ///////////////////////////////
  // 语音（保持占位，后续可接入）
  ///////////////////////////////

  setupRecorderManager() {
    if (!this.recorderManager) {
      this.recorderManager = wx.getRecorderManager();
    }

    // 开始录音
    this.recorderManager.onStart(() => {
      this.setData({ isRecording: true });
      wx.showToast({ title: '开始录音', icon: 'none' });
    });

    // 结束录音：直接处理并发送语音，移除确认弹窗
    this.recorderManager.onStop((res) => {
      const filePath = get(res, 'tempFilePath', '');
      const duration = get(res, 'duration', 0);

      if (!filePath) {
        wx.showToast({ title: '录音无效', icon: 'none' });
        return;
      }

      // 录音过短直接提示，不发送，避免识别为空
      if ((duration || 0) < 1000) {
        wx.showToast({ title: '录音太短，请重试', icon: 'none' });
        return;
      }
      
      // 直接处理录音发送，移除确认弹窗
      const app = getApp();
      const currentUser = get(app, 'globalData.currentUser', '');
      const userId = app.globalData.openid || (typeof currentUser === 'object' ? (currentUser.openid || currentUser.user_id || '') : (currentUser || ''));
      if (!userId) { wx.showToast({ title: '未登录，无法发送语音', icon: 'none' }); return; }

      const fsm = wx.getFileSystemManager();
      // 统一以 wav 发送，若不是 wav 也按原后缀传递
      let audioFormat = (filePath.split('.').pop() || 'wav').toLowerCase();
      if (!['wav','pcm','amr','m4a'].includes(audioFormat)) { audioFormat = 'wav'; }

      // 直接插入玩家语音气泡
      try {
        const characterId = get(app, 'globalData.currentCharacterId', '');
        const msgs = getMessagesFor(characterId);
        const voiceMsg = {
          id: Date.now() + '_player_voice',
          type: 'player',
          msgType: 'voice',
          voiceUrl: filePath,
          duration: Math.max(1, Math.round((duration || 0) / 1000)),
          content: ''
        };
        const newMsgs = [...msgs, voiceMsg];
        setMessagesFor(characterId, newMsgs);
        this.setData({ messages: newMsgs, lastMessageDomId: 'msg_' + voiceMsg.id });
        this.scrollToBottom();
      } catch(_) {}

      // 小文件拦截（<4KB 可能为空/静音）
      try {
        fsm.statSync && (function(){ const st = fsm.statSync(filePath); if (st && st.size < 4096) { wx.showToast({ title: '录音太短或无效', icon: 'none' }); throw new Error('file too small'); } })();
      } catch (e) { if ((e && e.message) === 'file too small') return; }

      fsm.readFile({
            filePath,
            encoding: 'base64',
            success: (rf) => {
              const audioBase64 = rf.data || '';
              if (!audioBase64 || audioBase64.length < 1024) { wx.showToast({ title: '音频数据过小', icon: 'none' }); return; }
              
              // 调试日志：检查音频数据
              try { 
                console.log('语音数据准备发送:', {
                  format: audioFormat,
                  base64Length: audioBase64.length,
                  sampleRate: 16000,
                  userId: userId,
                  first100Chars: audioBase64.slice(0, 100)
                }); 
              } catch(_) {}

              const that = this; // 保存 this 引用
              // 插入 AI 占位消息
              const app2 = getApp();
              const characterId = get(app2, 'globalData.currentCharacterId', '');
              const msgs = getMessagesFor(characterId);
              const aiPlaceholder = { id: Date.now() + '_ai', type: 'ai', content: '请等待...', showText: false, waiting: true };
              const newMessages = [...msgs, aiPlaceholder];
              setMessagesFor(characterId, newMessages);
              that.setData({ messages: newMessages, lastMessageDomId: 'msg_' + aiPlaceholder.id });
              const aiIndex = newMessages.length - 1;
              let streamFullText = ''; // 用于累积流式文本，定义在更外层作用域

              // 发起语音流式请求
              // 根据接口文档，只发送必需参数：user_id, audio_data, audio_format, sample_rate
              const reqTask = wx.request({
                url: `${BASE_URL}/api/send-voice-stream`,
                method: 'POST',
                header: { 'Content-Type': 'application/json', 'Accept': 'text/event-stream' },
                enableChunked: true,
                responseType: 'arraybuffer', // 使用 arraybuffer 确保能正确处理流式数据
                data: {
                  user_id: userId,
                  audio_data: audioBase64,
                  audio_format: audioFormat, // wav/pcm/amr/m4a
                  sample_rate: 16000 // 16kHz采样率
                  // 移除多余的参数，严格按照接口文档
                },
                success: (res) => {
                  try {
                    if (res.statusCode && res.statusCode !== 200) {
                      wx.showToast({ title: `语音服务异常(${res.statusCode})`, icon: 'none' });
                      return;
                    }
                    // success 回调通常只在非流式场景或网关缓冲时触发
                    // 流式数据主要在 onChunkReceived 中处理，这里仅做兜底
                    const text = (typeof res.data === 'string') ? res.data : decodeBufferToText(res.data || new ArrayBuffer(0));
                    try { console.log('语音 success 回调，statusCode:', res.statusCode, '数据长度:', text.length, '前200字符:', text.slice(0, 200)); } catch(_) {}
                    
                    // 如果 success 回调有数据，说明可能是一次性返回（非流式），需要处理
                    if (text && text.length > 0) {
                      try { console.log('success 回调有数据，开始解析'); } catch(_) {}
                      
                      // 如果是一次性返回的数据，也需要处理
                      const lines = text.split(/\r?\n/);
                      for (const line of lines) {
                        const t = String(line || '').trim();
                        if (!t || !t.startsWith('data:')) continue;
                        
                        const jsonStr = t.slice(5).trim();
                        try {
                          const payload = JSON.parse(jsonStr);
                          if (payload.chunk) {
                            streamFullText += String(payload.chunk || '');
                            const updated = [...(that.data.messages || [])];
                            if (updated[aiIndex]) {
                              updated[aiIndex].content = streamFullText;
                              updated[aiIndex].waiting = false;
                            }
                            that.setData({ messages: updated });
                            setMessagesFor(characterId, updated);
                            try { console.log('语音识别 chunk(success):', payload.chunk, '累计:', streamFullText); } catch(_) {}
                          } else if (payload.complete) {
                            that.uploadingVoice = false;
                            const updated = [...(that.data.messages || [])];
                            if (updated[aiIndex]) {
                              updated[aiIndex].content = streamFullText || '';
                              updated[aiIndex].waiting = false;
                            }
                            that.setData({ messages: updated });
                            setMessagesFor(characterId, updated);
                            try { console.log('语音识别完成(success)，最终文本:', streamFullText); } catch(_) {}
                            that.scrollToBottom();
                          } else if (payload.type === 'clue_detected' && payload.clue) {
                            try {
                              const clue = payload.clue;
                              
                              // 获取当前对话的NPC ID
                              const app = getApp();
                              const currentCharacterId = get(app, 'globalData.currentCharacterId', '');
                              
                              // 先获取characterName，优先根据名称判断（因为characterId可能是中文或英文）
                              const characters = app.globalData.characters || [];
                              const currentCharacter = characters.find(c => c.id === currentCharacterId);
                              const characterName = currentCharacter ? currentCharacter.name : currentCharacterId;
                              
                              // 根据characterName判断类型（最可靠，支持中文）
                              let evidenceType = null;
                              if (characterName === '维多利亚' || characterName.includes('维多利亚')) {
                                evidenceType = 'transcript';
                              } else if (characterName === '伊莎贝拉' || characterName.includes('伊莎贝拉')) {
                                evidenceType = 'document';
                              } else if (characterName === '塞巴斯蒂安' || characterName.includes('塞巴斯蒂安')) {
                                evidenceType = 'physical';
                              } else {
                                // 如果名称判断失败，尝试用characterId判断（可能是英文ID）
                                const charIdLower = String(currentCharacterId || '').toLowerCase().trim();
                                if (charIdLower === 'victoria' || charIdLower.includes('victoria')) {
                                  evidenceType = 'transcript';
                                } else if (charIdLower === 'isabella' || charIdLower.includes('isabella')) {
                                  evidenceType = 'document';
                                } else if (charIdLower === 'sebastian' || charIdLower.includes('sebastian')) {
                                  evidenceType = 'physical';
                                }
                              }
                              
                              // 如果还是无法判断，使用源信息作为备用
                              if (!evidenceType) {
                                try { console.warn('[警告] 无法判断线索类型，currentCharacterId:', currentCharacterId, 'characterName:', characterName, '使用备用逻辑'); } catch(_) {}
                                // 从source信息判断
                                const sourceLower = (clue.role_key || clue.character_id || '').toLowerCase();
                                if (sourceLower.includes('victoria') || sourceLower.includes('维多利亚')) {
                                  evidenceType = 'transcript';
                                } else if (sourceLower.includes('isabella') || sourceLower.includes('伊莎贝拉')) {
                                  evidenceType = 'document';
                                } else if (sourceLower.includes('sebastian') || sourceLower.includes('塞巴斯蒂安')) {
                                  evidenceType = 'physical';
                                } else {
                                  // 最后才用默认值，但记录警告
                                  evidenceType = 'physical';
                                  try { console.warn('[警告] 使用默认类型physical，currentCharacterId:', currentCharacterId, 'characterName:', characterName); } catch(_) {}
                                }
                              }
                              
                              // 调试日志 - 强制输出所有关键信息
                              try { 
                                console.log('========== 线索类型判断 voice success ==========');
                                console.log('currentCharacterId:', currentCharacterId);
                                console.log('characterName:', characterName);
                                console.log('evidenceType:', evidenceType);
                                console.log('线索内容:', clue.content?.substring(0, 30));
                                console.log('================================================');
                              } catch(_) {}
                              
                              // 创建线索对象
                              const evidenceItem = {
                                id: clue.clue_id || `clue_${Date.now()}`,
                                name: clue.content || '线索',
                                type: evidenceType,
                                description: clue.content || '',
                                source: `来自：${characterName}`,
                                isNew: clue.is_new !== false,
                                level: clue.level || 1,
                                relevance: clue.relevance || '一般',
                                relatedCharacters: currentCharacterId ? [currentCharacterId] : [],
                                clueData: clue
                              };
                              
                              // 添加到证物列表（避免重复）
                              if (!app.globalData.evidence) {
                                app.globalData.evidence = [];
                              }
                              const existingIndex = app.globalData.evidence.findIndex(e => e.id === evidenceItem.id);
                              if (existingIndex >= 0) {
                                app.globalData.evidence[existingIndex] = evidenceItem;
                              } else {
                                app.globalData.evidence.push(evidenceItem);
                              }
                              
                              // 自动保存线索到当前存档
                              saveEvidenceToCurrentSave();
                              
                              try { wx.showToast({ title: '恭喜你，发现了一条线索', icon: 'success', duration: 2000 }); } catch(_) {}
                            } catch (e) {
                              try { console.error('处理线索失败:', e); } catch(_) {}
                            }
                          } else if (payload.error) {
                            that.uploadingVoice = false;
                            const errorMsg = String(payload.error || '语音识别失败');
                            const updated = [...(that.data.messages || [])];
                            if (updated[aiIndex]) {
                              if (errorMsg.includes('识别结果为空') || errorMsg.includes('结果为空')) {
                                updated[aiIndex].content = '抱歉，未能识别您的声音内容，请重新录音或说话更清楚一些。';
                              } else {
                                updated[aiIndex].content = '抱歉，语音识别遇到问题：' + errorMsg;
                              }
                              updated[aiIndex].waiting = false;
                            }
                            that.setData({ messages: updated });
                            setMessagesFor(characterId, updated);
                            wx.showToast({ title: errorMsg, icon: 'none', duration: 2000 });
                            that.scrollToBottom();
                          }
                        } catch(_) {}
                      }
                    }
                  } catch (e) {
                    try { console.error('处理语音 success 回调失败:', e); } catch(_) {}
                  }
                },
                fail: (err) => {
                  wx.showToast({ title: '语音发送失败', icon: 'none' });
                }
              });

              // 监听响应头
              if (reqTask && typeof reqTask.onHeadersReceived === 'function') {
                try {
                  reqTask.onHeadersReceived((h) => {
                    const ct = (h && (h['content-type'] || h['Content-Type'])) || '';
                    if (ct && ct.indexOf('text/event-stream') < 0) {
                      try { console.warn('非SSE返回 content-type=', ct); } catch(_) {}
                    }
                  });
                } catch(_) {}
              }

              // 超时兜底：10s无数据提示
              let __streamTimer = setTimeout(() => { try { wx.showToast({ title: '语音服务超时', icon: 'none' }); } catch(_) {} }, 10000);

              // 分块接收
              if (reqTask && typeof reqTask.onChunkReceived === 'function') {
                let buffer = '';
                reqTask.onChunkReceived((chunk) => {
                  try {
                    try { console.log('收到语音分块，数据类型:', typeof chunk.data, '长度:', chunk.data ? (chunk.data.byteLength || chunk.data.length || 0) : 0); } catch(_) {}
                    
                    const text = (typeof chunk.data === 'string') ? chunk.data : decodeBufferToText(chunk.data);
                    if (!text || text.trim() === '') return; // 跳过空数据
                    
                    buffer += text;
                    try { console.log('分块原始文本:', text, '缓冲区长度:', buffer.length); } catch(_) {}
                    
                    // 按行分割，处理完整行
                    const lines = buffer.split(/\r?\n/);
                    // 保留最后可能不完整的行
                    buffer = lines.pop() || '';
                    
                    for (const line of lines) {
                      const t = String(line || '').trim();
                      if (!t) continue;
                      
                      try { console.log('处理行:', t.slice(0, 100)); } catch(_) {}
                      
                      // 提取 data: 后的内容
                      let jsonStr = '';
                      if (t.startsWith('data:')) {
                        jsonStr = t.slice(5).trim();
                      } else {
                        // 兼容没有 data: 前缀的情况
                        jsonStr = t;
                      }
                      
                      if (!jsonStr) continue;
                      
                      try {
                        const payload = JSON.parse(jsonStr);
                        try { console.log('解析成功，payload:', JSON.stringify(payload).slice(0, 200)); } catch(_) {}
                        
                        // 处理文本片段
                        if (payload.chunk) {
                          const chunkText = String(payload.chunk || '');
                          streamFullText += chunkText;
                          const updated = [...(that.data.messages || [])];
                          if (updated[aiIndex]) {
                            updated[aiIndex].content = streamFullText;
                            updated[aiIndex].waiting = false;
                          }
                          that.setData({ messages: updated });
                          setMessagesFor(characterId, updated);
                          try { console.log('语音识别 chunk:', chunkText, '累计:', streamFullText); } catch(_) {}
                        }
                        
                        // 处理完成信号
                        if (payload.complete) {
                          that.uploadingVoice = false;
                          const updated = [...(that.data.messages || [])];
                          if (updated[aiIndex]) {
                            updated[aiIndex].content = streamFullText || '';
                            updated[aiIndex].waiting = false;
                          }
                          that.setData({ messages: updated });
                          setMessagesFor(characterId, updated);
                          
                          try { console.log('语音识别完成，最终文本长度:', streamFullText.length, '内容:', streamFullText); } catch(_) {}
                          
                          // 如果完成时文本仍为空，才提示
                          if (!streamFullText || streamFullText.trim() === '') {
                            setTimeout(() => {
                              const checkMsgs = that.data.messages || [];
                              if (checkMsgs[aiIndex] && (!checkMsgs[aiIndex].content || checkMsgs[aiIndex].content.trim() === '')) {
                                wx.showToast({ title: '语音识别结果为空', icon: 'none', duration: 2000 });
                              }
                            }, 500);
                          }
                          
                          that.scrollToBottom();
                        }
                        
                        // 处理错误
                        if (payload.error) {
                          that.uploadingVoice = false;
                          const errorMsg = String(payload.error || '语音识别失败');
                          const updated = [...(that.data.messages || [])];
                          if (updated[aiIndex]) {
                            // 根据错误类型显示不同的提示
                            if (errorMsg.includes('识别结果为空') || errorMsg.includes('结果为空')) {
                              updated[aiIndex].content = '抱歉，未能识别您的声音内容，请重新录音或说话更清楚一些。';
                            } else if (errorMsg.includes('识别失败') || errorMsg.includes('失败')) {
                              updated[aiIndex].content = '语音识别失败，请检查网络连接或稍后重试。';
                            } else {
                              updated[aiIndex].content = '抱歉，语音识别遇到问题：' + errorMsg;
                            }
                            updated[aiIndex].waiting = false;
                          }
                          that.setData({ messages: updated });
                          setMessagesFor(characterId, updated);
                          wx.showToast({ title: errorMsg, icon: 'none', duration: 2000 });
                          try { console.error('语音识别错误:', payload.error); } catch(_) {}
                          that.scrollToBottom();
                        }
                        
                        // 处理线索检测
                        if (payload.type === 'clue_detected' && payload.clue) {
                          try {
                            const clue = payload.clue;
                            
                            // 获取当前对话的NPC ID
                            const app = getApp();
                            const currentCharacterId = get(app, 'globalData.currentCharacterId', '');
                            
                            // 先获取characterName，优先根据名称判断（因为characterId可能是中文或英文）
                            const characters = app.globalData.characters || [];
                            const currentCharacter = characters.find(c => c.id === currentCharacterId);
                            const characterName = currentCharacter ? currentCharacter.name : currentCharacterId;
                            
                            // 根据characterName判断类型（最可靠，支持中文）
                            let evidenceType = null;
                            if (characterName === '维多利亚' || characterName.includes('维多利亚')) {
                              evidenceType = 'transcript';
                            } else if (characterName === '伊莎贝拉' || characterName.includes('伊莎贝拉')) {
                              evidenceType = 'document';
                            } else if (characterName === '塞巴斯蒂安' || characterName.includes('塞巴斯蒂安')) {
                              evidenceType = 'physical';
                            } else {
                              // 如果名称判断失败，尝试用characterId判断（可能是英文ID）
                              const charIdLower = String(currentCharacterId || '').toLowerCase().trim();
                              if (charIdLower === 'victoria' || charIdLower.includes('victoria')) {
                                evidenceType = 'transcript';
                              } else if (charIdLower === 'isabella' || charIdLower.includes('isabella')) {
                                evidenceType = 'document';
                              } else if (charIdLower === 'sebastian' || charIdLower.includes('sebastian')) {
                                evidenceType = 'physical';
                              }
                            }
                            
                            // 如果还是无法判断，使用源信息作为备用
                            if (!evidenceType) {
                              try { console.warn('[警告] 无法判断线索类型，currentCharacterId:', currentCharacterId, 'characterName:', characterName, '使用备用逻辑'); } catch(_) {}
                              // 从source信息判断
                              const sourceLower = (clue.role_key || clue.character_id || '').toLowerCase();
                              if (sourceLower.includes('victoria') || sourceLower.includes('维多利亚')) {
                                evidenceType = 'transcript';
                              } else if (sourceLower.includes('isabella') || sourceLower.includes('伊莎贝拉')) {
                                evidenceType = 'document';
                              } else if (sourceLower.includes('sebastian') || sourceLower.includes('塞巴斯蒂安')) {
                                evidenceType = 'physical';
                              } else {
                                // 最后才用默认值，但记录警告
                                evidenceType = 'physical';
                                try { console.warn('[警告] 使用默认类型physical，currentCharacterId:', currentCharacterId, 'characterName:', characterName); } catch(_) {}
                              }
                            }
                            
                            // 调试日志 - 强制输出所有关键信息
                            try { 
                              console.log('========== 线索类型判断 voice chunk ==========');
                              console.log('currentCharacterId:', currentCharacterId);
                              console.log('characterName:', characterName);
                              console.log('evidenceType:', evidenceType);
                              console.log('线索内容:', clue.content?.substring(0, 30));
                              console.log('===============================================');
                            } catch(_) {}
                            
                            // 创建线索对象
                            const evidenceItem = {
                              id: clue.clue_id || `clue_${Date.now()}`,
                              name: clue.content || '线索',
                              type: evidenceType,
                              description: clue.content || '',
                              source: `来自：${characterName}`,
                              isNew: clue.is_new !== false,
                              level: clue.level || 1,
                              relevance: clue.relevance || '一般',
                              relatedCharacters: currentCharacterId ? [currentCharacterId] : [],
                              clueData: clue
                            };
                            
                            // 添加到证物列表（避免重复）
                            if (!app.globalData.evidence) {
                              app.globalData.evidence = [];
                            }
                            const existingIndex = app.globalData.evidence.findIndex(e => e.id === evidenceItem.id);
                            if (existingIndex >= 0) {
                              app.globalData.evidence[existingIndex] = evidenceItem;
                            } else {
                              app.globalData.evidence.push(evidenceItem);
                            }
                            
                            try { wx.showToast({ title: '恭喜你，发现了一条线索', icon: 'success', duration: 2000 }); } catch(_) {}
                          } catch (e) {
                            try { console.error('处理线索失败:', e); } catch(_) {}
                          }
                        }
                        
                        // 处理语音音频
                        if (payload.type === 'voice_audio' && payload.voice) {
                          writeVoiceToTemp(payload.voice, (filePath) => {
                            try {
                              const updated = [...(that.data.messages || [])];
                              if (updated[aiIndex]) {
                                updated[aiIndex].voicePath = filePath;
                                updated[aiIndex].progress = 0;
                                updated[aiIndex].playing = false;
                                updated[aiIndex].currentTime = 0;
                              }
                              that.setData({ messages: updated });
                              setMessagesFor(characterId, updated);
                              try { console.log('收到AI语音文件:', filePath); } catch(_) {}
                            } catch(_) {}
                          });
                        }
                      } catch (e) {
                        try { 
                          console.warn('解析语音响应失败，行内容:', jsonStr.slice(0, 100), '错误:', e.message); 
                        } catch(_) {}
                      }
                    }
                  } catch (e) {
                    try { console.error('处理语音分块失败:', e.message, e.stack); } catch(_) {}
                  }
                });
              }

            },
            fail: () => {
              wx.showToast({ title: '读取音频失败', icon: 'none' });
            }
      });
    });

    this.recorderManager.onError(() => {
      wx.showToast({ title: '录音失败', icon: 'none' });
    });
  },

  onVoiceTouchStart() {
    if (!this.recorderManager) this.recorderManager = wx.getRecorderManager();

    // 尝试授权（失败不拦截）
    try {
      wx.authorize && wx.authorize({ scope: 'scope.record' });
    } catch (_) {}

    this.recorderManager.start({
      duration: 60000,
      sampleRate: 16000,
      numberOfChannels: 1,
      format: 'wav'
    });
  },

  onVoiceTouchEnd() {
    this.recorderManager && this.recorderManager.stop();
  },

  playVoice(e) {
    const url = get(e, 'currentTarget.dataset.url', '');
    const messageId = get(e, 'currentTarget.dataset.id', '');
    if (!url) {
      wx.showToast({ title: '语音地址缺失', icon: 'none' });
      return;
    }

    try {
      // 获取当前消息的索引
      const msgs = Array.isArray(this.data.messages) ? this.data.messages.slice() : [];
      const idx = messageId ? msgs.findIndex(m => m && m.id === messageId) : -1;
      
      // 停止之前播放的AI语音
      if (this.aiAudio && this.playingMessageId) {
        try { 
          this.aiAudio.stop(); 
          const messages = this.data.messages.slice();
          const i = messages.findIndex(m => m && m.id === this.playingMessageId);
          if (i >= 0) {
            messages[i].playing = false;
            this.setData({ messages });
          }
          this.playingMessageId = '';
        } catch(_) {}
      }

      // 单例播放器
      if (!this.audioCtx) {
        this.audioCtx = wx.createInnerAudioContext();
        this.audioCtx.obeyMuteSwitch = true;
        this.audioCtx.autoplay = false;
        
        // 监听播放结束
        this.audioCtx.onStop(() => {
          try {
            if (idx >= 0) {
              const messages = this.data.messages.slice();
              messages[idx].playing = false;
              this.setData({ messages });
              setMessagesFor(getApp().globalData.currentCharacterId, messages);
            }
            this.playerPlayingId = '';
          } catch (_) {}
        });
        
        this.audioCtx.onEnded(() => {
          try {
            if (idx >= 0) {
              const messages = this.data.messages.slice();
              messages[idx].playing = false;
              this.setData({ messages });
              setMessagesFor(getApp().globalData.currentCharacterId, messages);
            }
            this.playerPlayingId = '';
          } catch (_) {}
        });
        
        this.audioCtx.onError(() => {
          try { 
            wx.showToast({ title: '播放失败', icon: 'none' });
            if (idx >= 0) {
              const messages = this.data.messages.slice();
              messages[idx].playing = false;
              this.setData({ messages });
            }
            this.playerPlayingId = '';
          } catch(_) {}
        });
      }
      
      // 如果正在播放同一条语音，则停止
      if (this.playerPlayingId === messageId && idx >= 0 && msgs[idx].playing) {
        this.audioCtx.pause();
        const messages = this.data.messages.slice();
        messages[idx].playing = false;
        this.setData({ messages });
        setMessagesFor(getApp().globalData.currentCharacterId, messages);
        this.playerPlayingId = '';
        return;
      }
      
      // 播放新语音
      this.playerPlayingId = messageId;
      this.audioCtx.src = url;
      this.audioCtx.seek && this.audioCtx.seek(0);
      this.audioCtx.play();
      
      // 更新播放状态
      if (idx >= 0) {
        const messages = this.data.messages.slice();
        messages[idx].playing = true;
        this.setData({ messages });
        setMessagesFor(getApp().globalData.currentCharacterId, messages);
      }
    } catch (_) {
      wx.showToast({ title: '播放失败', icon: 'none' });
    }
  },

  // 切换AI文字展开/收起
  toggleAIText(e) {
    const id = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || '';
    if (!id) return;
    const messages = Array.isArray(this.data.messages) ? this.data.messages.slice() : [];
    const idx = messages.findIndex(m => m && m.id === id);
    if (idx < 0) return;
    const target = messages[idx] || {};
    if (!target.content) { try { wx.showToast({ title: '暂无文字内容', icon: 'none' }); } catch(_) {} return; }
    messages[idx].showText = !messages[idx].showText;
    this.setData({ messages });
    try { setMessagesFor(getApp().globalData.currentCharacterId, messages); } catch(_) {}
  },

  // 播放 AI 语音：基于消息上的 voicePath，带进度与状态
  onPlayAIVoice(e) {
    const id = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || '';
    if (!id) return;
    const msgs = Array.isArray(this.data.messages) ? this.data.messages.slice() : [];
    const idx = msgs.findIndex(m => m && m.id === id);
    if (idx < 0) return;
    const target = msgs[idx];
    if (!target.voicePath) return;

    // 单例播放器
    if (!this.aiAudio) {
      try {
        this.aiAudio = wx.createInnerAudioContext();
        this.aiAudio.obeyMuteSwitch = true;
        this.aiAudio.autoplay = false;
        this.aiAudio.loop = false;
        this.aiAudio.startTime = 0;
        this.aiAudio.onStop && this.aiAudio.onStop(() => {
          try {
            const messages = this.data.messages.slice();
            const i = messages.findIndex(m => m && m.id === this.playingMessageId);
            if (i >= 0) {
              messages[i].playing = false;
              this.setData({ messages });
              setMessagesFor(getApp().globalData.currentCharacterId, messages);
            }
            this.playingMessageId = '';
          } catch (_) {}
        });
        this.aiAudio.onTimeUpdate(() => {
          try {
            const duration = Math.max(this.aiAudio.duration || 0, 0.001);
            const current = this.aiAudio.currentTime || 0;
            const progress = Math.max(0, Math.min(100, (current / duration) * 100));
            const messages = this.data.messages.slice();
            const i = messages.findIndex(m => m && m.id === this.playingMessageId);
            if (i >= 0) {
              messages[i].progress = Math.round(progress);
              messages[i].currentTime = Math.round(current);
              this.setData({ messages });
              setMessagesFor(getApp().globalData.currentCharacterId, messages);
            }
          } catch (e) {
            if (DEBUG) { try { console.warn('parse json failed:', e && e.message, 'raw=', jsonStr && jsonStr.slice(0,200)); } catch(_) {} }
          }
        });
        this.aiAudio.onEnded(() => {
          try {
            const messages = this.data.messages.slice();
            const i = messages.findIndex(m => m && m.id === this.playingMessageId);
            if (i >= 0) {
              messages[i].playing = false;
              messages[i].progress = 100;
              this.setData({ messages });
              setMessagesFor(getApp().globalData.currentCharacterId, messages);
            }
            this.playingMessageId = '';
          } catch (e) {
            if (DEBUG) { try { console.warn('parse json failed:', e && e.message, 'raw=', jsonStr && jsonStr.slice(0,200)); } catch(_) {} }
          }
          });
        this.aiAudio.onError(() => {
          try { wx.showToast({ title: '播放失败', icon: 'none' }); } catch(_) {}
        });
      } catch (_) {}
    }

    // 若已在播同一条，则暂停/停止
    if (this.playingMessageId === id && target.playing) {
      try { this.aiAudio && this.aiAudio.pause(); } catch(_) {}
      const messages = this.data.messages.slice();
      messages[idx].playing = false;
      this.setData({ messages });
      setMessagesFor(getApp().globalData.currentCharacterId, messages);
      this.playingMessageId = '';
      return;
    }

    // 切到新音频
    try {
      this.playingMessageId = id;
      if (this.playingMessageId && this.playingMessageId !== id) {
        try { this.aiAudio.stop(); } catch(_) {}
      }
      this.aiAudio.src = target.voicePath;
      this.aiAudio.seek && this.aiAudio.seek(0);
      this.aiAudio.play();
      const messages = this.data.messages.slice();
      // 停止其它播放状态
      for (let k = 0; k < messages.length; k++) {
        if (k !== idx && messages[k] && messages[k].playing) {
          messages[k].playing = false;
        }
      }
      messages[idx].playing = true;
      this.setData({ messages });
      setMessagesFor(getApp().globalData.currentCharacterId, messages);
    } catch (_) {
      try { wx.showToast({ title: '无法播放', icon: 'none' }); } catch(_) {}
    }
  }
});