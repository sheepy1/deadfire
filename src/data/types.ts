export const DATA_SCHEMA_VERSION = 1;

export type ElementType =
  | 'physical'
  | 'fire'
  | 'ice'
  | 'electric'
  | 'energy'
  | 'wind'
  | 'ordnance';

export const ELEMENT_TYPES: readonly ElementType[] = [
  'physical',
  'fire',
  'ice',
  'electric',
  'energy',
  'wind',
  'ordnance',
];

export type GemRarity = 'common' | 'rare' | 'epic' | 'legendary' | 'mythic';

export const GEM_RARITIES: readonly GemRarity[] = [
  'common',
  'rare',
  'epic',
  'legendary',
  'mythic',
];

export type EquipSlot = 'weapon' | 'helmet' | 'armor' | 'bracer' | 'boots' | 'greaves';

export const EQUIP_SLOTS: readonly EquipSlot[] = [
  'weapon',
  'helmet',
  'armor',
  'bracer',
  'boots',
  'greaves',
];

export const BOARD_IDS = {
  ENDLESS_WAVE: 'endless_wave',
  CAMPAIGN_STAGE: 'campaign_stage',
  PEAK_DPS: 'peak_dps',
} as const;

export type BoardId = (typeof BOARD_IDS)[keyof typeof BOARD_IDS];

export type ActiveSkillId =
  | 'thermobaric'
  | 'dry_ice'
  | 'emp_strike'
  | 'beam_ray'
  | 'cyclone'
  | 'armored_car'
  | 'drone_strike';

export type GunUpgradeId =
  | 'gun_dmg'
  | 'gun_volley'
  | 'gun_burst'
  | 'gun_pierce'
  | 'gun_split'
  | 'gun_ricochet'
  | 'gun_explode'
  | 'gun_crit';

export type SkillUpgradeId =
  | 'thermo_dmg'
  | 'thermo_radius'
  | 'thermo_burn'
  | 'thermo_extra'
  | 'ice_dmg'
  | 'ice_extra'
  | 'ice_pierce'
  | 'ice_freeze_dur'
  | 'emp_dmg'
  | 'emp_chain'
  | 'emp_cd'
  | 'emp_shock'
  | 'beam_dmg'
  | 'beam_dur'
  | 'beam_width'
  | 'beam_extra'
  | 'cyclone_dmg'
  | 'cyclone_size'
  | 'cyclone_dur'
  | 'cyclone_extra'
  | 'car_dmg'
  | 'car_fleet'
  | 'car_cd'
  | 'car_stun'
  | 'drone_dmg'
  | 'drone_salvo'
  | 'drone_cd'
  | 'drone_count';

export type SynergyId =
  | 'syn_spread_fire'
  | 'syn_thermo_nova'
  | 'syn_frost_rifle'
  | 'syn_ice_shatter'
  | 'syn_volt_rifle'
  | 'syn_arc_storm'
  | 'syn_melt_focus'
  | 'syn_prism_beam'
  | 'syn_overcharge_beam'
  | 'syn_fire_tornado'
  | 'syn_blizzard_vortex'
  | 'syn_thunder_vortex'
  | 'syn_scorched_convoy'
  | 'syn_cryo_plow'
  | 'syn_tesla_ram'
  | 'syn_napalm_drone'
  | 'syn_cryo_drone'
  | 'syn_emp_swarm'
  | 'syn_gatling_overdrive'
  | 'syn_shrapnel_storm'
  | 'syn_orbital_laser'
  | 'syn_wind_blade'
  | 'syn_doomsday_convoy'
  | 'syn_elemental_chaos';

export type FallbackCardId = 'fallback_atk' | 'fallback_heal' | 'fallback_crit';

export type CardId =
  | ActiveSkillId
  | GunUpgradeId
  | SkillUpgradeId
  | SynergyId
  | FallbackCardId;

export type CardRarity = 'green' | 'blue' | 'purple' | 'gold';

export type MonsterId =
  | 'walker'
  | 'runner'
  | 'riot_shield'
  | 'spitter'
  | 'bomber'
  | 'bat_mutant'
  | 'frost_brute'
  | 'pyro_hulk'
  | 'volt_stalker'
  | 'necro_summoner';

export type BossId =
  | 'boss_bulldozer'
  | 'boss_volt_queen'
  | 'boss_cryo_titan'
  | 'boss_meltdown';

export type EnemyKindId = MonsterId | BossId | 'lava_orb';

export type CoreId = 'core_thermo' | 'core_cryo' | 'core_emp' | 'core_bastion';

export type GunSkinId =
  | 'standard_rifle'
  | 'twin_gatling'
  | 'pulse_carbine'
  | 'frostfire_twin';

export type GemAffixId =
  | 'atk_flat'
  | 'atk_pct'
  | 'crit_rate'
  | 'crit_dmg'
  | 'gun_volley_plus'
  | 'gun_pierce_plus'
  | 'cd_reduce'
  | 'fire_dmg'
  | 'ice_dmg'
  | 'elec_dmg'
  | 'energy_dmg'
  | 'wind_dmg'
  | 'ordnance_dmg'
  | 'boss_dmg'
  | 'close_range_dmg'
  | 'full_hp_dmg'
  | 'wall_hp_flat'
  | 'wall_immune_hits'
  | 'kill_heal_wall'
  | 'wave_heal_pct'
  | 'status_dur'
  | 'debuff_dmg'
  | 'execute_chance'
  | 'teleport_chance'
  | 'exp_bonus';

export type AchievementId =
  | 'first_clear'
  | 'stage_5_clear'
  | 'stage_10_clear'
  | 'stage_20_clear'
  | 'perfect_defense'
  | 'kill_1000'
  | 'kill_10000'
  | 'synergy_first'
  | 'synergy_3_in_run'
  | 'red_gem_obtained'
  | 'endless_wave_20'
  | 'endless_wave_50';
