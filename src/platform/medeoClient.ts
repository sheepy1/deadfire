import { Medeo, MedeoError, type Viewer } from '@one2x/medeo-sdk';
import { games, type Games, type Match } from '@one2x/medeo-sdk/games';
import { progress, type Progress, type ScoreResult } from '@one2x/medeo-sdk/progress';
import type { BoardId } from '../data';
import { FreeEconomyProvider, type EconomyProvider } from './economy';
import { LocalMetaGateway, type MetaGateway } from './metaGateway';
import { MenvSaveProfileStore, type ProfileStore } from './store';

const MATCH_PROTOCOL = 1;

export interface RunMatchHandle {
  readonly matchKey: string | null;
  readonly replaced: boolean;
  submitScore(
    boardId: BoardId,
    value: number,
    options?: { previousBest?: number; meta?: Record<string, unknown> },
  ): Promise<ScoreResult | null>;
  close(): Promise<void>;
}

/**
 * Thin wrapper around @one2x/medeo-sdk.
 * Always instantiate immediately at app boot (before heavy assets load)
 * so the medeo.app shell handshake and pause/resume/boards overlay work reliably.
 */
export class MedeoPlatformClient {
  readonly sdk: Medeo;
  readonly progressApi: Progress;
  readonly gamesApi: Games;
  readonly store: ProfileStore;
  readonly economy: EconomyProvider;
  readonly metaGateway: MetaGateway;

  private currentViewer: Viewer | null = null;
  private activeMatch: Match | null = null;
  private activeMatchSubject: string | null = null;
  private activeMatchSubmitted = false;
  private matchOpQueue: Promise<unknown> = Promise.resolve();
  private seatReplacedListeners = new Set<() => void>();

