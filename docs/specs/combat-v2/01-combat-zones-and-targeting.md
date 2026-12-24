# 01 · 战场纵深、射程分区与物理交互

> 所属规范集：[Deadfire v0.3 战斗纵深与技能系统重设计](README.md)
> 对应实现模块：`src/data/zones.ts`（新增常量）、`src/engine/battleEngine.ts`、`src/engine/targeting.ts`（可拆出）、`src/scene/BattleScene.ts`（公路淡化引导层）

---

## 1. 设计目标

彻底终结 v0.2.0「全技能 `y >= -30` 满屏抢开火、僵尸刚从顶部 HUD 底下露头就死」的扁平体验，建立 **「入场亮相 → 远程点名 → 中远接火 → 中场聚怪/控场 → 近防重器顶推 → 贴墙决死」** 的六层空间纵深节奏。

---

## 2. `540 × 960` 战场六段纵深防线带

以逻辑战场 `540 × 960`、`WALL_Y = 770`、`TURRET = (270, 818)` 为唯一坐标系（距城墙距离定义为 `distFromWall = WALL_Y - y`）：

```mermaid
flowchart TB
  Z0["Z0 · 顶部 HUD 遮挡区  y: -50 ~ 95  (禁火死区，严禁新建锁定与跳字)"]
  Z1["Z1 · 公路入场缓冲带  y: 95 ~ 155   (怪群亮相排队；仅 y >= 110 可被极远程锁定)"]
  Z2["Z2 · 远程狙击带      y: 155 ~ 260  (距墙 510–615px · 电磁穿刺/无人机/温压弹)"]
  Z3["Z3 · 主武器交火线    y: 260 ~ 460  (距墙 310–510px · 主武器/干冰/射线/旋风；毒液怪停在 y=340)"]
  Z4["Z4 · 近程城墙解围带  y: 460 ~ 620  (距墙 150–310px · 装甲车警戒 y=460；熔岩弹拦截 y=480)"]
  Z5["Z5 · 城墙贴脸危急带  y: 620 ~ 770  (距墙 0–150px · 自爆怪 y>=705 炸墙、电网反伤、应急脉冲)"]
  Z0 --> Z1 --> Z2 --> Z3 --> Z4 --> Z5
```

### 2.1 分区边界与常量契约

```ts
export const COMBAT_ZONES = {
  HUD_SAFE_TOP_Y: 95,         // 顶部 HUD + 经验条遮挡下沿
  PROJECTILE_HIT_MIN_Y: 100,  // 子弹/穿透弹/光束命中与端点硬裁剪下界（低于此 Y 一律不结算/销毁）
  GLOBAL_MIN_TRIGGER_Y: 110,  // 任何武器与技能（含射程扩充后）允许发起锁定的最远 Y 坐标
  ENTRANCE_STRIDE_END_Y: 140, // 怪群入场快速推进结束线
  SNIPER_ZONE_TOP_Y: 155,     // Z2 远程狙击带上沿
  GUN_BASE_TRIGGER_Y: 260,    // Z3 主武器基础起射 Y 坐标（距墙 510px）
  SPITTER_STOP_Y: 340,        // 毒液喷吐者停火线（位于 Z3 内，主武器与全部中远程技均可命中）
  CAR_BOSS_TRIGGER_Y: 380,    // 装甲车面对 Boss 提前触发警戒线
  CLOSE_RANGE_Y: 450,         // 近防增伤宝石判定线（WALL_Y - 320，与 balance-v1.md 一致）
  CAR_BASE_TRIGGER_Y: 460,    // Z4 装甲车基础地面警戒线（距墙 310px）
  LAVA_ORB_INTERCEPT_Y: 480,  // 熔岩弹自动最高优先级拦截线（位于主武器射程内）
  DANGER_ZONE_TOP_Y: 620,     // Z5 城墙危急带上沿
  BOMBER_EXPLODE_Y: 705,      // 辐射自爆体死亡炸墙线（WALL_Y - 65）
  WALL_Y: 770,                // 城墙防线物理线
} as const;
```

### 2.2 射程与触发带总表（无死角校验）

