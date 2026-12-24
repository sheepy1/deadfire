# 04 · 表现规格、量化可玩性门禁与实施蓝图

> 所属规范集：[Deadfire v0.3 战斗纵深与技能系统重设计](README.md)
> 依赖规范：[01](01-combat-zones-and-targeting.md)、[02](02-skill-mechanics-roster.md)、[03](03-upgrade-trees-and-synergies.md)
> 对应实现模块：`src/scene/BattleScene.ts`、`src/audio/AudioManager.ts`、`src/cli/sim.ts`、`src/ui/battle/*`

---

## 1. 零图集增量 VFX 表现方案（严守 `980 KB` 预算）

现状实测 `public/assets/battle-atlas.webp = 976 KB`（预算 `980 KB`，剩余仅 `4 KB`），因此 v0.3 强制采用 **「复用既有序列帧 + 程序化变换/遮罩」** 策略，**`battle-atlas.webp` 字节增量严格 = `0 KB`**：

| 技能 / 元素 | 新增/改造视觉细节 | 复用的既有图集帧（零新增贴图） |
| --- | --- | --- |
| **纵深引导层** | 顶部 `y ∈ [0, 110]` 由 **`10` 条 `540×11px` 横向条带叠排渐隐**（二次缓动 `alpha 0.65 → 0.03`）；`y = gunTriggerY` 琥珀淡虚线与路肩短桩；`y = carTriggerY` 黄黑警示桩（触发前 `0.35s` 光带横扫） | `pixel_white` 拉伸 Sprite（合批仅 1 次 DrawCall） |
| **温压弹** | 高抛抛物线升空缩放大（`0.95 → 1.37 → 0.95`）；地面随高度分离的软影子；目标落点地面收缩红圈预警；油海分支呈渐暗橙红沸腾区 | `proj_thermobaric` + `shadow_ellipse` + `fx_ring_shockwave` + `haz_fire_zone` + `fx_exp_0..7` |
| **干冰弹** | 终点气化雾圈；折返分支悬停 `0.12s` 旋转闪白后调头逆飞；极寒信标落地插桩（发光蓝晶 + 周期扩圈脉冲） | `proj_dry_ice` + `fx_ice_burst_0..3` + `fx_ring_shockwave` + `haz_cryo_mist` |
| **电磁穿刺** | `0.18s` 天基竖细预警闪弧 → 粗雷柱劈落；跃迁电球拖曳高频折线电弧；高压电网两端光柱之间拉伸抖动电弧带 | `arc_0..2` + `fx_emp_pillar_0..3` + `haz_ball_lightning` + `fx_glow_soft` |
| **高能射线** | 充能 `0.08s` 细瞄准线；光束严格在目标终点处截断爆出灼烧接触星火（`capEnd`）；聚焦分支随升温 `beam` 宽度微收并叠加白炽内核（`tint 0xffffff`），终爆放震波圈 | `beam_segment` + `beam_cap` + `fx_glow_soft` + `fx_particle_spark` + `fx_ring_shockwave` |
| **旋风加农** | 随速度方向产生最大 **`±10°`** 倾斜前倾感（游走更有风势）；盘旋状态脚下旋转碎屑环加速，漫游风刃分支外抛半透明青白刃影 | `haz_cyclone_0..5` / `haz_fire_tornado_0..5` / `haz_blizzard_vortex_0..5` + `proj_wind_blade` + `fx_particle_smoke` |
| **重装装甲车** | 城墙闸门亮警示灯 + 微震屏 `4px` 出击；推进期按阻滞人数提升车头撞击火星频率与履带两侧浓尘；顶推时车身叠加 `±1.2px` 高频发动机微颤；终段急刹前倾 `scaleY: 0.92` + 横向震荡环 + 白烟淡出退场 | `veh_armored_car` / `veh_doomsday_tank` + `shadow_ellipse` + `fx_particle_smoke` + `fx_particle_spark` + `fx_ring_shockwave` |
| **巡航无人机** | 机身始终朝向移动切线（盘旋侧倾）；高空阴影随高度拉偏 `+42px`；轰炸分支配地面落点圈；猎杀分支改发瞬时细激光线 | `veh_drone_0..1` + `shadow_ellipse` + `proj_drone_bomb` + `beam_segment` |

### 1.1 音频增强预算（区分纯图集与总 L1 口径）

