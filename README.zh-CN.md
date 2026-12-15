# Awareness Local

<p align="center">
  <strong>语言:</strong> 简体中文 | <a href="./README.md">English</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/branding/awareness-wordmark-dark.svg" />
    <img src="assets/branding/awareness-wordmark.svg" alt="Awareness Local — 面向 AI 编程代理的持久记忆" width="760" />
  </picture>
</p>

<p align="center">
  <a href="https://arxiv.org/abs/2410.10813"><img src="https://img.shields.io/badge/LongMemEval_R%405-96.0%25-brightgreen?style=for-the-badge" alt="LongMemEval R@5 96.0%" /></a>
  <a href="https://awareness.market/"><img src="https://img.shields.io/badge/官网-awareness.market-0EA5E9?style=for-the-badge&logo=googlechrome&logoColor=white" alt="官网" /></a>
  <a href="https://awareness.market/docs"><img src="https://img.shields.io/badge/文档-awareness.market%2Fdocs-14B8A6?style=for-the-badge&logo=readthedocs&logoColor=white" alt="文档" /></a>
  <a href="https://discord.com/invite/BMjkCKeqnJ"><img src="https://img.shields.io/badge/Discord-加入社区-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Discord" /></a>
  <a href="https://t.me/awarenessmarket"><img src="https://img.shields.io/badge/Telegram-Join%20Chat-26A5E4?style=for-the-badge&logo=telegram&logoColor=white" alt="Telegram" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/许可证-MIT-2563EB?style=for-the-badge" alt="许可证 MIT" /></a>
</p>

<p align="center">
  <img src="assets/branding/local-20s.gif" alt="Awareness Local" style="width:min(1200px,100%);height:auto;" />
</p>

**会话一结束，AI 就把一切忘光。Awareness 解决这个问题。**

Awareness 是面向 AI 编程代理的记忆插件 —— 支持 Cursor、Claude Code、Copilot、Cline、OpenCode 以及任何 MCP 客户端。它把你做过的决定和学到的东西以纯 Markdown 存在本地，下个会话自动召回：关键词 + 语义混合检索，LongMemEval R@5 96%，检索侧零 LLM 调用。可离线使用，无需账号。

一条命令安装：

\`\`\`bash
npx @awareness.market/setup
\`\`\`

```bash
npx @awareness.market/setup
```

就是这么简单。你的 AI 代理可以跨会话记住上下文。

---

## 为什么选择 Awareness Local

AI 编程代理常见问题是会话结束后上下文丢失。Awareness Local 让代理在下一次会话中继续沿用历史决策、未完成任务、编码约束与项目背景，无需重复解释。

- 面向 AI 编程的持久记忆
- 本地优先 MCP 服务，支持离线
- 关键词 + 语义混合检索
- 自动提炼知识卡片（决策、方案、风险）

## 快速开始

```bash
npx @awareness.market/setup
```

执行后即可在 IDE 中使用 recall / record / init 等记忆工具。

## 常见使用场景

- 跨多次会话的重构与迁移项目
- 团队协作中 AI 接续上下文与历史决策
- 个人长期项目中的偏好、约定与任务沉淀
- 多代理协作共享记忆与知识卡片

## 常见问题

### 支持离线吗？

支持。Local 模式可完全离线运行。

### 数据存在哪里？

默认存储在 `.awareness/`，记忆为 Markdown，检索索引为本地 SQLite。

### 必须使用云端吗？

不需要。云同步是可选能力，可后续按需开启。

### 支持哪些 IDE？

支持所有 MCP 兼容 IDE，包括 Cursor、Claude Code、Copilot、Cline、Windsurf 等。ChatGPT 桌面版：设置 → MCP 服务器 → 添加 → Streamable HTTP → `http://127.0.0.1:37800/mcp`（仅本地 daemon，无需认证）。

## 导航

- [核心能力](#核心能力)
- [常用工具](#常用工具)
- [要求](#要求)
- [链接](#链接)

## 核心能力

- 本地优先记忆存储（Markdown，可读、可编辑、可 Git 管理）
- 混合检索（SQLite FTS5 + 语义向量）
- MCP 工具接入多种 IDE
- 自动提炼知识卡片（决策、方案、风险）
- Web 控制台： http://localhost:37800/
- 可选云同步（跨设备与团队协作）

## 常用工具

- awareness_init: 加载会话上下文
- awareness_recall: 召回记忆（摘要/全文两阶段）
- awareness_record: 记录决策、代码变更与洞察
- awareness_lookup: 快速查任务、知识卡片、会话历史
- awareness_get_agent_prompt: 多代理场景下获取提示词

## 要求

- Node.js 20+
- 任意支持 MCP 的 IDE

## 链接

- 官网： https://awareness.market/
- 文档： https://awareness.market/docs
- Discord： https://discord.com/invite/BMjkCKeqnJ
- 英文完整说明： [README.md](./README.md)

## 许可证

本仓库内的本地客户端（CLI、MCP server、本地 daemon）采用 **MIT 许可证** —— 见 [LICENSE](./LICENSE)。

### 范围、托管服务与商业使用

- **MIT 仅覆盖本仓库**：本地、单用户客户端。
- **托管服务**（[awareness.market](https://awareness.market)：多租户云、团队协作、审计链、计费、AI Database Box 自动开通）与 **企业版**（SSO、RBAC、审计导出、删除证明、离线 License Key）为独立闭源产品，源码不在本仓库，**不适用 MIT 许可**。托管服务使用受[服务条款](https://awareness.market/legal/terms)约束。
- **禁止转售托管服务**：未经书面商业协议，不得转售、贴牌或以 Awareness 名义/商标提供同类托管或代管服务；企业自托管需要有效的商业 License Key。授权请联系 **e@awareness.market**。
- MIT 许可不授予 **Awareness** 名称、Logo 等品牌资产的使用权，不得用于暗示背书或关联。
