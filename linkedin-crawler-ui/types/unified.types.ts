/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

/* Unified TypeScript types for the All-Platform (Tổng hợp) page.
   These types mirror the Supabase database schema. */

export type FeedPlatform = "facebook" | "linkedin" | "threads" | "youtube";
export type CategoryType = "intent" | "industry" | "tier" | "team" | "icp" | "content_type" | "product_seeding" | "post_evaluation" | "crm_source" | "crm_service_package" | "crm_package" | "crm_industry" | "crm_position" | "crm_city" | "crm_expected_timeline" | "crm_next_step" | "crm_nurture_reason" | "crm_follow_up_channel" | "crm_unqualified_reason" | "crm_quote_type" | "crm_contract_status" | "crm_payment_status" | "crm_billing_type" | "crm_won_reason" | "crm_lost_reason" | "crm_outcome_confidence" | "crm_outcome_trigger" | "crm_outcome_objection" | "crm_kb_reuse_level" | "crm_kb_owner" | "crm_kb_status";
export type VerifyStatus = "pending" | "yes" | "no";
export type UserRole = "member" | "leader" | "admin";

// ── Posts ────────────────────────────────────────────────────────────────────

export interface UnifiedSeedingInfo {
  id_member?: string;
  member_id?: string;
  member_name?: string;
  member_email?: string;
  seeding_content?: string;
  seeding_name?: string;
  link_comment?: string;
  verify_status?: VerifyStatus;
}

export interface UnifiedPost {
  id: string;
  platform: FeedPlatform;
  session_id?: string;
  group_name: string;
  group_url: string;
  post_url: string;
  crawl_date: string;
  post_time?: string;
  posted_at?: string;
  phone_number?: string;
  contact_phone?: string;
  content: string;
  score: number;
  reactions: number;
  comments: number;
  shares: number;
  author?: string;
  author_url?: string;
  media_url?: string;
  image_urls?: string[];
  intent?: string;
  industry?: string;
  team?: string;
  tier?: number;
  icp?: string;
  content_type?: string;
  product_seeding?: string;
  created_at?: string;
  seeding_content?: string;
  seeding_name?: string;
  link_comment?: string;
  verify_status?: VerifyStatus;
  crawler_name?: string;
  crawler_team?: string;
  all_seedings?: UnifiedSeedingInfo[];
  is_my_seeding?: boolean;
  /** Chỉ bài Threads/YouTube: từ khoá tìm kiếm đã tìm ra bài (không có group). */
  search_keyword?: string;
  /** Chỉ video YouTube (bảng youtube_posts, migration 155). */
  video_id?: string;
  title?: string;
  is_short?: boolean;
  view_count?: number;
  duration_text?: string;
  published_text?: string;
  /** 'keyword' (tìm theo từ khoá) | 'link' (người dùng dán link). */
  source?: string;
  /** Bình luận cào được từ bài (LinkedIn, extension >= 2.0) — cần migration 151. */
  comments_detail?: UnifiedCrawledComment[];
  /** Tên người đã react bài (LinkedIn, best-effort). */
  likers?: string[];
  /** Điểm "tiềm năng seeding" do LLM chấm (0-100) — người đang tìm đơn vị làm website/
   * app/landing page. NULL/undefined = chưa chấm (migration 159). */
  lead_score?: number | null;
  /** Lý do ngắn gọn LLM đưa ra cho lead_score — hiện tooltip. */
  lead_score_reason?: string | null;
  /** Bình luận seeding tự động hệ thống đã/sẽ đăng cho bài điểm cao (Facebook, migration
   * 160) — hiển thị ngay trên card như 1 bình luận thật nhưng ghi rõ "Hệ thống:". */
  auto_seeding_comment?: {
    content?: string | null;
    status?: "pending" | "posted" | "failed" | string;
    posted_at?: string | null;
    link_comment?: string | null;
    need_category?: string | null;
    /** SĐT liên hệ LLM trích được từ bài (E.164), null nếu bài không nêu rõ (migration 161). */
    phone_number?: string | null;
    /** Kết quả nhắn tin Zalo tự động tới SĐT trên (null nếu không có SĐT để thử). */
    zalo_status?: "sent" | "failed" | string | null;
    zalo_message_content?: string | null;
    zalo_sent_at?: string | null;
    /** uid Zalo của khách — dùng để mở thẳng hội thoại trong trang Zalo Inbox. */
    zalo_conversation_id?: string | null;
    /** Lý do cụ thể khi zalo_status='failed' (vd "SĐT chưa đăng ký Zalo", "phiên hết hạn"...). */
    zalo_error?: string | null;
    /** Tên hiển thị Zalo của khách (tìm được qua SĐT) — null nếu Zalo không trả về tên
     * riêng (migration 172). Hiện cùng SĐT trên post card cho rõ thông tin khách. */
    zalo_display_name?: string | null;
    /** Tên người dùng trong hệ thống đã gửi tin nhắn Zalo tới SĐT này (migration 214). */
    zalo_sent_by?: string | null;
    /** Trạng thái KPI Inbox Zalo 2 chiều (migration 223). */
    zalo_kpi_status?: "confirmed" | "waiting_reply" | "inbound_pending" | "locked_30d" | string | null;
    zalo_kpi_direction?: string | null;
    zalo_kpi_confirmed_at?: string | null;
    zalo_kpi_is_lead?: boolean | null;
  } | null;
  zalo_kpi_status?: "confirmed" | "waiting_reply" | "inbound_pending" | "locked_30d" | string | null;
  zalo_kpi_direction?: string | null;
  zalo_kpi_confirmed_at?: string | null;
  zalo_kpi_is_lead?: boolean | null;
}

