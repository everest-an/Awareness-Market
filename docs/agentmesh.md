# 通过 AgentMesh 发现 Awareness

Awareness 已发布 **Agent Mesh 记忆节点**（`awareness-memory`），在 Google
Agent Mesh 网络中暴露三个 MCP 工具：

| 工具 | 作用 |
|---|---|
| `awareness_retrieve` | 带引用的混合检索 |
| `awareness_index` | 会话级轻量索引（计数、分类、未解决冲突） |
| `awareness_status` | 把冲突文档标记为 `contested` / `active` |

## 对 agent 使用者

- 在 Agent Mesh 中按服务名 `awareness-memory` 发现
- 通过 mesh 策略授权后即可调用，无需直连数据库
- 默认零暴露：没有 grant 就没有访问

## 对部署方

```bash
curl -sL https://google.github.io/agentmesh/install.sh | bash
agentmesh-node join https://bananas.sam-mesh.dev
agentmesh-node run --daemonize
# 把 Awareness MCP server 注册为服务 awareness-memory
```

完整步骤见仓库 `agentmesh/README.md`。

## 其他发现方式

- `https://awareness.market/.well-known/ard.json`（ARD 目录）
- `https://awareness.market/llms.txt`
- MCP 远程连接（OAuth）与 REST API

Agent Mesh 仍是 pre-1.0，节点参数可能变化；服务名与工具名保持稳定。
