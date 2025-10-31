// 档案页面
Page({
  data: {
    characters: [],
    relationships: [],
    searchQuery: '',
    selectedCharacter: null,
    showDetail: false,
    filteredCharacters: [],
    characterRelationships: [],
    characterKnowledge: [],
    locationNames: {
      'rest': '休息区',
      'lab': '实验室',
      'medical': '医疗站',
      'greenhouse': '温室',
      'security': '安保中心'
    }
  },

  onLoad: function() {
    console.log('档案页面加载');
    this.loadGameData();
  },

  onShow: function() {
    console.log('档案页面显示');
    this.loadGameData();
  },

  // 加载游戏数据
  loadGameData: function() {
    const app = getApp();
    const characters = app.globalData.characters || [];
    const relationships = app.globalData.relationships || [];
    
    // 预处理角色数据
    const processedCharacters = characters.map(character => ({
      ...character,
      locationName: this.data.locationNames[character.location] || character.location,
      trustColor: this.getTrustColor(character.trust),
      trustLabel: this.getTrustLabel(character.trust)
    }));

    this.setData({
      characters: processedCharacters,
      relationships: relationships,
      filteredCharacters: processedCharacters
    });
  },

  // 搜索输入
  onSearchInput: function(e) {
    const query = e.detail.value;
    this.setData({
      searchQuery: query
    });
    this.filterCharacters();
  },

  // 过滤角色
  filterCharacters: function() {
    let filtered = this.data.characters;
    
    if (this.data.searchQuery) {
      const query = this.data.searchQuery.toLowerCase();
      filtered = filtered.filter(c => 
        c.name.toLowerCase().includes(query) ||
        c.role.toLowerCase().includes(query) ||
        c.description.toLowerCase().includes(query)
      );
    }
    
    this.setData({
      filteredCharacters: filtered
    });
  },

  // 选择角色
  selectCharacter: function(e) {
    // 兼容事件源来自子节点的情况，统一读取 data-id
    const dataset = e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset : {};
    const characterId = dataset.id;

    if (!characterId) {
      console.warn('selectCharacter: 缺少角色ID', e);
      wx.showToast({ title: '无法识别角色', icon: 'none' });
      return;
    }

    // 根据ID查找角色对象
    const character = this.data.characters.find(c => c.id === characterId);
    
    // 获取角色关系
    const relationships = this.getCharacterRelationships(characterId);
    const knowledge = this.getCharacterKnowledge(characterId);
    
    this.setData({
      selectedCharacter: character,
      characterRelationships: relationships,
      characterKnowledge: knowledge,
      showDetail: true
    });

    // 调试日志
    console.log('selectCharacter ->', characterId, character);
  },

  // 关闭详情
  closeDetail: function() {
    this.setData({
      showDetail: false,
      selectedCharacter: null,
      characterRelationships: [],
      characterKnowledge: []
    });
  },

  // 开始对话
  startDialogue: function() {
    const app = getApp();
    const character = this.data.selectedCharacter;
    
    if (character) {
      // 选择角色
      app.selectCharacter(character.id);
      
      // 跳转到对话页面
      wx.switchTab({
        url: '/pages/dialogue/dialogue'
      });
    }
    
    this.setData({
      showDetail: false,
      selectedCharacter: null
    });
  },

  // 获取角色关系
  getCharacterRelationships: function(characterId) {
    const relationships = this.data.relationships;
    const characters = this.data.characters;
    
    return relationships
      .filter(rel => rel.from === characterId || rel.to === characterId)
      .map(rel => {
        const targetId = rel.from === characterId ? rel.to : rel.from;
        const targetCharacter = characters.find(c => c.id === targetId);
        return {
          ...rel,
          targetName: targetCharacter ? targetCharacter.name : '未知角色',
          targetAvatar: targetCharacter ? targetCharacter.avatar : ''
        };
      });
  },

  // 获取信任度颜色
  getTrustColor: function(trust) {
    if (trust >= 80) return '#10b981'; // 绿色
    if (trust >= 60) return '#f59e0b'; // 黄色
    if (trust >= 40) return '#f97316'; // 橙色
    return '#ef4444'; // 红色
  },

  // 获取信任度标签
  getTrustLabel: function(trust) {
    if (trust >= 80) return '信任';
    if (trust >= 60) return '友好';
    if (trust >= 40) return '谨慎';
    return '怀疑';
  },

  // “我所知道的”数据（示例，可替换为真实数据来源）
  getCharacterKnowledge: function(characterId) {
    const map = {
      'lena': [
        '莉娜是避难所中少数几人知道所有竖通道和通风系统的人。她对机械系统了如指掌。',
        '她曾帮助塞巴斯蒂安进入过一些受限区域。'
      ],
      'sebastian': [
        '塞巴斯蒂安在末世前是商人，近期资金紧张。',
        '与多名居民有债务纠纷，行为时常反常。'
      ],
      'victoria': [
        '维多利亚是医生，熟悉药物管理流程。',
        '最近报告门卡被盗用。'
      ],
      'beatrice': [
        '碧翠丝负责温室，近期研究了一些具有毒性的植物。',
        '她与塞缪尔在温室外有过争执。'
      ],
      'samuel': [
        '安保主管，事发当晚监控异常由他接手。',
        '在埃莉诺走廊的巡逻记录存在时间空档。'
      ]
    };
    return map[characterId] || [];
  }
});