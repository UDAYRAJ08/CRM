// Outbound email: sending, recording the send, the auto follow-up sequence, merge fields and HTML bodies.
// Callers: EmailComposerModal, BulkEmailModal, EmailSettingsModal (test send), InviteModal,
// scheduledEmailRunner (sendEmailDirectly); RemindersDashboard, supabase.ts, inboundSyncService (followUpStep);
// aiService, LinkedInComposerModal (resolveContactCompany); inboundSyncService (composioFetch).
// Providers: Composio is the default and sends from the user's own Outlook/Gmail through /api/composio.
// Resend (through the /api/resend same-origin proxy) is used when localStorage crm_use_composio is 'false',
// or when that is unset and VITE_EMAIL_PROVIDER=resend.
// Settings come from localStorage (crm_composio_api_key, crm_resend_api_key, crm_use_composio,
// crm_sender_email, crm_company_domain, crm_active_user_email), then VITE_* env vars.
// Security: this runs in the browser, so the Resend key and any VITE_* key are readable by every user.
import { db, supabase, DraftAttachment } from './supabase';
import { EmailRecord, Contact, Reminder } from '../types/crm';
import { cleanCompanyName } from './utils';

// Auto follow-up sequence per contact: first email -> Follow-up 1 -> Follow-up 2 -> done.
export const FOLLOW_UP_STEPS = 2;
const FOLLOW_UP_DELAY_MS = 3 * 24 * 60 * 60 * 1000;

/** Step of an auto follow-up reminder from its note, or null for a reminder the user wrote. */
export function followUpStep(note: string): number | null {
  const m = note.match(/^Follow-up (?:Step )?(\d+)\b/);
  if (m) return Number(m[1]);
  // Older versions rewrote the reminder to this note each time a follow-up went out, so one was already sent.
  if (note.startsWith('Follow-up: Send reminder email')) return 2;
  return null;
}

/**
 * What a sent email does to the contact's auto follow-ups: it completes the open ones
 * (the email is that follow-up) and queues the next step, until the sequence is finished
 * or the lead has replied since it started. Reminders the user created are never touched.
 */
export function planFollowUp(
  reminders: Reminder[],
  contactId: string,
  lastReplyAt: string | null = null
): { complete: Reminder[]; nextStep: number | null } {
  const auto = reminders
    .filter((r) => r.contact_id === contactId)
    .map((r) => ({ r, step: followUpStep(r.note || '') }))
    .filter((x): x is { r: Reminder; step: number } => x.step !== null);
  const complete = auto.filter((x) => !x.r.done).map((x) => x.r);
  const sequenceStart = Math.min(...auto.map((x) => Date.parse(x.r.created_at)));
  // The lead answered during this sequence: you're in a conversation now, not chasing them.
  if (lastReplyAt && auto.length && Date.parse(lastReplyAt) >= sequenceStart) {
    return { complete, nextStep: null };
  }
  const next = auto.reduce((max, x) => Math.max(max, x.step), 0) + 1;
  return { complete, nextStep: next <= FOLLOW_UP_STEPS ? next : null };
}

/** Latest time this contact emailed us, or null. */
export function lastReplyTime(emails: EmailRecord[]): string | null {
  const times = emails
    .filter((e) => e.is_inbound || e.status === 'received')
    .map((e) => e.sent_at || e.created_at || '')
    .filter((t) => !isNaN(Date.parse(t)));
  return times.length ? times.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a)) : null;
}

export interface SendEmailParams {
  contactId?: string;
  recipientEmail: string;
  recipientName?: string;
  subject: string;
  body: string;
  senderId?: string;
  senderName?: string;
  senderEmail?: string;
  replyTo?: string;
  aiGenerated?: boolean;
  /** Save to CRM history without sending anything. */
  logOnly?: boolean;
  /** Resend only: sending through Composio throws if any are present. */
  attachments?: DraftAttachment[];
}

export interface SendEmailResult {
  success: boolean;
  message: string;
  record: EmailRecord;
  provider?: string;
  warning?: string;
  isSandboxRestricted?: boolean;
  verifiedEmail?: string;
}

const EMAIL_WRAPPER_STYLE =
  "font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; line-height: 1.6; color: #1e293b; font-size: 14px;";

