# 末日开火 · Deadfire 设计规格

> 版本：**v0.2.0 · 2026-12-24（经 Gemini 4 Carbon High 独立盲审后全量修订，可放行 M1）**
> 修订记录：
> - **v0.2.0（2026-12-24）**：吸收异构盲审全部 19 项 Findings（7 P0 / 9 P1 / 3 P2）：修复匿名→登录迁移清零与防抖队列契约（§5.3）；重写 Phase 2 双人联机为「Node 权威读 PG 签发 seed + 双端 60fps 稀疏指令同步 + 服务端无头重放验真」（§6.5）；新增 `MetaGateway.dispatch`、`pendingWash` 持久化、每日 5 次免费扫荡、宝石同部位唯一性与 60% CDR 硬上限、二期导档清洗器与 `node` 静态缓存头（§3.3, §4.1–§4.3, §6.5）；补齐 `64×64` 空间网格与防穿隧碰撞、4 Boss 并入 L1 单图集、闪电精灵合批、战斗状态机 5 大边界与 `peak_dps` 有效扣血口径（§2.0, §2.2, §3.1–§3.3）；消除 6 处与 `balance-v1.md` 的图文冲突。
> - **v0.1.0（2026-12-24）**：初稿。
>
> 适用范围：Phase 1（M0–M5，Menv 静态应用 + SDK 爽玩无广引流版），并内置 Phase 2（Menv 托管 PostgreSQL + Medeo Credits 经济层 + 双人合作联机）完整架构接缝。
> 配套数值表：[docs/balance-v1.md](balance-v1.md)

---

## 0. 决策表

| # | 决策项 | 结论 | 状态 |
| --- | --- | --- | --- |
| DF1 | 项目命名与目录 | 原创名 **《末日开火 / Deadfire》**，目录 `/Users/sheepy/codebase/games/deadfire`；全部角色、图标、音频、文案原创合规，严禁使用《向僵尸开炮》商标与原版资产 | 已定（2026-12-24） |
| DF2 | Phase 1 产品定位 | **爽玩无广引流版**：完整复刻局内肉鸽割草 + 7 大元素技能合成 + 局外装备/宝石/核心/防线深度养成；0 广告、0 体力锁死（实战推图与无尽无限畅玩），每日 5 次免费一键扫荡防秒刷毕业 | 已定（2026-12-24） |
| DF3 | Phase 1 运行与部署架构 | **纯静态前端（`static`）+ Menv 平台 SDK（`@one2x/medeo-sdk` 0.2.0）**：托管在 S3/CloudFront 零冷启动秒开，吃满云存档 `save`、统一榜单 `board`、成就 `achievement` 与 `medeo.app/games` 游戏热度榜 | 已定（2026-12-24） |
| DF4 | 视觉风格与渲染技术栈 | **2D 风格化竖屏（PixiJS v8 WebGL/WebGPU 2D）**：原创 Q 版末日废土 × 高饱和元素科幻画风，单主图集（含 4 Boss）+ 3–4 帧动画 + 精灵合批扛同屏 300 僵尸 | 已定（2026-12-24） |
| DF5 | 首期平台增长抓手 | 接入 Menv 统一榜单面板（3 张全服 `global` 榜）与游戏热度榜；单人冲榜通过可复用的静默 `unlisted` 房主局合法满足 `T1` 校验 | 已定（2026-12-24） |
| DF6 | Phase 2 演进要求 | 一期落死 `ProfileStore`、`MetaGateway`、`EconomyProvider` 与严格无 DOM/Node 纯函数 `src/engine` + `src/meta` 接缝，保证二期升级 **Menv 托管 PostgreSQL**、**Medeo Credits** 与**双人合作联机（稀疏指令锁步 + Node 服务端重放验真）**核心逻辑零重写 | 已定（2026-12-24） |
| DF7 | 研发与交付节奏 | M0 规格修订拍板后，另起干净 **Neon High** 执行会话按 M1→M5 推进 | 已定（2026-12-24） |

---

## 1. 目标、范围与体验标尺

### 1.1 Phase 1 必须做到

1. **核心割草爽感对齐《向僵尸开炮》**：
   - 自动射击 + 单手点选「升级三选一」，0 学习门槛、30 秒进入清屏割草；
   - 主武器强化 + 7 大元素主动技能 + 24 条进阶协同合成公式，单局体验从「刮痧守城」到「满屏冰火雷轰炸」的爆发弧线；
   - 20 关主线（含盾卫、自爆、空军、元素免疫精英与 4 大章节 Boss）+ 无尽尸潮冲榜模式。
2. **局外“爽玩无广”长线正反馈**：
   - 6 部位装备强化、5 孔同部位词条唯一宝石镶嵌、一键 5 合 1、带**持久化双选保留 + 40 洗练石点数必出 T0 保底**的良心洗练台、免费十连军需补给箱、4 大核心幻形（开局自带初始技能）、4 款枪皮与防线升级；
   - 全程 **0 广告、0 体力限制**，前 5 分钟即可完整体验「通首关 → 开十连箱 → 镶橙/红宝石 → 战力暴涨再推图」的多巴胺闭环。
