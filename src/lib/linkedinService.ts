// LinkedIn Service Library
// Handles all Supabase DB operations for LinkedIn integration.
// Designed to be auth-type agnostic — cookie now, OAuth/hybrid later.
//
// Current state: no LinkedIn cookies are stored anywhere in the database. A "connected" account is a
// linkedin_accounts row (one per team member) marked active; the Chrome extension does the real
// LinkedIn work with the browser's own session (see linkedinExtensionBridge.ts).
// Tables: linkedin_accounts, linkedin_campaigns, linkedin_campaign_steps, linkedin_action_queue,
// linkedin_invites. Runs in the browser with the user's Supabase session, so RLS applies.
// Callers: the components in src/components/linkedin, linkedinQueueRunner.ts, src/App.tsx.
// Functions throw the Supabase error on failure unless noted.

import { supabase, fetchAllPages, db } from './supabase';
import { requestLinkedInSession } from './linkedinExtensionBridge';
import {
  LinkedInAccount,
  LinkedInCampaign,
  LinkedInCampaignStep,
  LinkedInActionQueueItem,
  CampaignBuilderForm,
  CampaignBuilderStep,
  LinkedInInvite,
} from '../types/linkedin';

function getClient() {
  if (!supabase) {
    throw new Error('Supabase client is not initialized. Please ensure VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are configured.');
  }
  return supabase;
}

/** Returns the active Supabase session JWT, or null if not logged in. */
async function getAuthToken(): Promise<string | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data?.session?.access_token ?? null;
}

// ==============================================================================
// LINKEDIN ACCOUNTS
// ==============================================================================

// Fields that must NEVER be sent to the browser — cookies live server-side only.
// (Today li_at_encrypted / jsessionid_encrypted are always written as null; the list still keeps them out.)
const SAFE_ACCOUNT_FIELDS = `
  id,
  team_member_id,
  auth_type,
  status,
  error_message,
  linkedin_name,
  linkedin_headline,
  linkedin_profile_id,
  linkedin_avatar_url,
  linkedin_profile_url,
  daily_connection_limit,
  daily_message_limit,
  daily_view_limit,
  connections_sent_today,
  messages_sent_today,
  profile_views_today,
  last_verified_at,
  created_at,
  updated_at,
  team_member:team_members (name, email, avatar_url)
`;

function normalizeAccount(row: any): LinkedInAccount {
  const teamMember = Array.isArray(row?.team_member) ? row.team_member[0] : row?.team_member;
  return {
    ...row,
    team_member: teamMember || undefined,
  } as LinkedInAccount;
}

export async function getLinkedInAccounts(): Promise<LinkedInAccount[]> {
  const { data, error } = await getClient()
    .from('linkedin_accounts')
    .select(SAFE_ACCOUNT_FIELDS)
    .order('created_at', { ascending: false });

  if (error) throw error;
  return (data || []).map(normalizeAccount);
}

export async function getMyLinkedInAccount(teamMemberId: string): Promise<LinkedInAccount | null> {
  const { data, error } = await getClient()
    .from('linkedin_accounts')
    .select(SAFE_ACCOUNT_FIELDS)
    .eq('team_member_id', teamMemberId)
    .maybeSingle();

  if (error) throw error;
  return data ? normalizeAccount(data) : null;
}

/**
 * Creates or replaces the member's linkedin_accounts row as active. liAt/jsessionId are ignored.
 * Also resets the three *_today counters to 0, so reconnecting clears today's usage.
 */
