// 注册页面逻辑
Page({
  data: {
    username: '',
    email: '',
    password: '',
    confirmPassword: '',
    showPassword: false,
    isLoading: false
  },

  onLoad: function() {
    console.log('注册页面加载');
  },

  // 输入用户名
  onUsernameInput: function(e) {
    this.setData({
      username: e.detail.value
    });
  },

  // 输入邮箱
  onEmailInput: function(e) {
    this.setData({
      email: e.detail.value
    });
  },

  // 输入密码
  onPasswordInput: function(e) {
    this.setData({
      password: e.detail.value
    });
  },

  // 输入确认密码
  onConfirmPasswordInput: function(e) {
    this.setData({
      confirmPassword: e.detail.value
    });
  },

  // 切换密码显示状态
  onTogglePassword: function() {
    this.setData({
      showPassword: !this.data.showPassword
    });
  },

  // 返回首页
  onBackToHome: function() {
    wx.navigateBack();
  },

  // 跳转到登录页面
  onNavigateToLogin: function() {
    wx.redirectTo({
      url: '/pages/login/login'
    });
  },

  // 提交注册表单
  onSubmit: function() {
    const { username, email, password, confirmPassword } = this.data;
    
    // 简单验证
    if (!username.trim()) {
      wx.showToast({
        title: '请输入用户名',
        icon: 'none'
      });
      return;
    }
    
    if (!email.trim()) {
      wx.showToast({
        title: '请输入邮箱',
        icon: 'none'
      });
      return;
    }
    
    if (!password.trim()) {
      wx.showToast({
        title: '请输入密码',
        icon: 'none'
      });
      return;
    }
    
    if (password !== confirmPassword) {
      wx.showToast({
        title: '密码不一致',
        icon: 'none'
      });
      return;
    }

    // 设置加载状态
    this.setData({ isLoading: true });

    // 模拟注册请求
    setTimeout(() => {
      this.setData({ isLoading: false });
      
      // 模拟注册成功
      wx.setStorageSync('currentUser', username);
      wx.setStorageSync('isGuest', false);
      
      wx.showToast({
        title: '注册成功',
        icon: 'success'
      });
      
      // 跳转到游戏菜单
      setTimeout(() => {
        wx.redirectTo({
          url: '/pages/game-menu/game-menu'
        });
      }, 1500);
    }, 1000);
  }
});