3. **Menv 平台原生能力吃满**：
   - 支持匿名即玩 + 一键 Medeo 登录并无损迁移匿名进度；
   - 接入统一榜单面板（3 张全服榜）、12 条成就（含离线补同步）、外壳 `pause`/`resume` 联动、以及满足 `medeo.app/games` 热度榜「满 60 秒有效游玩」的极速首屏体验。
4. **工程硬指标**：
   - 首屏核心资源包体 **≤ 3 MB**（L0 大厅 JS `< 180 KB gzip`，按需懒加载 PixiJS 战场模块，4G 下 2 秒内可开火）；
   - 中端手机同屏 **300 僵尸 + 150 粒子 + 40 飘字**（含 2× 倍速）稳定 **≥ 55 fps**（目标 60 fps）；
   - `src/engine` / `src/data` / `src/meta` 100% 纯 TypeScript（`types: []`，零 DOM / 零 Node / 零时钟副作用），支持命令行 `pnpm sim` 批量跑数值平衡模拟。

### 1.2 Phase 1 明确不做（留给 Phase 2+）

- 不接真实支付 / Medeo Credits 扣款（留 `EconomyProvider` 接缝，见 §6.5）；
- 不自建后端数据库（留 `MetaGateway` + `ProfileStore` + `src/meta` 接缝，见 §6.5）；
- 不做看广告复活/加速/双倍奖励；
- 不做双人联机实战（已开 `capabilities.games: true` 并留确定性稀疏指令接缝，Phase 2 扩展双人合作救援）；
- 不做军团、跨服竞拍、世界聊天与 200 关超长填坑内容；
- 不自绘排行榜列表 UI（严格遵循 Menv 规范：只提交成绩 + 唤起平台统一榜单面板 `boards.show()`）。

---

## 2. 观感要素与技术选型

遵循仓库规范 [CLAUDE.md](../CLAUDE.md)「目标是做得像 X 时，先拆 X 的观感再选技术」，先逐项拆解核心观感要素，再评估渲染栈。

### 2.0 观感要素 × 技术选型对照表

| # | 观感要素 | 目标表现标准 | PixiJS v8 (WebGL/WebGPU 2D) | Three.js (3D) | DOM + Canvas 2D |
| --- | --- | --- | --- | --- | --- |
| 1 | 竖屏俯斜防线纵深 | 底部城墙 + 中央先锋官炮台，上方废土公路分层压境，僵尸由远及近有轻微缩放与接地投影 | **直接提供**（分层 Container + 接地椭圆阴影 Sprite + Y 轴排序） | 直接提供 | 手工模拟 |
| 2 | 高密度同屏鲜活实体 | 同屏 300 只僵尸 + 60 发弹道不卡顿，且**拒绝单帧纸片滑行感**：每类怪有 3–4 帧行走/扇翅序列帧 + 受击弹簧挤压 | **直接提供**（单张 `2048×2048` TextureAtlas 自动批渲染，1–3 DrawCall 扛 500+ 精灵） | 需 InstancedMesh + 骨骼烘焙，成本高 | 掉帧严重（无 GPU 合批） |
| 3 | 7 大元素满屏特效 | 火海蔓延、冰霜冰壳、连锁电弧（图集预置 3 条电弧 Sprite 两点拉伸合批，禁用逐帧 `Graphics` 剖分）、激光束、旋风、装甲车、无人机 | **直接提供**（`blendMode: 'add'` 叠加光效 + 预分配对象池） | 需多套自定义 Shader | 混合模式极慢 |
| 4 | 清晰受击与死亡演出 | 60ms 受击闪白、受击弹簧压扁、冰冻蓝白冰壳、点燃火星；**元素专属死亡反馈**（火烧炭化飘烬 / 冰冻碎裂飞片 / 击飞渐隐） | **直接提供**（`tint` / 叠加层 Sprite + 共享粒子池） | 需多材质变体破坏合批 | 手工模拟繁琐 |
| 5 | 密集暴击与元素飘字 | 同屏 30–60 个跳动数字（白=物理、金大字=暴击、橙=火、蓝=冰、紫=电、红=秒杀/传送）；高频 DoT/激光按 `150ms` 窗口按目标聚合跳字 | **直接提供**（BitmapText 对象池，0 DOM 布局重排） | 需 Troika SDF / Billboard | DOM 抖动严重 |
| 6 | 城墙预警与屏幕打击感 | 城墙三态破损贴图 + 受击红闪、炮口后坐转向、Boss 警报横幅、重击 4–8px 震屏 | **直接提供**（World Container 震动偏移 + GSAP 缓动） | 直接提供 | 整页重绘开销高 |
| 7 | 升级三选一 & 十连开箱 | 战斗平滑暂停、稀有度流光框、金卡爆光、十连箱抖动揭晓 | **直接提供（React + CSS/GSAP 叠加层）** | 同左 | 同左 |
| 8 | 分层解压音效 | 每渲染帧末消费合并后的音频事件（同帧同类最多 3 声 + ±6% 音高微扰），首点同步解锁移动端 `AudioContext` | **直接提供（Howler.js + 渲染帧末节流器）** | 同左 | 同左 |
| 9 | 移动竖屏 & 首屏秒开 | 9:16 移动端满屏、PC 居中画框；L0 大厅懒加载 PixiJS，首屏总预载 ≤ 3 MB | **直接提供** | 模型与纹理体量更大 | 性能上限不达标 |

