# 02 · 技能谱系、运动学状态机与手感参数

> 所属规范集：[Deadfire v0.3 战斗纵深与技能系统重设计](README.md)
> 依赖规范：[01-combat-zones-and-targeting.md](01-combat-zones-and-targeting.md)（纵深带、索敌原型、三大物理模型）
> 对应实现模块：`src/data/skills.ts`、`src/data/skillRegistry.ts`（新增注册表）、`src/engine/battleEngine.ts`

---

## 1. 设计原则：每个技能都必须有不可替代的「空间签名」

在 v0.2.0 中，7 个技能几乎共享同一个「全屏索敌 → 发射/原地放圈」模板。v0.3 要求任意玩家**遮住伤害数字和图标，仅看剪影与运动轨迹，就能 1 秒分辨这是哪个技能**：

| 技能 | 战术区间 | 索敌原型 | 运动学签名（一眼辨识） | 对空 | 最克制对象 |
| --- | --- | --- | --- | --- | --- |
| **主武器 · 先锋步枪** | `Z3` 中远 (`y≥260`) | `closest_wall` | 高速直弹连射、平行弹道、受射程线约束 | 是 | 常规压线群、近身熔岩弹 |
| **温压弹 (`thermobaric`)** | `Z2–Z3` 远中 (`y≥165`) | `densest_cluster` | 高抛弧线炮弹 + 地面落点红圈预警 + 冲击波击退（可衍生燃油火海/子母弹） | 是 | 中远密集尸潮、行尸、冻原巨汉 |
| **干冰弹 (`dry_ice`)** | `Z3` 中程 (`y≥220`) | `closest_wall` | 限程平行冰锥（可衍生往复折返双穿 / 冰爆脉冲信标） | 是 | 疾走猎犬、自爆体（防炸墙）、火免重装 |
| **电磁穿刺 (`emp_strike`)** | `Z2+` 全距 (`y≥115`) | `farthest_threat` | 0.18s 天基预警细弧 + 瞬发落雷点名（可衍生跃迁弹射电球/高压电网） | 是 | 后排毒液怪、信号呼唤者、翼膜飞蝠、铁门盾卫 |
| **高能射线 (`beam_ray`)** | `Z3` 中远 (`y≥200`) | `highest_hp` | 动态甩枪追踪（终点不穿顶）· 聚焦升温引爆 **vs** 扇面扫射折射 | 是 | 钢铁推土巨兽、极寒泰坦、高血精英 |
| **旋风加农 (`cyclone`)** | `Z3` 中场 (`y≥195`) | `densest_cluster` | 主动游走追怪 + 密群盘旋轨道卷旋（做球聚怪 **vs** 漫游风刃） | 是 | 散落多路尸潮、飞蝠群 |
| **重装装甲车 (`armored_car`)** | `Z4` 近防 (`y≥460`) | `breach_defense` | 警戒待命蓄势 → `190px/s` 阻滞顶推清街 → 终点急刹震荡 | 否* | 破线压脸地面尸潮、盾卫阵 |
| **巡航无人机 (`drone_strike`)** | `Z2+` 全距 (`y≥120`) | `anti_air_priority` | 升空飞入战场 → 绕目标俯瞰盘旋扫射 → 换靶猎杀返航 | 是 | 翼膜飞蝠、熔岩弹、毒液怪、首领 |

> \* `armored_car` 基础仅对地；选择 T3 分支 `car_branch_gunner`（「武装突击车」）或协同 `syn_tesla_ram` 后获得车载副武器有限对空能力。

---

## 2. 主武器（先锋突击步枪）v0.3 契约

- **基础参数**：`baseTriggerY = 260`（距城墙 `510 px`），`minTriggerY = 110`（硬上限 `660 px`）；射速 `2.4 发/s`，弹速 `780 px/s`，`maxHits = 1`，基础倍率 `gunMult`。
- **弹道裁剪时序**：每帧**先**将位移线段裁剪至 `y >= 100` 完成 `segmentCircleHit`，**再**于步末将 `y < 100` 的弹道置 `dead = true`（不穿顶飘字且不吞 `y = 110` 合法目标）。
- **射程成长**：新增局内改装卡 `gun_range`（每层 `+12%` 射程即 `+61 px`，上限 2 层；达 `y = 110` 自动移出抽卡池）与单部位武器红宝石词条 `gun_range_pct`（神话 `+25%` ≈ `+127.5 px`）；保留既有 `gunMult` 线性规则，基础齐射来自宝石/枪皮时不减单发倍率。
- **反冷场兜底**：按 [01 §2.3](01-combat-zones-and-targeting.md)，第 1 波前 2 只怪（限 `walker/runner`）生成于 `y ∈ [120, 134]`，配合 `1.45×` 入场推进，100% 种子白板首枪 `≤ 3.93s`。

