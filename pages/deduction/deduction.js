// 推理页面
Page({
  data: {
    characters: [],
    evidence: [],
    selectedSuspect: '',
    selectedEvidenceIds: [],
    reasoning: '',
    canSubmit: false
  },

  onLoad: function() {
    console.log('推理页面加载');
    this.loadGameData();
  },

  // 返回游戏菜单
  onBackToMenu: function() {
    console.log('返回游戏菜单');
    wx.redirectTo({
      url: '/pages/game-menu/game-menu'
    });
  },

  onShow: function() {
    console.log('推理页面显示');
    this.loadGameData();
  },

  // 加载游戏数据
  loadGameData: function() {
    const app = getApp();
    const evidence = app.globalData.evidence;
    const characters = app.globalData.characters;
    
    // 预处理证物数据
    const processedEvidence = evidence.map(item => ({
      ...item,
      typeLabel: this.getTypeLabel(item.type),
      isSelected: false
    }));

    this.setData({
      characters: characters,
      evidence: processedEvidence
    });
    
    this.updateSubmitStatus();
  },

  // 选择证物
  selectEvidence: function(e) {
    const evidenceId = e.currentTarget.dataset.id;
    const evidence = this.data.evidence.map(item => {
      if (item.id === evidenceId) {
        return { ...item, isSelected: !item.isSelected };
      }
      return item;
    });
    
    const selectedIds = evidence.filter(item => item.isSelected).map(item => item.id);
    
    this.setData({
      evidence: evidence,
      selectedEvidenceIds: selectedIds
    });
    
    this.updateSubmitStatus();
  },

  // 选择嫌疑人
  selectSuspect: function(e) {
    const suspectId = e.currentTarget.dataset.id;
    this.setData({
      selectedSuspect: suspectId
    });
    
    this.updateSubmitStatus();
  },

  // 推理输入
  onReasoningInput: function(e) {
    this.setData({
      reasoning: e.detail.value
    });
    
    this.updateSubmitStatus();
  },

  // 更新提交状态
  updateSubmitStatus: function() {
    const canSubmit = this.data.selectedSuspect && 
                     this.data.selectedEvidenceIds.length > 0 && 
                     this.data.reasoning.trim().length > 0;
    
    this.setData({
      canSubmit: canSubmit
    });
  },

  // 提交指控
  submitAccusation: function() {
    if (!this.data.canSubmit) return;
    
    const app = getApp();
    const accusation = {
      suspect: this.data.selectedSuspect,
      evidence: this.data.selectedEvidenceIds,
      reasoning: this.data.reasoning
    };
    
    // 调用全局方法
    app.submitAccusation(accusation);
    
    // 显示结果
    wx.showToast({
      title: '指控已提交',
      icon: 'success',
      duration: 2000
    });
  },

  // 获取类型标签
  getTypeLabel: function(type) {
    const typeLabels = {
      'physical': '证物',
      'transcript': '笔录',
      'document': '档案'
    };
    return typeLabels[type] || type;
  }
});