export interface UnifiedCrawledComment {
  author_name?: string;
  author_url?: string;
  content?: string;
  likes?: number;
}

export interface GetAllPostsRequest {
  email: string;
  date_from?: string;
  date_to?: string;
  intent?: string;
}

export interface FilterPostsRequest {
  email: string;
  date?: string;
  date_from?: string;
  date_to?: string;
  intent?: string;
  industry?: string;
  team?: string;
  tier?: number;
}

// ── Seeding ──────────────────────────────────────────────────────────────────

export interface SeedingMark {
  id: string;
  email_member: string;
  name?: string;
  link_post: string;
  link_comment?: string;
  name_profile?: string;
  platform: FeedPlatform;
  content?: string;
  verify: VerifyStatus;
  current_day: string;
  profile_id?: string;
  facebook_name?: string;
  created_at?: string;
  updated_at?: string;
}

export interface SeedingCountResult {
  verified_count: number;
  total_count: number;
  kpi_target: number;
  items: SeedingMark[];
}

// ── KPI ──────────────────────────────────────────────────────────────────────

export interface KpiWeekItem {
  start_day: string;
  end_day: string;
  total_reaction: number;
  total_comment: number;
  total_post_crawl: number;
  total_session_crawl: number;
  platform: FeedPlatform;
}

export interface KpiAssignment {
  id: string;
  email_member: string;
  name?: string;
  url_profile?: string;
  email_leader: string;
  platform: FeedPlatform;
  kpi_comment: number;
  start_date: string;
  end_date: string;
  status: "active" | "inactive";
  created_at?: string;
}

export interface KpiMember {
  email: string;
  role: UserRole;
  name?: string;
  profile_slug?: string;
  email_leader?: string;
  profile_id?: string;
  facebook_name?: string;
  kpi: KpiAssignment[];
  seeding_stats?: SeedingCountResult;
}

// ── Categories ────────────────────────────────────────────────────────────────

export interface Category {
  id: string;
  category_type: CategoryType;
  code: string;
  name?: string;
  description?: string;
  platform: string;
    is_active?: boolean;
    sort_order?: number;
    created_at?: string;
  }

// ── Members (HR roster, độc lập với app_users) ────────────────────────────────

export interface Skill {
  id: string;
  name: string;
  category?: string | null;
  created_at?: string;
}

export interface MemberProfile {
  id: string;
  display_name: string;
  full_name: string;
  email?: string | null;
  telegram_username?: string | null;
  phone?: string | null;
  birth_date?: string | null;
  gender?: string | null;
  team?: string | null;
  position?: string | null;
  department?: string | null;
  experience_year?: number | null;
  linked_user_id?: string | null;
  linked_user_id_2?: string | null;
  leader_name?: string | null;
  leader_email?: string | null;
  cv_link?: string | null;
  employment_status?: string | null;
  off_effective_at?: string | null;
  is_recruitment_synced?: boolean | null;
  level?: string | null;
  skill_ids?: string[];
  skills?: Skill[];
  created_at?: string;
  updated_at?: string;
}