---

## 3. 七大主动技能完整状态机与参数

> **通用阶数成长统一契约（决策 CV4）**：`rankDamageMult = 1 + 0.16 * (skillRank - 1)`，其中 `skillRank = 1 (T1) + sum(已选该技能 T2 与 T3 节点层数)`。**凡归属于某主动技能 T1/T2/T3 树节点的直接伤害与衍生子伤害（油海、子母弹、冰碎、极寒信标、跃迁电球及路径电弧、高压电网、焦点核爆、漫游风刃、车载机枪）基础 `×ATK` 倍率一律乘以该技能当前 `rankDamageMult`**；跨技能金色 `SYNERGIES` 保持 [balance-v1.md](../../balance-v1.md) 独立倍率公式不变。全部子伤害在 `damageBySource` 中统一归入父技能 `ActiveSkillId`（杜绝结算页泄漏英文卡 ID）。

### 3.1 温压弹（`thermobaric` · `fire` · 高抛轰炸 + 燃油火海衍生）

- **定位**：远中程密集区破阵炮火，高爆击退 + 持续点燃。
- **基础数值**：CD `3.4s`、触发 `y >= 165`、爆心半径 `75 px`、基础倍率 `1.95`（燃伤 `4s`，每 `0.5s` `max(0.30×ATK, 1.2% MaxHP)`，Boss 截断 `0.45×ATK`）、瞬时击退 `34 px`。
- **运动学（废除直线飞弹，飞行期跳过沿途碰撞）**：
  - 索敌 `densest_cluster`（落点统一钳制 **`x ∈ [45, 495], y ∈ [125, 740]`**）；
  - **高抛抛物线插值**：
    ```ts
    tFlight = clamp(0.42 + dist / 1450, 0.45, 0.80); // 秒（core_thermo 乘 0.85）
    u = elapsed / tFlight; // 0 → 1
    groundX = lerp(startX, targetX, u);
    groundY = lerp(startY, targetY, u);
    arcOffset = 4 * 95 * u * (1 - u); // 抛物线最高腾空 95px
    visualScale = 0.95 + 0.42 * (arcOffset / 95); // 近大远小投掷感
    ```
  - **飞行期豁免与落地预判**：与 `drone_bomb` 一样，**高抛飞行期（`u < 1`）跳过沿途 `querySegment` 碰撞**（绝不被城墙前小怪挡炸），严格在 `u >= 1` 落地帧引爆！发射帧起在 `(targetX, targetY)` 地面投射收缩预警光圈（`alpha 0.25 → 0.55`），落点预判 `0.35 * vy * tFlight` 提前量。
- **状态机**：`aim_launch → parabolic_flight → impact_detonate → (optional) fuel_zone / cluster_split`。
- **机制质变（对应 `03` 树节点）**：
  - `thermo_radius`（冲击扩容）：半径 `+30%`、击退 `+20 px`；
  - `thermo_burn`（铝热残焰）：燃伤 `+60%`、持续 `+2s`；
  - `thermo_extra`（连发温压）：额外连发 `+1` 枚（间隔 `0.18s`，偏移 `±38 px` 后必须二次钳制 `x ∈ [45, 495], y ∈ [125, 740]`）；
  - **T3-A `thermo_branch_fuel`（封路油海 · 吸收「燃油弹」玩法）**：每次主弹落地在原地泼洒 **半径 `72 px`、持续 `4.0s` 的烈焰油海**（每 `0.5s` `0.62×ATK` 火伤 × `rankDamageMult` + 刷新点燃 + `20%` 减速；**同源油海对同一敌人在同一 `0.5s` 窗口内最多结算 `1` 次**，连发重在铺开面积而非叠毒）；
  - **T3-B `thermo_branch_cluster`（子母爆弹）**：主弹爆炸时向四周抛射 **3 枚小燃弹**（落距 `75–105 px`，偏移后二次钳制 `x ∈ [45, 495], y ∈ [125, 740]`，`tFlight = 0.34s`，各造成 `0.55×` 主弹伤害、半径 `52 px` 与 `20 px` 击退）。

