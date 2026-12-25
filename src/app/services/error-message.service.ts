import { Permission } from '../types/permissions.types';
import { PlanSlug } from '../types/plan.types';

/**
 * Error Message Service
 *
 * Provides enhanced, user-friendly error messages with actionable suggestions.
 */
class ErrorMessageService {
  /**
   * Generate a detailed permission denied message with upgrade suggestions
   */
  getPermissionDeniedMessage(params: {
    permission: Permission;
    currentPlan: PlanSlug;
    userEmail?: string;
  }): {
    message: string;
    suggestion: string;
    upgradeUrl: string;
    requiredPlan: PlanSlug;
    learnMoreUrl: string;
  } {
    const { permission, currentPlan } = params;

    // Determine which plan includes this permission
    const requiredPlan = this.getMinimumPlanForPermission(permission);

    // Generate user-friendly message
    const featureName = this.getFeatureName(permission);
    const message = `Access to "${featureName}" is not available on your current ${this.getPlanDisplayName(currentPlan)} plan.`;

    const suggestion =
      requiredPlan === currentPlan
        ? 'This feature is not available on any plan yet. Contact support for more information.'
        : `Upgrade to ${this.getPlanDisplayName(requiredPlan)} to unlock this feature.`;

    return {
      message,
      suggestion,
      upgradeUrl: `/plans/upgrade?from=${currentPlan}&to=${requiredPlan}&feature=${permission}`,
      requiredPlan,
      learnMoreUrl: `/plans/compare?highlight=${permission}`,
    };
  }

  /**
   * Generate access denied message with context
   */
  getAccessDeniedMessage(params: {
    resourceType: string;
    resourceId?: string;
    reason: string;
  }): {
    message: string;
    suggestion: string;
    helpUrl: string;
  } {
    const { resourceType, reason } = params;

    return {
      message: `Access denied to ${resourceType}. ${reason}`,
      suggestion: this.getAccessDeniedSuggestion(reason),
      helpUrl: '/help/access-denied',
    };
  }

  /**
   * Generate rate limit exceeded message
   */
  getRateLimitMessage(params: {
    limit: number;
    windowMs: number;
    retryAfter: number;
  }): {
    message: string;
    suggestion: string;
    retryAfter: number;
    retryAt: Date;
  } {
    const { limit, windowMs, retryAfter } = params;
    const windowMinutes = Math.floor(windowMs / 60000);
    const retryAt = new Date(Date.now() + retryAfter * 1000);

    return {
      message: `Rate limit exceeded. You can make ${limit} requests per ${windowMinutes} minute${windowMinutes !== 1 ? 's' : ''}.`,
      suggestion: `Please wait ${Math.ceil(retryAfter / 60)} minute${Math.ceil(retryAfter / 60) !== 1 ? 's' : ''} before trying again.`,
      retryAfter,
      retryAt,
    };
  }

  // ==================== Helper Methods ====================

  /**
   * Get minimum plan required for a permission
   */
  private getMinimumPlanForPermission(permission: Permission): PlanSlug {
    // Basic permissions (free plan)
    const freePermissions = [
      Permission.EXPENSE_CREATE,
      Permission.EXPENSE_READ,
      Permission.EXPENSE_UPDATE,
      Permission.EXPENSE_DELETE,
      Permission.CATEGORY_CREATE,
      Permission.CATEGORY_READ,
      Permission.CATEGORY_UPDATE,
      Permission.CATEGORY_DELETE,
      Permission.REPORT_VIEW,
      Permission.PROFILE_UPDATE,
      Permission.BACKUP_LOCAL,
    ];

    // Pro permissions
    const proPermissions = [
      Permission.EXPENSE_EXPORT,
      Permission.REPORT_ADVANCED,
      Permission.BACKUP_GDRIVE,
      Permission.SYNC_MULTI_DEVICE,
      Permission.PROFILE_AVATAR,
      Permission.SECURITY_ADVANCED_ENCRYPTION,
      Permission.SECURITY_BIOMETRIC,
      Permission.SUPPORT_PRIORITY,
    ];

    if (freePermissions.includes(permission)) return PlanSlug.Free;
    if (proPermissions.includes(permission)) return PlanSlug.Pro;
    return PlanSlug.Premium;
  }

  /**
   * Get user-friendly feature name
   */
  private getFeatureName(permission: Permission): string {
    const featureNames: Record<string, string> = {
      [Permission.EXPENSE_EXPORT]: 'Export Expenses',
      [Permission.REPORT_ADVANCED]: 'Advanced Reports',
      [Permission.BACKUP_GDRIVE]: 'Google Drive Backup',
      [Permission.SYNC_MULTI_DEVICE]: 'Multi-Device Sync',
      [Permission.SECURITY_ADVANCED_ENCRYPTION]: 'Advanced Encryption',
      [Permission.SECURITY_BIOMETRIC]: 'Biometric Authentication',
      [Permission.SUPPORT_PRIORITY]: 'Priority Support',
      [Permission.PROFILE_AVATAR]: 'Custom Avatar',
    };

    return featureNames[permission] || permission.replace(/[_:]/g, ' ');
  }

  /**
   * Get user-friendly plan name
   */
  private getPlanDisplayName(plan: PlanSlug): string {
    const names: Record<PlanSlug, string> = {
      [PlanSlug.Free]: 'Free',
      [PlanSlug.Pro]: 'Pro',
      [PlanSlug.Premium]: 'Premium',
    };
    return names[plan] || plan;
  }

  /**
   * Get suggestion for access denied reason
   */
  private getAccessDeniedSuggestion(reason: string): string {
    if (reason.includes('not found')) {
      return 'The resource you are trying to access does not exist or has been deleted.';
    }
    if (reason.includes('not owner')) {
      return 'You can only access resources that you own. Contact the owner for access.';
    }
    return 'Please check your permissions and try again.';
  }
}

export const errorMessageService = new ErrorMessageService();