export interface QuickCommentTemplate {
  id: string;
  title: string;
  label: string;
  content: string;
  platform: "all" | "facebook" | "linkedin" | "youtube" | string;
  order_index: number;
  created_by?: string;
  created_at?: string;
  updated_at?: string;
}

// ── Internal Engagement (Tương tác nội bộ — MarkeeAI FB Page posts) ─────────────

export interface InternalEngagementPost {
  id: string;
  platform?: FeedPlatform;
  fanpage_id: string;
  fanpage_name?: string;
  facebook_post_id?: string;
  content: string;
  media_urls: string[];
  permalink_url?: string;
  status?: string;
  created_at?: string;
  campaign_id?: string;
  campaign_name?: string;
  deadline?: string;
  target_comments?: number;
  assigned_team_ids?: string[];
  /** "internal" (mặc định, bài của chính công ty) | "external" (bài của nguồn
   * bên ngoài) — chỉ có ở bài custom-post, quyết định hiện ở tab "Seeding nội
   * bộ" hay "Seeding bên ngoài" trên trang internal-engagement. */
  scope?: "internal" | "external";
}

export type InternalEngagementMarkStatus = "need" | "received" | "completed";

export interface InternalEngagementTeamRef {
  id: string;
  name_team?: string;
}

export interface InternalEngagementInteraction {
  id: string;
  id_member: string;
  member_email?: string;
  member_name?: string;
  action_type: string;
  content?: string | null;
  reaction_id?: string | null;
  account_name?: string | null;
  profile_id?: string | null;
  team_id?: string;
  team_name?: string;
  is_caller?: boolean;
  summary: string;
  created_at: string;
  raw_created_at?: string | null;
  comment_content?: string;
}

export interface InternalEngagementPostInteractionsData {
  role: string;
  teams: InternalEngagementTeamRef[];
  items: InternalEngagementInteraction[];
}

export interface PostSeedingRosterItem {
  id_member: string;
  name: string;
  email?: string | null;
  team_name?: string | null;
  has_seeded: boolean;
  content: string;
  verify_status?: string | null;
  link_comment?: string | null;
  created_at?: string | null;
}

export interface PostSeedingRosterData {
  role: string;
  team_name: string | null;
  items: PostSeedingRosterItem[];
}

export interface TeamSeedingEfficiency {
  team_id: string;
  team_name: string;
  total_members: number;
  total_seeded_today: number;
  total_verified_today: number;
  active_members_today: number;
}

export interface TeamsSeedingEfficiencyData {
  role: string;
  teams: TeamSeedingEfficiency[];
}

export interface MemberSeedingAccount {
  id_member: string;
  name: string;
  email: string;
  is_online?: boolean;
  last_seen_at?: string | null;
  online_today_minutes?: number;
  fb_groups: number;
  li_groups: number;
  scheduled_crawls_count?: number;
  telegram_connected: boolean;
  total_fb_posts_crawled?: number;
  total_crawled_posts: number;
  ai_passed_posts: number;
  ai_passed_percent: number;
  last_crawled_at: string | null;
}

export interface MemberSeedingOverviewData {
  role: string;
  accounts: MemberSeedingAccount[];
}

export interface MemberCrawlHistoryItem {
  id: string;
  group_name: string;
  content: string;
  crawl_date: string | null;
}

export interface MemberCrawlHistoryData {
  groups: { id: string; name: string }[];
  history: MemberCrawlHistoryItem[];
}

export interface MemberOnlinePresence {
  id_member: string;
  name: string;
  email?: string;
  today_minutes: number;
  week_minutes: number;
  month_minutes: number;
  is_online: boolean;
  last_seen_at: string | null;
}

export interface OnlineSummaryData {
  role: string;
  members: MemberOnlinePresence[];
}

export interface InternalEngagementPostTeamCount {
  team_id: string;
  team_name: string;
  count: number;
}

export interface InternalEngagementPostTeamCountsData {
  role: string;
  teams: InternalEngagementPostTeamCount[];
  /** Số thành viên (distinct) đã tương tác thành công trên bài — không phụ thuộc role người xem. */
  total_interacted?: number;
}

export interface InternalEngagementTeamTrendPoint {
  date: string;
  total: number;
}

export interface InternalEngagementTeamTrendSeries {
  team_id: string;
  team_name: string;
  series: InternalEngagementTeamTrendPoint[];
}

export interface InternalEngagementTeamTrendData {
  role: string;
  teams: InternalEngagementTeamTrendSeries[];
}