| 单位 / 技能 | 基础触发条件 (`enemy.y >= triggerY`) | 距城墙距离 | 可打 `spitter@340` | 可打 `lava_orb@480` | 扩充上限 (`minTriggerY`) | 弹道/视觉裁剪 |
| --- | --- | --- | --- | --- | --- | --- |
| **主武器（先锋步枪）** | `>= 260` | `≤ 510 px` | 是 | 是 | `110`（最多 `+150 px`） | 先做裁剪线段碰撞，再于步末销毁 `y < 100` 弹道，不飘字 |
| **电磁穿刺** | `>= 115` | `≤ 655 px` | 是（高优） | 是 | `110` | 天基瞬发；预警期目标若 `y < 100` 冻结最后合法坐标 |
| **巡航无人机** | `>= 120` | `≤ 650 px` | 是（高优） | 是（最高优） | `110` | 巡航圆心钳制 `y ∈ [160, 560]` |
| **温压弹** | `>= 165` | `≤ 605 px` | 是 | 是（空炸可及） | `110` | 高抛跳过沿途碰撞，落点钳制 `x ∈ [45, 495], y ∈ [125, 740]` |
| **旋风加农** | `>= 195`（生成 `y ∈ [Math.max(150, triggerY+15), 620]`） | `≤ 575 px` | 是 | 是 | `115` | 游走风心硬钳制 `y ∈ [150, 660]`，牵引/伤过滤 `y < 100` |
| **高能射线** | `>= 200` | `≤ 570 px` | 是 | 是 | `110` | 欧氏 `BEAM_MAX_DIST = 780`，共线参数裁剪 `y >= 100` 与 `x ∈ [0, 540]` |
| **干冰弹** | `>= 220` | `≤ 550 px` | 是 | 是 | `110` | 最大航距 `590 px` 后气化；步末裁剪 `y < 100` |
| **重装装甲车** | 地面怪 `>= 460`（Boss `>= 380`） | `≤ 310 px` | 默认否（`car_patrol` 1 层即 `340` 可打） | 否（仅地面） | `260`（需 `car_patrol` / 宝石） | 推至 `y = 180` 急刹震荡退场，永不冲出顶边 |

> **关键不变量**：
> 1. **远程怪零死角**：`spitter@340` 处于主武器与 6 个对空/全距技能射程内；`lava_orb@480` 处于主武器与全部对空技能射程内。即使玩家纯白板 0 技能，也能 100% 击中全部必杀目标。
> 2. **HUD 顶边绝对禁火（含 Boss 统一护栏）**：在 `applyDamageToEnemy` 入口强制执行统一硬护栏——**`if (enemy.y < COMBAT_ZONES.PROJECTILE_HIT_MIN_Y) return zeroHit`**（含 Boss 在内一律拦截，`burn` DoT 在 `y < 100` 期间暂停跳字与扣血；`syn_orbital_laser`、`emp_chain` 与全部 AoE `queryCircle` 均显式跳过 `e.y < 100` 实体）。同时所有 Boss 与 `necro_summoner` 的 `specialTimer` **仅在 `e.y >= COMBAT_ZONES.ENTRANCE_STRIDE_END_Y (140)` 后开始倒计时**，彻底消灭 Boss 在 `Z0` 禁火区白嫖护盾或隔空震地。
> 3. **弹道裁剪时序不吞命中**：`updateProjectiles` 必须**先**将当帧位移线段 `[prev, curr]` 共线裁剪至 `y >= 100` 并对 `e.y >= 100` 的候选怪做连续 `segmentCircleHit`，**再**于步末将 `p.y < 100` 的弹道置 `dead = true`。

### 2.3 入场推进加速（`ENTRANCE_STRIDE`）与首枪延迟保障

设立 `Z0/Z1` 禁火区后，若僵尸仍从 `y = -50` 以 `34 px/s` 慢挪，玩家开局前 8–9 秒会面临「干等没怪打」的冷场。采用两项精确规则解决：

1. **通用入场快步（Entrance Stride）**：
   - 任何存活怪物（含 Boss）只要 `y < 140` 且未处于冻结/眩晕/减速状态，实际移动速度临时乘以入场系数：
     - 普通与精英怪：`1.45×`（例如 `walker` `34 → 49.3 px/s`）；
     - 章节 Boss：`1.80×`（例如 `boss_meltdown` `18 → 32.4 px/s`，`y=-20` 入场后 `~4.9s` 踏过 `y=140`，`~8.6s` 进入主武器射程，比旧版更有压迫登场感）。
   - 一旦 `y >= 140`，立刻平滑恢复为正常配表移速（不触发额外事件）。
