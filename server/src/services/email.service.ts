/**
 * ReviewForge - Lightweight Email Delivery Service
 *
 * Uses Resend HTTP API (zero extra runtime dependencies) when RESEND_API_KEY is configured.
 * If RESEND_API_KEY is not configured, safely logs delivery status without exposing secrets.
 */

export interface EmailSendResult {
  delivered: boolean;
  provider: 'resend' | 'none';
  error?: string;
}

export function isEmailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY && process.env.RESEND_API_KEY.trim().length > 10);
}

export function getEmailProviderStatus() {
  const configured = isEmailConfigured();
  return {
    configured,
    provider: configured ? 'resend' : 'none',
    fromAddress: process.env.EMAIL_FROM || 'ReviewForge <noreply@reviewforge.app>',
    message: configured
      ? 'Resend email delivery is active for OTP verification, password resets, and purchase alerts.'
      : 'Email provider not configured (set RESEND_API_KEY & EMAIL_FROM in Render/server/.env for inbox delivery).',
  };
}

export async function sendEmail(params: {
  to: string | string[];
  subject: string;
  html: string;
  text: string;
}): Promise<EmailSendResult> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    return {
      delivered: false,
      provider: 'none',
      error: 'RESEND_API_KEY is not configured.',
    };
  }

  const from = process.env.EMAIL_FROM?.trim() || 'ReviewForge <noreply@reviewforge.app>';
  const recipients = Array.isArray(params.to) ? params.to : [params.to];

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: recipients,
        subject: params.subject,
        html: params.html,
        text: params.text,
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      console.warn(`Email delivery failed (${response.status}): ${errText.slice(0, 200)}`);
      return {
        delivered: false,
        provider: 'resend',
        error: `Email provider returned HTTP ${response.status}`,
      };
    }

    return { delivered: true, provider: 'resend' };
  } catch (err) {
    console.warn('Email delivery error:', err instanceof Error ? err.message : String(err));
    return {
      delivered: false,
      provider: 'resend',
      error: err instanceof Error ? err.message : 'Network error sending email',
    };
  }
}

export async function sendPasswordResetOtpEmail(params: {
  to: string;
  name: string;
  otp: string;
  resetToken: string;
  expiresMinutes: number;
}): Promise<EmailSendResult> {
  const subject = `Your ReviewForge Password Reset Code: ${params.otp}`;
  const text = [
    `Hi ${params.name},`,
    '',
    `Your 6-digit password reset verification code is: ${params.otp}`,
    `This code expires in ${params.expiresMinutes} minutes.`,
    '',
    'If you did not request a password reset, you can safely ignore this email.',
  ].join('\n');

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; border: 1px solid #E6E8E1; border-radius: 12px; background: #FFFFFF;">
      <div style="display:inline-block;padding:6px 10px;border-radius:8px;background:#17251F;color:#C8ED78;font-weight:700;font-size:14px;">RF ReviewForge</div>
      <h2 style="color:#17251F;margin:16px 0 8px;">Password Reset Verification</h2>
      <p style="color:#202820;font-size:14px;">Hi ${params.name}, use the 6-digit OTP below to reset your password:</p>
      <div style="font-size:28px;font-weight:800;letter-spacing:6px;padding:16px;text-align:center;background:#F7F7F2;border:1px solid #E6E8E1;border-radius:10px;color:#17251F;margin:16px 0;">
        ${params.otp}
      </div>
      <p style="color:#747D75;font-size:12px;">This code expires in ${params.expiresMinutes} minutes. If you didn't request this, ignore this email.</p>
    </div>
  `;

  return sendEmail({ to: params.to, subject, html, text });
}