// Builds the HTML email body: one base font for all text, and <p> margins zeroed so
// blank lines from the editor are the only paragraph gaps (otherwise gaps double).
export function buildEmailHtml(body: string): string {
  if (!/<[a-z][\s\S]*>/i.test(body)) {
    return `<div style="${EMAIL_WRAPPER_STYLE}">${body.replace(/\n/g, '<br>')}</div>`;
  }
  const doc = new DOMParser().parseFromString(body, 'text/html');
  doc.body.querySelectorAll<HTMLElement>('p').forEach((p) => {
    if (!p.style.margin) p.style.margin = '0';
  });
  return `<div style="${EMAIL_WRAPPER_STYLE}">${doc.body.innerHTML}</div>`;
}

/**
 * POST a Composio MCP request through /api/composio (api/composio.ts on Vercel, vite proxy in dev).
 * The server adds COMPOSIO_API_KEY and requires the user's Supabase session; a key saved in
 * Email settings is only used when the server has none.
 */
export async function composioFetch(payload: unknown): Promise<Response> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  const userKey = localStorage.getItem('crm_composio_api_key') || import.meta.env.VITE_COMPOSIO_API_KEY;
  if (userKey) headers['x-consumer-api-key'] = userKey.trim();
  const token = supabase ? (await supabase.auth.getSession()).data.session?.access_token : null;
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch('/api/composio', { method: 'POST', headers, body: JSON.stringify(payload) });
}

/**
 * True only when every tool in a COMPOSIO_MULTI_EXECUTE_TOOL response reports successful === true.
 * The body is JSON or SSE (`data: {...}` lines); the tool results sit in result.content[].text as a JSON string.
 */
export function composioSendSucceeded(rawText: string): boolean {
  const dataLines = rawText
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => line.replace(/^data:\s*/, '').trim())
    .filter(Boolean);
  try {
    const parsed = JSON.parse(dataLines.length ? dataLines.join('') : rawText);
    if (parsed?.error || parsed?.result?.isError) return false;
    const payloads = [parsed?.result, parsed];
    for (const c of parsed?.result?.content || []) {
      if (c?.type === 'text' && c.text) {
        try {
          payloads.unshift(JSON.parse(c.text));
        } catch {
          // plain-text content: not a tool result
        }
      }
    }
    for (const p of payloads) {
      const results = p?.data?.results || p?.results;
      if (Array.isArray(results) && results.length) {
        return results.every((r: any) => (r?.response?.successful ?? r?.successful) === true);
      }
    }
    return payloads.some((p) => p?.successful === true && !p?.error);
  } catch {
    return false;
  }
}

// Helper: Dispatch via Composio (Gmail for gmail.com senders, otherwise Outlook)
async function sendViaComposio(
  recipient: string,
  subject: string,
  body: string,
  userEmail?: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const isGmailSender = userEmail && /@(gmail\.com|googlemail\.com)$/i.test(userEmail);

    const htmlContent = buildEmailHtml(body);

    // One tool only: both tools in one multi-execute call could deliver the email twice.
    const toolsToAttempt = isGmailSender
      ? [
          {
            tool_slug: 'GMAIL_SEND_EMAIL',
            arguments: {
              recipient_email: recipient.trim(),
              subject: subject.trim(),
              body: htmlContent,
              is_html: true,
            },
          },
        ]
      : [
          {
            tool_slug: 'OUTLOOK_SEND_EMAIL',
            arguments: {
              to: recipient.trim(),
              subject: subject.trim(),
              body: htmlContent,
              is_html: true,
            },
          },
        ];

    const res = await composioFetch({
      jsonrpc: '2.0',
      id: Date.now(),
      method: 'tools/call',
      params: {
        name: 'COMPOSIO_MULTI_EXECUTE_TOOL',
        arguments: {
          current_step: 'SENDING_EMAIL',
          sync_response_to_workbench: false,
          tools: toolsToAttempt,
        },
      },
    });

    const resText = await res.text();
    if (res.ok && composioSendSucceeded(resText)) {
      return { success: true };
    }
    return { success: false, error: `Composio error: ${resText.slice(0, 180)}` };
  } catch (err: any) {
    return { success: false, error: `Composio network error: ${err.message}` };
  }
}