2. **首波先头部队（Stage Wave 1 Vanguard）**：
   - 每一局（主线与无尽）第 1 波的前 **2 只**普通怪强制限定从 **`{walker, runner}`** 中抽取，跳过负坐标队列，在 `t = 0.0s` 直接生成于公路清晰可见上端 **`y ∈ [120, 134]`**（已完整走出顶部 HUD 下沿）；
   - 算例（最慢双行尸且均落在 `y = 120`）：`(140 - 120) / (34 × 1.45) + (260 - 140) / 34 = 0.405s + 3.529s =` **`3.93s < 4.0s`**（100% 种子稳过门禁；含 `runner` 则 `≤ 2.0s`）；若装备任意核心，首击更快至 `0.1–2.8s`。
   - 第 1 波其余 `count - 2` 只怪按 `delaySec = (i - 1) * stepDelay`（`i >= 2`）从 `y ∈ [-50, 10]` 持续涌出，消除首段空窗。

---

## 3. 六大差异化索敌原型（`TargetMode`）

替换原有的单维度 `closest_wall / drone_priority / highest_hp`，统一签名：

```ts
export type TargetMode =
  | 'closest_wall'      // 最近威胁：触发带内 max(y)
  | 'farthest_threat'   // 最远高危后排：优先 isRanged / summoner，其次 min(y)
  | 'densest_cluster'   // 最密尸潮：SpatialGrid 采样 radius=105px 邻域加权密度最高点
  | 'highest_hp'        // 最高血量首领：优先 isBoss > isElite > (hp + shieldHp)
  | 'anti_air_priority' // 对空优先：flying > lava_orb > isBoss/isElite > max(y)
  | 'breach_defense';   // 近防警戒：仅地面怪 y >= triggerY，按危险度排序
```

### 3.1 统一索敌前置过滤管线

任何索敌函数按严格顺序执行 4 步：

1. **合法性与禁火裁剪**：过滤 `e.dead === true`、`(!canHitAir && e.flying)`、`e.y < Math.max(COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y, effectiveTriggerY)`（对 `breach_defense` 而言，Boss 额外适用 `computeEffectiveTriggerY(380, totalCarBonusPx, 260)`）；
2. **危急熔岩弹紧急覆盖（`lava_orb@540`）**：当 `canHitAir === true` 且存在 `kind === 'lava_orb' && e.y >= 540` 时，除非玩家手动集火目标本身就是某颗 `lava_orb`，否则主武器与 `anti_air_priority`（无人机）优先拦截最靠墙熔岩弹，防止误点 Boss 导致 2 秒内连吃 360 爆伤；
3. **手动点选集火覆盖（见 §3.3）**：若玩家激活了 3s 集火目标，且该目标通过第 1 步校验，则对 `closest_wall`、`farthest_threat`、`highest_hp`、`anti_air_priority` 四个点锁原型直接返回该目标；`densest_cluster` 改为将集火目标坐标设为额外 **`+550`** 密度权重（压过普通 4–5 只扎堆群）；`breach_defense` **仅在集火目标为地面怪且已越过 `effectiveTriggerY` 时**覆盖（严防点了一下后排小怪就把救场装甲车误拉出击！）；
4. **熔岩弹常规自动拦截（`lava_orb@480`）**：若无手动集火且存在 `kind === 'lava_orb' && e.y >= 480`，主武器、无人机、干冰弹、高能射线与电磁穿刺强制优先拦截最靠墙的熔岩弹（保证 0 手动点击亦可通关第 20 关）；
5. **模式评分排序**：
   - `closest_wall`：`score = e.y`；
   - `farthest_threat`：`score = (e.isRanged ? 5000 : 0) + (e.kind === 'necro_summoner' ? 4000 : 0) + (e.flying ? 1500 : 0) + (COMBAT_ZONES.WALL_Y - e.y)`；
   - `densest_cluster`：在通过第 1 步过滤的合法候选中（**无硬编码 `175` 截断，完整吃满 `trigger_zone_expand`**），以 `SpatialGrid` 查半径 `105px` 内可命中且 `y >= 100` 的怪数 `n`，`score = n * 100 + e.y * 0.15 + (focusMatch ? 550 : 0)`；返回加权质心 `(cx, cy)`；
   - `highest_hp`：`score = (e.isBoss ? 1e9 : 0) + (e.isElite ? 1e7 : 0) + e.hp + e.shieldHp`；
   - `anti_air_priority`：`score = (e.kind === 'lava_orb' ? 2e5 : 0) + (e.flying ? 1e5 : 0) + (e.isBoss || e.isElite ? 2e4 : 0) + e.hp * 0.01 + e.y`；
   - `breach_defense`：`score = e.y + (e.kind === 'bomber' ? 80 : 0) + (e.isBoss ? 60 : 0) + (e.kind === 'riot_shield' ? 25 : 0)`。

