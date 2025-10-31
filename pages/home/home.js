// 首页页面逻辑
Page({
  data: {
    // 页面数据
  },

  onLoad: function() {
    console.log('首页加载');
  },

  // 立即开始游戏（访客模式）
  onQuickStart: function() {
    console.log('访客模式开始游戏');
    // 创建访客用户
    const guestUser = `访客_${Date.now()}`;
    wx.setStorageSync('currentUser', guestUser);
    wx.setStorageSync('isGuest', true);
    
    // 跳转到游戏菜单
    wx.redirectTo({
      url: '/pages/game-menu/game-menu'
    });
  },

  // 首页点击登录：先请求微信授权，再登录
  onLoginWithWechat: function() {
    const that = this;
    wx.getUserProfile({
      desc: '用于完善游戏角色信息与头像展示',
      success(res) {
        // 可选：保存用户基本信息以供后续展示
        try {
          const app = getApp();
          app.globalData = app.globalData || {};
          app.globalData.user_profile = res.userInfo;
        } catch (_) {}
        // 授权成功后再发起登录
        that._startWechatLogin();
      },
      fail(err) {
        wx.showToast({ title: '需要微信授权以登录', icon: 'none' });
      }
    });
  },

  // 统一的微信登录流程：获取 code 并上报到后端
  _startWechatLogin: function() {
    if (this.loggingIn) return;
    this.loggingIn = true;

    const that = this;
    wx.login({
      timeout: 10000,
      success(loginRes) {
        const code = loginRes && loginRes.code;
        if (!code) {
          that.loggingIn = false;
          wx.showToast({ title: '获取登录凭证失败', icon: 'none' });
          return;
        }

        const payload = { code };
        wx.request({
          url: 'http://10.7.83.253:8082/wechat/login',
          method: 'POST',
          header: { 'Content-Type': 'application/json' },
          timeout: 15000,
          data: payload,
          success(res) {
            if (!res || res.statusCode !== 200) {
              wx.showToast({ title: '登录失败(' + (res && res.statusCode || '网络') + ')', icon: 'none' });
              return;
            }
            const data = res.data || {};
            if (data && data.success) {
              const user = {
                user_id: data.user_id,
                openid: data.openid,
                session_key: data.session_key,
                user_info: data.user_info
              };
              wx.setStorageSync('currentUser', user);
              wx.setStorageSync('isGuest', false);
              const app = getApp();
              app.globalData = app.globalData || {};
              app.globalData.openid = data.openid;

              wx.showToast({ title: '微信登录成功', icon: 'success' });
              setTimeout(() => {
                wx.redirectTo({ url: '/pages/game-menu/game-menu' });
              }, 800);
            } else {
              wx.showToast({ title: (data && data.detail) ? data.detail : '微信登录失败', icon: 'none' });
            }
          },
          fail(err) {
            console.error('微信登录请求失败:', err);
            wx.showToast({ title: '网络错误', icon: 'none' });
          },
          complete() {
            that.loggingIn = false;
          }
        });
      },
      fail(err) {
        console.error('wx.login 失败:', err);
        that.loggingIn = false;
        wx.showToast({ title: '微信登录失败', icon: 'none' });
      }
    });
  },

  // 跳转到注册页面
  onNavigateToRegister: function() {
    console.log('跳转到注册页面');
    wx.navigateTo({
      url: '/pages/register/register'
    });
  }
});
