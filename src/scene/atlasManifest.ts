import type { BossId, CoreId, GunSkinId, MonsterId } from '../data';
import { ASSET_VERSION } from './assetVersion';

const vq = () => `?v=${ASSET_VERSION}`;

export const ATLAS_JSON_URL = `/assets/battle-atlas.json${vq()}`;
export const ATLAS_WEBP_URL = `/assets/battle-atlas.webp${vq()}`;
export const HERO_BANNER_URL = `/assets/hero-banner.webp${vq()}`;

export function chapterBgUrl(chapterId: 1 | 2 | 3 | 4): string {
  return `/assets/bg-ch${chapterId}.webp${vq()}`;
}

export function portraitUrl(id: string): string {
  return `/assets/portraits/${id}.webp${vq()}`;
}

export type SkillIconId =
  | 'thermobaric'
  | 'dry_ice'
  | 'emp_strike'
  | 'beam_ray'
  | 'cyclone'
  | 'armored_car'
  | 'drone_strike'
  | 'gun';

export const SKILL_ICON_IDS: readonly SkillIconId[] = [
  'thermobaric',
  'dry_ice',
  'emp_strike',
  'beam_ray',
  'cyclone',
  'armored_car',
  'drone_strike',
  'gun',
];

export function skillIconUrl(id: SkillIconId): string {
  return `/assets/icons/skill_${id}.webp${vq()}`;
}

export const MONSTER_IDS: readonly MonsterId[] = [
  'walker',
  'runner',
  'riot_shield',
  'spitter',
  'bomber',
  'bat_mutant',
  'frost_brute',
  'pyro_hulk',
  'volt_stalker',
  'necro_summoner',
];

export const BOSS_IDS: readonly BossId[] = [
  'boss_bulldozer',
  'boss_volt_queen',
  'boss_cryo_titan',
  'boss_meltdown',
];

export const GUN_SKIN_IDS: readonly GunSkinId[] = [
  'standard_rifle',
  'twin_gatling',
  'pulse_carbine',
  'frostfire_twin',
];

export const HERO_SKIN_FRAMES = [
  'hero_standard_rifle',
  'hero_twin_gatling',
  'hero_pulse_carbine',
  'hero_frostfire_twin',
] as const;

export const CORE_PET_IDS: readonly CoreId[] = [
  'core_thermo',
  'core_cryo',
  'core_emp',
  'core_bastion',
];

export const PORTRAIT_IDS: readonly string[] = [
  ...HERO_SKIN_FRAMES,
  ...CORE_PET_IDS,
];

export const WALL_STATE_FRAMES = ['wall_ok', 'wall_damaged', 'wall_critical'] as const;
export const ARC_FRAMES = ['arc_0', 'arc_1', 'arc_2'] as const;
export const LAVA_ORB_FRAMES = ['lava_orb_0', 'lava_orb_1'] as const;
export const DRONE_FRAMES = ['veh_drone_0', 'veh_drone_1'] as const;
export const MUZZLE_FLASH_FRAMES = ['muzzle_flash_0', 'muzzle_flash_1'] as const;
export const CYCLONE_FRAMES = ['haz_cyclone', 'haz_cyclone_1'] as const;
export const FIRE_TORNADO_FRAMES = ['haz_fire_tornado', 'haz_fire_tornado_1'] as const;
export const BLIZZARD_VORTEX_FRAMES = ['haz_blizzard_vortex', 'haz_blizzard_vortex_1'] as const;

export const REQUIRED_STATIC_FRAMES = [
  'turret_base',
  ...GUN_SKIN_IDS.map((s) => `gun_${s}`),
  ...HERO_SKIN_FRAMES,
  ...CORE_PET_IDS,
  ...MUZZLE_FLASH_FRAMES,
  ...WALL_STATE_FRAMES,
  ...ARC_FRAMES,
  ...LAVA_ORB_FRAMES,
  ...DRONE_FRAMES,
  'proj_bullet_physical',
  'proj_bullet_fire',
  'proj_bullet_ice',
  'proj_bullet_electric',
  'proj_bullet_gatling',
  'proj_bullet_pulse',
  'proj_bullet_frostfire',
  'proj_bullet_split',
  'proj_wind_blade',
  'proj_thermobaric',
  'proj_dry_ice',
  'proj_drone_bomb',
  'proj_napalm_bomb',
  'proj_cryo_bomb',
  'proj_enemy_spit',
  'proj_enemy_volt',
  'haz_cyclone',
  'haz_cyclone_1',
  'haz_fire_tornado',
  'haz_fire_tornado_1',
  'haz_blizzard_vortex',
  'haz_blizzard_vortex_1',
  'haz_fire_zone',
  'haz_scorched_trail',
  'haz_cryo_mist',
  'haz_ball_lightning',
  'beam_segment',
  'beam_orbital',
  'beam_cap',
  'veh_armored_car',
  'veh_doomsday_tank',
  'fx_ice_shell',
  'fx_burn',
  'fx_shock',
  'fx_boss_shield',
  'fx_glow_soft',
  'shadow_ellipse',
  'focus_reticle',
  'fx_ring_shockwave',
  'fx_explosion_glow',
  'fx_emp_pillar',
  'fx_decal_scorch',
  'fx_decal_frost',
  'fx_shell_casing',
  'fx_particle_ember',
  'fx_particle_shard',
  'fx_particle_spark',
  'fx_particle_smoke',
  'pixel_white',
] as const;

export const ALL_REQUIRED_ATLAS_FRAMES: readonly string[] = [
  ...MONSTER_IDS.flatMap((id) => [0, 1, 2, 3].map((f) => `${id}_${f}`)),
  ...BOSS_IDS.flatMap((id) => [0, 1, 2, 3].map((f) => `${id}_${f}`)),
  ...REQUIRED_STATIC_FRAMES,
];

export const L1_ATLAS_BUDGET_BYTES = Math.floor(1.35 * 1024 * 1024);
