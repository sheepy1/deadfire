import { BASE_STATS, type ElementType } from '../data';

const FIVE_ELEMENTS: readonly ElementType[] = ['fire', 'ice', 'electric', 'energy', 'wind'];

export const BOSS_PROC_COMPENSATION_CRIT_DMG = 0.03;

export interface DamageContext {
  atk: number;
  skillMult: number;
  element: ElementType;
  elementDmg: Readonly<Record<ElementType, number>>;
  globalDmgBonus?: number;
  // Target state
  enemyY: number;
  enemyHp: number;
  isBoss: boolean;
  isElite: boolean;
  weaknesses: readonly ElementType[];
  resistances: Readonly<Partial<Record<ElementType, number>>>;
  // Target debuffs
  hasAnyDebuff: boolean;
  isFrozen: boolean;
  isShocked: boolean;
  empShockStacks?: number;
  hasShatterVuln: boolean;
  /** +20% wind-pressure vulnerability from cyclone_branch_vortex (included in 2.5x M_vuln cap) */
  hasVortexVuln?: boolean;
  // Wall & attacker state
  wallHp: number;
  maxWallHp: number;
  critRate: number;
  critDmg: number;
  bossDmgBonus?: number;
  closeRangeDmgBonus?: number;
  fullHpDmgBonus?: number;
  debuffDmgBonus?: number;
  extraTargetBonus?: number;
  // Flags & proc parameters
  canCrit?: boolean;
  isTrueElemental?: boolean;
  isDot?: boolean;
  /** 0.25 for high-frequency multi-hit skills (beam_ray, cyclone); 1.0 otherwise */
  highFreqProcMult?: number;
  executeChance?: number;
  teleportChance?: number;
  enemyTeleportCount?: number;
  /** Deterministic uniform rolls in [0, 1); default 1.0 (no crit / no proc) */
  critRoll?: number;
  executeRoll?: number;
  teleportRoll?: number;
}

export interface DamageResult {
  finalDmg: number;
  /** Effective HP loss credited to peak_dps window (overkill stripped, execute capped at 2.0 * ATK) */
  peakDpsCredit: number;
  isCrit: boolean;
  immune: boolean;
  executed: boolean;
  teleported: boolean;
  resistMult: number;
  vulnMult: number;
}

/**
 * Computes effective cooldown respecting the 60% global CDR hard cap.
 * effectiveCd = baseCd * max(0.40, 1 - totalCdr)
 */
export function computeEffectiveCooldown(baseCdSec: number, totalCdr: number): number {
  const clampedCdr = Math.min(BASE_STATS.MAX_CDR, Math.max(0, totalCdr));
  return baseCdSec * Math.max(1 - BASE_STATS.MAX_CDR, 1 - clampedCdr);
}

/**
 * Computes main weapon per-shot damage multiplier.
 * Starting volley from gems/skins does NOT reduce gunMult.
 */
export function computeGunMult(
  gunDmgStacks: number,
  gunVolleyStacks: number,
  gunBurstStacks: number,
): number {
  return Math.max(
    BASE_STATS.GUN_MIN_MULT,
    1 + 0.45 * gunDmgStacks - 0.1 * (gunVolleyStacks + gunBurstStacks),
  );
}

/**
 * Unified skill rank multiplier (02 §3 / CV4):
 * rankDamageMult = 1 + 0.16 * (skillRank - 1), where skillRank >= 1.
 */
export function computeSkillRankMult(skillRank: number): number {
  return 1 + BASE_STATS.SKILL_RANK_DAMAGE_STEP * Math.max(0, skillRank - 1);
}

/**
 * Computes Burn DoT tick damage base (before element/global/target/resist/vuln).
 * On Bosses, the 1.2% MaxHP term is capped at 0.45 * ATK per 0.5s tick.
 */
export function computeBurnTickMult(
  atk: number,
  enemyMaxHp: number,
  isBoss: boolean,
  thermoBurnStacks: number,
): number {
  const safeAtk = Math.max(1, atk);
  const rawPct = enemyMaxHp * 0.012;
  const pctTerm = isBoss ? Math.min(rawPct, BASE_STATS.BOSS_BURN_TICK_ATK_CAP * safeAtk) : rawPct;
  const baseTick = Math.max(0.3 * safeAtk, pctTerm);
  const burnScale = 1 + 0.6 * thermoBurnStacks;
  return (baseTick / safeAtk) * burnScale;
}

/**
 * Unified pure damage resolver implementing spec v0.2.0 §3.3:
 * FinalDmg = max(1, floor(ATK * M_skill * (1 + B_elem + B_global + B_target) * M_crit * M_resist * M_vuln))
 * Returns finalDmg = 0 with immune = true if M_resist === 0 (unless true elemental damage).
 */