// Helper: Dispatch via Resend REST API
async function sendViaResend(
  apiKey: string,
  from: string,
  to: string,
  replyTo: string,
  subject: string,
  body: string,
  attachments?: DraftAttachment[]
): Promise<{
  success: boolean;
  data?: any;
  error?: string;
  status?: number;
  isDomainUnverified?: boolean;
  isSandboxRestricted?: boolean;
}> {
  try {
    // Same-origin proxy (vite.config.ts in dev, vercel.json in prod): Resend's API rejects browser CORS requests.
    const endpoint = '/api/resend/emails';

    const isHtml = /<[a-z][\s\S]*>/i.test(body);
    // Merge fields are HTML-escaped even in plain bodies, so decode entities for the text part too.
    const plainText = (isHtml
      ? body
          .replace(/<br\s*[\/]?>/gi, '\n')
          .replace(/<\/p>/gi, '\n\n')
          .replace(/<a\b[^>]*>(.*?)<\/a>/gi, '$1')
          .replace(/<[^>]+>/g, '')
      : body)
      .replace(/&nbsp;/gi, ' ')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/&amp;/gi, '&')
      .trim();
    const htmlBody = buildEmailHtml(body);

    const payload: any = {
      from: from.trim(),
      to: [to.trim()],
      reply_to: replyTo.trim(),
      subject: subject.trim(),
      text: plainText,
      html: htmlBody,
    };

    if (attachments && attachments.length > 0) {
      payload.attachments = attachments.map((att) => ({
        filename: att.name,
        content: att.dataUrl.includes('base64,') ? att.dataUrl.split('base64,')[1] : att.dataUrl,
      }));
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey.trim()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const data = await res.json();
    if (res.ok && data.id) {
      return { success: true, data };
    }

    const errMsg = data.message || data.error || 'Email delivery failed';
    const isDomainUnverified = Boolean(
      errMsg &&
        (errMsg.includes('not verified') ||
          errMsg.includes('resend.com/domains') ||
          errMsg.includes('validation_error') ||
          res.status === 403)
    );
    const isSandboxRestricted = Boolean(
      errMsg &&
        (errMsg.includes('only send testing emails to your own email address') ||
          res.status === 422)
    );

    return {
      success: false,
      data,
      error: errMsg,
      status: res.status,
      isDomainUnverified,
      isSandboxRestricted,
    };
  } catch (err: any) {
    return {
      success: false,
      error: `Delivery network error: ${err.message}`,
    };
  }
}

/**
 * Sends one email, then saves an `emails` row ('sent' or 'failed'). With a contactId it also logs an
 * 'email' interaction, sets the contact to 'contacted' and advances the auto follow-up reminders.
 * Throws if delivery was tried and failed (error has .record and .isSandboxRestricted), or if it was
 * delivered but saving to the CRM failed. With logOnly, or with Composio off and no Resend key, it
 * does not throw: it saves the record (status 'failed', since nothing was delivered) and returns.
 */
