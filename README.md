# 末日开火 · Deadfire

面向 Medeo（Menv App 平台）的竖屏末日肉鸽塔防割草游戏（一期“爽玩无广版”）。核心玩法与节奏爽感对标《向僵尸开炮》，全部美术、音效、命名与代码原创合规，原生接入 Menv 平台身份、云存档、统一榜单面板、成就与游戏热度榜，并为二期升级 Menv 托管 PostgreSQL 与 Medeo Credits 经济体系预留干净架构接缝。

## 文档

- [设计规格](docs/spec.md)：观感要素与技术选型、战斗规则、7 大元素合成体系、局外无广养成、Menv 接入方案、Phase 1→2（托管 PG + Credits）演进接缝与 M0–M5 里程碑。
- [技能、怪物与数值表 v1](docs/balance-v1.md)：主武器强化、7 大主动技能与 24 条进阶合成公式、10 类怪物与 4 大 Boss、20 关主线与无尽曲线、装备与宝石词条权重表。

## 本地命令

需要 Node 22+ 与 pnpm 10+。

```bash
pnpm install
pnpm dev          # 启动 medeo dev（带本地 /_medeo/* 平台模拟）
pnpm dev:app      # 仅启动 Vite 开发服务器（纯离线模式）
pnpm typecheck    # 引擎无 DOM 隔离检查 + 浏览器全量类型检查
pnpm test         # 单元测试
pnpm build        # 生产构建到 dist/
pnpm verify       # 运行 medeo verify --json 校验平台接入
```

## 目录分工

- `src/engine`：纯 TypeScript 确定性战斗仿真内核（零 DOM 依赖，支持无头数值模拟）。
- `src/data`：技能、合成树、怪物、关卡、装备、宝石词条与成就的纯数据配置。
- `src/meta`：局外养成规则与存档 Schema（纯函数，二期可直接迁移至 Node + 托管 PG）。
- `src/platform`：Menv SDK 封装、存储抽象（`ProfileStore`）与经济抽象（`EconomyProvider`）。
- `src/scene`：PixiJS v8 竖屏 2D 战场渲染、对象池、元素粒子与打击感演出。
- `src/ui`：React 竖屏 HUD、升级三选一面板、局外养成大厅。
- `src/audio`：Howler 分层音效与 BGM 混音（M2 实现）。