### 3.2 干冰弹（`dry_ice` · `ice` · 限程穿透 + 折返 / 冰爆信标）

- **定位**：中程防线控场与防自爆核心，强力减速 + 冻结脆裂。
- **基础数值**：CD `2.9s`、触发 `y >= 220`、基础倍率 `1.45`、弹速 `680 px/s`、`maxHits = 3`、**最大单程航距 `590 px`**（`core_cryo` `+60 px`；到达航距或飞出 `y < 100` 即气化），减速 `40% / 3.0s`、冻结率 `35% / 1.8s`、命中轻退 `10 px`。
- **状态机**：`launch → travel_outbound → (endpoint_pause_return | dissipate)`。
- **机制质变**：
  - `ice_pierce`（深寒贯穿）：穿透人数 `+2`、冻结概率 `+22%`；
  - `ice_freeze_dur`（脆裂深冻）：冻结延长 `+1.0s`，解冻爆发 `55 px` 范围 `0.90×ATK`（× `rankDamageMult`）冰碎伤 + `3s` 冰碎易伤（`+25%`）；
  - `ice_extra`（齐射冰锥）：每次发射额外 `+1` 枚，**严格采用平行等距车道（`laneSpacing = 20 px`，与主瞄准角完全一致，绝不用 `±10°` 扇形漏打正中怪！）**；
  - **T3-A `ice_branch_boomerang`（往复冰刃）**：去程满足 **`hitsDone >= maxHits || traveledPx >= maxRange || y <= 115` 三者任一**即就地悬停 `0.12s` 旋转闪烁，随后**清空 `hitIds` 并重置 `hitsDone = 0`**，沿反向微追踪 `TURRET_X` 飞回 `y >= 750`（或回程再次满 `maxHits`）后消散，实现密集尸潮稳定双向二次穿透；
  - **T3-B `ice_branch_beacon`（极寒信标 · 吸收「冰暴发生器」玩法）**：每次施放首枚冰锥命中首个目标（或终点）时空投部署 **1 座持续 `3.6s` 的脉冲击冻信标**（每 `0.9s` 向 `82 px` 爆发 1 圈极寒脉冲，`0.75×ATK` × `rankDamageMult` 冰伤 + `55%` 概率冻结 `1.2s`，第 4 拍碎裂终爆）。

### 3.3 电磁穿刺（`emp_strike` · `electric` · 全距狙击 + 跃迁电球 / 电网）

- **定位**：全战场最远点名狙击与打断技能，唯一开局可越过半屏直击后排毒液怪/召唤师/飞蝠的战略武器。
- **基础数值**：CD `3.6s`、触发 `y >= 115`（索敌 `farthest_threat`）、基础倍率 `2.20`、**`0.18s` 天基锁头预警电弧（`core_emp` 缩至 `0.12s`）→ 瞬发落雷**、麻痹 `0.50s`、感电易伤 `4.0s (+20%)`、落点溅射 `55 px (50% 伤)`。
- **状态机**：`lock_telegraph (0.18s) → bolt_strike → chain_bounce → (optional) orb_spawn / grid_tether`。
  > **边界**：预警期间仅在 `!target.dead && target.y >= 100` 时更新跟踪坐标；若目标死亡或被传送至 `y < 100`，坐标立即冻结在最后合法位置劈落溅射 `55 px`（绝不跟进 `Z0`！）。