### 3.2 射程扩充公式（统一纯函数）

```ts
export function computeEffectiveTriggerY(
  baseTriggerY: number,
  bonusRangePx: number,
  minAllowedY: number = COMBAT_ZONES.GLOBAL_MIN_TRIGGER_Y,
): number {
  return Math.max(minAllowedY, Math.round(baseTriggerY - Math.max(0, bonusRangePx)));
}
```

- **主武器射程扩充**：`gunRangeBonusPx = Math.min(150, Math.round(510 * (gunRangeCardPct + gemGunRangePct)))`（`gun_range` 卡每层 `+12%` ≈ `+61px`；`gun_range_pct` 仅投武器单部位、神话 `+25%` ≈ `+127.5px`，确保永远留有局内成长余地；一旦 `effectiveGunTriggerY <= 110`，`offers.ts` 自动将 `gun_range` 移出抽卡池，绝不刷废卡）。
- **技能警戒带扩充**：`trigger_zone_expand` 仅投战靴单部位（上限 `+110px`），与 `car_patrol`（每层 `+120px`）及 `core_bastion`（`+40px`）累加为 `totalCarBonusPx`，仍经统一公式 `computeEffectiveTriggerY(isBoss ? 380 : 460, totalCarBonusPx, 260)` 硬钳制；其他支持扩域技能均硬钳制在各自 `minTriggerY`（`110–115`）。

### 3.3 手动点选集火交互边界

- 点击区域有效范围：`y ∈ [100, 770]`，`x ∈ [0, 540]`（点击顶部 HUD 下沿以上的遮挡区忽略）；
- 命中半径 `96 px` 内取距点击点最近存活怪，挂载 `3.0s` 集火准星；
- **新增提示态**：若玩家手动点选了位于主武器射程线（`effectiveGunTriggerY`）之外的远端怪，准星显示为「青蓝瞄准虚环」（提示「仅电磁/无人机等远程技能会先手响应，主武器将在其进入交火线后集火」），目标进入交火线瞬间转为「琥珀实环」；
- 目标死亡、飞出 `y < 100` 或被传送回顶（单步 `Δy < -200`）时立即自动清除准星。

---

## 4. 三大空间物理交互模型

告别旧版「单调直线拉点 / 瞬移击退」的纸片物理，引擎统一拆为 3 种明确语义的力学行为：

### 4.1 瞬时击退（`InstantKnockback`）

- **适用**：温压弹爆心、干冰弹微退（分支）、紧急防线脉冲、刹车终段震荡波。
- **规则**：
  - 沿 `-Y` 方向回退 `distPx`；
  - 触发后赋予 `0.40s` `knockbackImmuneRemaining` 韧性窗口（紧急防线脉冲无视该韧性，且**击退下界同样统一改为 `Math.max(105, e.y - 260)`**）；
  - **硬顶边界钳制**：`enemy.y = Math.max(105, enemy.y - distPx)`（常规击退严禁把怪推回 `y < 105` 的 HUD 遮挡区看不见！仅 `teleport_chance` 空间传送仍送回顶部缓冲带并清集火准星）；
  - 重装精英（`frost_brute` / `pyro_hulk` / `volt_stalker` / `necro_summoner`）击退距离系数 `×0.50`；Boss 免疫常规击退（仅紧急脉冲可打断小退 `24px`）。

### 4.2 重装持续顶推（`HeavyPlowing`）