  private enqueueMatchOp<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.matchOpQueue.then(fn, fn);
    this.matchOpQueue = next.catch(() => {});
    return next;
  }

  constructor() {
    this.sdk = Medeo.init();
    this.progressApi = progress(this.sdk);
    this.gamesApi = games(this.sdk, { protocol: MATCH_PROTOCOL });
    this.store = new MenvSaveProfileStore(this.progressApi);
    this.economy = new FreeEconomyProvider();
    this.metaGateway = new LocalMetaGateway(this.store);
  }

  get embedded(): boolean {
    return this.sdk.embedded;
  }

  get isLocalFallback(): boolean {
    return this.sdk.local;
  }

  get signInFailure(): string | null {
    return this.sdk.signInFailure;
  }

  async boot(): Promise<Viewer | null> {
    try {
      this.currentViewer = await this.sdk.viewer();
      return this.currentViewer;
    } catch {
      return null;
    }
  }

  get viewer(): Viewer | null {
    return this.currentViewer;
  }

  onViewerChange(listener: (viewer: Viewer) => void): () => void {
    return this.sdk.on('viewer', (next) => {
      this.currentViewer = next;
      listener(next);
    });
  }

  onPause(listener: () => void): () => void {
    return this.sdk.on('pause', () => listener());
  }

  onResume(listener: () => void): () => void {
    return this.sdk.on('resume', () => listener());
  }

  onSeatReplaced(listener: () => void): () => void {
    this.seatReplacedListeners.add(listener);
    return () => {
      this.seatReplacedListeners.delete(listener);
    };
  }

  async signIn(): Promise<{ ok: boolean; reason?: string }> {
    try {
      const isDesktopPointer =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(pointer: fine) and (min-width: 768px)').matches;
      await this.sdk.signIn(isDesktopPointer ? { popup: true } : undefined);
      return { ok: true };
    } catch (err) {
      if (err instanceof MedeoError) {
        return { ok: false, reason: err.code };
      }
      return { ok: false, reason: 'unknown' };
    }
  }

  async signOut(): Promise<void> {
    try {
      await this.store.flush();
      await this.sdk.signOut();
    } catch {
      // Ignore sign-out errors in offline mode
    }
  }

  track(name: string, props?: Record<string, string | number | boolean>): void {
    try {
      this.sdk.track(name, props);
    } catch {
      // Never block gameplay on analytics
    }
  }

  async unlockAchievement(id: string): Promise<{ synced: boolean; first: boolean }> {
    try {
      const res = await this.progressApi.achievements.unlock(id);
      return { synced: true, first: res.first };
    } catch {
      return { synced: false, first: false };
    }
  }

  async syncAchievements(unlockedIds: string[]): Promise<void> {
    for (const id of unlockedIds) {
      await this.unlockAchievement(id);
    }
  }

  async openBoards(boardId?: BoardId): Promise<void> {
    await this.progressApi.boards.show(boardId).catch(() => {});
  }

  hideBoards(): void {
    this.progressApi.boards.hide();
  }

  private async acquireUnlistedMatch(meta: Record<string, unknown>): Promise<Match | null> {
    const subject = this.currentViewer?.subject ?? null;
    // Reuse an existing unsubmitted match for the same subject to avoid too_many_matches on quick restarts.
    if (
      this.activeMatch &&
      !this.activeMatch.ended &&
      !this.activeMatchSubmitted &&
      this.activeMatchSubject === subject
    ) {
      return this.activeMatch;
    }

    if (this.activeMatch && !this.activeMatch.ended) {
      await this.activeMatch.leave().catch(() => {});
    }
    this.activeMatch = null;
    this.activeMatchSubmitted = false;

    const bindMatch = (match: Match): Match => {
      this.activeMatch = match;
      this.activeMatchSubject = subject;
      this.activeMatchSubmitted = false;
      match.on('closed', ({ reason }) => {
        if (this.activeMatch === match) {
          this.activeMatch = null;
        }
        if (reason === 'replaced') {
          for (const listener of this.seatReplacedListeners) {
            listener();
          }
        }
      });
      return match;
    };

    try {
      return bindMatch(
        await this.gamesApi.createMatch({
          capacity: 2,
          visibility: 'unlisted',
          meta,
        }),
      );
    } catch (err) {
      if (
        err instanceof MedeoError &&
        err.code === 'already_in_match' &&
        typeof err.details?.match_key === 'string' &&
        err.details.authority === 'host'
      ) {
        try {
          const existing = await this.gamesApi.joinMatch(err.details.match_key);
          await existing.leave().catch(() => {});
          return bindMatch(
            await this.gamesApi.createMatch({
              capacity: 2,
              visibility: 'unlisted',
              meta,
            }),
          );
        } catch {
          return null;
        }
      }
      return null;
    }
  }

  /**
   * Opens (or reuses) a lightweight unlisted host match for a single-player ranked run
   * so end-of-run scores satisfy Menv T1 global leaderboard verification.
   */
  async beginRankedRun(meta: Record<string, unknown>): Promise<RunMatchHandle> {
    let match = await this.enqueueMatchOp(() => this.acquireUnlistedMatch(meta));
    let replaced = false;
    let closed = false;

    const offReplaced = this.onSeatReplaced(() => {
      replaced = true;
    });

    return {
      get matchKey() {
        return match?.key ?? null;
      },
      get replaced() {
        return replaced;
      },
      submitScore: async (boardId, value, options) => {
        const rounded = Math.floor(value);
        // Never submit out-of-range values (< 1) or scores that do not beat personal best.
        if (rounded < 1) return null;
        if (options?.previousBest !== undefined && rounded <= options.previousBest) {
          return null;
        }

        return await this.enqueueMatchOp(async () => {
          const currentSubject = this.currentViewer?.subject ?? null;
          // If match was missing, expired while backgrounded, or viewer signed in mid-run, acquire a fresh short match.
          if (!match || match.ended || this.activeMatchSubject !== currentSubject) {
            match = await this.acquireUnlistedMatch({ ...meta, fallbackSubmit: true });
          }
          if (!match) return null;

          try {
            const res = await this.progressApi.boards.submit(boardId, rounded, {
              matchKey: match.key,
              meta: options?.meta,
            });
            this.activeMatchSubmitted = true;
            return res;
          } catch (err) {
            if (err instanceof MedeoError && err.code === 'match_not_held') {
              if (this.activeMatch === match) {
                this.activeMatch = null;
              }
              match = await this.acquireUnlistedMatch({ ...meta, retrySubmit: true });
              if (!match) return null;
              try {
                const retryRes = await this.progressApi.boards.submit(boardId, rounded, {
                  matchKey: match.key,
                  meta: options?.meta,
                });
                this.activeMatchSubmitted = true;
                return retryRes;
              } catch {
                return null;
              }
            }
            return null;
          }
        });
      },
      close: async () => {
        if (closed) return;
        closed = true;
        offReplaced();
        await this.enqueueMatchOp(async () => {
          // Only release the seat if this match actually submitted a score; otherwise keep it reusable for quick retries.
          if (match && this.activeMatch === match && this.activeMatchSubmitted) {
            await match.leave().catch(() => {});
            if (this.activeMatch === match) {
              this.activeMatch = null;
              this.activeMatchSubmitted = false;
            }
          }
        });
      },
    };
  }
}

let singleton: MedeoPlatformClient | null = null;

export function getMedeoClient(): MedeoPlatformClient {
  if (!singleton) {
    singleton = new MedeoPlatformClient();
  }
  return singleton;
}