export async function connectLinkedInCookie(
  teamMemberId: string,
  liAt: string,
  jsessionId: string,
  customAvatarUrl?: string,
  customProfileUrl?: string,
  customName?: string
): Promise<LinkedInAccount> {
  // Cookies stay in the browser: the extension acts with the browser's own session.
  // Null also wipes cookies saved by older versions.
  void liAt;
  void jsessionId;

  const payload: Record<string, unknown> = {
    team_member_id: teamMemberId,
    auth_type: 'cookie',
    li_at_encrypted: null,
    jsessionid_encrypted: null,
    status: 'active',
    error_message: null,
    // Reset or set initial name so fresh account info is populated
    linkedin_name: customName?.trim() || null,
    linkedin_headline: null,
    linkedin_profile_id: null,
    linkedin_avatar_url: customAvatarUrl?.trim() || null,
    linkedin_profile_url: customProfileUrl?.trim() || null,
    connections_sent_today: 0,
    messages_sent_today: 0,
    profile_views_today: 0,
    last_verified_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  // 1. Upsert account record
  const { data, error } = await getClient()
    .from('linkedin_accounts')
    .upsert(payload, { onConflict: 'team_member_id' })
    .select(SAFE_ACCOUNT_FIELDS)
    .single();

  if (error) throw error;

  // No server-side verify here: LinkedIn revokes li_at when a server uses the session.
  return normalizeAccount(data);
}

/** Re-reads the profile through the extension (failure is only logged), then returns the stored row. */
export async function refreshLinkedInAccount(accountId: string): Promise<LinkedInAccount> {
  // Read the profile from the user's own browser via the extension, never from a server.
  try {
    const { profile } = await requestLinkedInSession();
    if (profile?.name) {
      await getClient()
        .from('linkedin_accounts')
        .update({
          status: 'active',
          error_message: null,
          linkedin_name: profile.name,
          linkedin_headline: profile.headline || null,
          linkedin_avatar_url: profile.avatarUrl || null,
          linkedin_profile_url: profile.publicIdentifier ? `https://www.linkedin.com/in/${profile.publicIdentifier}` : null,
          last_verified_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', accountId);
    }
  } catch (err) {
    console.warn('Could not refresh LinkedIn profile through the extension:', err);
  }

  const { data, error } = await getClient()
    .from('linkedin_accounts')
    .select(SAFE_ACCOUNT_FIELDS)
    .eq('id', accountId)
    .single();

  if (error) throw error;
  return normalizeAccount(data);
}

export async function updateLinkedInProfile(
  accountId: string,
  updates: { linkedin_avatar_url?: string | null; linkedin_profile_url?: string | null; linkedin_name?: string | null }
): Promise<void> {
  const { error } = await getClient()
    .from('linkedin_accounts')
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq('id', accountId);

  if (error) throw error;
}

/** Marks the account disconnected. Campaign rows are not changed; the queue runner just skips non-active accounts. */
export async function disconnectLinkedInAccount(accountId: string): Promise<void> {
  const { error } = await getClient()
    .from('linkedin_accounts')
    .update({
      status: 'disconnected',
      li_at_encrypted: null,
      jsessionid_encrypted: null,
      error_message: 'Account disconnected by user',
      updated_at: new Date().toISOString(),
    })
    .eq('id', accountId);

  if (error) throw error;
}

export async function deleteLinkedInAccount(accountId: string): Promise<void> {
  const { error } = await getClient()
    .from('linkedin_accounts')
    .delete()
    .eq('id', accountId);

  if (error) throw error;
}

export async function updateLinkedInLimits(
  accountId: string,
  limits: { daily_connection_limit?: number; daily_message_limit?: number; daily_view_limit?: number }
): Promise<void> {
  const { error } = await getClient()
    .from('linkedin_accounts')
    .update({ ...limits, updated_at: new Date().toISOString() })
    .eq('id', accountId);

  if (error) throw error;
}

// ==============================================================================
// CAMPAIGNS
// ==============================================================================

export async function getLinkedInCampaigns(): Promise<LinkedInCampaign[]> {
  const { data, error } = await getClient()
    .from('linkedin_campaigns')
    .select(`
      *,
      steps:linkedin_campaign_steps (
        id, step_order, action_type,
        connection_note, connection_note_ai_generated,
        message_body, message_ai_generated,
        delay_after_hours, delay_jitter_hours, created_at
      ),
      linkedin_account:linkedin_accounts (
        id, linkedin_name, linkedin_headline, linkedin_avatar_url, status
      ),
      creator:team_members!created_by (name)
    `)
    .order('created_at', { ascending: false });

  if (error) throw error;

  return (data || []).map((c: any) => ({
    ...c,
    steps: (c.steps || []).sort((a: any, b: any) => a.step_order - b.step_order),
  })) as LinkedInCampaign[];
}

export async function getCampaignById(id: string): Promise<LinkedInCampaign | null> {
  const { data, error } = await getClient()
    .from('linkedin_campaigns')
    .select(`
      *,
      steps:linkedin_campaign_steps (*),
      linkedin_account:linkedin_accounts (*)
    `)
    .eq('id', id)
    .maybeSingle();

  if (error) throw error;
  if (!data) return null;

  return {
    ...data,
    steps: (data.steps || []).sort((a: any, b: any) => a.step_order - b.step_order),
  } as LinkedInCampaign;
}

export async function createCampaign(
  form: CampaignBuilderForm,
  createdBy: string,
  resolvedContactIds: string[]
): Promise<LinkedInCampaign> {
  // 1. Create the campaign
  const { data: campaign, error: campError } = await getClient()
    .from('linkedin_campaigns')
    .insert({
      created_by: createdBy,
      linkedin_account_id: form.linkedin_account_id,
      name: form.name,
      description: form.description || null,
      audience_filters: form.audience_filters,
      contact_ids: resolvedContactIds,
      start_date: form.start_date,
      end_date: form.end_date,
      working_hours_start: form.working_hours_start,
      working_hours_end: form.working_hours_end,
      working_days: form.working_days,
      status: 'draft',
      total_contacts: resolvedContactIds.length,
    })
    .select()
    .single();

  if (campError) throw campError;

  // 2. Insert steps
  if (form.steps.length > 0) {
    const steps = form.steps.map((s) => ({
      campaign_id: campaign.id,
      step_order: s.step_order,
      action_type: s.action_type,
      connection_note: s.connection_note || null,
      connection_note_ai_generated: s.connection_note_ai_generated,
      message_body: s.message_body || null,
      message_ai_generated: s.message_ai_generated,
      delay_after_hours: s.delay_after_hours,
      delay_jitter_hours: s.delay_jitter_hours,
    }));

    const { error: stepsError } = await getClient().from('linkedin_campaign_steps').insert(steps);
    if (stepsError) throw stepsError;
  }

  return campaign as LinkedInCampaign;
}

export async function updateCampaign(
  id: string,
  updates: Partial<LinkedInCampaign>
): Promise<void> {
  const { error } = await getClient()
    .from('linkedin_campaigns')
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq('id', id);

  if (error) throw error;
}

export async function deleteCampaign(id: string): Promise<void> {
  const { error } = await getClient()
    .from('linkedin_campaigns')
    .delete()
    .eq('id', id);

  if (error) throw error;
}

// Launch a campaign: change status to 'active' and populate the action queue
// Rows are then executed in the browser by linkedinQueueRunner.ts.
// Scheduling uses only start_date, working_hours_start and each step's delay/jitter;
// working_days, working_hours_end and end_date are saved but not applied.
export async function launchCampaign(campaignId: string): Promise<void> {
  // Get campaign with steps
  const campaign = await getCampaignById(campaignId);
  if (!campaign) throw new Error('Campaign not found');
  if (!campaign.steps || campaign.steps.length === 0) throw new Error('Campaign has no steps');
  if (campaign.contact_ids.length === 0) throw new Error('Campaign has no contacts');

  // Pre-compute scheduled_at for each action
  const queueItems: any[] = [];

  for (const contactId of campaign.contact_ids) {
    let currentTime = new Date(campaign.start_date + 'T' + campaign.working_hours_start);

    for (const step of campaign.steps) {
      // Add random jitter within working hours
      const jitterMs = Math.random() * step.delay_jitter_hours * 60 * 60 * 1000;
      const scheduledAt = new Date(currentTime.getTime() + jitterMs);

      queueItems.push({
        campaign_id: campaignId,
        campaign_step_id: step.id,
        linkedin_account_id: campaign.linkedin_account_id,
        contact_id: contactId,
        action_type: step.action_type,
        message_content:
          step.action_type === 'send_connection'
            ? step.connection_note || null
            : step.action_type === 'send_message'
            ? step.message_body || null
            : null,
        scheduled_at: scheduledAt.toISOString(),
        status: 'pending',
      });

      // Advance time by delay + jitter for next step
      currentTime = new Date(
        currentTime.getTime() + step.delay_after_hours * 60 * 60 * 1000
      );
    }
  }

  // Claim the launch first (draft -> active) so a double click or second tab can't queue every action twice.
  const { data: claimed, error: claimErr } = await getClient()
    .from('linkedin_campaigns')
    .update({
      status: 'active',
      launched_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', campaignId)
    .eq('status', 'draft')
    .select('id');
  if (claimErr) throw claimErr;
  if (!claimed?.length) throw new Error('Campaign was already launched (it is no longer a draft).');

  // Bulk insert queue items
  if (queueItems.length > 0) {
    // Insert in batches of 100 to avoid payload limits
    for (let i = 0; i < queueItems.length; i += 100) {
      const batch = queueItems.slice(i, i + 100);
      const { error } = await getClient().from('linkedin_action_queue').insert(batch);
      if (error) {
        // Undo the partial launch. The runner may already have done some actions from earlier
        // batches: keep those and pause, so a relaunch can't send them twice.
        await getClient().from('linkedin_action_queue').delete().eq('campaign_id', campaignId).eq('status', 'pending');
        const { count } = await getClient()
          .from('linkedin_action_queue')
          .select('id', { count: 'exact', head: true })
          .eq('campaign_id', campaignId);
        await getClient()
          .from('linkedin_campaigns')
          .update(count ? { status: 'paused' } : { status: 'draft', launched_at: null })
          .eq('id', campaignId);
        throw error;
      }
    }
  }
}

export async function pauseCampaign(campaignId: string): Promise<void> {
  const { error } = await getClient()
    .from('linkedin_campaigns')
    .update({ status: 'paused', updated_at: new Date().toISOString() })
    .eq('id', campaignId);
  if (error) throw error;
}

export async function resumeCampaign(campaignId: string): Promise<void> {
  const { error } = await getClient()
    .from('linkedin_campaigns')
    .update({ status: 'active', updated_at: new Date().toISOString() })
    .eq('id', campaignId);
  if (error) throw error;
}

// ==============================================================================
// ANALYTICS
// ==============================================================================

export async function getLinkedInAnalytics(): Promise<{
  totalCampaigns: number;
  activeCampaigns: number;
  totalActionsCompleted: number;
  totalConnectionsSent: number;
  totalMessagesSent: number;
  totalReplies: number;
  recentQueue: LinkedInActionQueueItem[];
}> {
  const client = getClient();
  const [campaignsRes, queueRes, connectionsRes] = await Promise.all([
    client.from('linkedin_campaigns').select('status, actions_completed, connections_accepted, replies_received'),
    client
      .from('linkedin_action_queue')
      .select('*, contact:contacts(name)')
      .in('status', ['completed', 'failed', 'pending'])
      .order('updated_at', { ascending: false })
      .limit(20),
    // Campaigns only store accepted connections; sent ones are the completed send_connection queue rows.
    client
      .from('linkedin_action_queue')
      .select('id', { count: 'exact', head: true })
      .eq('action_type', 'send_connection')
      .eq('status', 'completed'),
  ]);

  const campaigns = campaignsRes.data || [];
  const queue = queueRes.data || [];

  return {
    totalCampaigns: campaigns.length,
    activeCampaigns: campaigns.filter((c: any) => c.status === 'active').length,
    totalActionsCompleted: campaigns.reduce((acc: number, c: any) => acc + (c.actions_completed || 0), 0),
    totalConnectionsSent: connectionsRes.count || 0,
    totalMessagesSent: 0, // from queue later
    totalReplies: campaigns.reduce((acc: number, c: any) => acc + (c.replies_received || 0), 0),
    recentQueue: queue as LinkedInActionQueueItem[],
  };
}

// ==============================================================================
// INVITES SENT BY CLAUDE (recorded through the MCP connector, api/mcp.ts)
// ==============================================================================

export async function getLinkedInInvites(): Promise<LinkedInInvite[]> {
  const { data, error } = await fetchAllPages<LinkedInInvite>((from, to) =>
    getClient()
      .from('linkedin_invites')
      .select('*, sender:team_members(name)')
      .order('sent_at', { ascending: false })
      .order('id')
      .range(from, to)
  );
  if (error) throw error;
  return data ?? [];
}

/** Ids of contacts with at least one sent invite. These show on the LinkedIn Contacts page, not Contacts. */
export async function getInvitedContactIds(): Promise<Set<string>> {
  const { data, error } = await fetchAllPages<{ contact_id: string | null }>((from, to) =>
    getClient().from('linkedin_invites').select('contact_id').order('id').range(from, to)
  );
  if (error) throw error;
  return new Set((data ?? []).flatMap((r) => (r.contact_id ? [r.contact_id] : [])));
}

/** Manual accepted/pending toggle from the Sent Invites tab; logs an interaction when marked accepted. */
export async function setLinkedInInviteStatus(
  invite: LinkedInInvite,
  status: LinkedInInvite['status'],
  teamMemberId: string | null
): Promise<LinkedInInvite> {
  const { data, error } = await getClient()
    .from('linkedin_invites')
    .update({ status, accepted_at: status === 'accepted' ? new Date().toISOString() : null })
    .eq('id', invite.id)
    .select('*, sender:team_members(name)')
    .single();
  if (error) throw error;
  if (status === 'accepted' && invite.contact_id) {
    // The status is already saved; a failed timeline note must not show as a failed update (same as api/_lib/mcpTools.ts).
    await db
      .addInteraction({ contact_id: invite.contact_id, type: 'linkedin', content: 'LinkedIn invite accepted.', created_by: teamMemberId })
      .catch((e) => console.error('LinkedIn interaction log failed:', e));
  }
  return data as LinkedInInvite;
}