**选型结论**：**PixiJS v8**（战场渲染与对象池）+ **GSAP 3**（演出缓动）+ **React 19**（大厅与战内 HUD）+ **Howler.js**（分层音效）。

### 2.1 原创视觉语言与动画规范

- **世界观定调**：「2099 锈铁废土 × 高饱和元素机甲防线」；低饱和废土公路衬托高饱和烈焰橙 / 极寒青 / 雷霆紫 / 激光品红 / 旋风翠青特效；
- **反纸片感硬规范**：
  - 10 类僵尸与 4 大 Boss 均须具备 **3–4 帧动作序列帧**（行走摆臂 / 飞蝠扇翅 / 猎犬扑跃 / Boss 重踏），禁止单张静图硬平移；
  - 全部实体配备受击 `scale` 弹簧挤压（`1.15 × 0.85 → 1.0`）、60ms 闪白、异常状态叠加层（冰壳/火苗/电弧）与元素差异化死亡粒子；
  - 先锋官炮台随当前目标方向平滑转向，射击带枪口火光与后坐位移。

### 2.2 资源管线与首屏 ≤ 3 MB 预算

| 资源层级 | 加载时机 | 内容与规格 | 体积上限 |
| --- | --- | --- | --- |
| **L0 关键首屏** | 启动即载（React 大厅壳；PixiJS 战场经动态 `import()` 懒加载） | JS + CSS + 少量 UI 图标 | **≤ 180 KB (gzip)** |
| **L1 核心战场包** | 进入大厅后后台静默预热 / 点击开火前加载完毕 | **单张 `2048×2048` WebP 主图集**（含主角、4 枪皮、城墙三态、10 类僵尸×4 帧、**4 大 Boss×4 帧**、弹道、电弧/爆炸序列特效、BitmapFont 数字，约占 76% 面积 / ~550 KB）+ 第 1 章背景 WebP（~180 KB）+ 12 条核心战斗 SFX（~150 KB） | **≤ 1.8 MB（总 L0+L1 ≤ 2.2 MB，远低于 3 MB 红线）** |
| **L2 按需延载包** | 后台空闲或进入第 2–4 章 / 大厅页签时加载 | 第 2–4 章背景 WebP、大厅装备/宝石高清图标、2 首循环 BGM | 按需加载，不阻塞首屏 |

- 将 **4 大 Boss 直接并入 L1 单主图集**，既保持整场战斗 100% 同图集零断批，又杜绝弱网打到第 5/10/15/20 关时 Boss 贴图加载失败变透明块；
- 高分辨率原图存 `assets-src/`（已 `.gitignore`），通过 `scripts/build-atlas.ts` 自动裁切、转 WebP 输出至 `public/assets/`；
- 音频仅收 CC0 或程序化合成素材（来源登记于 `scripts/data/audio-sources.json`），经 `scripts/normalize-audio.ts` 统一响度：BGM `-18 LUFS`、常驻枪声/命中 `-14 LUFS`、爆炸/升级/Boss 警报 `-11 LUFS`，真峰值 `≤ -1.0 dBTP`；在玩家点击「立即开火」的同步点击回调内统一调 `Howler.ctx?.resume()`，彻底规避 iOS 首局无声。

---

## 3. 核心战斗规则（确定性仿真引擎）

战斗内核位于 `src/engine/`，由 `tsconfig.json`（`"types": []`）强制排除一切 DOM、Node 与系统时钟 API。

### 3.1 逻辑坐标系、空间索引与固定步长

- **逻辑战场尺寸**：`540 × 960`（9:16 竖屏），原点在左上角：
  - 尸潮生成带：`y ∈ [-50, 10]`，`x ∈ [42, 498]`；有效交战区：`y ∈ [0, 770]`；
  - 城墙防线带：`y = 770`（僵尸触达 `y >= 770 - monster.radius` 停止前进并按 `attackIntervalS` 攻击城墙；`spitter` 在 `y >= 340` 停下吐毒弹）；
  - 先锋官炮台原点：`(270, 818)`；底部 HUD 安全区：`y ∈ [850, 960]`；
  - 全局同屏存活怪硬上限 **`MAX_ACTIVE_ENEMIES = 300`**（达到上限时召唤技能跳过，波次待刷队列顺延）。
- **固定时间步长**：`FIXED_DT_MS = 1000 / 60`（60Hz）：
  - 支持 **1× / 2× 倍速随时免费切换**；2× 倍速每渲染帧推进 **2 次固定逻辑步**，`maxStepsPerFrame = 4`；
  - **渲染帧末消费事件**：为避免 2× 倍速下同帧刷爆粒子池与音效通道，表现层合并本渲染帧内所有步进产生的 `BattleEvent[]`，在帧末统一做音效并发节流与 `150ms` 高频 DoT/激光飘字聚合。
