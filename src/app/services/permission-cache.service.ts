import { errorMessage } from '../shared/errors';
import NodeCache from 'node-cache';
import { Permission } from '../types/permissions.types';
import { UserPlanContext } from '../types/plan.types';
import { planService } from './plan.service';
import logger from './logger.service';

/**
 * Permission Cache Service
 *
 * Caches user permissions and plan contexts to reduce database queries.
 * Uses in-memory caching with TTL (Time To Live) for automatic expiration.
 */
class PermissionCacheService {
  private cache: NodeCache;
  private readonly DEFAULT_TTL = 300; // 5 minutes
  private readonly STATS_INTERVAL = 60000; // Log stats every minute

  constructor() {
    this.cache = new NodeCache({
      stdTTL: this.DEFAULT_TTL,
      checkperiod: 60, // Check for expired keys every 60 seconds
      useClones: false, // Don't clone objects for better performance
      deleteOnExpire: true,
    });

    // Log cache statistics periodically
    if (process.env.NODE_ENV !== 'production') {
      setInterval(() => this.logStats(), this.STATS_INTERVAL);
    }

    // Listen to cache events
    this.cache.on('expired', (key, value) => {
      logger.debug(`Cache key expired: ${key}`);
    });

    this.cache.on('flush', () => {
      logger.info('Permission cache flushed');
    });
  }

  /**
   * Get user plan context from cache or database
   */
  async getUserPlanContext(userId: string): Promise<UserPlanContext> {
    const cacheKey = this.getPlanContextKey(userId);

    try {
      // Try to get from cache first
      const cached = this.cache.get<UserPlanContext>(cacheKey);
      if (cached) {
        logger.debug(`Cache HIT: ${cacheKey}`);
        return cached;
      }

      // Cache miss - fetch from database
      logger.debug(`Cache MISS: ${cacheKey}`);
      const planContext = await planService.getUserPlanContext(userId);

      // Store in cache
      this.cache.set(cacheKey, planContext);

      return planContext;
    } catch (error: unknown) {
      logger.error(
        `Error getting plan context from cache: ${errorMessage(error)}`
      );
      // On error, bypass cache and fetch directly
      return await planService.getUserPlanContext(userId);
    }
  }

  /**
   * Get user permissions from cache or database
   */
  async getUserPermissions(userId: string): Promise<Permission[]> {
    const planContext = await this.getUserPlanContext(userId);
    return planContext.permissions;
  }

  /**
   * Invalidate cache for a specific user
   */
  invalidateUser(userId: string): void {
    const keys = [
      this.getPlanContextKey(userId),
      this.getPermissionsKey(userId),
    ];

    keys.forEach((key) => {
      const deleted = this.cache.del(key);
      if (deleted > 0) {
        logger.debug(`Invalidated cache key: ${key}`);
      }
    });
  }

  /**
   * Get cache statistics
   */
  getStats(): {
    keys: number;
    hits: number;
    misses: number;
    ksize: number;
    vsize: number;
    hitRate: number;
  } {
    const stats = this.cache.getStats();
    const total = stats.hits + stats.misses;
    const hitRate = total > 0 ? (stats.hits / total) * 100 : 0;

    return {
      keys: stats.keys,
      hits: stats.hits,
      misses: stats.misses,
      ksize: stats.ksize,
      vsize: stats.vsize,
      hitRate: Math.round(hitRate * 100) / 100,
    };
  }

  /**
   * Log cache statistics
   */
  private logStats(): void {
    const stats = this.getStats();
    logger.debug(
      `Permission Cache Stats: ${stats.keys} keys, ` +
        `${stats.hits} hits, ${stats.misses} misses, ` +
        `${stats.hitRate}% hit rate`
    );
  }

  /**
   * Get cache key for plan context
   */
  private getPlanContextKey(userId: string): string {
    return `plan_context:${userId}`;
  }

  /**
   * Get cache key for permissions
   */
  private getPermissionsKey(userId: string): string {
    return `permissions:${userId}`;
  }

  /**
   * Check if user's permissions are cached
   */
  isCached(userId: string): boolean {
    const key = this.getPlanContextKey(userId);
    return this.cache.has(key);
  }
}

// Export singleton instance
export const permissionCacheService = new PermissionCacheService();