- **包体红线精确口径**：纯图集+JSON+首章背景维持 `atlasManifest.ts` 单测硬门禁 **`L1_ATLAS_BUDGET_BYTES ≤ 1.35 MB`** 不变（现状 `1.09 MB`）；计入全部 L1 战斗 SFX 后**总 `L1 ≤ 1.65 MB`**（远低于首屏总包 `3.0 MB` 红线）。
- **零新 MP3 优先策略**：先复用现有 16 条音效通过 `AudioManager` 音高/音量包络表达新节奏（`wall_hit` 低音降调 `0.62×` + 延长衰减 = 装甲车发车低吼/急刹撞击；`beam_hum` 随聚焦升温档位把播放倍率由 `0.94×` 推至 `1.18×`；`emp_zap` 轻音短促 = 预警电弧）；
- 如实机试玩觉得装甲车引擎不够浑厚，最多允许后续在 `public/audio/` 补 `1–2` 条 CC0/程序化低频音效（单条 `≤ 12 KB`，合计 `≤ 24 KB`）。
- 严格保留现有「渲染帧末合并事件 + 同帧同类最多 3 声」节流铁律。

### 1.2 性能硬护栏与 Boss 顶栏遮挡优化

- 同屏 **300 僵尸 + 2× 倍速** 维持 **`≥ 55 fps`**（基线 `60.0 fps / 2.28 ms`）；
- `HeavyPlowing` 的跨车队共享节流挂在 `EnemyInternal`（`plowHitCdRemaining` + 定长环缓冲记录最近 `4` 个 `convoyId` 的撞击次数，零每帧 `Map`/`Set` 分配！）；`OrbitalVortex` 牵引全程经 `SpatialGrid` 查询，零临时数组；`emp_branch_orb` 全局硬上限 `MAX_ACTIVE_ORBS = 10`（不打爆 `ARC_POOL_SIZE = 48`）；
- 地面预警圈与射程刻度线总量硬上限 `≤ 24` 个并发 Sprite，杜绝满屏噪点；
- **Boss 血条防遮挡**：`.df-boss-bar-wrap` 做紧凑单行化（名+数值内嵌血条、护盾叠于外框流光），同时飘字层对 `y < (bossActive ? 148 : 108)` 的伤害数字自动下移夹紧至安全线以下弹出。

### 1.3 `src/engine/types.ts` 精确增量接口契约（供 M6-A 一次落死）

```ts
// CombatStats 新增
gunRangeBonusPct: number;        // 仅来自武器单部位 gun_range_pct
skillTriggerExpandPx: number;    // 仅来自战靴单部位 trigger_zone_expand（<= 110）

// ActiveSkillState 新增
standby?: boolean;               // true 表示冷却就绪但无目标进入警戒线（如装甲车待命）
effectiveTriggerY: number;

// BattleSnapshot 新增
effectiveGunTriggerY: number;
effectiveCarTriggerY: number | null;
focusOutOfGunRange?: boolean;

// ProjectileSnapshot 新增
arcHeight?: number;              // 温压高抛离地高度（px），仅渲染层叠加偏移与缩放
targetX?: number;
targetY?: number;
flightProgress?: number;         // 0..1 供落点地面收缩预警圈驱动
boomerangHover?: boolean;        // 干冰折返悬停闪烁标记

// HazardKind 扩充
| 'frost_beacon' | 'electric_grid' | 'emp_telegraph' | 'arc_orb'

// HazardSnapshot 新增
vx?: number;
vy?: number;
focusHeat?: 0 | 1 | 2 | 3;       // 激光聚焦升温档位
vehiclePhase?: 'roll_out' | 'plowing' | 'brake_slam' | 'retreat';
pushedCount?: number;            // 装甲车当前顶推权重，供火星/尘烟密度调节
```

- **结算伤害来源规约**：所有 T2/T3 分支造成的伤害在 `damageBySource` 中**统一归入父主动技能 `ActiveSkillId`**，绝不向结算界面泄漏英文升级卡 ID。

---

## 2. `pnpm sim` 可玩性与数值量化门禁（v0.3 必过）

升级 [src/cli/sim.ts](../../../src/cli/sim.ts) 输出以下 **9 项可玩性指标**（`--quick` 检查单关红线，`heavy-test -- pnpm sim --full` 跑千局全流派校准）：