- **机制质变**：
  - `emp_chain`（连锁电弧）：命中后向 `160 px` 内（仅 `y >= 100`）额外弹射 `+2` 目标（每跳 `0.65×` 衰减）；
  - `emp_shock`（神经麻痹）：感电易伤 `+15%`，麻痹延长 `+0.25s`；
  - `emp_cd`（电容速充）：该技能冷却 `-18%`（仍受全局 `60%` CDR 硬上限约束）；
  - **T3-A `emp_branch_orb`（跃迁电球 · 吸收「跃迁电子」玩法）**：每次落雷额外弹出 **2 枚高速弹射电球**（移速 `280 px/s`，持续 `3.2s`，**全局同屏硬上限 `MAX_ACTIVE_ORBS = 10`**，超限淘汰最老球）：搜寻半径 **`220 px`**（`y ∈ [115, 730]`）优先跳向未连续命中的最近目标；**单目标退化规则**：场上仅剩 1 名敌人时向距其 `90 px` 切向弹开再折返撞击，保证打单 Boss 也能吃满 **`6` 跳**（每跳 `0.65×ATK` × `rankDamageMult` + `0.25s` 麻痹，**仅在弹跳命中瞬间 emit `chain_arc`，绝不打爆 `ARC_POOL_SIZE = 48`**）；飞行路径每 **`0.25s`** 对 `38 px` 内敌人造成 **`0.28×ATK`**（× `rankDamageMult`）路径灼伤；
  - **T3-B `emp_branch_matrix`（高压电网）**：落雷命中后在目标与最近 `180 px` 内的另一名合法敌人之间（无第二目标则在目标处展开横跨 `150 px` 固定桩）拉起持续 **`2.8s` 的高压电离电网**（宽度 `24 px`，每 `0.35s` 结算 `0.55×ATK` × `rankDamageMult` 雷伤 + `30%` 减速 + 刷新感电），切断公路通路。

### 3.4 高能射线（`beam_ray` · `energy` · 动态追踪 + 聚焦熔毁 / 扫射折射）

- **定位**：彻底告别「锁死角度傻照顶栏」。动态跟踪重装精英/Boss 或横扫密集尸潮的中远线能量武器。
- **基础数值**：CD `4.3s`、触发 `y >= 200`（基础索敌 `highest_hp`）、持续 `1.4s`（每 `0.2s` 1 段 = `7` 段）、束宽 `26 px`、基础单段倍率 `0.60`（高频触发系数 `×0.25`）、**`BEAM_MAX_DIST = 780 px`**。每次受击刷新目标 `beamHitRecentRemaining = 0.6s`（供 `syn_elemental_chaos` 统计能量系异常）。
- **状态机（3 态动态追踪与精确共线裁剪）**：
  1. `acquiring`（`0.08s` 充能细瞄准线指向目标）；
  2. `tracking`（核心运转）：
     - 若锁定目标存活且 `y >= 110`，光束以最大角速度 **`ω = 72°/s`** 平滑转向追踪该目标；
     - 若目标死亡或退回 `y < 110`，立即切换最近合法目标（`y >= 110`）并以 **`140°/s`** 快速甩枪衔接（沿途敌人照样吃灼烧！）；
     - **光束终点参数共线裁剪公式（绝不折弯、绝不穿入 HUD）**：
       ```ts
       const sinT = Math.sin(theta), cosT = Math.cos(theta);
       const yClipDist = sinT < -1e-4 ? (100 - 818) / sinT : BEAM_MAX_DIST;
       const xClipDist = cosT < -1e-4 ? (0 - 270) / cosT : cosT > 1e-4 ? (540 - 270) / cosT : BEAM_MAX_DIST;
       const clipDist = Math.min(BEAM_MAX_DIST, yClipDist, xClipDist);
       // 追踪态停在目标处 (+40 / 穿透 +140)；扫射态 (无单一目标) 直接取 clipDist
       const endDist = isSweeping ? clipDist : Math.min(distToTarget + (hasPenetration ? 140 : 40), clipDist);
       ```
  3. `end_burst`（`0.10s` 消散收束，触发分支终爆）。