export interface InternalEngagementTeamTotal {
  team_id: string;
  team_name: string;
  number_of_member: number;
  total: number;
  active_days: number;
  range_days: number;
  stability_score: number;
  by_action_type: Record<string, number>;
}

export interface InternalEngagementTeamTotalsData {
  role: string;
  teams: InternalEngagementTeamTotal[];
}

export interface QuickInboxTemplate {
  id: string;
  title: string;
  label: string;
  content: string;
  content_with_post?: string;
  order_index: number;
  created_by?: string;
  created_at?: string;
  updated_at?: string;
}

// ── Users & Teams ─────────────────────────────────────────────────────────────

export interface TeamMember {
  email: string;
  name?: string;
  slug?: string;
  role: UserRole;
  email_leader?: string;
  profile_id?: string;
  facebook_name?: string;
}

// ── Groups ────────────────────────────────────────────────────────────────────

export interface FacebookGroup {
  id: string;
  group_name: string;
  group_url: string;
  intent?: string;
  industry?: string;
  tier?: number;
  team?: string;
  icp?: string;
  icp_desc?: string;
  members?: number;
  posts_per_week?: number;
  health_score?: number;
  chay_24h?: boolean;
  last_crawl?: string;
  created_at?: string;
  // FK taxonomy ids (database columns)
  id_intent?: string;
  id_industry?: string;
  id_tier?: string;
  id_team?: string;
  id_icp?: string;
  // Resolved taxonomy display names (joined from categories table)
  intent_name?: string;
  industry_name?: string;
  tier_name?: string;
  team_name?: string;
  icp_name?: string;
  // New fields
  end_time_24h?: string;
  start_time_in_day?: number;
  end_time_in_day?: number;
  time_crawl?: string;
  end_date_hour?: string;
  id_content_type?: string;
  id_product_seeding?: string;
  content_type_name?: string;
  product_seeding_name?: string;
  note?: string;
  risk_note?: string;
  assignee_id?: string;
  co_assignee_id?: string;
  id_member?: string;
  /** Số bài trong nhóm có điểm AI (lead_score) >= 70 — tính on-the-fly, dùng để sắp xếp
   * nhóm nào đáng seeding nhất lên đầu (yêu cầu 2026-10-02). */
  high_lead_post_count?: number;
  /** Điểm AI trung bình các bài trong nhóm đã được chấm (null nếu chưa có bài nào chấm). */
  avg_lead_score?: number | null;
  /** Tổng số bài trong nhóm đã được LLM chấm điểm (kể cả điểm thấp). */
  scored_post_count?: number;
  /** true nếu đã chấm đủ bài nhưng chưa ra bài điểm cao nào — nhóm này ít/không tạo lead,
   * KHÔNG tự động xoá, chỉ cảnh báo để người dùng tự quyết định (yêu cầu 2026-10-02). */
  lead_stats_warning?: boolean;
  /** true nếu backend không tính được thống kê điểm AI cho nhóm (lỗi tạm thời) — nhóm vẫn
   * hiển thị đầy đủ, chỉ là chưa có badge điểm. */
  lead_stats_error?: boolean;
  /** Số bài trong nhóm đã đánh giá post_quick_review.evaluation_code='can-lien-he' —
   * tính on-the-fly cùng cơ chế với high_lead_post_count. */
  can_lien_he_post_count?: number;
  /** true nếu backend không tính được số bài "Cần liên hệ" cho nhóm (lỗi tạm thời) — hiển thị
   * cảnh báo thay vì số 0 để không gây hiểu nhầm là thật sự không có bài nào. */
  can_lien_he_stats_error?: boolean;
  /** Tổng số lượt seeding/bình luận (bảng seeding_content_kpi) của nhóm, toàn bộ lịch sử —
   * tính on-the-fly cùng post_group_map với can_lien_he_post_count. */
  total_comment_count?: number;
  /** true nếu backend không tính được "Tổng lượt bình luận" cho nhóm (lỗi tạm thời). */
  total_comment_stats_error?: boolean;
  /** Cờ Public 4G Zero-Account Crawler (migration 224) */
  visibility?: "public" | "private";
  public_crawl_enabled?: boolean;
  public_crawl_interval_min?: number;
  last_public_crawled_at?: string | null;
  last_public_crawl_status?: string | null;
  last_public_posts_count?: number;
  /** Việc 1 (2026-11-22): nhiều lĩnh vực/group (bảng group_intents, migration 236) — id_intent
   * cũ vẫn được ghi song song = phần tử đầu tiên của mảng này (xem supabase_groups_service.py). */
  intent_ids?: string[];
  intent_names?: string[];
  /** Việc 2 (2026-11-22): độ khó riêng Bình luận/Bài đăng (migration 237) — độc lập với health_score cũ. */
  difficulty_comment?: "easy" | "hard" | null;
  difficulty_post?: "easy" | "hard" | null;
  pricing_tiers?: GroupPricingTier[];
  /** Việc 3 (2026-11-22): mẫu bình luận/bài đăng riêng của group (migration 238) — độc lập
   * với "Thư viện mẫu câu" dùng chung (quick_comment_templates). */
  comment_templates?: GroupTemplateItem[];
  post_templates?: GroupTemplateItem[];
}

