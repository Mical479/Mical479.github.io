# Mical's Blog

基于官方 **AstroPaper `v7.2.1`** 构建的个人静态技术博客，配套 fail-closed 的 Obsidian 私密知识库脱敏发布管线。

## 本地开发与构建

```bash
# 安装依赖
pnpm install

# 启动本地开发服务器
pnpm dev

# 完整构建（类型检查 + Astro 构建 + Pagefind 检索索引）
pnpm build

# 本地预览构建产物
pnpm preview
```

## Obsidian 脱敏同步工作流

博客内容与个人 Obsidian 知识库（默认 `~/Documents/my_knowledge`）严格隔离，遵循以下契约：

1. **显式公开开关（Strict Opt-In）**：仅当 Markdown 笔记 Frontmatter 中明确声明 `blog: true`（布尔值）时才会被纳入同步；仅设置 `status: 已发布` 或 `status: published` 不会触发导出。
2. **默认 Dry-Run 与 Fail-Closed 脱敏门禁**：同步脚本在写入或清理任何文件前，会对所有候选文章的最终 Frontmatter 与正文执行全量扫描（密钥/Token、工作邮箱域名、本机路径、内网 IP、内部术语、缺失图片以及不兼容嵌入）。只要任意一篇命中规则，脚本即以非零状态退出且**零文件写入、零文件清理、不修改受管清单**。
3. **语法与资源转换及不兼容嵌入约束**：自动映射 Frontmatter 至 AstroPaper Schema，将 `![[image.png]]` 与相对路径图片复制并重写至 `/images/posts/<slug>/`，将内部双链 `[[Note|Alias]]` / `[[Note]]` 转为纯文本（跳过代码块），并保留 Obsidian Callout（`> [!NOTE]` 等）。正文中的 `.excalidraw`、`.canvas`、`.pdf` 嵌入（`![[...]]`，跳过代码块与行内代码）会触发 `unsupported-embed` Fail-Closed 阻断，需先导出为 PNG/SVG 后再发布。
4. **受管文章清单与自动清理（Auto-Prune）**：全库同步通过 [`scripts/sync-manifest.json`](./scripts/sync-manifest.json) 追踪由脚本同步的文章及图片资源。当某篇受管笔记移除 `blog: true` 或被删除，或更新文章时不再引用旧图片，全库 `sync:apply` 会自动清理下线文章、对应 `public/images/posts/<slug>/` 目录及残留旧图并更新清单；**未登记在 `sync-manifest.json` 中的手工文章绝不会被删除**。如需保留旧文章，可传入 `--no-prune`；单文件 `--file` 模式始终禁用清理且仅将本次条目合并进清单。

### 常用命令

```bash
# 默认预览模式（只扫描校验并预览待清理项，不写入或删除文件）
pnpm sync:dry

# 指定自定义 Vault 或单文件预览（单文件模式不清理其他受管文章）
node scripts/sync-from-obsidian.mjs --vault /path/to/vault --dry-run
node scripts/sync-from-obsidian.mjs --file /path/to/vault/post.md --dry-run

# 确认零阻断后写入 src/content/posts/ 与 public/images/posts/（并自动清理已下线受管文章/残留图片）
pnpm sync:apply

# 全库写入但禁用自动清理（保留已下线受管文章）
node scripts/sync-from-obsidian.mjs --apply --no-prune

# 运行脱敏与同步单元测试
pnpm test:sync
```

脱敏规则集中在 [`scripts/desensitize-rules.json`](./scripts/desensitize-rules.json)，可按需维护。

### 推荐 Frontmatter 示例

```yaml
---
title: "文章标题"
blog: true
date: 2026-12-23
updated: 2026-12-23
summary: "一句话摘要"
slug: my-post-slug
tags:
  - 架构
  - AI工程
featured: false
draft: false
---
```

## 上线部署与回滚说明

### 首次切换 GitHub Pages 构建源

推送 `master` 分支后，在 GitHub 仓库页面执行一次配置切换即可启用 Actions 自动部署：

> **Settings → Pages → Build and deployment → Source → 选择 `GitHub Actions`**

此后每次推送到 `master` 或手动触发 `.github/workflows/deploy.yml` 均会自动构建并发布到 `https://mical479.github.io/`。

### 旧版站点回滚参考

2020 年旧版 Hexo 静态站点完整保留在 `legacy-hexo-2020` 分支（commit `9d00d53`）。如需紧急回滚，可检出该分支或将 Pages 构建源切回对应静态分支。