- **空间索引与连续防穿隧碰撞（硬性能契约）**：
  - 引擎内置 **`64 × 64 px` 均匀空间网格**（`9 × 16 = 144` 格），用预分配 `Int16Array` 头指针与链表数组每步 $O(N)$ 重建、**零堆对象分配**；
  - 所有弹道命中、AoE 范围检索、传火/感电邻域检索均只查覆盖的网格单元；
  - 同格/邻格陆地僵尸每步对最多前 6 名重叠近邻执行轻量横向软排斥分离（空中怪独立分层），防止 300 怪叠成一点破坏观感与 AoE 数值；
  - 所有高速弹道采用 **上一帧到当前帧的线段对圆距离平方（Swept Segment-Circle）** 判定，彻底杜绝穿隧漏判。

### 3.2 单局流程、操作与闭合状态机

1. **自动索敌 + 可选点选集火**：
   - 默认锁定距离城墙最近（`max(y)`）的合法目标（空中怪仅能被可对空武器/技能命中）；
   - 第 20 关 Boss 发射的「熔岩弹」为可受击空中目标，玩家可点击集火；若未手动点击，当熔岩弹推进至 `y >= 480` 时自动升为最高自动拦截优先级（保证 0 点击亦可通关）；
   - 玩家点击战场可挂 3 秒「集火准星」；目标死亡或被传送回顶（单步 `Δy < -200`）时立即自动清除准星并回退默认索敌。
2. **经验与升级三选一（多级队列 + 无尽兜底）**：
   - 常规僵尸击杀掉落 `expDrop` 经验；**召唤衍生怪（`isSummoned = true`）`expDrop = 0` 且不触发 `kill_heal_wall`**，杜绝留召唤师无限刷分；
   - 单步获得超额经验时，用 `while (exp >= expNeed(lv))` 压入待选升级队列，进入 `phase = 'picking_skill'` 冻结战斗步进；每选 1 张卡立即生效并基于最新已选状态动态生成下一级 3 张卡，直至升级队列清空恢复战斗；
   - 每局提供 **2 次免费刷新**（剩余可选池 `≥ 6` 时优先排除当前 3 张）；
   - 主武器常驻 + **最多 4 个主动技能槽**（装备「核心幻形」开局自带的 1 级技能占第 1 槽）；满 4 槽后移除未解锁基础技能；当无尽后期全部常规强化抽空（可选池 `< 3`）时，用无限可叠**战地补给兜底卡**补齐 3 槽（见 [balance-v1.md](balance-v1.md) §2），永不死锁。
3. **单步致死与免费「紧急防线脉冲」结算顺序**：
   - 城墙受击扣血至 `<= 0` 时，立即截断本步后续攻墙结算；
   - 若 `pulseAvailable === true`（每局 1 次，完全免费，无广告）：**自动无缝触发紧急防线脉冲**（无需打断手感的弹窗确认，100% 确定性且便于 `pnpm sim` 验证）——全图非 Boss 僵尸击退 `260px`、清除全部敌方投射物、城墙血量恢复至 **`50%` 最大生命**并赋予 `3.0s` 无敌护盾；
   - 若脉冲已用尽且城墙血量归零，则**立即判负**（即使同帧反伤电死场上最后 1 只怪，仍以城墙先破判负，坚持 `wallHp > 0` 为胜利硬前提）。
4. **胜负、星级与 `peak_dps` 统计口径**：
   - **主线胜利**：全部波次刷完且场上存活怪（含可拦截熔岩弹）为 `0` 且 `wallHp > 0`；
   - **星级与成就区分**：3 星 = 结算时 `wallHp >= maxWallHp`（允许局内回血奶满），2 星 = `>= 60%`，1 星 = `> 0%`；成就 `perfect_defense`（「铜墙铁壁」）单独校验整局累计有效失血 `wallHpLostTotal === 0`；
   - **无尽模式与 `peak_dps`**：记录已完整清空的波次数 `wavesCleared`；`peak_dps` 仅统计每步对敌造成的**实际有效扣血 `min(finalDmg, enemyHpBefore)`**，剔除过量伤害，且 `execute_chance` 秒杀触发的斩杀扣血按 `min(enemyHpBefore, 2.0 * ATK)` 封顶计入，按 `180` 逻辑帧（`3.0s`）滑动窗口取 `Math.floor(maxWindowDmg / 3)`。

### 3.3 统一伤害公式、属性上限与异常状态

所有伤害必须经单一纯函数 `resolveDamage(ctx)` 结算：

$$
\text{FinalDmg} = \max\Big(1,\; \lfloor \text{ATK} \times M_{\text{skill}} \times (1 + B_{\text{elem}} + B_{\text{global}} + B_{\text{target}}) \times M_{\text{crit}} \times M_{\text{resist}} \times M_{\text{vuln}} \rfloor \Big)
$$