export interface GroupPricingTier {
  id?: string;
  posts_count: number;
  period: "week" | "month";
  unit_price: number;
}

export interface GroupTemplateItem {
  id?: string;
  content: string;
}

export interface LinkedInGroup {
  id: string;
  group_name: string;
  group_url: string;
  email_crawl?: string;
  status: string;
  intent?: string;
  industry?: string;
  tier?: number;
  team?: string;
  icp?: string;
  icp_desc?: string;
  created_at?: string;
  // FK taxonomy ids (database columns)
  id_intent?: string;
  id_industry?: string;
  id_tier?: string;
  id_team?: string;
  id_icp?: string;
  // Resolved taxonomy display names (joined from categories table)
  intent_name?: string;
  industry_name?: string;
  tier_name?: string;
  team_name?: string;
  icp_name?: string;
  note?: string;
  risk_note?: string;
  assignee_id?: string;
  co_assignee_id?: string;
  id_member?: string;
  /** Số bài trong nhóm có điểm AI (lead_score) >= 70 — tính on-the-fly (yêu cầu 2026-10-02). */
  high_lead_post_count?: number;
  /** Điểm AI trung bình các bài trong nhóm đã được chấm (null nếu chưa có bài nào chấm). */
  avg_lead_score?: number | null;
  /** Tổng số bài trong nhóm đã được LLM chấm điểm (kể cả điểm thấp). */
  scored_post_count?: number;
  /** true nếu đã chấm đủ bài nhưng chưa ra bài điểm cao nào — nhóm này ít/không tạo lead,
   * KHÔNG tự động xoá, chỉ cảnh báo để người dùng tự quyết định (yêu cầu 2026-10-02). */
  lead_stats_warning?: boolean;
  /** true nếu backend không tính được thống kê điểm AI cho nhóm (lỗi tạm thời) — nhóm vẫn
   * hiển thị đầy đủ, chỉ là chưa có badge điểm. */
  lead_stats_error?: boolean;
  /** Số bài trong nhóm đã đánh giá post_quick_review.evaluation_code='can-lien-he' —
   * tính on-the-fly cùng cơ chế với high_lead_post_count. */
  can_lien_he_post_count?: number;
  /** true nếu backend không tính được số bài "Cần liên hệ" cho nhóm (lỗi tạm thời) — hiển thị
   * cảnh báo thay vì số 0 để không gây hiểu nhầm là thật sự không có bài nào. */
  can_lien_he_stats_error?: boolean;
  /** Tổng số lượt seeding/bình luận (bảng seeding_content_kpi) của nhóm, toàn bộ lịch sử —
   * tính on-the-fly cùng post_group_map với can_lien_he_post_count. */
  total_comment_count?: number;
  /** true nếu backend không tính được "Tổng lượt bình luận" cho nhóm (lỗi tạm thời). */
  total_comment_stats_error?: boolean;
  /** Việc 1 (2026-11-22): nhiều lĩnh vực/group — xem chú thích tương ứng ở FacebookGroup. */
  intent_ids?: string[];
  intent_names?: string[];
  /** Việc 2 (2026-11-22): độ khó riêng Bình luận/Bài đăng — xem chú thích ở FacebookGroup. */
  difficulty_comment?: "easy" | "hard" | null;
  difficulty_post?: "easy" | "hard" | null;
  pricing_tiers?: GroupPricingTier[];
  /** Việc 3 (2026-11-22): mẫu bình luận/bài đăng riêng của group. */
  comment_templates?: GroupTemplateItem[];
  post_templates?: GroupTemplateItem[];
}