export async function sendEmailDirectly(params: SendEmailParams): Promise<SendEmailResult> {
  // Configuration options
  const composioApiKey =
    localStorage.getItem('crm_composio_api_key') ||
    import.meta.env.VITE_COMPOSIO_API_KEY;

  const resendApiKey =
    localStorage.getItem('crm_resend_api_key') ||
    import.meta.env.VITE_RESEND_API_KEY;

  // Composio (the user's own Outlook/Gmail) is the default sender; Resend only when switched off in settings
  // or VITE_EMAIL_PROVIDER=resend. The Composio key lives on the server, so no client key is required.
  const localUseComposio = localStorage.getItem('crm_use_composio');
  const shouldUseComposio =
    localUseComposio !== null
      ? localUseComposio === 'true'
      : import.meta.env.VITE_EMAIL_PROVIDER !== 'resend';

  if (shouldUseComposio && !params.logOnly && params.attachments?.length) {
    // sendViaComposio has no attachment support: refuse rather than silently send without them.
    throw new Error(
      'Attachments are not supported when sending through Outlook/Gmail (Composio). Remove the attachments, or switch to Resend in Email settings.'
    );
  }

  // Dynamic user and workspace sender resolution
  const workspaceSender =
    localStorage.getItem('crm_sender_email') ||
    import.meta.env.VITE_RESEND_FROM_EMAIL ||
    'CRM Team <onboarding@resend.dev>';

  const companyDomain = (localStorage.getItem('crm_company_domain') || '').trim();

  // Active user's personal sender details
  const activeUserEmail = (params.senderEmail || localStorage.getItem('crm_active_user_email') || '').trim();
  const activeUserName = (params.senderName || 'Team Member').trim();

  // Determine effective From header and Reply-To
  let effectiveFrom: string;
  let effectiveReplyTo: string = (params.replyTo || activeUserEmail || workspaceSender).trim();

  const isPublicWebmail = /@(gmail\.com|googlemail\.com|yahoo\.com|outlook\.com|hotmail\.com|icloud\.com|aol\.com)$/i.test(activeUserEmail);

  if (activeUserEmail && isPublicWebmail) {
    // Public webmail domains cannot be placed directly into third-party SMTP 'From' headers due to SPF/DMARC rejection.
    // They are dispatched via the verified gateway with the user's name, and direct Reply-To pointing straight to their personal inbox.
    const baseGatewayEmail = workspaceSender.includes('<') && workspaceSender.includes('>')
      ? workspaceSender.substring(workspaceSender.indexOf('<') + 1, workspaceSender.indexOf('>'))
      : workspaceSender.trim();
    effectiveFrom = `"${activeUserName}" <${baseGatewayEmail}>`;
    effectiveReplyTo = activeUserEmail;
  } else if (activeUserEmail && companyDomain && activeUserEmail.toLowerCase().endsWith(companyDomain.toLowerCase())) {
    // 1. Direct Company Domain delivery: from "Jane Doe <jane@company.com>"
    effectiveFrom = `"${activeUserName}" <${activeUserEmail}>`;
    effectiveReplyTo = activeUserEmail;
  } else if (activeUserEmail && workspaceSender && !workspaceSender.toLowerCase().includes(activeUserEmail.toLowerCase())) {
    // 2. Gateway Domain delivery: "Jane Doe via CRM <team@domain.com>" with reply-to going directly to Jane
    const baseGatewayEmail = workspaceSender.includes('<') && workspaceSender.includes('>')
      ? workspaceSender.substring(workspaceSender.indexOf('<') + 1, workspaceSender.indexOf('>'))
      : workspaceSender.trim();
    effectiveFrom = `"${activeUserName}" <${baseGatewayEmail}>`;
    effectiveReplyTo = activeUserEmail;
  } else if (activeUserEmail) {
    // 3. User specified from
    effectiveFrom = `"${activeUserName}" <${activeUserEmail}>`;
    effectiveReplyTo = activeUserEmail;
  } else {
    // 4. Default fallback
    effectiveFrom = workspaceSender;
  }

  let remoteSuccess = false;
  let remoteError: string | null = null;
  let providerUsed = 'CRM Engine';
  let isSandboxRestricted = false;
  let warningMessage: string | undefined = undefined;

  // If user explicitly chose log-only mode
  if (!params.logOnly) {
    // 1. If Composio is preferred, try Composio first
    if (shouldUseComposio) {
      const cRes = await sendViaComposio(params.recipientEmail, params.subject, params.body, activeUserEmail);
      if (cRes.success) {
        remoteSuccess = true;
        providerUsed = isPublicWebmail ? 'Composio Gmail' : 'Composio Outlook';
      } else {
        remoteError = cRes.error || null;
      }
    }

    // 2. Resend, only when Composio is switched off (never as a silent second sender)
    if (!shouldUseComposio && resendApiKey) {
      let resendRes = await sendViaResend(
        resendApiKey,
        effectiveFrom,
        params.recipientEmail,
        effectiveReplyTo,
        params.subject,
        params.body,
        params.attachments
      );

      // If failed due to unverified custom domain (e.g. ingversionsdigital.com not verified on resend.com/domains)
      if (!resendRes.success && resendRes.isDomainUnverified) {
        console.warn(`Resend domain in '${effectiveFrom}' is unverified on resend.com/domains.`);

        // Seamless failover to Composio if key is present
        if (composioApiKey) {
          console.info('Auto-failover to Composio for verified inbox delivery...');
          const cRes = await sendViaComposio(params.recipientEmail, params.subject, params.body, activeUserEmail);
          if (cRes.success) {
            remoteSuccess = true;
            providerUsed = isPublicWebmail ? 'Composio Gmail (Failover)' : 'Composio Outlook (Failover)';
          } else {
            remoteError = cRes.error || null;
          }
        }

        // If still not sent, retry via Resend default sandbox domain
        if (!remoteSuccess) {
          const sandboxFrom = `"${activeUserName}" <onboarding@resend.dev>`;
          console.info(`Retrying via Resend Sandbox (${sandboxFrom})...`);
          resendRes = await sendViaResend(
            resendApiKey,
            sandboxFrom,
            params.recipientEmail,
            effectiveReplyTo,
            params.subject,
            params.body,
            params.attachments
          );
          if (resendRes.success) {
            remoteSuccess = true;
            providerUsed = `Resend Sandbox (${activeUserName})`;
          }
        }
      }

      if (resendRes.success) {
        remoteSuccess = true;
        if (!providerUsed || providerUsed === 'CRM Engine') {
          providerUsed = `Resend (${activeUserName})`;
        }
      } else if (!remoteSuccess) {
        remoteError = resendRes.error || remoteError;
        if (resendRes.isSandboxRestricted || resendRes.isDomainUnverified) {
          isSandboxRestricted = true;
        }
      }
    }

    // 3. Fallback to Composio if Resend failed and Composio wasn't attempted
    // Note: these Composio fallbacks need a key in the browser (localStorage or VITE_COMPOSIO_API_KEY),
    // even though the server has its own, and they send without the attachments.
    if (!remoteSuccess && composioApiKey && !shouldUseComposio) {
      console.info('Attempting fallback delivery via Composio...');
      const cRes = await sendViaComposio(params.recipientEmail, params.subject, params.body, activeUserEmail);
      if (cRes.success) {
        remoteSuccess = true;
        providerUsed = isPublicWebmail ? 'Composio Gmail (Fallback)' : 'Composio Outlook (Fallback)';
      }
    }
  }

  if (!shouldUseComposio && !resendApiKey && !remoteSuccess && !params.logOnly) {
    warningMessage = 'Logged to CRM history. (To deliver to real inboxes, configure your email provider in Settings)';
  }

  // Record into CRM database & contact interaction log with accurate sender_email
  let record: EmailRecord;
  try {
    record = await db.saveEmail({
      contact_id: params.contactId || null,
      recipient_email: params.recipientEmail,
      sender_email: activeUserEmail || effectiveReplyTo,
      subject: params.subject,
      body: params.body,
      ai_generated: params.aiGenerated || false,
      sent_by: params.senderId || null,
      sent_at: new Date().toISOString(),
      status: remoteSuccess ? 'sent' : 'failed',
      error_message: remoteError,
    });

    // Also log an interaction of type 'email' under the contact with full communication history
    if (params.contactId) {
      await db.addInteraction({
        contact_id: params.contactId,
        type: 'email',
        content: `Subject: ${params.subject}\n\n${params.body}`,
        created_by: params.senderId || null,
      });

      // 1. Automatically update contact status from 'new' to 'contacted'
      await db.saveContact({
        id: params.contactId,
        status: 'contacted',
      });
    }
  } catch (err: any) {
    if (!remoteSuccess) throw err;
    // Say it was delivered, so nobody re-sends it to the lead.
    throw new Error(`Email was delivered to ${params.recipientEmail}, but saving it to the CRM failed: ${err?.message || err}`);
  }

  if (params.contactId) {
    // 2. Advance the auto follow-up sequence (Follow-up 1 -> Follow-up 2 -> done).
    // A failed send is about to throw below, so it must not advance the sequence.
    const sendFailed = !remoteSuccess && Boolean(remoteError) && !params.logOnly;
    if (!sendFailed) {
      try {
        const plan = planFollowUp(
          await db.getReminders(),
          params.contactId,
          lastReplyTime(await db.getEmails(params.contactId))
        );
        const nowIso = new Date().toISOString();
        for (const r of plan.complete) {
          await db.saveReminder({ ...r, done: true, completed_at: nowIso });
        }
        if (plan.nextStep) {
          await db.saveReminder({
            contact_id: params.contactId,
            assigned_to: params.senderId || plan.complete[0]?.assigned_to || null,
            due_date: new Date(Date.now() + FOLLOW_UP_DELAY_MS).toISOString(),
            note: `Follow-up ${plan.nextStep}: Send follow-up email ${plan.nextStep} if ${params.recipientName || 'lead'} does not reply within 3 days.`,
            done: false,
          });
        }
      } catch (reminderErr) {
        console.warn('Failed to auto-schedule follow-up reminder:', reminderErr);
      }
    }
  }

  // If live delivery was attempted and failed, throw error
  if (!remoteSuccess && remoteError && !params.logOnly) {
    const customErr: any = new Error(remoteError);
    customErr.isSandboxRestricted = isSandboxRestricted;
    customErr.record = record;
    throw customErr;
  }

  return {
    success: true,
    message: remoteSuccess
      ? `Email delivered to ${params.recipientEmail} via ${providerUsed}!`
      : `Email saved to CRM history.`,
    record,
    provider: providerUsed,
    warning: warningMessage,
    isSandboxRestricted,
  };
}

