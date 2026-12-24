import { MedeoError } from '@one2x/medeo-sdk';
import type { Progress } from '@one2x/medeo-sdk/progress';
import { createInitialProfile, mergeProfiles, PROFILE_SCHEMA_VERSION, type PlayerProfile } from '../meta';

export const PROFILE_SAVE_KEY = 'deadfire_profile_v1';
const SAVE_DEBOUNCE_MS = 400;
const MAX_CONFLICT_RETRIES = 2;

export interface LoadedProfile {
  profile: PlayerProfile;
  version?: number;
  source: 'menv_save' | 'local_storage' | 'fresh';
}

/**
 * Persistence seam:
 * - Phase 1: MenvSaveProfileStore (progress.save + localStorage fallback, debounced single-flight writes)
 * - Phase 2: PgApiProfileStore (Node API + Menv managed PostgreSQL, with sanitized one-shot migration)
 */
export interface ProfileStore {
  load(subjectKey: string): Promise<LoadedProfile>;
  save(subjectKey: string, profile: PlayerProfile, options?: { immediate?: boolean }): Promise<number | undefined>;
  flush(): Promise<void>;
  migrateAnonymous?(previousSubject: string, currentSubject: string): Promise<LoadedProfile | null>;
}

function utcDateToday(): string {
  return new Date().toISOString().slice(0, 10);
}

function localKey(subjectKey: string): string {
  return `deadfire:${subjectKey}:${PROFILE_SAVE_KEY}`;
}

function migrationMarkerKey(prev: string, curr: string): string {
  return `deadfire:migrated:${prev}->${curr}`;
}