- **全局硬上限与叠乘规则**：
  - `ATK`：角色基础 `40` + 装备/防线均按 `(level - 1)` 成长（确保 1 级新号精确为 `40 ATK / 1000 WallHP`）+ 宝石固定/百分比加成 + 核心/枪皮；
  - `B_elem`：`ordnance_dmg` 同时作用于 `ElementType === 'physical' | 'ordnance'`；其余火/冰/电/能/风各自一一对应；
  - `B_target`：近距增伤统一判定距城墙 **`770 - enemy.y <= 320`（`320px`）**；
  - **暴击率硬上限 `90%`**（`min(0.90, critRate)`），基础爆伤 `150%`；
  - **总冷却缩减硬上限 `60%`**（局外 `cd_reduce` 与局内技能减 CD 线性相加，`effectiveCd = baseCd * max(0.40, 1 - totalCdr)`），彻底杜绝 `<= 0s` 冷却死循环；
  - **易伤乘区**：`M_vuln = min(2.5, 1 + sum(vulnBonuses))`（感电 `+0.20`，融化 `+0.40`，冰碎 `+0.25` 线性叠加）；
  - **真元素伤（`syn_elemental_chaos`）**：强制 `M_resist = 1.0`（无视抗性与免疫）、`B_elem = max(五系元素增伤)`、不暴击。

**六大异常状态与机制铁律**：

| 状态 / 机制 | 精确规则 | Boss 与特殊边界 |
| --- | --- | --- |
| **点燃 (`burn`)** | 每 `0.5s` 跳伤一次：`max(0.30 × ATK, 目标最大生命 × 1.2%)`，默认持续 `4s`，受火伤与 `thermo_burn` 加成；传火向 `80px` 内传染 | Boss 百分比项每 `0.5s` **上限截断为 `0.45 × ATK`**（基础 `0.90 × ATK/s`），杜绝单挂燃烧秒杀 Boss |
| **冻结 (`freeze`)** | 定身并暂停攻击读条，默认 `1.8s`；冻结中受火伤触发「融化」（`M_vuln +0.40`）；带 `ice_freeze_dur` 时结束爆发 `0.9 × ATK` 冰碎伤并挂 `3s` 冰碎易伤（`M_vuln +0.25`） | Boss 免疫定身，改为 **`30%` 减速 `2.5s`**；击杀 `bomber` 时**先应用本次命中的冻结状态再判死**，冻结致死不自爆 |
| **感电 / 麻痹 (`shock`)** | `0.45s` 短暂麻痹打断 + `4s` 感电易伤（`M_vuln +0.20`，每次暴击向 `90px` 内 1 名敌人弹射 `35%` 雷伤） | Boss 免疫麻痹打断，感电易伤生效 |
| **牵引 / 减速 (`pull`/`slow`)** | 减速 `35%–55%` 或向旋风中心持续拉扯聚怪 | 重型精英牵引系数 `×0.4`，Boss 免疫牵引改受 `20%` 减速 |
| **击退 (`knockback`)** | 沿 `-Y` 方向回退，每次触发后赋予 `0.4s` 击退韧性窗口防推出屏幕 | Boss 免疫常规击退（仅紧急防线脉冲可小幅打断） |
| **秒杀 / 传送 (`execute`/`teleport`)** | 仅对非 Boss 生效；高频多段技能（激光/旋风）触发率折算 `×0.25`，燃烧 DoT 不触发；对精英怪秒杀折算 `×0.3`、传送折算 `×0.5`；单次秒杀伤害上限 **`120 × ATK`**；单怪传送上限 `2` 次 | 对 Boss 均不触发（自动转为等值 `+3%` 额外暴击伤害补偿） |

---

## 4. 局外“爽玩无广”养成体系（`src/meta/`）

全部局外规则均为无副作用纯函数，通过 `MetaGateway` 派发执行。

### 4.1 6 种货币、无体力畅玩与每日 5 次免费扫荡

- **0 体力、0 广告**：实战推图、重刷已通关卡、挑战无尽尸潮均**完全不消耗体力、不限次数**；
- **防空点刷爆机制**：已通关（`≥1` 星）的关卡支持一键「快速扫荡」，**每日 UTC 免费限量 `5` 次**（记录于 `stats.dailySweepUtcDate` 与 `stats.dailySweepsUsed`）；想要更多资源可随时无限实战刷图或打无尽波次；
- **图纸与金币自洽投放**（详见 [balance-v1.md](balance-v1.md) §5.1 & §6.3）：主线 1–20 关首通奖励直接发 `10 + stage * 3` 图纸（累计 830 张）与丰厚金币，同时普通/璀璨军需箱每次抽取固定附赠 `2 / 5` 张图纸与金币，彻底消除第三章卡图纸断层。

### 4.2 6 部位装备与同部位宝石唯一性铁律