- **机制质变**：
  - `beam_dur`（持续照射）：照射时间 `+0.8s`（`+4` 段）；
  - `beam_width`（广域光束）：束宽 `+40%`，冷却 `-12%`（启用穿透延伸 `+140 px`）；
  - `beam_extra`（折射副束）：并发 `+1` 道副光束（独立追次高危目标，`55%` 伤害，束宽 `70%`）；
  - **T3-A `beam_branch_focus`（焦点熔毁 · 对标「聚焦引爆」）**：**仅主光束（`!isSubBeam`）生效**！锁定同一目标连续命中时**升温增伤**（每连续 `0.4s` 升一档：`1.0× → 1.35× → 1.75× → 2.2×`，与 `syn_melt_focus` 合并乘区硬封顶 **`3.2×`** 防数值核爆！光束视觉渐收并亮至白炽核心）；**单次施放生命周期最多触发 `1` 次核爆**：当升温达 **`≥ 2` 档（已照射满 `0.4s`）**后，目标被击杀或光束结束时在焦点爆发 **半径 `72 px`、`2.2×ATK`（× `rankDamageMult`）高能核爆**（彻底杜绝秒杀炮灰连环炸屏！）；
  - **T3-B `beam_branch_sweep`（棱镜扫射 · 对标「追踪折射」）**：光束放弃死盯单目标，在初始目标方位 **`±36°`** 扇面内以 **`55°/s`** 往复扫射（取 `clipDist` 为终点，遇扇面边界平滑折返），且每次命中目标时自动向周围 `140 px` 内最多 **2 名**敌人折射副光束（`45%` 单段伤），清场效率质变！

### 3.5 旋风加农（`cyclone` · `wind` · 主动游走追怪 + 轨道卷旋）

- **定位**：彻底告别 `vx=0, vy=0` 原地木桩！主动穿梭中场寻敌、利用轨道卷旋把分散僵尸拢成一团，为温压/火海/冰爆/射线做球。
- **基础数值**：CD `5.2s`、触发 `y >= 195`（**生成点硬钳制 `y ∈ [Math.max(150, effectiveTriggerY + 15), 620]`、`x ∈ [70, 470]`**）、**有效切割持续 `3.6s`（精确 `9` 段 × `0.4s`，不含 `0.25s` 起风与 `0.25s` 消散非伤害演出！）**、高频系数 `×0.25`、基础半径 `88 px`、基础倍率 `0.48`。
- **状态机（4 态游走寻敌）**：
  1. `spawn_spinup (0.25s)`：原地成型扩半径 `0.3 → 1.0`，起风聚尘（不计伤）；
  2. `hunting`：每隔 `0.25s` 用 `SpatialGrid` 搜索风心 `280 px`（无怪则放宽至全合法场 `y ∈ [150, 660]`）内密度最高点；以 **移速 `68 px/s`**（平滑加减速，转向惯性 `τ = 0.2s`）主动追向敌群，速度向量钳制风心不越出 `x ∈ [58, 482]`、`y ∈ [150, 660]`；
  3. `vortex_hold`：当半径 `65 px` 内存活可牵引怪 **`≥ 4` 只**（或贴近精英/Boss `< 55 px`）时，移速自动降至 **`24 px/s`** 稳稳盘旋锁住怪群并施加 [01 §4.3](01-combat-zones-and-targeting.md) 的 **平衡环轨道卷旋（径向 `48 px/s` + 切向 `105°/s`）**；怪数降至 `≤ 2` 时立即切回 `hunting` 漂移追杀下一堆怪！
  4. `dissipate (0.25s)`：收拢渐隐消散（不计伤）。
- **机制质变**：
  - `cyclone_size`（涡流扩张）：半径 `+32%`、径向牵引力 `+35%`；
  - `cyclone_dur`（持久气旋）：持续延长 `+1.6s`（精确 `+4` 段）；
  - `cyclone_extra`（双生龙卷）：同时召唤 `+1` 道副龙卷风（选次密敌群独立游走！若场上无第二群则左右对称展开 `±115 px`）；
  - **T3-A `cyclone_branch_vortex`（暴风聚核）**：牵引半径再 `+25%`、轨道角速度 `+30%`、`vortex_hold` 阈值降至 `≥ 2` 只且风眼内所有敌人额外受到 **`+20%` 风压易伤**（计入 `M_vuln` 上限 `2.5`），极致配合火/冰/激光；
  - **T3-B `cyclone_branch_blade`（漫游风刃）**：`hunting` 移速提至 **`102 px/s`**，运转期间每 **`0.65s`** 向四周甩出 **`6` 道穿透风刃**（弹速 `640 px/s`，射程 `220 px`，`maxHits = 2`，每道 `0.55×ATK` × `rankDamageMult` 风伤），化身移动绞肉机。