const GENERIC_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.co.uk',
  'hotmail.com',
  'outlook.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'zoho.com',
  'mail.com',
  'yandex.com',
  'gmx.com',
  'fastmail.com',
  'tutanota.com',
]);

/**
 * Resolves the company name for a contact intelligently:
 * 1. Checks explicit contact.company.name
 * 2. Checks contact.custom_fields (company, Company, company_name, organization, etc.)
 * 3. Infers company from business email domain (e.g. hello@convertibles.dev -> Convertibles)
 */
export function resolveContactCompany(contact: Contact): string {
  // 1. Checks explicit contact.company.name
  if (contact.company?.name && contact.company.name.trim()) {
    const cleaned = cleanCompanyName(contact.company.name);
    if (cleaned) return cleaned;
  }

  // 2. Checks contact.custom_fields (company, Company, company_name, organization, etc.)
  if (contact.custom_fields) {
    const cf =
      contact.custom_fields.company ||
      contact.custom_fields.Company ||
      contact.custom_fields.company_name ||
      contact.custom_fields['Company Name'] ||
      contact.custom_fields.organization ||
      contact.custom_fields.business;
    if (typeof cf === 'string' && cf.trim()) {
      const cleaned = cleanCompanyName(cf);
      if (cleaned) return cleaned;
    }
  }

  // 3. Infers company from business email domain (e.g. karel@radikal.io -> Radikal)
  if (contact.email && contact.email.includes('@')) {
    const domain = contact.email.split('@')[1]?.toLowerCase().trim();
    if (domain && !GENERIC_EMAIL_DOMAINS.has(domain)) {
      const cleaned = cleanCompanyName(domain);
      if (cleaned) return cleaned;
    }
  }

  return '';
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/**
 * Fill {{name}}, {{company}}... from the contact. Pass html=true for an HTML body so contact data
 * can't inject markup; plain-text templates (subjects) get the raw values.
 */
export function substituteMergeFields(
  template: string,
  contact: Contact,
  html = /<[a-z][\s\S]*>/i.test(template)
): string {
  // A function replacement also stops "$&" etc. in contact data being read as replace patterns.
  const val = (v: string) => () => (html ? v.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]) : v);
  const firstName = contact.name.split(' ')[0] || contact.name;
  const company = resolveContactCompany(contact);

  let res = template
    .replace(/\{\{\s*name\s*\}\}/gi, val(contact.name))
    .replace(/\{\{\s*first_name\s*\}\}/gi, val(firstName))
    .replace(/\{\{\s*title\s*\}\}/gi, val(contact.title || 'team member'))
    .replace(/\{\{\s*email\s*\}\}/gi, val(contact.email || ''))
    .replace(/\{\{\s*phone\s*\}\}/gi, val(contact.phone || ''));

  if (company) {
    res = res.replace(/\{\{\s*company\s*\}\}/gi, val(company));
  } else {
    // If no company name can be detected at all:
    res = res
      .replace(/Following up\s*[-–—]\s*\{\{\s*company\s*\}\}/gi, val(`Following up - ${firstName}`))
      .replace(/for\s*\{\{\s*company\s*\}\}/gi, `for your team`)
      .replace(/at\s*\{\{\s*company\s*\}\}/gi, `at your company`)
      .replace(/\{\{\s*company\s*\}\}/gi, 'your team');
  }

  return res;
}