| # | 指标名 | 定义 | 通过门禁 | 解决什么问题 |
| --- | --- | --- | --- | --- |
| 1 | `avgKillY` | 整局所有非召唤怪死亡时 `y` 坐标均值 | **`300–520 px`**（主线白板/中期） | 量化证实纵深战斗已经回归公路中腹 |
| 2 | `spawnKillRate` | 死亡于 `y < 100` 的占比 / 死亡于 `y < 115` 的占比 | **`y<100` 必须 `= 0%`（允许 `< 0.5%`）**；`y<115` **`< 5%`** | 根绝僵尸刚冒头隐身被秒 |
| 3 | `triggerDisciplineRate` | 所有主动技能与主武器发起施放/锁定时目标 `y >= effectiveTriggerY` 的比例 | **`= 100%`** | 验证射程警戒线严格生效、无偷跑 |
| 4 | `midfieldDamageShare` | 全战斗在 `Z2–Z4`（`y ∈ [155, 620]`）造成的总有效伤害占比 | **`≥ 65%`** | 验证主交火面稳定在公路中腹 |
| 5 | `armoredCarAvgPlowSec` | 装甲车单趟 `plowing` 阶段平均持续时长 | **`≥ 1.6s`**（理论满程 `3.1–4.0s`） | 验证战车已告别 `1.5s` 火箭空驶 |
| 6 | `stage1FirstShotSec` | 第 1 关白板开局至首次主武器开火秒数 | **`≤ 4.0s`**（先头兵 `y ∈ [120, 134]` 理论最慢 `3.93s`） | 防止设立 `Z0/Z1` 后开局干等冷场 |
| 7 | `branchBuildRate` | 带核心 10 级内成型 `≥ 1` 个 T3 分支或金卡协同的局占比 | **`≥ 75%`** | 验证词条树不会因卡池稀释无法成型 |
| 8 | `archetypeDpsCv` | 在**标准化高压基准沙盒**（`mid` 战力打第 14/19 关或无尽 1–20 波）下各流派**整套构筑总有效通关秒伤**的变异系数；以及同技能锁卡 `T3-A vs T3-B` 对比 | 流派 **`CV ≤ 15%`**；单对 **`T3-A/B` 差距 `≤ 20%`** | 避免拿待命装甲车单比全场雷罚的伪失衡 |
| 9 | `rangedCoverageCheck` | 断言第 3 关 `spitter@340` 与第 20 关 `lava_orb@480` 可被白板 100% 击中 | **100% 通过** | 防止射程死角导致不可通关 |

> **关键校平注意**：因为 `armored_car` 改为了 `y >= 460` 触发且单趟最多 `4` 段碾压、`beam_ray` 改为动态追踪不照空地、`cyclone` 改为游走追怪，在 **M6-C** 执行千局 `pnpm sim --full` 时，允许在 **`±18%`** 范围内微调各技能 `baseMult` / `baseCooldownSec` 以同时达成 `archetypeDpsCv ≤ 15%` 与既有 20 关通关时长（`90–195s`）。

---

## 3. M6–M7 五卡并行实施蓝图（每卡合入均保证 `pnpm typecheck && pnpm test` 全绿）

调整后的依赖图把所有跨层契约类型与局外属性派生前置到 **`M6-A`**，彻底消除伪并行与中间态编译断链：

```mermaid
flowchart LR
  M6A["M6-A · 数据、契约与局外派生<br/>src/data/* + src/engine/types.ts + src/meta/reducers.ts"]
  M6B["M6-B · 确定性内核重做<br/>src/engine/* + tests/engine-*.test.ts + review-regressions"]
  M6C["M6-C · 模拟校准与压测<br/>src/cli/sim.ts"]
  M7A["M7-A · 表现与音效增强<br/>src/scene/* + src/audio/*"]
  M7B["M7-B · 树形 UI 与图标<br/>src/ui/battle/* + TacticalIcons + ArmoryTab"]
  VERIFY["收尾验收 · 300怪60fps + 实机试玩截图"]

  M6A --> M6B
  M6A --> M7B
  M6B --> M6C
  M6B --> M7A
  M6C --> VERIFY
  M7A --> VERIFY
  M7B --> VERIFY
```