### 3.6 重装装甲车（`armored_car` · `physical` · 中近警戒触发 + 190px/s 持续顶推）

- **定位**：彻底告别 `380 px/s` 火箭空驶！作为防线前真正的重型救场战车，平时在闸门后蓄势待命，一旦地面怪逼近中近防线即轰鸣出击、沉重顶推清街。
- **基础数值**：CD `5.8s`、**触发条件：地面怪 `y >= effectiveCarGroundTriggerY`（默认 `460`，`core_bastion` `420`）或 Boss `y >= effectiveCarBossTriggerY`（默认 `380`）**（无符合怪时 CD 保持 `0` 进入「待命警戒」态，不空驶！）、基础车宽 `54 px`、基础车速 **`190 px/s`**（最低阻滞 `123.5 px/s`）、**跨车队共享单怪受击节流 `0.55s`（单趟最多 `4` 次碾压 + `1` 次急刹终震）**、基础倍率 `1.65`。
- **状态机（4 态重装顶推）**：
  1. `roll_out (0.25s)`：城墙闸门亮警示灯 + 微震屏 `4px`，车体从 `y = 788` 启动加速至 `190 px/s`；
  2. `plowing`：以 `190 px/s` 稳重推进，执行 [01 §4.2](01-combat-zones-and-targeting.md) 的 **持续顶推 + 阻滞减速 + 共享 `0.55s` 节流多段碾压**（全程约 **`3.1–4.0s`**，真实重卡推土手感！）；
  3. `brake_slam (0.30s)`：车头到达 **`y <= 180`**（或行驶满 `4.2s`）时急刹前倾，触发车头震荡波（宽 `halfW × 1.8`，把顶着的地面怪再震退 `45 px` 并眩晕 `0.8s`，附加 `1.1×` 终伤）；
  4. `retreat (0.45s)`：引擎收声、车辆略微后缩 `18 px` 伴随白烟淡出退场（永不飞出屏幕顶边）。
- **机制质变**：
  - `car_fleet`（钢铁车队）：每次出击并排 `+1` 辆（车道间距 `78 px`，共享 `convoyId` 扩宽清街覆盖面而不叠加刷段）；
  - `car_stun`（震荡冲撞）：每次碾压附加 `0.9s` 眩晕（Boss 免疫）；
  - `car_patrol`（前线巡逻）：**每层警戒线放宽 `+120 px`（1 层 `460 → 340` 即刻覆盖毒液喷吐者阵线，2 层钳制 `260`；Boss 线同步前移并钳制 `260`），且每层冷却 `-15%`**（受全局 `60%` CDR 硬上限约束）；
  - **T3-A `car_branch_dozer`（钢铁推土墙）**：车宽 `+35%`（`54 → 73 px`）、阻滞阻力减半（`dragPerUnit = 0.02`）、碾压基础伤 `+25%`、终段急刹震荡范围翻倍且眩晕 `1.6s`；
  - **T3-B `car_branch_gunner`（武装突击车）**：推进与急刹期间，车载双联机枪每 **`0.28s`** 向周围 `165 px` 内（**含空中飞蝠与熔岩弹**）点射 `2` 发物理/元素同调子弹（`0.55×ATK` × `rankDamageMult`），补齐战车对空与侧翼死角。

### 3.7 巡航无人机（`drone_strike` · `ordnance` · 主动入场巡航猎杀）

- **定位**：彻底告别贴在 `y = 650` 原地打晃！主动升空飞入战场深处绕靶俯瞰猎杀飞蝠、熔岩弹、毒液怪与 Boss。
- **基础数值**：CD `5.0s`、触发 `y >= 120`（索敌 `anti_air_priority`）、编队单架载弹 **`6` 发**（最大巡航时长 `6.5s`）、单发倍率 `1.05`、爆径 `48 px`。
- **状态机（4 态主动巡航）**：
  1. `launch (0.35s)`：从先锋官身侧（`x = 270 ± 50, y = 780`）斜向升空，以 `320 px/s` 疾飞向当前最高危目标；
  2. `cruise_orbit`：抵达目标距 `72 px` 内后，以 **`radius = 72 px`、角速度 `115°/s`** 绕目标盘旋飞行（巡航中心钳制 `y ∈ [160, 560]`，`x ∈ [60, 480]`）；目标死亡立即以 `260 px/s` 迁飞至下一高危目标；
  3. `strafe_strike`：边盘旋边按 `0.42s` 间隔投射/点射集束弹；
  4. `recall (0.45s)`：弹尽或超时后加速拉升并向城墙方向渐隐返航（`alpha 1 → 0`）。
