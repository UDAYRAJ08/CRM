// Shared data types. Most interfaces mirror a Supabase table row (see supabase/schema.sql and the
// other supabase/*.sql files); optional nested objects such as `company`, `owner`, `creator`,
// `sender`, `contact` and `assignee` are filled by joins in lib/supabase.ts, not stored columns.
// UI-only shapes: ParsedContactRow/ImportSummary (excelParser), Dashboard* (getDashboardStats),
// ActivityFeedItem/ActivityCursor (contactLists activity feed).
export type ContactStatus =
  | 'new'
  | 'contacted'
  | 'connected'
  | 'qualified'
  | 'proposal'
  | 'won'
  | 'lost'
  | 'inactive';

export type InteractionType = 'call' | 'email' | 'meeting' | 'note' | 'linkedin';

export interface TeamMember {
  id: string;
  name: string;
  email?: string;
  role?: string;
  avatar_url?: string;
  /** Supabase Auth user id this member signs in as. */
  auth_user_id?: string;
  /** SHA-256 hash of the member's PIN (see TeamContext / authCrypto.hashPassword), not the PIN itself. */
  pin?: string;
  created_at?: string;
}

export interface Company {
  id: string;
  name: string;
  parent_company_id?: string | null;
  industry?: string;
  website?: string;
  created_at?: string;
}

export interface Contact {
  id: string;
  name: string;
  email?: string | null;
  phone?: string | null;
  title?: string | null;
  linkedin_url?: string | null;
  company_id?: string | null;
  company?: Company | null;
  owner_id?: string | null;
  owner?: TeamMember | null;
  status: ContactStatus;
  /** Free-form labels. Some are set by code: 'Imported', 'Bounced', 'Inbound Lead', 'Replied'. */
  tags: string[];
  /** Extra spreadsheet columns from imports (e.g. address, pin code), keyed by original header. */
  custom_fields: Record<string, any>;
  created_at: string;
  updated_at?: string;
}

export interface Interaction {
  id: string;
  contact_id: string;
  type: InteractionType;
  content: string;
  created_by?: string | null;
  creator?: TeamMember | null;
  created_at: string;
}

export interface EmailRecord {
  id: string;
  contact_id?: string | null;
  recipient_email: string;
  sender_email?: string | null;
  is_inbound?: boolean;
  subject: string;
  body: string;
  ai_generated?: boolean;
  sent_by?: string | null;
  sender?: TeamMember | null;
  /** Send time for outbound mail; the received time for inbound replies. */
  sent_at?: string;
  /** 'received' marks a synced inbound reply (is_inbound is also set). */
  status: 'draft' | 'queued' | 'sent' | 'failed' | 'received';
  error_message?: string | null;
  replied_at?: string | null;
  reply_count?: number;
  created_at?: string;
}

export interface Reminder {
  id: string;
  contact_id: string;
  contact?: Contact | null;
  assigned_to?: string | null;
  assignee?: TeamMember | null;
  due_date: string;
  /** Text starting "Follow-up <n>" marks an automatic follow-up (see emailService.followUpStep). */
  note: string;
  done: boolean;
  completed_at?: string | null;
  created_at: string;
}

export interface ImportLog {
  id: string;
  file_name: string;
  uploaded_by?: string | null;
  uploader?: TeamMember | null;
  rows_imported: number;
  rows_flagged: number;
  details?: Record<string, any>;
  created_at: string;
}

export interface ParsedContactRow {
  name: string;
  email?: string;
  phone?: string;
  title?: string;
  company_name?: string;
  status?: ContactStatus;
  tags?: string[];
  custom_fields?: Record<string, any>;
  isDuplicate?: boolean;
  duplicateReason?: string;
  isInvalid?: boolean;
  invalidReason?: string;
  selected?: boolean;
  originalRowIndex?: number;
}

export interface ImportSummary {
  fileName: string;
  totalRows: number;
  validRows: ParsedContactRow[];
  duplicateRows: ParsedContactRow[];
  invalidRows: ParsedContactRow[];
}

export interface DashboardActivityItem {
  type: 'email_sent' | 'contact_added' | 'reply_received' | 'interaction';
  label: string;
  memberName?: string;
  timestamp: string;
}

export interface DashboardDayBreakdown {
  date: string; // 'YYYY-MM-DD'
  sent: number;
  replies: number;
}

export interface DashboardStats {
  emailsSentToday: number;
  contactsAddedToday: number;
  emailsThisWeek: number;
  emailsLastWeek: number;
  repliesReceivedToday: number;
  repliesReceivedThisWeek: number;
  replyRateToday: number;    // percentage 0-100
  replyRateThisWeek: number; // percentage 0-100
  dailyBreakdown: DashboardDayBreakdown[];
  recentActivity: DashboardActivityItem[];
}

export interface DayEmailRecord {
  id: string;
  recipient_email: string;
  subject: string;
  sent_at: string;
  replied_at: string | null;
  reply_count: number;
  contact_name: string | null;
  contact_id: string | null;
  sender_name: string | null;
}

export type DealStage =
  | 'discovery'
  | 'qualified'
  | 'proposal'
  | 'negotiation'
  | 'won'
  | 'lost';

export interface Deal {
  id: string;
  title: string;
  contact_id?: string | null;
  company_id?: string | null;
  owner_id?: string | null;
  value: number;
  currency: string;
  stage: DealStage;
  probability: number;
  expected_close_date?: string | null;
  actual_close_date?: string | null;
  notes?: string | null;
  created_at?: string;
  updated_at?: string;
  // Joined / computed fields for UI convenience
  contact_name?: string;
  company_name?: string;
  owner_name?: string;
}


export interface ContactList {
  id: string;
  name: string;
  description?: string | null;
  created_by?: string | null;
  import_log_id?: string | null;
  archived: boolean;
  created_at: string;
  total: number;
  unassigned: number;
}

export type ActivityAction =
  | 'list_created'
  | 'assigned'
  | 'unassigned'
  | 'list_contacts_added'
  | 'list_contacts_removed'
  | 'owner_changed'
  | 'status_changed'
  | 'list_deleted';

export interface ActivityLog {
  id: string;
  actor_id: string | null;
  action: ActivityAction;
  list_id: string | null;
  target_member_id: string | null;
  contact_id: string | null;
  contact_count: number;
  contact_ids: string[];
  details: Record<string, any>;
  created_at: string;
}

export interface ListProgressRow {
  owner_id: string | null;
  total: number;
  by_status: Partial<Record<ContactStatus, number>>;
  touched: number;
  last_activity: string | null;
}

export interface ActivityFeedItem {
  key: string;
  kind: 'log' | 'email' | 'interaction';
  at: string;
  actorId: string | null;
  contactId: string | null;
  log?: ActivityLog;
  email?: EmailRecord;
  interaction?: Interaction;
}

export interface ActivityCursor {
  at: string;
  key: string;
}
