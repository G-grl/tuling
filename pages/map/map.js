// 地图页面
const BASE_URL = 'http://10.7.83.253:8082';
Page({
  data: {
    characters: [],
    locations: [],
    selectedCharacter: null,
    showConfirmDialog: false,
    currentView: 'list' // 'list' 或 'map'
  },

  onLoad: function() {
    console.log('地图页面加载');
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
    console.log('地图页面显示');
    this.loadGameData();
  },

  // 加载游戏数据
  loadGameData: function() {
    const app = getApp();
    this.setData({
      characters: app.globalData.characters,
      locations: app.globalData.gameData.locations
    });
  },

  // 切换视图
  switchView: function(e) {
    const view = e.currentTarget.dataset.view;
    console.log('切换视图:', view);
    this.setData({
      currentView: view
    });
  },

  // 选择角色
  selectCharacter: function(e) {
    const characterId = e.currentTarget.dataset.id;
    console.log('选择角色:', characterId);
    const character = this.data.characters.find(c => c.id === characterId);
    
    this.setData({
      selectedCharacter: character,
      showConfirmDialog: true
    });
  },

  // 确认前往对话
  confirmGoToDialogue: function() {
    const app = getApp();
    const character = this.data.selectedCharacter;
    
    if (character) {
      console.log('确认前往对话:', character.name);
      // 本地设置当前角色并跳转，对话页执行后端兜底
      app.selectCharacter(character.id);
      wx.switchTab({ url: '/pages/dialogue/dialogue' });
    }
    
    this.setData({
      showConfirmDialog: false,
      selectedCharacter: null
    });
  },

  // 取消选择
  cancelSelection: function() {
    console.log('取消选择');
    this.setData({
      showConfirmDialog: false,
      selectedCharacter: null
    });
  }
});