- **机制质变**：
  - `drone_salvo`（集束扩装）：单轮载弹 `+3` 发（`hunter` 分支下每层 `+4` 发）；
  - `drone_count`（僚机编队）：编队同时出动 `+1` 架（双机/三机错相 `120°` 围绕飞行，视觉极其灵动）；
  - `drone_cd`（快速整备）：冷却 `-16%`；
  - **T3-A `drone_branch_bomber`（重型轰炸编队）**：改投重型地毯爆弹（爆径 `48 → 80 px`，带地面落点预警圈，优先切换为 `densest_cluster` 地面群炸），对地面密集尸潮与盾卫阵毁灭性打击；
  - **T3-B `drone_branch_hunter`（制空猎杀蜂群）**：移速提至 `420 px/s`、**单架基础载弹量 `×1.5`（`6 → 9` 发，`drone_salvo` 每层 `+4` 发）**、攻击间隔缩短至 `0.24s`、改发 **宽 `14 px` / 延伸 `+90 px` / `maxHits = 3` 的瞬发激光脉冲**（对飞行怪、熔岩弹与 Boss 增伤 **`+45%`**）；与 `syn_napalm_drone` / `syn_cryo_drone` 共存时，限制**每第 `3` 发脉冲**才在目标处生成 1 处火海/冰雾，防止地面 Hazard 刷屏。

---

## 4. `SkillMechanicsRegistry` 与 v0.4 十技能扩展预留接口

为保证决议 CV1（先深做 7 技能、v0.4 零重写扩至 10 技能），`src/data/skillRegistry.ts` 定义统一契约：

```ts
export interface SkillMechanicsSpec {
  readonly id: ActiveSkillId | ReservedV04SkillId;
  readonly element: ElementType;
  readonly canHitAir: boolean;
  readonly baseTriggerY: number;
  readonly minTriggerY: number;
  readonly targetMode: TargetMode;
  readonly baseCooldownSec: number;
  readonly baseMult: number;
  readonly highFreqProcMult: number;
  readonly physicsModel: 'projectile' | 'instant_strike' | 'beam_track' | 'orbital_vortex' | 'heavy_plow' | 'orbit_drone' | 'ground_zone' | 'bounce_orb';
  readonly supportsRangeExpand: boolean;
  readonly status: 'active_v03' | 'reserved_v04';
}

export type ReservedV04SkillId = 'fuel_bomb' | 'frost_beacon' | 'arc_orb';
```

### v0.4 预留 3 大标志性独立技能（当前不进抽卡池，仅保留类型与注册表文档）

| 预留 ID | 暂定中文名 | 目标射程带 | 独特空间原型 | 与 v0.3 过渡方案的关系 |
| --- | --- | --- | --- | --- |
| `fuel_bomb` | 燃油弹 | `Z3–Z4` 近中 (`y ∈ [340, 680]`) | 弧线扔桶封路火海（短射程，配射程宝石/旋风拉怪成神） | v0.3 先由 `thermo_branch_fuel` 承载手感验证 |
| `frost_beacon` | 冰暴发生器 | `Z3` 中场 (`y ∈ [220, 580]`) | 空投脉冲冷冻信标（周期震荡深冻） | v0.3 先由 `ice_branch_beacon` 承载手感验证 |
| `arc_orb` | 跃迁电子 | `Z2–Z4` 全距 (`y >= 130`) | 弹球式高速跨屏电球 + 路径电弧 | v0.3 先由 `emp_branch_orb` 承载手感验证 |

> **扩展成本评估**：v0.4 将这 3 技能升格为独立主动技能时，只需新增 3 张 `public/assets/icons/skill_*.webp`（独立于主图集外，每张仅 ~5 KB），直接复用 `haz_fire_zone`、`haz_cryo_mist`、`haz_ball_lightning`、`arc_0..2` 与既有 `ground_zone` / `bounce_orb` 处理器，零重构核心引擎循环。