- 6 部位：`weapon`、`helmet`、`armor`、`bracer`、`boots`、`greaves`，1–50 级平滑成长（1 级基础贡献为 `0`，成长按 `level - 1` 计算）；
- 孔位解锁：1 级开 2 孔、5 级开 3 孔、15 级开 4 孔、30 级开 5 孔；
- **宝石镶嵌铁律**：**同一装备部位的 5 个孔内，不得镶嵌相同 `affixId` 的宝石**；不同部位间同类词条线性相加并受 §3.3 全局硬上限约束。

### 4.3 宝石合成、分解与防白嫖洗练台

1. **一键 5 合 1**：同部位、同品质、未锁定且未镶嵌的 5 颗宝石 100% 合成高一档随机词条宝石；
2. **宝石分解与 240 颗硬上限**：支持批量分解未锁定未镶嵌宝石（绿 `20 金` / 蓝 `50 金` / 紫 `洗练石×1` / 橙 `洗练石×3` / 红 `洗练石×8`）；背包硬上限 **`MAX_GEM_INVENTORY = 240`**（`>230` 颗时禁止十连开箱，一键引导合成或分解），物理锁死云存档 JSON `< 32 KiB`；
3. **持久化双选洗练（杜绝 F5 白嫖与吞保底）**：
   - 点击洗练立即扣石、推进保底并将新词条写入 `profile.pendingWash` 落盘，随后弹出「保留旧词条 / 替换新词条」确认；页面刷新后重进洗练台自动恢复该待确认弹窗；
   - 洗练候选池**排除该宝石当前的 `affixId`**；
   - **防垫刀保底**：紫/橙/红洗练消耗 `1 / 2 / 3` 洗练石，**仅橙/红宝石洗练计入 `washPityPoints`（按消耗洗练石点数累加）**，满 **40 点**时下一次橙/红洗练必出该部位 **★ T0 神级词条**（触发后清零），彻底杜绝 1 石紫宝石垫刀套利。

### 4.4 军需箱、核心幻形、枪皮与防线工事

- **普通箱**：10 抽必出紫及以上，每次附赠 `2 图纸 + 120 金`；
- **璀璨箱**（璀璨钥匙或 `100 钻/抽`，十连 `900 钻`）：10 抽必出橙及以上，**40 抽必出红**（提前出红重置），每次附赠 `5 图纸 + 300 金`；
- **4 大核心幻形**（第 3/8/13/18 关免费解锁）、**4 款枪皮**（初始 + 第 5/10/20 关免费解锁）与 **防线工事**（1–30 级，含近战电网反伤）数值全量以 [balance-v1.md](balance-v1.md) §6.4 为唯一真相源。

---

## 5. Menv App 平台深度集成

全部 Menv 交互收敛在 `src/platform/`，严格遵循 `@one2x/medeo-sdk` 0.2.0 契约。

### 5.1 `medeo.json` 能力与声明

- 声明文件：[medeo.json](../medeo.json)（`static` + `dist`、`capabilities: { games, viewer_sign_in, progress }`、`scopes: ["profile"]`、`games: { authority: "host", players: { max: 2 } }`、`season: "per-version"`）；
- **3 张全服榜（Phase 1 均为 `"scope": ["global"]`，`"verify": "T1"`，`rate.perDay: 200`）**：`endless_wave`、`campaign_stage`、`peak_dps`；
- **12 条成就**：见 [medeo.json](../medeo.json)。

### 5.2 启动时序、登录与外壳联动

1. `src/main.tsx` 第一行同步调 `getMedeoClient()`（内含 `Medeo.init()` 与 `progress(medeo)`），抢在 PixiJS 懒加载之前完成外壳握手；
2. 启动时读取 `sdk.signInFailure` 回显顶层跳转登录失败原因；仅在桌面端精细指针设备传 `{ popup: true }`，移动端走原生跳转；
3. 监听 `pause`/`resume` 冻结战斗与音频；监听 `match.on('closed', { reason: 'replaced' })` 提示多开抢座；全屏仅挂外层 `.stage-frame` `div`，不挂 `<canvas>`。

### 5.3 云存档防抖单飞队列与无损匿名迁移

1. **平台事实**：Menv 登录后仅自动搬运榜单成绩和成就，**不搬运 `progress.save`**，必须由应用凭 `viewer.previous_subject` 迁移；
2. **首次绑定无损继承**：`migrateAnonymous(prev, curr)` 读取 `curr` 后，若 `current.source === 'fresh'`（新账号尚无云档），**直接全量继承匿名本地存档并立即落盘**，并写入幂等标记 `deadfire:migrated:${prev}->${curr}`，杜绝后续刷新重复合并；
3. **单调并集 `mergeProfiles(a, b, mode)`**：装备与防线等级取 `max`、解锁核心/枪皮/成就取并集、宝石按 `uid` 去重合并（超 240 优先保留已镶嵌与锁定和高品质）；同账号并发冲突 (`same_account`) 货币取 `max` 防翻倍，跨账号老档合并 (`cross_subject`) 货币累加；
4. **防抖单飞写入队列**：`localStorage` 每次立即同步写，云端 `save.put` 经 **`400ms` 防抖 + 单飞串行队列** 发出，遇 `version_conflict` 最多重试 2 轮合并，遇 `rate_limited` 按 `retry_after` 延迟重排；
5. **成就离线补发**：本地达成成就同时写入 `profile.achievementsUnlocked`，每次启动联网后幂等调 `achievements.unlock` 补同步。

