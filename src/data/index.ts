export const DATA_SCHEMA_VERSION = 1;

export type ElementType = 'physical' | 'fire' | 'ice' | 'electric' | 'energy' | 'wind' | 'ordnance';

export type GemRarity = 'common' | 'rare' | 'epic' | 'legendary' | 'mythic';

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