- **适用**：`armored_car`（重装装甲车）与 `doomsday_tank`（旗舰主战坦）。
- **物理机制（逐 60Hz 帧结算）**：
  1. 维护战车保险杠前缘碰撞盒：`x ∈ [car.x - halfW, car.x + halfW]`、`y ∈ [car.y - bumperHalfH - 10, car.y + halfH * 0.4]`（`armored_car`：`halfW = 27`, `bumperHalfH = 26`；`doomsday_tank`：`halfW = 48`, `bumperHalfH = 38`）；
  2. 对盒内每名存活**地面怪**（`!e.flying`）：
     - **持续顶推（零穿模、确定性侧推）**：非 Boss 地面怪在碰撞盒内统一按 `targetY = car.y - bumperHalfH - e.radius * 0.35`（钳制 `y >= 115`）紧贴车头同步北上；重装精英**不走低倍率后滑穿模**，而是计 `2.5` 阻滞权重并施加横向滑移速度 `sideSign * 55 px/s`（`sideSign = Math.abs(e.x - car.x) < 1 ? (e.id % 2 === 0 ? 1 : -1) : Math.sign(e.x - car.x)`），约 `0.8–1.0s` 后自然从车头两侧滑脱分流；
     - **跨车共享受击节流与单趟段数上限（防多车叠加爆炸）**：每次出击（含 `car_fleet` 并排车队与 `doomsday_tank`）共用同一 `convoyId`；受击冷却 **`0.55s` 挂在 `EnemyInternal.plowHitCdRemaining` 上**（同帧多辆重叠战车绝不重复扣血，车队价值回归「封锁全宽公路」），且每只怪对同一 `convoyId` 最多承受 **`4` 次碾压伤害 + `1` 次终段急刹震荡**（超出后继续顶推位移不再重复扣血）；Boss 免疫位移，改受 `50%` 强减速（`0.6s`）并同样受共享 `0.55s` 节流与 `4` 段上限约束；
     - **阻滞阻力（Vehicle Drag）**：统计本帧车头正顶着的权重 `pushedUnits`（普通怪 `1`、精英 `2.5`、Boss `4`）：
       $$\text{effectiveSpeed} = \text{baseSpeed} \times \max\Big(0.65,\; 1 - \text{dragPerUnit} \times \text{pushedUnits}\Big)$$
       默认 `dragPerUnit = 0.04`（顶 `9` 普通怪达最低底速 `123.5 px/s`）；`car_branch_dozer`（「钢铁推土墙」）阻滞减半为 `0.02`。
  3. **终段急刹震荡（`brake_slam`）**：抵达 `car.y <= 180` 时停推进、触发 `0.30s` 前倾急刹，将车头前方 `radius = halfW * 1.8` 内地面怪再向前震退 `45px`（仍钳制 `y >= 105`）并附眩晕 `0.8s`（`dozer` 分支 `1.6s`）。

### 4.3 旋风轨道卷旋牵引（`OrbitalVortex`）

