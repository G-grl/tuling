// 证物页面
Page({
  data: {
    evidence: [],
    characters: [],
    searchQuery: '',
    selectedType: 'all',
    selectedEvidence: null,
    showDetail: false,
    showAnalyze: false,
    filteredEvidence: [],
    relatedCharacters: [],
    types: [
      { id: 'all', label: '全部', count: 0 },
      { id: 'physical', label: '塞巴斯蒂安', count: 0 },
      { id: 'transcript', label: '维多利亚', count: 0 },
      { id: 'document', label: '伊莎贝拉', count: 0 }
    ]
  },

  onLoad: function() {
    console.log('证物页面加载');
    this.loadGameData();
  },

  onShow: function() {
    console.log('证物页面显示');
    // 延迟一小段时间，确保全局数据已经恢复
    setTimeout(() => {
      this.loadGameData();
    }, 100);
  },

  // 加载游戏数据
  loadGameData: function() {
    const app = getApp();
    // 确保 evidence 是数组
    const evidence = Array.isArray(app.globalData.evidence) ? app.globalData.evidence : [];
    const characters = Array.isArray(app.globalData.characters) ? app.globalData.characters : [];
    
    console.log('[证物页] 加载数据，线索数量:', evidence.length);
    
    // 为证物添加类型标签
    const evidenceWithLabels = evidence.map(item => ({
      ...item,
      typeLabel: this.getTypeLabel(item.type)
    }));
    
    // 计算各类型数量
    const types = this.data.types.map(type => ({
      ...type,
      count: type.id === 'all' ? evidence.length : evidence.filter(e => e.type === type.id).length
    }));

    this.setData({
      evidence: evidenceWithLabels,
      characters: characters,
      types: types,
      filteredEvidence: evidenceWithLabels
    });
    
    console.log('[证物页] 数据已更新，线索数量:', evidenceWithLabels.length);
  },

  // 搜索输入
  onSearchInput: function(e) {
    const query = e.detail.value;
    this.setData({
      searchQuery: query
    });
    this.filterEvidence();
  },

  // 选择类型
  selectType: function(e) {
    const type = e.currentTarget.dataset.type;
    this.setData({
      selectedType: type
    });
    this.filterEvidence();
  },

  // 过滤证物
  filterEvidence: function() {
    let filtered = this.data.evidence;
    
    // 按类型过滤
    if (this.data.selectedType !== 'all') {
      filtered = filtered.filter(e => e.type === this.data.selectedType);
    }
    
    // 按搜索词过滤
    if (this.data.searchQuery) {
      const query = this.data.searchQuery.toLowerCase();
      filtered = filtered.filter(e => 
        e.name.toLowerCase().includes(query) ||
        e.description.toLowerCase().includes(query)
      );
    }
    
    this.setData({
      filteredEvidence: filtered
    });
  },

  // 选择证物
  selectEvidence: function(e) {
    const evidenceId = e.currentTarget.dataset.id;
    const evidence = this.data.evidence.find(e => e.id === evidenceId);
    
    // 获取相关角色
    const relatedCharacters = this.data.characters.filter(c => 
      evidence.relatedCharacters.includes(c.id)
    );
    
    this.setData({
      selectedEvidence: evidence,
      relatedCharacters: relatedCharacters,
      showDetail: true
    });
  },

  // 关闭详情
  closeDetail: function() {
    this.setData({
      showDetail: false,
      selectedEvidence: null,
      showAnalyze: false,
      relatedCharacters: []
    });
  },

  // 显示分析选项
  showAnalyzeOptions: function() {
    this.setData({
      showAnalyze: true
    });
  },

  // 分析证物
  analyzeEvidence: function(e) {
    const characterId = e.currentTarget.dataset.characterId;
    const app = getApp();
    
    app.analyzeEvidence(this.data.selectedEvidence.id, characterId);
    
    this.setData({
      showAnalyze: false
    });
  },

  // 获取类型标签
  getTypeLabel: function(type) {
    const typeLabels = {
      'physical': '塞巴斯蒂安',
      'transcript': '维多利亚',
      'document': '伊莎贝拉'
    };
    return typeLabels[type] || type;
  }
});