### 5.4 `T1` 榜单防错与复用机制

1. **仅刷新个人历史最佳且 `value >= 1` 才提分**：避免无尽 0 波 `out_of_range` 报错与无效重提浪费配额；
2. **复用未提分的活跃局**：若当前 `activeMatch` 未关闭且本局未提过分，玩家失败重开直接复用同一局，避免快速重开触发 `too_many_matches`；
3. **失效/换号兜底补建**：结算需破纪录提分时，若发现原局因弱网为空、切后台 >35 分钟超时或玩家局中登录换了 `subject`（或返回 `match_not_held`），即时静默建一局短 `unlisted` 房主局完成提分并 `leave()`；
4. 仅唤起平台统一榜单面板 `boards.show()`，不自绘榜单 UI。

---

## 6. 软件架构与 Phase 1 → Phase 2 演进设计

### 6.1 分层架构与依赖方向

```mermaid
flowchart TD
  subgraph PureDomain["纯 TS 域（tsconfig.json types: []，零 DOM/Node/时钟）"]
    DATA["src/data — 技能/合成/怪物/关卡/宝石配置"]
    ENGINE["src/engine — 60Hz 确定性战斗内核 + 空间网格 + PRNG"]
    META["src/meta — 存档 Schema + 强化/合成/洗练/开箱纯函数"]
    DATA --> ENGINE
    DATA --> META
  end

  subgraph PlatformSeams["平台接缝层（Phase 1→2 替换边界）"]
    GW["src/platform/metaGateway.ts — MetaGateway.dispatch(cmd, requestId)"]
    STORE["src/platform/store.ts — ProfileStore（防抖单飞+无损迁移）"]
    ECON["src/platform/economy.ts — EconomyProvider（含 owns 与幂等键）"]
    SDK["src/platform/medeoClient.ts — @one2x/medeo-sdk"]
    META --> GW
    GW --> STORE
    SDK --> STORE
  end

  subgraph Presentation["浏览器表现层（L0 大厅按需懒加载 PixiJS）"]
    SCENE["src/scene — PixiJS v8 单图集战场/对象池/电弧合批/飘字池"]
    AUDIO["src/audio — Howler 渲染帧末节流器"]
    UI["src/ui — React 19 竖屏大厅/HUD/三选一/洗练台"]
    ENGINE --> SCENE
    ENGINE --> AUDIO
    ENGINE --> UI
    GW --> UI
    ECON --> UI
    SDK --> UI
  end
```

### 6.2 引擎事件驱动与目录隔离

- `tsconfig.json` 严格限定 `include: ["src/engine", "src/data", "src/meta"]` 且 `types: []`，任何时钟（`Date.now()`）、Node 或 DOM 依赖均在编译期阻断；
- `BattleEngine.step()` 产出只读状态快照与 `BattleEvent[]`，表现层在每渲染帧末消费事件流，绝不反写战斗逻辑状态；
- `src/ui/` 全部局外操作均经 `MetaGateway.dispatch(subject, profile, cmd, requestId)` 发出，禁止 UI 直接拼改存档状态。

### 6.5 Phase 2 演进设计：Menv 托管 PostgreSQL、Medeo Credits 与双人合作联机

