# 图标资源说明

本目录包含微信小程序底部导航栏所需的图标文件。

## 图标规格
- **尺寸**：81px × 81px
- **格式**：PNG
- **背景**：透明
- **颜色**：琥珀色系 (#d97706)

## 图标列表

### 地图图标 (map.png / map-active.png)
- 普通状态：灰色 (#d97706 50% 透明度)
- 激活状态：琥珀色 (#f59e0b)

### 对话图标 (dialogue.png / dialogue-active.png)
- 普通状态：灰色 (#d97706 50% 透明度)
- 激活状态：琥珀色 (#f59e0b)

### 证物图标 (evidence.png / evidence-active.png)
- 普通状态：灰色 (#d97706 50% 透明度)
- 激活状态：琥珀色 (#f59e0b)

### 档案图标 (profiles.png / profiles-active.png)
- 普通状态：灰色 (#d97706 50% 透明度)
- 激活状态：琥珀色 (#f59e0b)

### 推理图标 (deduction.png / deduction-active.png)
- 普通状态：灰色 (#d97706 50% 透明度)
- 激活状态：琥珀色 (#f59e0b)

## 设计建议

由于无法直接生成图片文件，建议使用以下方式获取图标：

1. **使用图标库**：
   - Lucide Icons (与原版React代码一致)
   - Feather Icons
   - Material Icons

2. **推荐图标**：
   - 地图：MapPin 或 Map
   - 对话：MessageCircle 或 Chat
   - 证物：FolderOpen 或 FileText
   - 档案：Users 或 User
   - 推理：Scale 或 Brain

3. **在线工具**：
   - Iconfont (阿里巴巴矢量图标库)
   - Iconify
   - Heroicons

## 使用说明

将图标文件放置在 `images/` 目录下，确保文件名与 `app.json` 中的配置一致。

如果需要自定义图标，请保持相同的尺寸和风格，确保视觉一致性。
