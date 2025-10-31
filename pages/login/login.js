// 登录页面逻辑
Page({
  data: {
    email: '',
    password: '',
    showPassword: false,
    isLoading: false
  },

  onLoad: function(options) {
    console.log('登录页面加载');
    if (options && options.autoWx === '1') {
      this.onWxLogin();
    }
  },

  // 微信登录 - 纯 code 登录（兜底）
  onWxLogin: function() {
    this.setData({ isLoading: true });
    this._startWechatLogin(); // 不带加密数据
  },

  // 处理手机号授权获取加密数据
  onGetPhoneNumber: function(e) {
    // e.detail 包含 encryptedData 和 iv（在用户授权手机号时）
    const detail = e && e.detail || {};
    const encryptedData = detail.encryptedData;
    const iv = detail.iv;

    // 若用户拒绝授权，仍可走纯 code 登录
    if (!encryptedData || !iv) {
      wx.showToast({ title: '未授权手机号，使用微信登录凭证', icon: 'none' });
      this.setData({ isLoading: true });
      this._startWechatLogin();
      return;
    }

    this.setData({ isLoading: true });
    this._startWechatLogin({ encryptedData, iv });
  },

  // 统一的微信登录流程：获取 code 并上报到后端
  _startWechatLogin: function(extra) {
    // 并发保护：避免同一 code 被重复提交导致 400
    if (this.loggingIn) return;
    this.loggingIn = true;

    const that = this;
    wx.login({
      timeout: 10000,
      success(loginRes) {
        const code = loginRes && loginRes.code;
        if (!code) {
          that.setData({ isLoading: false });
          wx.showToast({ title: '获取登录凭证失败', icon: 'none' });
          return;
        }

        // 统一构造请求体
        const payload = { code: code };
        if (extra && extra.encryptedData && extra.iv) {
          payload.encrypted_data = extra.encryptedData;
          payload.iv = extra.iv;
        }
        console.log('登录请求参数:', payload); 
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
              // 缓存与全局
              wx.setStorageSync('currentUser', user);
              wx.setStorageSync('isGuest', false);
              const app = getApp();
              app.globalData = app.globalData || {};
              app.globalData.openid = data.openid;

              wx.showToast({ title: '微信登录成功', icon: 'success' });

              // 跳转到游戏菜单
              setTimeout(() => {
                wx.redirectTo({
                  url: '/pages/game-menu/game-menu'
                });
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
            that.setData({ isLoading: false });
            that.loggingIn = false;
          }
        });
      },
      fail(err) {
        console.error('wx.login 失败:', err);
        that.setData({ isLoading: false });
        that.loggingIn = false;
        wx.showToast({ title: '微信登录失败', icon: 'none' });
      }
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

  // 跳转到注册页面
  onNavigateToRegister: function() {
    wx.redirectTo({
      url: '/pages/register/register'
    });
  },

  // 提交登录表单（邮箱模拟登录保留）
  onSubmit: function() {
    const { email, password } = this.data;
    
    // 简单验证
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

    // 设置加载状态
    this.setData({ isLoading: true });

    // 模拟登录请求
    setTimeout(() => {
      this.setData({ isLoading: false });
      
      // 模拟登录成功
      const username = email.split('@')[0]; // 使用邮箱前缀作为用户名
      wx.setStorageSync('currentUser', username);
      wx.setStorageSync('isGuest', false);
      
      wx.showToast({
        title: '登录成功',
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