| 卡片 | 精确工作范围 | 关键交付与退出门禁（单卡合入须全绿） |
| --- | --- | --- |
| **M6-A** | `src/data/{zones,skillRegistry,skills,meta,types}.ts`、`src/engine/types.ts`、`src/meta/reducers.ts`、`tests/{data-contracts,meta-reducers}.test.ts`（并同步清理 `battleEngine.ts` / `sim.ts` 对 8 个废弃 `SkillUpgradeId` 的引用） | 落死 `COMBAT_ZONES`、42 树卡（含 `amber` 与元数据）+ 9 枪卡 + 24 协同、2 单部位新宝石词条、4 核心零黑话被动、`§1.3` 全部 TS 增量契约、`deriveCombatStats` 接入、零黑话正则单测全绿、`pnpm typecheck && pnpm test` 全绿 |
| **M6-B** | `src/engine/{battleEngine,offers,damage}.ts`、`tests/engine-*.test.ts`、`tests/review-regressions.test.ts` | 统一 `y<100` 禁火护栏、Boss/召唤师 `y>=140` 倒计时门槛、6 索敌、3 物理（零 NaN 平衡环旋风/共享节流顶推/击退钳制）、`ENTRANCE_STRIDE` + `y∈[120,134]` 先头兵、7 技能状态机、`LV4/LV8` 真实 `offerLevel` 保底 + 先排除后抽取、同步更新装甲车回归断言、`pnpm test` 全绿 |
| **M6-C** | `src/cli/sim.ts` | 输出 §2 全部 9 项指标，跑通 `heavy-test -- pnpm sim --full` 并校准数值使 `archetypeDpsCv ≤ 15%` 与 20 关曲线健康 |
| **M7-A** | `src/scene/BattleScene.ts`、`src/audio/AudioManager.ts` | 10 条带淡雾遮罩 + 射程刻度/警戒标线、抛物线+落点圈、冰晶折返/信标、天基预警+电网、光束共线截断与聚焦白炽升温、旋风倾角、战车阻滞火星尘烟与刹车退场、无人机高空阴影、飘字避让 Boss 血条、`L1_ATLAS_BUDGET_BYTES ≤ 1.35 MB` 未超限 |
| **M7-B** | `src/ui/battle/{SkillPickerModal,BattleHud,battleMeta}.ts*`、`src/ui/lobby/{TacticalIcons,ArmoryTab}.tsx` | `amber` T3 终极分支角标与协同严格分离（按 `offer.kind === 'synergy'`）、互斥警示条、下游分支预告、`gun_range` 图标、核心新被动展示、装甲车「待命警戒」呼吸槽位、紧凑 Boss 血条；实机跑第 1/3/5/20 关截图验收 |

---

## 4. 风险与回滚预案

| 风险 | 影响 | 预案 |
| --- | --- | --- |
| 装甲车 `y >= 460` 在高战力碾压关全程待命 | 玩家以为技能坏了 | UI 槽位显式展示「待命警戒」动态呼吸态；`car_patrol` 卡与 `core_bastion` 核心均可提前放宽触发线；若千局统计 `idleRatio > 60%` 则把基准线回调至 `430` |
| 旋风切向公转把怪甩出屏幕边缘 | 漏怪或视觉穿模 | 位移合成后硬钳制 `x ∈ [e.radius + 10, 530 - e.radius]`、`y ∈ [120, 725]`；`lava_orb` 免疫旋风位移 |
| `beam_ray` 聚焦分支单靶太强碾压扫射分支 | 互斥流派失衡 | 由 M6-C `archetypeDpsCv ≤ 15%` 门禁直接校验升温系数与扫射副束数量 |
| 某局抽卡反复只见 T1 没见 T3 | 构筑感弱 | 已通过 LV4/LV8 里程碑保底 + 核心亲和 `×1.45` + `T3` 权重 `2.80` 保障（实测休闲带核心 10 抽 `T3>=1` 为 **`90.5%`**） |
| 改动 `BattleSnapshot` 字段破坏旧表现层测试 | 单测回归失败 | 新字段统一采用向后兼容可选属性或一次性在 M6-B 同期更新 `tests/` 与契约说明 |

---

## 5. 定稿与开工门槛

- 本套 5 份 Spec 须经 1 轮干净的 **Gemini Carbon (High)** 异构盲审，逐项闭环全部 P0/P1；
- 经研发 owner 审阅通过后，由独立执行会话按 M6-A → M6-B/M7-B → M6-C/M7-A 推进代码实现，本设计会话不直接修改 `src/`。
