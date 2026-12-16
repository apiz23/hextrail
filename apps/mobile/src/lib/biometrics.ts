/**
 * Biometric confirmation wrapper using `expo-local-authentication`.
 * Requires biometric authentication before approving `high` risk tool calls.
 * Fails closed when biometric hardware is unavailable, unenrolled, or cancelled.
 */

import type { ApprovalDecision, RiskLevel } from '@hextrail/protocol';

export interface BiometricAuthResult {
  success: boolean;
  error?: string;
}

export interface BiometricDriver {
  hasHardwareAsync(): Promise<boolean>;
  isEnrolledAsync(): Promise<boolean>;
  authenticateAsync(options: {
    promptMessage: string;
    cancelLabel?: string;
    disableDeviceFallback?: boolean;
  }): Promise<BiometricAuthResult>;
}

export interface BiometricConfirmResult {
  allowed: boolean;
  method: 'not_required' | 'biometric' | 'denied';
  reason?: string;
}

export function createExpoBiometricDriver(): BiometricDriver {
  let modPromise: Promise<BiometricDriver | null> | null = null;

  const loadModule = (): Promise<BiometricDriver | null> => {
    if (!modPromise) {
      modPromise = (async () => {
        try {
          const mod = await import('expo-local-authentication');
          return {
            hasHardwareAsync: () => mod.hasHardwareAsync(),
            isEnrolledAsync: () => mod.isEnrolledAsync(),
            authenticateAsync: (opts) => mod.authenticateAsync(opts),
          };
        } catch {
          return null;
        }
      })();
    }
    return modPromise;
  };

  return {
    async hasHardwareAsync() {
      const mod = await loadModule();
      return mod ? mod.hasHardwareAsync() : false;
    },
    async isEnrolledAsync() {
      const mod = await loadModule();
      return mod ? mod.isEnrolledAsync() : false;
    },
    async authenticateAsync(options) {
      const mod = await loadModule();
      if (!mod) {
        return { success: false, error: 'not_available' };
      }
      return mod.authenticateAsync(options);
    },
  };
}

/**
 * Enforces biometric confirmation for `high` risk approvals.
 * - Rejections never require biometrics.
 * - `low` and `medium` risk approvals do not require biometrics.
 * - `high` risk approvals require enrolled biometric hardware and a successful
 *   authentication prompt; otherwise fails closed (`allowed: false`).
 */
export async function confirmApprovalDecision(input: {
  riskLevel: RiskLevel;
  tool: string;
  decision: ApprovalDecision;
  driver?: BiometricDriver;
}): Promise<BiometricConfirmResult> {
  if (input.decision === 'reject') {
    return { allowed: true, method: 'not_required' };
  }

  if (input.riskLevel !== 'high') {
    return { allowed: true, method: 'not_required' };
  }

  const driver = input.driver ?? createExpoBiometricDriver();

  try {
    const [hasHardware, isEnrolled] = await Promise.all([
      driver.hasHardwareAsync(),
      driver.isEnrolledAsync(),
    ]);
    if (!hasHardware || !isEnrolled) {
      return {
        allowed: false,
        method: 'denied',
        reason: 'Biometrics must be enrolled on this device to approve high-risk actions.',
      };
    }

    const auth = await driver.authenticateAsync({
      promptMessage: `Approve high-risk tool: ${input.tool}`,
      cancelLabel: 'Cancel',
      disableDeviceFallback: true,
    });

    if (auth.success) {
      return { allowed: true, method: 'biometric' };
    }

    return {
      allowed: false,
      method: 'denied',
      reason: auth.error
        ? `Biometric confirmation failed (${auth.error})`
        : 'Biometric confirmation cancelled',
    };
  } catch (err) {
    return {
      allowed: false,
      method: 'denied',
      reason: err instanceof Error ? err.message : 'Biometric authentication error',
    };
  }
}
