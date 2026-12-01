# Awareness Memory Node on Agent Mesh

Publish Awareness as a discoverable memory service on Google's Agent Mesh
(`google/agentmesh`), so agents on the mesh can find and call three tools:

| Tool | Calls | Purpose |
|---|---|---|
| `awareness_retrieve` | `POST /memories/{id}/retrieve` | cited hybrid retrieval |
| `awareness_index` | `GET /memories/{id}/index` | session index (counts, categories, conflicts) |
| `awareness_status` | `POST /memories/{id}/documents/{doc}/status` | mark a document `contested` / `active` |

Agent Mesh is a private P2P network for agents: a node runs next to the
service, enrolls with an OIDC/bootstrap token, and the control plane grants
per-service access. Nothing is reachable until policy allows it.

## Prerequisites

- A machine that can reach `awareness.market` (or a Box URL) and the mesh.
- An Awareness API key (`aw_...`) for the memory you want to publish.
- A mesh to join: the public testnet `https://bananas.sam-mesh.dev` or your
  own control plane (`agentmesh-one`).

## Install and join

```bash
curl -sL https://google.github.io/agentmesh/install.sh | bash
agentmesh-node join https://bananas.sam-mesh.dev   # one-time browser login
agentmesh-node run --daemonize                     # local MCP server on 127.0.0.1:8080
agentmesh-node skill install                       # optionally teach local agents
```

Enrollment is interactive (OIDC). Run it on the Box or a laptop where you can
complete the browser login.

## Serve Awareness to the mesh

The node publishes **service names**, and policy grants are evaluated on
those names (never addresses). Run the Awareness MCP server next to the node
and expose it as one service:

```bash
# 1. Awareness MCP server (existing repo component)
AWARENESS_API_KEY=aw_... AWARENESS_BASE_URL=https://awareness.market/api/v1 \
  python mcp_server.py --transport http --port 8099

# 2. Register it with the node as a mesh service (name is what policy grants)
agentmesh-node service add awareness-memory \
  --backend http://127.0.0.1:8099 \
  --tools awareness_retrieve,awareness_index,awareness_status
```

If your node version uses a config file instead of `service add`, the
equivalent entry is:

```yaml
services:
  - name: awareness-memory
    backend: http://127.0.0.1:8099
    tools: [awareness_retrieve, awareness_index, awareness_status]
    auth: api-key   # forwarded to Awareness as Authorization: Bearer
```

## Policy example

Grant read-only memory access to a specific agent identity:

```yaml
grants:
  - from: agent:legal-research
    to: service:awareness-memory
    tools: [awareness_retrieve, awareness_index]
```

Writes (`awareness_status`) should be granted only to curator agents.

## Discovery text

> **Awareness** — memory database for AI agents on Agent Mesh. Discover it as
> `awareness-memory`: retrieve cited context, load a lightweight session index,
> and mark conflicting documents as contested. Dedicated per-tenant deployment
> (Box) available for data-sovereignty requirements.

Also listed in `https://awareness.market/.well-known/ard.json` and `llms.txt`
so agents that do not use Agent Mesh can still find the same capabilities.

## Verify

```bash
# From another node with a grant:
agentmesh-node call awareness-memory awareness_index --memory-id <id>
```

Expected: `{"counts": {...}, "top_categories": [...], "open_conflicts": [...]}`.

## Notes

- Agent Mesh is pre-1.0; the node flags above may change. The service name,
  tool names and policy intent are the stable part of this integration.
- Enrollment and grants require the mesh owner's credentials; this repo ships
  the integration, not an enrolled node.
