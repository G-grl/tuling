// 游戏菜单页面逻辑
const app = getApp();
const BASE_URL = 'http://10.7.83.253:8082';

// 存档工具：规范化读取与写入，避免字符串/对象不一致导致的 push 报错
function normalizeSaves(raw) {
  try {  
    if (raw == null) return [];
    if (Array.isArray(raw)) return raw;
    if (typeof raw === 'string') {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    }
    return Array.isArray(raw) ? raw : [];
  } catch (e) {
    return [];
  }
}

function getSaves(username) {
  const raw = wx.getStorageSync(`saves_${username}`);
  return normalizeSaves(raw);
}

function setSaves(username, saves) {
  // 统一以对象数组形式存储，不再 JSON.stringify
  const arr = Array.isArray(saves) ? saves : [];
  wx.setStorageSync(`saves_${username}`, arr);
}

Page({
  data: {
    username: '',
    isGuest: false,
    saves: [],
    showDeleteDialog: false,
    deleteTargetId: null,
    // 新增：剧本简介弹窗
    introDialogVisible: false,
    introText: '',
    introTitle: '',
    pendingNav: '' // 关闭简介后再导航的目标：'map' 或 'dialogue'
  },

  onHideIntroDialog: function() {
    const target = this.data.pendingNav;
    this.setData({ introDialogVisible: false });
    if (target === 'map') {
      wx.switchTab({ url: '/pages/map/map' });
    } else if (target === 'dialogue') {
      wx.switchTab({ url: '/pages/dialogue/dialogue' });
    }
    this.setData({ pendingNav: '' });
  },

  onLoad: function() {
    console.log('游戏菜单页面加载');
    this.loadUserInfo();
    this.loadSaves();
  },


  // 加载用户信息（避免 [object Object]）
  loadUserInfo: function() {
    const cu = wx.getStorageSync('currentUser');
    const isGuest = wx.getStorageSync('isGuest') || false;

    let username = '';
    if (typeof cu === 'string') {
      username = cu;
    } else if (cu && typeof cu === 'object') {
      username = cu.username || cu.nickname || cu.name || cu.openid || String(cu.user_id || '');
    }

    username = String(username || '').trim();

    this.setData({
      username,
      isGuest
    });
  },


  // 一键继续（选最新存档；若无则走开始新游戏）
  onQuickContinue: function() {
    const username = this.data.username;
    if (!username) {
      wx.showToast({ title: '用户信息错误', icon: 'none' });
      return;
    }
    const saves = getSaves(username);
    if (!Array.isArray(saves) || saves.length === 0) {
      // 没有存档则创建新游戏（保留“立即开始游戏”的开发用途）
      this.onStartNewGame();
      return;
    }
    // 选择最近一次游玩的存档（按 lastPlayed 倒序）
    const sorted = [...saves].sort((a, b) => new Date(b.lastPlayed) - new Date(a.lastPlayed));
    const latest = sorted[0];
    // 复用原来的继续逻辑
    this.onContinueGame({ currentTarget: { dataset: { saveId: latest.id } } });
  },


  // 加载存档列表
  loadSaves: function() {
    const username = this.data.username;
    if (!username) return;
    const saves = getSaves(username);
    // 若历史为字符串存的，这里会被规范化为数组，并可回写一次
    setSaves(username, saves);
    this.setData({ saves });
  },


  // 开始新游戏（接入 /api/load-game）
  onStartNewGame: function() {
    const username = this.data.username;
    if (!username) {
      wx.showToast({ title: '用户信息错误', icon: 'none' });
      return;
    }

    // 1) 调后端：加载游戏剧本（必传 user_id、game_book）
    // 统一使用后端登录返回的 openid 作为用户标识，回退到 currentUser.openid 或 username
    const cu = app.globalData.currentUser || {};
    const userId = app.globalData.openid || cu.openid || String(cu.user_id || username || '');
    // 保险：去掉空格
    const userIdClean = (userId || '').toString().trim();
    // 最终传给后端的 user_id
    const finalUserId = userIdClean || String(Date.now());

    wx.showLoading({ title: '正在加载剧本...', mask: true });
    wx.request({
      url: `${BASE_URL}/api/load-game`,
      method: 'POST',
      header: { 'Content-Type': 'application/json' },
      data: {
        user_id: finalUserId,
        game_book: 'inheritance_mystery.json'
      },

      success: (res) => {
        // 兜底处理
        const ok = res && res.statusCode === 200 && res.data && res.data.success === true;
        if (!ok) {
          wx.hideLoading();
          wx.showToast({ title: '加载失败', icon: 'none' });
          return;
        }

        const data = res.data.data || {};
        // 读取并展示剧本简介（introText 可能是长文）
        if (typeof data === 'string') {
          this.setData({ introDialogVisible: true, introTitle: (res.data && res.data.script_title) || '剧本简介', introText: data });
        } else if (data && typeof data.script_content === 'string') {
          this.setData({ introDialogVisible: true, introTitle: (data.script_title || '剧本简介'), introText: data.script_content });
        }
        // 标准化角色（若返回）并覆盖全局
        if (Array.isArray(data.characters) && data.characters.length > 0) {
          const remoteChars = data.characters.map((c, idx) => ({
            id: c.role_key || `role_${idx}`,
            name: c.name || c.role_key || `角色${idx + 1}`,
            role: c.role_key || '',
            location: 'rest',
            avatar: ((c.role_key === 'victoria' || (c.name||'').includes('维多利亚')) ? '/images/victoria.png'
              : (c.role_key === 'sebastian' || (c.name||'').includes('塞巴斯蒂安')) ? '/images/sebastian.png'
              : (c.role_key === 'isabella' || (c.name||'').includes('伊莎贝拉')) ? '/images/isabella.png'
              : (c.role_key === 'judge' || (c.name||'').includes('法官') || (String(c.name||'').toLowerCase()).includes('judge')) ? '/images/judge.png'
              : '/images/map.png'),
            trust: 50,
            description: c.description || '',
            hasUnread: false,
          }));
          app.globalData.characters = remoteChars;
        }

        // 2) 创建新存档（仍然保留本地进度结构）
        // 清空上一局的对话会话与消息，确保"开始新游戏"进入全新状态
        app.globalData.messagesByCharacter = {};
        app.globalData.conversationIdByCharacter = {};
        app.globalData.currentCharacterId = null;
        app.globalData.isNewGame = true;
        // 清空本地存储中的所有消息，确保新游戏时不会显示旧消息
        try {
          wx.setStorageSync('messagesByCharacter', {});
        } catch(_) {}

        const newSaveId = `save-${Date.now()}`;
        const newSave = {
          id: newSaveId,
          userId: username,
          saveName: `调查档案 ${new Date().toLocaleDateString('zh-CN')}`,
          currentPage: 'map',
          progress: 0,
          lastPlayed: new Date(),
          gameState: {
            messages: [],
            characters: app.globalData.characters || [],
            evidence: [], // 新游戏时线索为空
            currentCharacterId: null,
          },

        };
        const saves = getSaves(username);
        saves.push(newSave);
        setSaves(username, saves);
        wx.setStorageSync('currentSaveId', newSaveId);

        wx.hideLoading();
        wx.showToast({ title: '游戏加载成功', icon: 'success' });

        // 不立即跳转。设置待跳转目标，等用户关闭简介后再跳
        this.setData({ pendingNav: 'map' });
      },
      fail: () => {
        wx.hideLoading();
        wx.showToast({ title: '网络错误', icon: 'none' });
      }
    });
  },


  // 继续游戏（缺少数据则自动加载 /api/load-game）
  onContinueGame: function(e) {
    const saveId = e.currentTarget.dataset.saveId;
    if (!saveId) return;

    // 设置当前存档ID
    wx.setStorageSync('currentSaveId', saveId);

    // 加载存档数据到全局状态
    const saves = getSaves(this.data.username);
    const save = (Array.isArray(saves) ? saves : []).find(s => s.id === saveId);
    if (!save) return;

    const hydrateFromSave = () => {
      // 强制使用本地头像（按 role_key）兜底，避免旧存档带来的空头像或外链被拦截问题
      const mapLocalAvatar = (roleOrName) => {
        const key = String(roleOrName || '').toLowerCase();
        if (key.includes('victoria') || key.includes('维多利亚')) return '/images/victoria.png';
        if (key.includes('sebastian') || key.includes('塞巴斯蒂安')) return '/images/sebastian.png';
        if (key.includes('isabella') || key.includes('伊莎贝拉')) return '/images/isabella.png';
        if (key.includes('judge') || key.includes('法官')) return '/images/judge.png';
        return '/images/map.png';
      };
      const chars = Array.isArray(save.gameState.characters) ? save.gameState.characters : [];
      app.globalData.characters = chars.map((ch) => ({
        ...ch,
        avatar: mapLocalAvatar(ch.role || ch.role_key)
      }));
      // 重要：优先恢复存档中的线索，确保继续游戏后能看到之前获得的线索
      const savedEvidence = Array.isArray(save.gameState.evidence) ? save.gameState.evidence : [];
      console.log('[恢复存档] 存档中的线索数量:', savedEvidence.length);
      if (savedEvidence.length > 0) {
        console.log('[恢复存档] 存档中的线索示例:', JSON.stringify(savedEvidence[0]).substring(0, 100));
      }
      
      app.globalData.evidence = savedEvidence;
      app.globalData.currentCharacterId = save.gameState.currentCharacterId;
      app.globalData.messagesByCharacter = save.gameState.messagesByCharacter || {};
      
      // 同步修正回存档，确保下次直接生效
      save.gameState.characters = app.globalData.characters;
      save.gameState.evidence = app.globalData.evidence; // 确保线索也被同步回存档
      setSaves(this.data.username, saves);
      
      console.log('[恢复存档] 恢复后的线索数量:', app.globalData.evidence.length);
      console.log('[恢复存档] 恢复后的线索数据:', JSON.stringify(app.globalData.evidence).substring(0, 200));
    };

    const gotoPage = () => {
      wx.showToast({ title: '游戏已加载', icon: 'success' });
      const target = (save.currentPage === 'dialogue' && save.gameState.currentCharacterId) ? 'dialogue' : 'map';
      // 若当前没有展示简介弹窗，直接跳转；否则等关闭后由 onHideIntroDialog 处理
      const showingIntro = !!this.data.introDialogVisible;
      if (!showingIntro) {
        if (target === 'map') {
          wx.switchTab({ url: '/pages/map/map' });
        } else {
          wx.switchTab({ url: '/pages/dialogue/dialogue' });
        }
        this.setData({ pendingNav: '' });
      } else {
        this.setData({ pendingNav: target });
      }
    };

    // 情况1：存档里已有角色数据，直接恢复
    if (Array.isArray(save.gameState.characters) && save.gameState.characters.length > 0) {
      hydrateFromSave();
      
      // 重要：在恢复存档后，确保证物数据已经恢复
      try { 
        console.log('[继续游戏-情况1] 恢复后的线索数量:', app.globalData.evidence?.length || 0);
        if (app.globalData.evidence && app.globalData.evidence.length > 0) {
          console.log('[继续游戏-情况1] 恢复后的线索数据:', JSON.stringify(app.globalData.evidence).substring(0, 200));
        }
      } catch(_) {}
      
      gotoPage();
      return;
    }

    // 情况2：存档缺少角色数据，自动调用 /api/load-game 后再恢复
    // 继续游戏也使用后端登录返回的 openid 或 currentUser.openid
    const cu2 = app.globalData.currentUser || {};
    const userId2 = app.globalData.openid || cu2.openid || String(cu2.user_id || this.data.username || '');
    const finalUserId2 = (userId2 || '').toString().trim() || String(Date.now());

    wx.showLoading({ title: '正在加载剧本...', mask: true });
    wx.request({
      url: `${BASE_URL}/load-game`,
      method: 'POST',
      header: { 'Content-Type': 'application/json' },
      data: { user_id: finalUserId2, game_book: 'inheritance_mystery.json' },
      success: (res) => {
        const ok = res && res.statusCode === 200 && res.data && res.data.success === true;
        if (ok) {
          const data = res.data.data || {};
          // 读取 intro（字符串或 data.intro）
          if (typeof data === 'string') {
            this.setData({ introDialogVisible: true, introTitle: (res.data && res.data.script_title) || '剧本简介', introText: data });
          } else if (data && typeof data.script_content === 'string') {
            this.setData({ introDialogVisible: true, introTitle: (data.script_title || '剧本简介'), introText: data.script_content });
          }
          if (Array.isArray(data.characters) && data.characters.length > 0) {
            const remoteChars = data.characters.map((c, idx) => ({
              id: c.role_key || `role_${idx}`,
              name: c.name || c.role_key || `角色${idx + 1}`,
              role: c.role_key || '',
              location: 'rest',
              avatar: ((c.role_key === 'victoria' || (c.name||'').includes('维多利亚')) ? '/images/victoria.png'
              : (c.role_key === 'sebastian' || (c.name||'').includes('塞巴斯蒂安')) ? '/images/sebastian.png'
              : (c.role_key === 'isabella' || (c.name||'').includes('伊莎贝拉')) ? '/images/isabella.png'
              : (c.role_key === 'judge' || (c.name||'').includes('法官') || (String(c.name||'').toLowerCase()).includes('judge')) ? '/images/judge.png'
              : '/images/map.png'),
              trust: 50,
              description: c.description || '',
              hasUnread: false,
            }));
            app.globalData.characters = remoteChars;
            save.gameState.characters = app.globalData.characters;
            
            // 重要：在调用 /api/load-game 后，先恢复存档中的线索，不要被覆盖
            // 如果存档中已有线索，则恢复存档中的线索；否则保持当前线索（可能是空的）
            if (Array.isArray(save.gameState.evidence) && save.gameState.evidence.length > 0) {
              app.globalData.evidence = save.gameState.evidence;
              try { console.log('[继续游戏] 从存档恢复线索，数量:', app.globalData.evidence.length); } catch(_) {}
            } else {
              // 如果存档中没有线索，但全局数据中有线索（可能是本次会话获取的），则保存到存档
              if (Array.isArray(app.globalData.evidence) && app.globalData.evidence.length > 0) {
                save.gameState.evidence = app.globalData.evidence;
                try { console.log('[继续游戏] 保存当前线索到存档，数量:', app.globalData.evidence.length); } catch(_) {}
              } else {
                save.gameState.evidence = [];
              }
            }
            
            setSaves(this.data.username, saves);
          }
        }
        wx.hideLoading();
        hydrateFromSave();
        
        // 重要：在恢复存档后，确保证物数据已经恢复
        try { 
          console.log('[继续游戏] 恢复后的线索数量:', app.globalData.evidence?.length || 0);
          console.log('[继续游戏] 恢复后的线索数据:', JSON.stringify(app.globalData.evidence || []).substring(0, 200));
        } catch(_) {}
        
        gotoPage();
      },

      fail: () => {
        wx.hideLoading();
        // 即使网络失败，也尽力进入页面（可能为空列表，但不阻塞流程）
        hydrateFromSave();
        gotoPage();
      }
    });
  },


  // 显示删除确认对话框
  onShowDeleteDialog: function(e) {
    const saveId = e.currentTarget.dataset.saveId;
    this.setData({
      showDeleteDialog: true,
      deleteTargetId: saveId
    });
  },


  // 隐藏删除确认对话框
  onHideDeleteDialog: function() {
    this.setData({
      showDeleteDialog: false,
      deleteTargetId: null
    });
  },


  // 确认删除存档
  onConfirmDelete: function() {
    const { deleteTargetId, username } = this.data;
    if (!deleteTargetId || !username) return;

    // 从本地存储中删除存档（规范为对象数组）
    const saves = getSaves(username);
    const updatedSaves = (Array.isArray(saves) ? saves : []).filter(s => s.id !== deleteTargetId);
    setSaves(username, updatedSaves);

    // 更新页面数据
    this.setData({
      saves: updatedSaves,
      showDeleteDialog: false,
      deleteTargetId: null
    });

    wx.showToast({
      title: '存档已删除',
      icon: 'success'
    });
  },


  // 登出
  onLogout: function() {
    wx.showModal({
      title: '确认登出',
      content: '确定要登出吗？',
      success: (res) => {
        if (res.confirm) {
          // 清除用户数据
          wx.removeStorageSync('currentUser');
          wx.removeStorageSync('isGuest');
          wx.removeStorageSync('currentSaveId');
          
          // 跳转到首页
          wx.redirectTo({
            url: '/pages/home/home'
          });
        }
      }
    });
  },


  // 格式化日期
  formatDate: function(date) {
    const d = new Date(date);
    return d.toLocaleString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
});