| 演进目标 | Phase 1 现状（已预埋） | Phase 2 增量改造 | 关键硬约束与防护 |
| --- | --- | --- | --- |
| **1. 托管 PostgreSQL + 权威局外后端** | 全部局外写操作过 `MetaGateway.dispatch(cmd, requestId)`；`src/meta` 为纯函数 | `medeo.json` 增 `build.shape: "node"`、`build.start`（监听 `0.0.0.0:$PORT`）、`capabilities.postgres: true`、`postgres: { version: 18, migrate: "pnpm db:migrate" }`（消费 `DATABASE_URL` & `DIRECT_DATABASE_URL`）；`ServerMetaGateway` 把命令发往 Node `/api/meta/dispatch`，经 `@one2x/medeo-sdk/server` 的 `getViewer(req)` 鉴权后，用服务端真随机种子在 PG 事务内直接跑同一份 `src/meta` 纯函数并按 `requestId` 幂等落库 | **导档清洗器（Sanitizer）**：从一期 `progress.save` 一次性迁移老档时，逐项校验每颗宝石合法性并对免费货币与装备等级按一期理论上限截断；二期真钱 Credits 购买走独立付费账目/SKU 发货，与一期免费 `diamond` 物理隔离 |
| **2. Medeo Credits 商业化** | `EconomyProvider` 已定 `listCatalog`、`listOwnedEntitlements` 与带 `idempotencyKey` 的 `purchase` | 替换为 `MedeoCreditsEconomyProvider`，对接 Market `/_medeo/api/*` 权益与 Credits 计费；上线月卡、战令、璀璨补给包 SKU | 前端商城与发货流零改动，按 `idempotencyKey` 防重复发奖 |
| **3. 规避 `node` 容器 4.1s 缩零冷启动** | `static` 站走 S3 永不休眠 | 切 `node` 形态后，服务端对入口 `/` 输出 `Cache-Control: public, max-age=60, stale-while-revalidate=86400`，对 `/assets/*` 输出 `public, max-age=31536000, immutable` | 容器休眠时 CloudFront 边缘仍秒出首屏 HTML + `localStorage` 乐观渲染大厅，后台异步唤醒 API，战斗 100% 本地 60fps 不受影响 |
| **4. 双人合作救援（规避 `games.logic` 64 KB 硬限）** | `capabilities.games: true` 已开；`src/engine` 100% 确定性 60Hz | **不把 300 僵尸实时物理塞进 `games.logic` `ticksPerSecond`**（平台限 `≤30Hz`、`State ≤ 64 KB`、`batch ≤ 60 KiB`，且沙箱无 `fetch` 无法查 PG 防伪战力）。改为 **确定性稀疏指令锁步 + Node 服务端无头重放验真**：Node 从 PG 读双人权威战力签发 `seed`，双端浏览器以原生 60fps 跑 `src/engine`，经 `games` (`host`) / `realtime` 同步稀疏指令（选卡/刷新/集火，`<200 B/s`）；结算上传 `<4 KB` 指令流，Node 直接 import `src/engine` 在 `~20 ms` 内重放整局验真发奖与写榜 | 兼顾 60fps 零延迟割草手感、双人真实 PG 战力防伪、以及服务端 100% 防作弊验真 |

---

## 7. 测试、数值平衡模拟与里程碑（M0–M5）

### 7.1 测试与模拟器规范

1. **核心单测（Vitest）**：覆盖 PRNG、空间网格与防穿隧碰撞、伤害公式与 60% CDR/90% 暴击/秒杀截断上限、7 技能与 24 协同（含三系转属性互斥与无尽兜底卡）、10 怪物与 4 Boss、局外养成（5 合 1、分解、240 硬上限、`pendingWash`、40 点防垫刀保底、每日 5 次扫荡、单调 `mergeProfiles` 与首次迁移不丢档）。
2. **双档无头平衡模拟器（`pnpm sim`，M1 交付）**：
   - `pnpm sim --quick`（< 3 秒，纳入常规 CI 门禁）：抽样校验第 1/5/10/15/20 关与无尽前 20 波无崩溃、无死锁、无 0 伤害卡死；
   - `heavy-test -- pnpm sim --full`（千局全流派回归，在本机 24GB 环境下遵循内存护栏跑）：校验白板/中期/毕业三档战力在 20 关与无尽的胜率、通关时长（90–195s）与五大流派 DPS 方差，用真实模拟校准 `balance-v1.md`。

### 7.2 里程碑与验收出口

| 里程碑 | 范围 | 验收出口（Exit Criteria） |
| --- | --- | --- |
| **M0 立项与脚手架**（当前） | `docs/spec.md` v0.2.0、`docs/balance-v1.md` v0.2.0、工程配置、平台接缝与盲审回归单测 | `pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm verify` 全绿；研发 owner 拍板 |
| **M1 确定性战斗内核** | `src/data/` 全量配置 + `src/engine/` 完整引擎（含空间网格/防穿隧/状态机）+ `pnpm sim` | 单测覆盖全部规则与边界；`pnpm sim` 产出 20 关与无尽曲线验证报告 |
| **M2 视听纵切片（可试玩）** | 原创 Q 版 2D 美术（含 3–4 帧动画与 4 Boss 并入 L1 单图集）+ PixiJS v8 战场 + 电弧精灵合批 + 飘字池 + Howler 分层音效 + 战内 HUD & 三选一 | 开放前 3 关 + 无尽试玩；300 怪 2× 倍速 ≥ 55 fps；L0+L1 ≤ 2.2 MB；研发 owner 实机试玩确认观感与手感 |
| **M3 完整局外爽玩闭环** | `src/meta/` 纯函数 + `LocalMetaGateway` 接通 + 大厅 5 页签（出征/装备/宝石洗练分解/十连军需/核心枪皮）+ 20 关主线 + 每日 5 次扫荡 | 完整跑通首关→首通图纸与十连→洗练保底→核心→20 关→无尽闭环，单测全绿 |
| **M4 Menv 全能力与双端打磨** | `medeo dev` 实测云存档防抖队列、匿名→新号/老号无损迁移、T1 三榜复用提分、统一榜单面板、12 成就离线补同步、外壳 `pause/resume`、移动竖屏触控优化 | `medeo verify` 0 错 0 警告；`medeo dev` 全路径验收通过 |
| **M5 验收与 STG 发布** | 端到端自动化冒烟 + 性能/包体复核 + 发布目标确认 | 获确认后执行 `medeo publish` 发布 STG 并在真机/桌面浏览器实测验收 |
