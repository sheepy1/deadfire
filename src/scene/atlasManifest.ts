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

export interface HeroPartFrameSet {
  readonly legs: string;
  readonly upper: string;
  readonly gun: string;
}

export const HERO_PART_FRAMES: Readonly<Record<GunSkinId, HeroPartFrameSet>> = {
  standard_rifle: {
    legs: 'hero_standard_rifle_legs',
    upper: 'hero_standard_rifle_upper',
    gun: 'hero_standard_rifle_gun',
  },
  twin_gatling: {
    legs: 'hero_twin_gatling_legs',
    upper: 'hero_twin_gatling_upper',
    gun: 'hero_twin_gatling_gun',
  },
  pulse_carbine: {
    legs: 'hero_pulse_carbine_legs',
    upper: 'hero_pulse_carbine_upper',
    gun: 'hero_pulse_carbine_gun',
  },
  frostfire_twin: {
    legs: 'hero_frostfire_twin_legs',
    upper: 'hero_frostfire_twin_upper',
    gun: 'hero_frostfire_twin_gun',
  },
} as const;

export const PET_PART_FRAMES = {
  ring: 'fx_pet_ring',
  buckler: 'fx_pet_buckler',
} as const;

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

export const EXPLOSION_FLIPBOOK_FRAMES = [
  'fx_exp_0',
  'fx_exp_1',
  'fx_exp_2',
  'fx_exp_3',
  'fx_exp_4',
  'fx_exp_5',
  'fx_exp_6',
  'fx_exp_7',
] as const;

export const EMP_PILLAR_FRAMES = [
  'fx_emp_pillar_0',
  'fx_emp_pillar_1',
  'fx_emp_pillar_2',
  'fx_emp_pillar_3',
] as const;

export const ICE_BURST_FRAMES = [
  'fx_ice_burst_0',
  'fx_ice_burst_1',
  'fx_ice_burst_2',
  'fx_ice_burst_3',
] as const;

export const CYCLONE_FRAMES = [
  'haz_cyclone_0',
  'haz_cyclone_1',
  'haz_cyclone_2',
  'haz_cyclone_3',
  'haz_cyclone_4',
  'haz_cyclone_5',
] as const;

export const FIRE_TORNADO_FRAMES = [
  'haz_fire_tornado_0',
  'haz_fire_tornado_1',
  'haz_fire_tornado_2',
  'haz_fire_tornado_3',
  'haz_fire_tornado_4',
  'haz_fire_tornado_5',
] as const;

export const BLIZZARD_VORTEX_FRAMES = [
  'haz_blizzard_vortex_0',
  'haz_blizzard_vortex_1',
  'haz_blizzard_vortex_2',
  'haz_blizzard_vortex_3',
  'haz_blizzard_vortex_4',
  'haz_blizzard_vortex_5',
] as const;

/** Zero-pixel-cost backwards-compatible atlas aliases mapping legacy names to upgraded flipbook frames. */
export const ATLAS_FRAME_ALIASES: Readonly<Record<string, string>> = {
  haz_cyclone: 'haz_cyclone_0',
  haz_fire_tornado: 'haz_fire_tornado_0',
  haz_blizzard_vortex: 'haz_blizzard_vortex_0',
  fx_emp_pillar: 'fx_emp_pillar_0',
  fx_explosion_glow: 'fx_exp_2',
} as const;

const HERO_PART_FRAME_LIST = GUN_SKIN_IDS.flatMap((skin) => [
  HERO_PART_FRAMES[skin].legs,
  HERO_PART_FRAMES[skin].upper,
  HERO_PART_FRAMES[skin].gun,
]);

export const REQUIRED_STATIC_FRAMES = [
  'turret_base',
  ...GUN_SKIN_IDS.map((s) => `gun_${s}`),
  ...HERO_SKIN_FRAMES,
  ...HERO_PART_FRAME_LIST,
  ...CORE_PET_IDS,
  PET_PART_FRAMES.ring,
  PET_PART_FRAMES.buckler,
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
  ...CYCLONE_FRAMES,
  'haz_fire_tornado',
  ...FIRE_TORNADO_FRAMES,
  'haz_blizzard_vortex',
  ...BLIZZARD_VORTEX_FRAMES,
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
  ...EXPLOSION_FLIPBOOK_FRAMES,
  'fx_emp_pillar',
  ...EMP_PILLAR_FRAMES,
  ...ICE_BURST_FRAMES,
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
export const ATLAS_WEBP_BUDGET_BYTES = 980 * 1024;
