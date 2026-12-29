import logger from './logger.service';
import { BRAND } from '../config/brand.config';

export type SecurityEvent =
  | 'two_factor_enabled'
  | 'two_factor_disabled'
  | 'recovery_code_used'
  | 'recovery_codes_replaced'
  | 'two_factor_locked'
  | 'device_trusted';

const SECURITY_EVENTS: Record<SecurityEvent, [string, string]> = {
  two_factor_enabled: [
    'Two-factor sign-in was turned on',
    'تم تفعيل التحقق بخطوتين',
  ],
  two_factor_disabled: [
    'Two-factor sign-in was turned off',
    'تم إيقاف التحقق بخطوتين',
  ],
  recovery_code_used: [
    'A recovery code was used',
    'تم استخدام رمز استرداد',
  ],
  recovery_codes_replaced: [
    'Your recovery codes were replaced',
    'تم استبدال رموز الاسترداد',
  ],
  two_factor_locked: [
    'Too many wrong codes: sign-in is paused for 15 minutes',
    'رموز خاطئة كثيرة: تم إيقاف الدخول ١٥ دقيقة',
  ],
  device_trusted: [
    'A device will no longer be asked for a code',
    'جهاز جديد لن يُطلب منه رمز لمدة ٣٠ يومًا',
  ],
};

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export class MailService {
  static async sendSecurityAlert(
    email: string,
    event: SecurityEvent,
    detail?: string
  ): Promise<void> {
    const apiKey = process.env.RESEND_API_KEY;
    const from = process.env.RESEND_FROM_EMAIL;
    if (!apiKey || !from) throw new Error('Security mail is not configured');
    const [en, ar] = SECURITY_EVENTS[event];
    const note =
      event === 'recovery_code_used' && detail
        ? ` (${detail} left)`
        : detail
          ? ` (${detail})`
          : '';
    const when = `${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`;
    const help = `If this was not you, reset your password now and contact ${BRAND.supportEmail}.`;
    const helpAr = 'إذا لم تكن أنت، غيّر كلمة المرور فورًا وتواصل مع الدعم.';
    const response = await fetch('https://api.resend.com/emails', {
      // the request that changed the setting waits for this
      signal: AbortSignal.timeout(5000),
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        reply_to: BRAND.supportEmail,
        to: [email],
        subject: `${BRAND.productName}: ${en}`,
        html: `<p><strong>${BRAND.productName}</strong></p><p>${en}${escapeHtml(note)}.</p><p>${when}</p><p>${help}</p><hr><p dir="rtl">${ar}. ${helpAr}</p>`,
        text: `${BRAND.productName}\n\n${en}${note}.\n${when}\n\n${help}\n\n${ar}. ${helpAr}`,
      }),
    });
    if (!response.ok) throw new Error('Security mail delivery failed');
  }

  static async sendAnalyticsReport(
    email: string,
    report: { subject: string; html: string; text: string },
    idempotencyKey: string
  ): Promise<void> {
    const apiKey = process.env.RESEND_API_KEY;
    const from = process.env.RESEND_FROM_EMAIL;
    if (!apiKey || !from)
      throw new Error('Analytics report mail is not configured');
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({
        from,
        // The sender address has no inbox: replies go to the support mailbox.
        reply_to: BRAND.supportEmail,
        to: [email],
        subject: report.subject,
        html: report.html,
        text: report.text,
      }),
    });
    if (!response.ok) {
      logger.error('Analytics report email delivery failed');
      throw new Error('Analytics report mail delivery failed');
    }
  }

  static async sendSignupCode(email: string, code: string): Promise<void> {
    const apiKey = process.env.RESEND_API_KEY;
    const from = process.env.RESEND_FROM_EMAIL;
    if (!apiKey || !from) throw new Error('Sign-up mail is not configured');
    const response = await fetch('https://api.resend.com/emails', {
      signal: AbortSignal.timeout(8000),
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        reply_to: BRAND.supportEmail,
        to: [email],
        subject: `${code} is your ${BRAND.productName} code`,
        html: `<p><strong>${BRAND.productName}</strong></p><p>Your code to finish creating your account:</p><p style="font-size:28px;letter-spacing:6px"><strong>${code}</strong></p><p>It expires in 15 minutes. If you did not ask for it, ignore this e-mail: no account is created.</p><hr><p dir="rtl">رمز إنشاء حسابك: <strong>${code}</strong>. صالح لمدة 15 دقيقة. إذا لم تطلبه، تجاهل الرسالة ولن يتم إنشاء أي حساب.</p>`,
        text: `${BRAND.productName}\n\nYour code: ${code}\n\nIt expires in 15 minutes. If you did not ask for it, ignore this e-mail: no account is created.`,
      }),
    });
    if (!response.ok) {
      logger.error('Sign-up code delivery failed');
      throw new Error('Sign-up mail delivery failed');
    }
  }

  static async sendPasswordReset(email: string, token: string): Promise<void> {
    const apiKey = process.env.RESEND_API_KEY;
    const from = process.env.RESEND_FROM_EMAIL;
    const destination = process.env.PASSWORD_RESET_URL;
    if (!apiKey || !from || !destination)
      throw new Error('Password reset mail is not configured');
    const url = new URL(destination);
    url.searchParams.set('token', token);
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        // The sender address has no inbox: replies go to the support mailbox.
        reply_to: BRAND.supportEmail,
        to: [email],
        subject: `Reset your ${BRAND.productName} password`,
        html: `<p><strong>${BRAND.productName}</strong></p><p>We received a request to reset your password.</p><p><a href="${url.toString()}">Reset your password</a></p><p>This link expires in 20 minutes. If you did not request this, you can safely ignore this email.</p>`,
        text: `${BRAND.productName}\n\nReset your password: ${url.toString()}\n\nThis link expires in 20 minutes. If you did not request this, you can safely ignore this email.`,
      }),
    });
    if (!response.ok) {
      logger.error('Password reset email delivery failed');
      throw new Error('Password reset mail delivery failed');
    }
  }

  static async sendAccountDeletionLink(
    email: string,
    token: string
  ): Promise<void> {
    const apiKey = process.env.RESEND_API_KEY;
    const from = process.env.RESEND_FROM_EMAIL;
    const destination = process.env.ACCOUNT_DELETION_URL;
    if (!apiKey || !from || !destination)
      throw new Error('Account deletion mail is not configured');
    const url = new URL(destination);
    url.searchParams.set('token', token);
    const link = url.toString();
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        // The sender address has no inbox: replies go to the support mailbox.
        reply_to: BRAND.supportEmail,
        to: [email],
        subject: `Confirm ${BRAND.productName} account deletion`,
        html: `<p><strong>${BRAND.productName}</strong></p><p>We received a request to permanently delete your account and all of its data.</p><p><a href="${link}">Review and confirm account deletion</a></p><p>This link expires in 30 minutes. If you did not request this, ignore this email and your account will stay active.</p><hr><p dir="rtl">وصلنا طلب لحذف حسابك وكل بياناته نهائيًا. <a href="${link}">راجع وأكّد حذف الحساب</a>. تنتهي صلاحية الرابط خلال 30 دقيقة. إذا لم تطلب ذلك، تجاهل هذه الرسالة وسيظل حسابك نشطًا.</p>`,
        text: `${BRAND.productName}\n\nConfirm account deletion: ${link}\n\nThis link expires in 30 minutes. If you did not request this, ignore this email and your account will stay active.`,
      }),
    });
    if (!response.ok) {
      logger.error('Account deletion email delivery failed');
      throw new Error('Account deletion mail delivery failed');
    }
  }
}