// ── Crawl Sessions ─────────────────────────────────────────────────────────────

export interface CrawlSession {
  id: string;
  session_id: string;
  email_crawl: string;
  platform: FeedPlatform;
  group_name: string;
  group_url: string;
  posts_count: number;
  status: string;
  created_at?: string;
}

// ── API Response Wrapper ──────────────────────────────────────────────────────

export interface ApiResponse<T = any> {
  success: boolean;
  message?: string;
  data?: T;
}

// ── Auth ────────────────────────────────────────────────────────────────────────

export interface AppUser {
  id: string;
  email: string;
  name?: string;
  role: UserRole;
  is_active: boolean;
  created_at?: string;
  /** true nếu user thuộc 1 team có team_type='sale' (migration 049) — được
   * nâng quyền ngang leader cho riêng Pipeline + Phân tích CRM. */
  is_sale?: boolean;
  /** true nếu được cấp quyền duyệt Báo giá (migration 053) — admin luôn duyệt
   * được dù cờ này false. */
  can_approve_quotes?: boolean;
  quote_business_role?: "presale" | "sale" | "both" | null;
  /** "Nhom quyen" CRM (migration 155) - module duoc phep vao (Lead/Customer/
   * Deal/Quote/Product/Report/Account/Setting). `null` = CHUA duoc gan Nhom
   * quyen nao (opt-in) - khong gioi han gi, sidebar hien day du nhu hien tai.
   * Mang RONG (`[]`, khac `null`) nghia la DA gan nhom nhung khong module nao
   * duoc phep. */
  effective_modules?: string[] | null;
}

export interface AuthLoginResponse {
  user: AppUser;
  access_token: string;
  redirect_required?: boolean;
  redirect_url?: string;
}

export interface SocialAccount {
  id: string;
  app_user_id: string;
  platform: FeedPlatform;
  account_name: string;
  account_email?: string;
  account_password?: string;
  account_profile_id?: string;  // Profile ID on the social platform
  account_handle?: string;      // YouTube: @handle của kênh đã liên kết
  id_platform?: number;         // FK to platforms table
  two_fa_secret?: string;
  two_fa_enabled: boolean;
  session_cookie?: string;
  is_active: boolean;
  is_primary: boolean;
  is_banned?: boolean;
  ban_reason?: string;
  notes?: string;
  created_at?: string;
  updated_at?: string;
}

export interface SocialAccountSummary {
  [platform: string]: {
    total: number;
    active: number;
    primary: string | null;
  };
}

// ── Dashboard Stats ────────────────────────────────────────────────────────────

export interface DashboardStats {
  totalPostsToday: number;
  postsYesterday: number;
  highScoreCount: number;
  seededToday: number;
  totalVisible: number;
  scoreDistribution: {
    high: number;   // >= 85
    medium: number; // 60-84
    low: number;    // < 60
  };
}

export interface UnifiedStats {
  totalPostsToday: number;
  postsYesterday: number;
  totalPosts?: number;
  highScoreCount: number;
  highScorePercent: number;
  seededToday: number;
  totalVisible?: number;
  kpiProgress?: number;
  kpiTarget?: number;
  kpiProgressPercent?: number;
}

export interface CustomerLead {
  id?: string;
  customer_name?: string;
  company_name?: string;
  leaded_by?: string;
  is_assigned?: boolean;
  sdr_id?: string;
  conv_id?: string;
  status?: string;
  note?: string;
  reject_reason?: string;
  created_at?: string;
  updated_at?: string;
}

// ── Scheduled Comments ─────────────────────────────────────────────────────────

export type ScheduledCommentStatus = "pending" | "processing" | "posted" | "failed" | "cancelled";

export interface ScheduledComment {
  id: string;
  id_post_fb?: string;
  id_post_li?: string;
  platform: FeedPlatform;
  post_url: string;
  group_name?: string;
  post_content?: string;
  id_member: string;
  id_social_account?: string;
  comment_content?: string;
  ai_generated: boolean;
  status: ScheduledCommentStatus;
  scheduled_at: string;
  posted_at?: string;
  phone_number?: string;
  contact_phone?: string;
  error_message?: string;
  link_comment?: string;
  created_at: string;
  updated_at?: string;
}