function readLocal(subjectKey: string): PlayerProfile | null {
  try {
    const raw = window.localStorage.getItem(localKey(subjectKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PlayerProfile>;
    if (parsed.schemaVersion !== PROFILE_SCHEMA_VERSION) return null;
    return parsed as PlayerProfile;
  } catch {
    return null;
  }
}

function writeLocal(subjectKey: string, profile: PlayerProfile): void {
  try {
    window.localStorage.setItem(localKey(subjectKey), JSON.stringify(profile));
  } catch {
    // Ignore private-browsing quota errors
  }
}

function hasMigrated(prev: string, curr: string): boolean {
  try {
    return window.localStorage.getItem(migrationMarkerKey(prev, curr)) === '1';
  } catch {
    return false;
  }
}

function markMigrated(prev: string, curr: string): void {
  try {
    window.localStorage.setItem(migrationMarkerKey(prev, curr), '1');
  } catch {
    // Ignore storage errors
  }
}

export class MenvSaveProfileStore implements ProfileStore {
  private readonly versions = new Map<string, number>();
  private dirty: { subjectKey: string; profile: PlayerProfile } | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<number | undefined> | null = null;

  constructor(private readonly progressApi: Progress | null) {}

  async load(subjectKey: string): Promise<LoadedProfile> {
    if (this.progressApi) {
      try {
        const entry = await this.progressApi.save.get<PlayerProfile>(PROFILE_SAVE_KEY);
        if (entry?.value && entry.value.schemaVersion === PROFILE_SCHEMA_VERSION) {
          this.versions.set(subjectKey, entry.version);
          writeLocal(subjectKey, entry.value);
          return { profile: entry.value, version: entry.version, source: 'menv_save' };
        }
      } catch {
        // Fall through to localStorage
      }
    }

    const cached = readLocal(subjectKey);
    if (cached) {
      return { profile: cached, source: 'local_storage' };
    }
    return { profile: createInitialProfile(Date.now(), utcDateToday()), source: 'fresh' };
  }

  async save(
    subjectKey: string,
    profile: PlayerProfile,
    options?: { immediate?: boolean },
  ): Promise<number | undefined> {
    const stamped: PlayerProfile = { ...profile, updatedAt: Date.now() };
    writeLocal(subjectKey, stamped);

    if (!this.progressApi) return undefined;

    this.dirty = { subjectKey, profile: stamped };

    if (options?.immediate) {
      if (this.debounceTimer) {
        clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
      }
      return await this.drain();
    }

    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    return await new Promise<number | undefined>((resolve) => {
      this.debounceTimer = setTimeout(() => {
        this.debounceTimer = null;
        void this.drain().then(resolve);
      }, SAVE_DEBOUNCE_MS);
    });
  }

  async flush(): Promise<void> {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    await this.drain();
  }

  private async drain(): Promise<number | undefined> {
    if (this.inFlight) {
      await this.inFlight;
    }
    if (!this.dirty || !this.progressApi) {
      return undefined;
    }

    let lastVersion: number | undefined;
    while (this.dirty) {
      const batch = this.dirty;
      this.dirty = null;
      this.inFlight = this.putWithRetry(batch.subjectKey, batch.profile);
      try {
        lastVersion = await this.inFlight;
      } finally {
        this.inFlight = null;
      }
    }
    return lastVersion;
  }

  private async putWithRetry(subjectKey: string, profile: PlayerProfile): Promise<number | undefined> {
    if (!this.progressApi) return undefined;
    let payload = profile;
    let expectedVersion = this.versions.get(subjectKey);

    for (let attempt = 0; attempt <= MAX_CONFLICT_RETRIES; attempt++) {
      try {
        const nextVersion = await this.progressApi.save.put(
          PROFILE_SAVE_KEY,
          payload,
          expectedVersion !== undefined ? { ifVersion: expectedVersion } : undefined,
        );
        this.versions.set(subjectKey, nextVersion);
        writeLocal(subjectKey, payload);
        return nextVersion;
      } catch (err) {
        if (err instanceof MedeoError && err.code === 'version_conflict' && attempt < MAX_CONFLICT_RETRIES) {
          try {
            const latest = await this.progressApi.save.get<PlayerProfile>(PROFILE_SAVE_KEY);
            if (latest?.value && latest.value.schemaVersion === PROFILE_SCHEMA_VERSION) {
              payload = mergeProfiles(payload, latest.value, 'same_account');
              expectedVersion = latest.version;
              this.versions.set(subjectKey, latest.version);
              continue;
            }
            expectedVersion = undefined;
            continue;
          } catch {
            return undefined;
          }
        }
        if (err instanceof MedeoError && err.code === 'rate_limited') {
          const retryMs = Math.min(10_000, Math.max(1000, Number(err.details?.retry_after ?? 2) * 1000));
          this.dirty = { subjectKey, profile: payload };
          if (!this.debounceTimer) {
            this.debounceTimer = setTimeout(() => {
              this.debounceTimer = null;
              void this.drain();
            }, retryMs);
          }
          return undefined;
        }
        return undefined;
      }
    }
    return undefined;
  }

  async migrateAnonymous(previousSubject: string, currentSubject: string): Promise<LoadedProfile | null> {
    if (!previousSubject || previousSubject === currentSubject) return null;
    if (hasMigrated(previousSubject, currentSubject)) return null;

    const anonLocal = readLocal(previousSubject);
    if (!anonLocal) {
      markMigrated(previousSubject, currentSubject);
      return null;
    }

    const current = await this.load(currentSubject);
    // Critical: if the newly signed-in account has no save yet ('fresh'), inherit anonLocal directly
    // instead of comparing timestamps against a newly minted empty profile.
    const nextProfile =
      current.source === 'fresh'
        ? { ...anonLocal, updatedAt: Date.now() }
        : mergeProfiles(current.profile, anonLocal, 'cross_subject');

    const version = await this.save(currentSubject, nextProfile, { immediate: true });
    markMigrated(previousSubject, currentSubject);
    return {
      profile: nextProfile,
      version,
      source: this.progressApi ? 'menv_save' : 'local_storage',
    };
  }
}