- **适用**：`cyclone`、`fire_tornado`、`blizzard_vortex`。
- **物理机制（防除零 `NaN`、真实平衡环轨道、防瞬移越界）**：
  - 仅作用于 `e.y >= COMBAT_ZONES.PROJECTILE_HIT_MIN_Y (100)` 的存活目标，对风心半径 `h.radius` 内非 Boss 目标（`dx = e.x - h.x`, `dy = e.y - h.y`, `dist = Math.hypot(dx, dy)`）：
    - **零距安全单位向量**：当 `dist < 1e-3` 时取确定性相位 `(ux, uy) = (Math.cos(e.animPhase), Math.sin(e.animPhase))`，否则 `(ux, uy) = (dx / dist, dy / dist)`（杜绝 `0 / 0 = NaN` 穿过 `clamp` 制造永久无敌幽灵！）；
    - 设理想内旋轨道半径 `orbitR = clamp(h.radius * 0.28, 20, 42)`；
    - **带平衡环恢复力的径向速度**（`> 0` 向心，`< 0` 离心推回轨道）：
      - `dist > orbitR`：`vRadial = h.pullSpeed * eliteScale`；
      - `dist <= orbitR`：`vRadial = -0.35 * h.pullSpeed * (1 - dist / orbitR) * eliteScale`；
      其中 `eliteScale = e.isElite ? 0.45 : 1.0`；
    - **切向公转角速度**：叠加逆时针（偶 ID 顺时针）切向速度 `vTangential = h.orbitAngularSpeed * clamp(dist, orbitR, h.radius) * eliteScale`（默认 `1.83 rad/s ≈ 105°/s`），并标记 `e.inVortexRemaining = 0.35`（供 `syn_elemental_chaos` 统计风系异常）；
    - **位移合成与防瞬移硬界钳制**（引用 `BASE_STATS.ARENA_WIDTH`）：
      ```ts
      const nextX = e.x + (-ux * vRadial - uy * vTangential) * DT;
      const nextY = e.y + (-uy * vRadial + ux * vTangential) * DT;
      e.x = clamp(nextX, e.radius + 10, BASE_STATS.ARENA_WIDTH - e.radius - 10);
      e.y = clamp(nextY, Math.min(e.y, 120), Math.max(e.y, COMBAT_ZONES.WALL_Y - e.radius));
      ```
    - **Boss 交互**：免疫轨道位移，改为持续 `25%` 减速并标记 `inVortexRemaining = 0.35`（`0.35s` 刷新）。
    - **空中怪交互**：`bat_mutant` 等飞行怪可被旋风卷入，`lava_orb` **不受旋风牵引位移**（防止风把熔岩弹甩出屏幕或异常加速砸墙，但仍承受旋风伤害）。

---

## 5. 直觉式战场射程视觉引导（零画面破坏）

为了在不破坏废土公路沉浸感的前提下让玩家**一眼看懂「射程分工」**，在 `BattleScene` 的背景之上、实体之下新增一层轻量 `rangeGuideLayer`（全部使用复用 `pixel_white` / `shadow_ellipse` 拉伸，**0 字节新增图集占用**）：

| 视觉元素 | 位置 | 平时表现 | 动态高光反馈 |
| --- | --- | --- | --- |
| **顶部淡雾遮挡过渡** | `y ∈ [0, 110]` | **`10` 条 `540 × 11 px` 的 `pixel_white` 横向条带叠排**（`alpha` 按二次缓动从 `0.65` 递减至 `0.03`，因 PixiJS 单张 Sprite 不支持顶点渐变；合批仅 1 次 DrawCall，0 新增图集字节） | 僵尸跨过 `y = 110` 时如同冲破尘雾正式现身，视觉自然隐藏 `Z0` |
| **主武器交火刻度线** | `y = effectiveGunTriggerY`（默认 `260`） | 极淡琥珀细虚线（`alpha 0.16`），仅左右公路肩各绘 `36px` 短标线 + 中央微弱点阵，不遮路中僵尸 | 选了射程卡后平滑上移并 `alpha 0.48` 脉冲 `1.2s`；首只怪越线瞬间轻闪一次 `0.32` |
| **装甲车警戒标线** | `y = effectiveCarTriggerY`（默认 `460`） | **仅在已解锁 `armored_car` 时显示**；左右路沿极淡黄黑斜纹警示桩（`alpha 0.18`） | 有地面怪越线且冷却就绪准备发车时，淡黄光带横扫 `0.35s`（`alpha 0.45`）并伴随引擎启动 |
| **技能待命与触发提示** | 底部主动技能槽位 | `armored_car` 冷却完毕但无地面怪越线时，槽位显示微呼吸青黄边「待命警戒」（非灰色冻结），玩家立刻明白车在蹲怪救场而不是卡死了 | 一旦越线即刻发车并切回冷却倒计时 |

---

## 6. 边界条件检查清单

- `triggerY` 扩充叠加异常（如多颗宝石+词条）：`computeEffectiveTriggerY` 硬钳制 `>= 110`（装甲车 `>= 260`），永不越界。
- 空中怪叠压在装甲车 `y >= 460` 上方：因 `breach_defense` 强制校验 `!e.flying`，纯飞蝠波次绝不会误触发空跑装甲车。
- `SpatialGrid` 边界查询：所有 `queryCircle`、`querySegment` 坐标传入前做安全夹紧，避免 `y < -50` 越界索引。
- 2× 倍速确定性：入场加速、持续顶推阻滞、轨道卷旋均严格使用固定步长 `DT = 1/60`，禁用渲染帧率依赖。