export interface CreateScheduledCommentRequest {
  id_post_fb?: string;
  id_post_li?: string;
  platform: FeedPlatform;
  post_url: string;
  group_name?: string;
  post_content?: string;
  id_social_account?: string;
  comment_content?: string;
  ai_generated: boolean;
  scheduled_at: string;
}
// ── Crawl Schedule Rounds History ──────────────────────────────────────────

export interface CrawlRoundPlatformStat {
  posts_count: number;
  ai_passed_count: number;
  ai_pass_rate: number;
}

export interface CrawlScheduleRoundItem {
  id: string;
  round_number: number;
  round_label: string;
  schedule_label: string;
  user_id: string;
  user_name: string;
  user_email: string;
  is_system: boolean;
  started_at: string;
  finished_at: string;
  started_at_formatted: string;
  duration_seconds: number;
  duration_formatted: string;
  status: "done" | "running" | "failed";
  facebook: CrawlRoundPlatformStat;
  linkedin: CrawlRoundPlatformStat;
  threads: CrawlRoundPlatformStat;
  total_posts: number;
  total_ai_passed: number;
  ai_pass_rate: number;
}

export interface CrawlScheduleHistoryMember {
  id: string;
  name: string;
  email: string;
  is_system: boolean;
}

export interface CrawlScheduleHistorySummary {
  total_rounds: number;
  total_posts: number;
  total_ai_passed: number;
  facebook_total: number;
  linkedin_total: number;
  threads_total: number;
  overall_ai_pass_rate: number;
}

export interface CrawlScheduleHistoryData {
  members: CrawlScheduleHistoryMember[];
  rounds: CrawlScheduleRoundItem[];
  summary: CrawlScheduleHistorySummary;
}



// ── Post Evaluation & Keyword Exclusion Types ─────────────────────────────────

export interface EvaluatorUser {
  id?: string;
  name?: string;
  email?: string;
}

export interface UnifiedPost {
  evaluation_code?: string;
  evaluation_reason?: string;
  evaluation_summary?: string;
  exclude_keyword_exempt?: boolean;
  is_excluded?: boolean;
  matched_keywords?: string[];
  call_result_code?: string;
  call_attempts?: number;
  last_call_at?: string;
  /** Việc 3: ghi chú lý do của LẦN GỌI GẦN NHẤT (post_call_results chỉ có 1 dòng/post). */
  call_result_note?: string | null;
  evaluated_by_user?: EvaluatorUser | null;
  evaluated_at?: string | null;
  updated_by_user?: EvaluatorUser | null;
}

export type PostEvaluationCode = "chua-danh-gia" | "can-lien-he" | "khong-phu-hop" | string;

export interface PostCallResult {
  id?: string;
  post_id: string;
  platform: string;
  result_code: string;
  attempts: number;
  last_call_at?: string;
  note?: string | null;
  updated_by?: string;
  updated_by_user?: EvaluatorUser | null;
  created_at?: string;
  updated_at?: string;
}

export interface PostEvaluation {
  id?: string;
  post_id: string;
  platform: string;
  evaluation_code: PostEvaluationCode;
  reason?: string;
  summary?: string;
  exclude_keyword_exempt?: boolean;
  evaluated_by?: string;
  evaluated_by_user?: EvaluatorUser | null;
  evaluated_at?: string;
  created_at?: string;
  updated_at?: string;
}

export interface ExcludeKeyword {
  id: string;
  keyword: string;
  platform?: string | null;
  status: "active" | "inactive";
  created_by?: string;
  created_at?: string;
  updated_at?: string;
}

export interface KeywordProposal {
  id: string;
  keyword: string;
  reason?: string;
  source_post_id?: string;
  platform?: string;
  status: "pending" | "approved" | "rejected";
  proposed_by?: string;
  proposer_name?: string;
  reviewed_by?: string;
  reviewed_at?: string;
  created_at?: string;
  updated_at?: string;
}

export interface ExcludeSource {
  id: string;
  platform: string;
  source_type: "group" | "author" | "channel";
  source_id: string;
  source_label?: string | null;
  status: "active" | "inactive";
  created_by?: string;
  created_at?: string;
  updated_at?: string;
}

export interface SourceProposal {
  id: string;
  platform: string;
  source_type: "group" | "author" | "channel";
  source_id: string;
  source_label?: string | null;
  reason?: string;
  source_post_id?: string;
  status: "pending" | "approved" | "rejected";
  proposed_by?: string;
  proposer_name?: string;
  reviewed_by?: string;
  reviewed_at?: string;
  created_at?: string;
  updated_at?: string;
}
