# ARENA OF BIAS 顶层首页设计参考（仅作视觉与交互参考）

本目录是从原版 `Show1` 仓库提取的 **ARENA OF BIAS 顶层首页**干净参考源码（51 个文件，约 2.5 MB，无 `node_modules` / `.git`），用于重做本站 `web/index.html` 顶层入口及统一全站视觉体系。

## 最关键的参考文件

- **`reference/hero-review.tsx` & `reference/hero-review.css`**：剥离了业务路由与账号逻辑的独立视觉原稿，最适合快速看懂完整 DOM 结构与 CSS。
- **`app/home-next.tsx`**：正式版首页主组件（左侧 Hero 文案/按钮、右侧 3 张档案卡切换状态机、拖拽滑动与键盘方向键控制）。
- **`app/home-hero.css` & `app/home-next.css`**：核心样式表。右侧 3D 斜排书脊与卡片架完全由**纯 CSS 3D** 实现（`perspective: 1700px` + `preserve-3d` 卡片厚度 + 36 根倾斜书脊背景 + `750ms cubic-bezier(.22,.8,.2,1)` 过渡），**不依赖 Three.js**。
- **`app/theme-tokens.css` & `app/theme.css`**：纸面（`#d9ddda` 底 + `#d9fb51` 酸柠强调）与墨色（`#121211` 底 + `#f2a365` 强调）双主题色彩系统。
- **`lib/hero-arrival.ts`**：基于 Web Animations API 的首屏入场展开动效。
- **`public/art/prompt-cover-*.webp`**：原版三张封面示例图。

## 说明

- 原版使用 Vite + React + TypeScript 组装，但视觉与动效本身全为手写 CSS + 轻量状态切换，可直接移植为本站 `web/` 的原生静态页或接入对应前端工程。
- MiSans Webfont `.woff2` 字体子集体积约 26 MB，未随本参考目录入库；样式定义保留在 `app/spatial-fonts.css`，字体来源说明见 `public/fonts/misans-webfont-4.3.1/`。
