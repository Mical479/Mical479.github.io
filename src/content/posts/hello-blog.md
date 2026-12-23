---
title: "你好，新版博客：AstroPaper 与 Obsidian 脱敏发布工作流"
pubDatetime: 2026-12-23T12:00:00+08:00
description: "记录博客从旧版静态站点升级到 AstroPaper v7.2.1，以及基于 Obsidian 的本地脱敏发布管线设计。"
tags:
  - 博客
  - Astro
  - Obsidian
featured: true
---

欢迎来到 **Mical's Blog**。本文作为新版博客的首篇占位文章，用于验证中文排版、目录导航（TOC）、代码块、表格以及 Obsidian Callout 的渲染效果。

> [!NOTE]
> 本文同时验证 `rehype-callouts` 渲染：Obsidian 风格的 Callout 语法无需额外转换即可直接展示。

## 为什么重构博客

旧版博客基于 2020 年构建的静态产物，维护成本较高。本次重构切换到 AstroPaper，目标非常明确：

1. **轻量与极速**：纯静态构建、内建 Pagefind 全文检索与明暗主题切换。
2. **与 Obsidian 无缝衔接**：保持在私密知识库中写作，通过显式开关控制公开范围。
3. **默认安全（Fail-Closed）**：在同步阶段拦截密钥、工作邮箱、本机路径与内网地址。

### 核心架构一览

| 环节 | 职责 | 说明 |
| --- | --- | --- |
| Obsidian 知识库 | 日常私密写作 | 仅 Frontmatter 含 `blog: true` 的文章参与同步 |
| 本地脱敏同步脚本 | 语法转换与安全校验 | 默认 `--dry-run`，命中敏感规则即阻断且零写入 |
| Astro + Pagefind | 静态构建与索引 | 输出纯静态站点与离线全文搜索索引 |
| GitHub Actions | 自动部署 Pages | 推送至 `master` 后自动构建并发布 |

## 本地同步示例

同步脚本默认运行在预览模式，只有确认零告警、零阻断后才执行写入：

```bash
# 预览待同步文章并执行脱敏扫描（不写入文件）
pnpm sync:dry

# 确认无误后写入文章与图片资源
pnpm sync:apply

# 本地构建与搜索索引生成
pnpm build
```

### 后续计划

- 逐步将个人知识库中整理好的系统架构与 AI 工程笔记脱敏发布。
- 持续补充脱敏规则集与自动化测试用例，确保公开内容安全可控。
