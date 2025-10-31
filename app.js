// 沉浸式侦探游戏 - 微信小程序
App({
  globalData: {
    // 游戏状态
    currentPage: 'map',
    currentCharacterId: null,
    // 按角色划分的消息存储：{ [characterId]: Message[] }
    messagesByCharacter: {},
    characters: [],
    evidence: [],
    relationships: [],
    // 可编辑配置：通过这里控制启用的 NPC 列表等
      settings: {
        // 仅保留三个 NPC：在这里调整即可（增强可编辑性）
        enabledCharacterIds: ['isabella', 'sebastian', 'victoria', 'judge']
      },
    
    // 游戏数据
    gameData: {
      characters: [
        {
          id: 'isabella',
          name: '伊莎贝拉',
          age: 32,
          role: '工程师',
          location: 'rest',
          avatar: '/images/isabella.png',
          trust: 50,
          description: '负责避难所的机械维护和电力系统',
          hasUnread: true,
        },
        {
          id: 'sebastian',
          name: '塞巴斯蒂安',
          age: 38,
          role: '前商人',
          location: 'lab',
          avatar: '/images/sebastian.png',
          trust: 30,
          description: '埃莉诺的儿子，末世前经营贸易公司',
          hasUnread: false,
        },
        {
          id: 'victoria',
          name: '维多利亚',
          age: 35,
          role: '医生',
          location: 'medical',
          avatar: '/images/victoria.png',
          trust: 65,
          description: '埃莉诺的女儿，避难所的首席医生',
          hasUnread: true,
        },
        {
          id: 'judge',
          name: '法官',
          age: 48,
          role: '法官',
          location: 'security',
          avatar: '/images/judge.png',
          trust: 50,
          description: '临时受邀协助调查的法务专家',
          hasUnread: true,
        }
      ],
      evidence: [], // 线索只从NPC对话中获得，不再存储初始数据
      relationships: [
        { from: 'sebastian', to: 'victoria', type: '姐弟' },
        { from: 'victoria', to: 'sebastian', type: '姐弟' },
        { from: 'sebastian', to: 'lena', type: '怀疑' },
        { from: 'victoria', to: 'samuel', type: '同事' },
        { from: 'samuel', to: 'victoria', type: '同事' },
        { from: 'beatrice', to: 'lena', type: '朋友' },
        { from: 'lena', to: 'beatrice', type: '朋友' },
        { from: 'victoria', to: 'sebastian', type: '怀疑' },
      ],
      locations: [
        { id: 'rest', name: '休息区', x: 20, y: 30 },
        { id: 'lab', name: '实验室', x: 60, y: 25 },
        { id: 'medical', name: '医疗站', x: 50, y: 60 },
        { id: 'greenhouse', name: '温室', x: 80, y: 50 },
        { id: 'security', name: '安保中心', x: 30, y: 70 },
      ]
    }
  },

  onLaunch: function() {
    console.log('沉浸式侦探游戏启动');
    
    // 检查登录状态
    this.checkAuthStatus();
    
    // 初始化游戏数据（根据 settings 过滤，只保留需要的 NPC）
    const enabled = new Set(this.globalData.settings.enabledCharacterIds || []);

    // 角色：按 ID 过滤
    const allCharacters = this.globalData.gameData.characters || [];
    const enabledCharacters = allCharacters.filter(c => enabled.has(c.id));
    // 强制使用本地头像（不依赖外链或后端头像）
    const toLocalAvatar = (c) => {
      const id = (c.id || '').toLowerCase();
      const name = (c.name || '').toLowerCase();
      if (id === 'victoria' || name.includes('维多利亚')) return '/images/victoria.png';
      if (id === 'sebastian' || name.includes('塞巴斯蒂安')) return '/images/sebastian.png';
      if (id === 'isabella' || name.includes('伊莎贝拉')) return '/images/isabella.png';
      if (id === 'judge' || name.includes('法官') || name.includes('judge')) return '/images/judge.png';
      return '/images/map.png';
    };
    this.globalData.characters = enabledCharacters.map(c => ({
      ...c,
      avatar: toLocalAvatar(c)
    }));

    // 证物：只在首次启动时初始化，如果已经有线索数据（从存档恢复），则不覆盖
    // 线索应该从存档中恢复，而不是从 gameData 初始化
    if (!Array.isArray(this.globalData.evidence) || this.globalData.evidence.length === 0) {
      const allEvidence = this.globalData.gameData.evidence || [];
      this.globalData.evidence = allEvidence.map(e => ({
        ...e,
        relatedCharacters: (e.relatedCharacters || []).filter(cid => enabled.has(cid))
      }));
    } else {
      // 如果已有线索，只过滤 relatedCharacters
      this.globalData.evidence = this.globalData.evidence.map(e => ({
        ...e,
        relatedCharacters: (e.relatedCharacters || []).filter(cid => enabled.has(cid))
      }));
    }

    // 关系：仅保留两端都在启用 NPC 内的关系
    const allRelations = this.globalData.gameData.relationships || [];
    this.globalData.relationships = allRelations.filter(r => enabled.has(r.from) && enabled.has(r.to));
    
    // 为每个角色初始化独立会话存储，首次进入可放置系统提示
    this.globalData.characters.forEach((c) => {
      if (!this.globalData.messagesByCharacter[c.id]) {
        this.globalData.messagesByCharacter[c.id] = [
          {
            id: `sys-${c.id}`,
            type: 'system',
            content: `你正在与${c.name}对话`,
            timestamp: new Date(),
          },
        ];
      }
    });
  },

  // 检查登录状态
  checkAuthStatus: function() {
    const currentUser = wx.getStorageSync('currentUser');
    const isGuest = wx.getStorageSync('isGuest');
    
    if (currentUser) {
      console.log('用户已登录:', currentUser, '访客模式:', isGuest);
      this.globalData.currentUser = currentUser;
      this.globalData.isGuest = isGuest;
    } else {
      console.log('用户未登录，需要先登录');
      this.globalData.currentUser = null;
      this.globalData.isGuest = false;
    }
  },

  // 登出
  logout: function() {
    wx.removeStorageSync('currentUser');
    wx.removeStorageSync('isGuest');
    wx.removeStorageSync('currentSaveId');
    this.globalData.currentUser = null;
    this.globalData.isGuest = false;
    console.log('用户已登出');
  },

  onShow: function() {
    console.log('应用显示');
  },

  onHide: function() {
    console.log('应用隐藏');
  },

  // 获取角色信息
  getCharacter: function(characterId) {
    if (!characterId) return null;
    return this.globalData.characters.find(c => c.id === characterId) || null;
  },

  // 获取某个角色的消息列表（确保返回数组）
  getMessages: function(characterId) {
    if (!characterId) return [];
    if (!this.globalData.messagesByCharacter[characterId]) {
      this.globalData.messagesByCharacter[characterId] = [];
    }
    return this.globalData.messagesByCharacter[characterId];
  },

  // 选择角色
  selectCharacter: function(characterId) {
    this.globalData.currentCharacterId = characterId;
    
    // 标记为已读
    const character = this.globalData.characters.find(c => c.id === characterId);
    if (character) {
      character.hasUnread = false;
    }
  },

  // 发送消息（按角色独立会话）
  sendMessage: function(content, characterId, tone) {
    // 取得该角色的会话数组
    const thread = this.getMessages(characterId);

    // 推入玩家消息
    thread.push({
      id: `msg-${Date.now()}-player`,
      type: 'player',
      content: content,
      timestamp: new Date(),
    });

    // 模拟AI回复：写回同一角色的会话数组
    setTimeout(() => {
      const aiResponse = {
        id: `msg-${Date.now()}-ai`,
        type: 'ai',
        content: this.generateAIResponse(content, characterId, tone),
        characterId: characterId,
        timestamp: new Date(),
      };
      this.globalData.messagesByCharacter[characterId].push(aiResponse);
    }, 1500);
  },

  // AI响应生成器（模拟）
  generateAIResponse: function(userMessage, characterId, tone) {
    const responses = {
      lena: [
        '我那天晚上确实在维护通风系统，但我发誓我没有去过埃莉诺的房间。',
        '塞巴斯蒂安曾经请我帮他绕过一些门禁系统...但我拒绝了。',
        '这个避难所的每一个角落我都很熟悉，如果有人想做什么不被发现，我可能知道怎么做。',
      ],
      isabella: [
        '作为工程师，我负责避难所的机械维护，那晚我在检查发电机，有不在场证明。',
        '埃莉诺的房间电力系统最近有异常，我在一周前维修过，当时一切正常。',
        '我注意到最近几天有人频繁进出安全区域，安保系统的日志可能会有记录。',
      ],
      sebastian: [
        '是的，我承认我当时很缺钱，但我绝不会伤害我的母亲！',
        '那张支票...我不知道你在说什么。一定是有人陷害我。',
        '我姐姐维多利亚一直想把我赶出避难所，她可能是想栽赃给我。',
      ],
      victoria: [
        '作为医生，我很清楚母亲的药物治疗方案。有人故意中断了她的用药。',
        '我的门卡在事发当晚确实被盗用了，我已经报告给塞缪尔了。',
        '弟弟塞巴斯蒂安的财务问题早就不是秘密了，他太绝望了。',
      ],
      beatrice: [
        '埃莉诺最近确实常来温室，她对毒芹很感兴趣...说是想研究。',
        '我不明白为什么会有人怀疑我。我只是个植物学家。',
        '塞缪尔那天晚上行为很奇怪，他一直在温室外面徘徊。',
      ],
      samuel: [
        '我的职责是保护这个避难所的每一个人，包括埃莉诺。',
        '监控系统那晚恰好出现了故障...太巧合了。',
        '我确实去过埃莉诺的走廊，但那是例行巡逻。我什么都没做。',
      ],
      judge: [
        '我关心的不是动机，而是证据的完整性与可采性。',
        '任何指控都必须建立在可验证的事实之上。请出示你的证据链。',
        '请按时间线陈述：谁在何时何地做了什么？先把推测放一边。',
      ],
    };

    const charResponses = responses[characterId] || [];
    const response = charResponses.length > 0 ? charResponses[Math.floor(Math.random() * charResponses.length)] : '抱歉，我现在不方便回答这个问题。';

    return response;
  }
});