export function resolveDamage(ctx: DamageContext): DamageResult {
  const isTrueElem = ctx.isTrueElemental === true;

  // 1. Resistance / Weakness multiplier
  let resistMult = 1.0;
  if (!isTrueElem) {
    const res = ctx.resistances[ctx.element];
    if (res !== undefined) {
      resistMult = res;
    } else if (ctx.weaknesses.includes(ctx.element)) {
      resistMult = 1.5;
    }
  }

  if (resistMult <= 0) {
    return {
      finalDmg: 0,
      peakDpsCredit: 0,
      isCrit: false,
      immune: true,
      executed: false,
      teleported: false,
      resistMult: 0,
      vulnMult: 1.0,
    };
  }

  // 2. Element bonus
  let bElem = 0;
  if (isTrueElem) {
    for (let i = 0; i < FIVE_ELEMENTS.length; i++) {
      const v = ctx.elementDmg[FIVE_ELEMENTS[i]] ?? 0;
      if (v > bElem) bElem = v;
    }
  } else {
    bElem = ctx.elementDmg[ctx.element] ?? 0;
  }

  // 3. Global & Target bonuses
  const bGlobal = ctx.globalDmgBonus ?? 0;
  let bTarget = ctx.extraTargetBonus ?? 0;
  if (BASE_STATS.WALL_Y - ctx.enemyY <= BASE_STATS.CLOSE_RANGE_PX) {
    bTarget += ctx.closeRangeDmgBonus ?? 0;
  }
  if (ctx.maxWallHp > 0 && ctx.wallHp >= 0.9 * ctx.maxWallHp) {
    bTarget += ctx.fullHpDmgBonus ?? 0;
  }
  if (ctx.isBoss || ctx.isElite) {
    bTarget += ctx.bossDmgBonus ?? 0;
  }
  if (ctx.hasAnyDebuff) {
    bTarget += ctx.debuffDmgBonus ?? 0;
  }

  // 4. Vulnerability multiplier (capped at 2.5)
  let vulnBonus = 0;
  if (ctx.isShocked) {
    vulnBonus += 0.2 + 0.15 * (ctx.empShockStacks ?? 0);
  }
  if (ctx.isFrozen && ctx.element === 'fire') {
    vulnBonus += 0.4; // Melt
  }
  if (ctx.hasShatterVuln) {
    vulnBonus += 0.25;
  }
  if (ctx.hasVortexVuln) {
    vulnBonus += 0.2;
  }
  const vulnMult = Math.min(BASE_STATS.MAX_VULN_MULT, 1 + vulnBonus);

  // 5. Critical hit (capped at 90%; disabled for true elemental & non-crittable hits)
  const allowCrit = !isTrueElem && ctx.canCrit !== false;
  const clampedCritRate = Math.min(BASE_STATS.MAX_CRIT_RATE, Math.max(0, ctx.critRate));
  const critRoll = ctx.critRoll ?? 1.0;
  const isCrit = allowCrit && critRoll < clampedCritRate;

  // Boss compensation: execute/teleport affixes convert to +3% extra crit damage each on Bosses
  let effectiveCritDmg = ctx.critDmg;
  if (ctx.isBoss) {
    if ((ctx.executeChance ?? 0) > 0) effectiveCritDmg += BOSS_PROC_COMPENSATION_CRIT_DMG;
    if ((ctx.teleportChance ?? 0) > 0) effectiveCritDmg += BOSS_PROC_COMPENSATION_CRIT_DMG;
  }
  const critMult = isCrit ? effectiveCritDmg : 1.0;

  // 6. Core formula
  const raw =
    ctx.atk *
    ctx.skillMult *
    (1 + bElem + bGlobal + bTarget) *
    critMult *
    resistMult *
    vulnMult;
  let finalDmg = Math.max(1, Math.floor(raw));

  // 7. Execute & Teleport procs (non-Boss, non-DoT only)
  let executed = false;
  let teleported = false;
  const isDot = ctx.isDot === true;
  const highFreqMult = ctx.highFreqProcMult ?? 1.0;

  if (!ctx.isBoss && !isDot) {
    const execBase = ctx.executeChance ?? 0;
    if (execBase > 0) {
      const effExec = execBase * (ctx.isElite ? 0.3 : 1.0) * highFreqMult;
      if ((ctx.executeRoll ?? 1.0) < effExec) {
        executed = true;
        const execCap = Math.floor(ctx.atk * BASE_STATS.EXECUTE_MAX_ATK_MULT);
        const execDmg = Math.min(Math.max(1, Math.ceil(ctx.enemyHp)), execCap);
        if (execDmg > finalDmg) {
          finalDmg = execDmg;
        }
      }
    }

    const tpBase = ctx.teleportChance ?? 0;
    const tpCount = ctx.enemyTeleportCount ?? 0;
    if (!executed && tpBase > 0 && tpCount < 2) {
      const effTp = tpBase * (ctx.isElite ? 0.5 : 1.0) * highFreqMult;
      if ((ctx.teleportRoll ?? 1.0) < effTp) {
        teleported = true;
      }
    }
  }

  // 8. Peak DPS effective HP-loss credit
  const enemyHpBefore = Math.max(0, ctx.enemyHp);
  const effectiveLoss = Math.min(finalDmg, enemyHpBefore);
  const peakDpsCredit = executed
    ? Math.min(effectiveLoss, Math.floor(ctx.atk * BASE_STATS.EXECUTE_PEAK_DPS_ATK_MULT))
    : effectiveLoss;

  return {
    finalDmg,
    peakDpsCredit,
    isCrit,
    immune: false,
    executed,
    teleported,
    resistMult,
    vulnMult,
  };
}
