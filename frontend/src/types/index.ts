export type UserRole = "teacher" | "student" | "admin";

export interface CurrentUser {
  id: string;
  email: string;
  username?: string;
  role: UserRole;
  is_active: boolean;
  approval_status?: string;
  full_name?: string;
  first_name?: string;
  avatar_url?: string | null;
}

export interface GroupBrief {
  id: string;
  name: string;
  english_level: string;
}

export interface Group {
  id: string;
  name: string;
  english_level: string;
  schedule: string | null;
  default_homework_time?: string | null;
  telegram_group_chat_id?: string | null;
  is_active: boolean;
  student_count: number;
  start_date?: string | null;
  curriculum_template_id?: string | null;
  curriculum_template_title?: string | null;
  created_at: string;
  created_by?: string | null;
  teacher_id?: string | null;
}

export interface AssignmentImageOut {
  id: string;
  file_path: string;
  original_name: string;
  file_size: number;
  order_index: number;
  created_at: string;
}

export interface SubmissionImageOut {
  id: string;
  file_path: string;
  original_name: string;
  file_size: number;
  order_index: number;
  created_at: string;
  url?: string;
  file_url?: string;
}

export interface StudentListItem {
  id: string;
  user_id?: string;
  full_name: string;
  email: string;
  username?: string;
  phone: string | null;
  telegram_username?: string | null;
  is_active: boolean;
  approval_status?: string;
  total_stars: number;
  total_lightning?: number;
  practice_stars?: number;
  active_nameplate_sticker?: string | null;
  active_nameplate_label?: string | null;
  nameplate_sticker_expires_at?: string | null;
  avatar_url?: string | null;
  group_id?: string | null;
  group_name: string | null;
  level?: string | null;
  created_at?: string | null;
  completed_assignments_count?: number;
  total_assignments_count?: number;
  overall_completion_percentage?: number;
  total_active_tasks?: number;
  completed_tasks?: number;
  cycle_progress_percentage?: number;
  cycle_completed_tasks?: number;
  cycle_total_tasks?: number;
  group?: { id: string; name: string; english_level?: string } | null;
  parent_phone?: string | null;
  parent_telegram_id?: string | null;
  parent_telegram_chat_id?: string | null;
  parent_telegram_username?: string | null;
  parent_name?: string | null;
  parent_linked_at?: string | null;
  last_parent_digest_sent_at?: string | null;
  is_parent_linked?: boolean;
  weekly_badge?: string | null;
  badge_expires_at?: string | null;
  // Premium & Social fields
  is_premium?: boolean;
  premium_plan?: 'free' | 'standard' | 'pro_vip';
  premium_expires_at?: string | null;
  custom_badge?: string | null;
  profile_bg_theme?: string;
  can_write_notes?: boolean;
  can_private_chat?: boolean;
  can_create_groups?: boolean;
}

export interface AssignmentItemOverview {
  assignment_id: string;
  title: string;
  deadline: string;
  status: string;
  completion_percentage: number;
  score: number | null;
  stars: number | null;
  has_submission: boolean;
  is_overdue?: boolean;
  is_locked?: boolean;
  submitted_at: string | null;
  submission_id?: string | null;
}

export interface GroupStudentDetail {
  student_id: string;
  user_id: string;
  full_name: string;
  username: string;
  telegram_username: string | null;
  avatar_url?: string | null;
  bio?: string | null;
  total_stars: number;
  total_lightning: number;
  active_nameplate_sticker?: string | null;
  active_nameplate_label?: string | null;
  completed_assignments_count?: number;
  total_assignments_count?: number;
  overall_completion_percentage: number;
  completed_cycle_count?: number;
  total_cycle_count?: number;
  cycle_completion_percentage?: number;
  overdue_assignments_count?: number;
  wordlist_submitted?: boolean;
  wordlist_completed_sets?: number;
  wordlist_total_sets?: number;
  wordlist_latest_title?: string | null;
  wordlist_best_score?: number | null;
  assignments: AssignmentItemOverview[];
}

export interface GroupAssignmentHeader {
  id: string;
  title: string;
  deadline: string;
  status: string;
  cycle_number?: number;
  prerequisite_id?: string | null;
  unlock_at?: string | null;
  day_offset?: number | null;
  is_locked?: boolean;
  is_challenge?: boolean;
  is_mock?: boolean;
  lr_module_type?: "listening" | "reading" | null;
  mock_timed?: boolean | null;
  mock_duration_minutes?: number | null;
}

export interface GroupDetailOut {
  id: string;
  name: string;
  english_level: string;
  schedule: string | null;
  default_homework_time?: string | null;
  is_active: boolean;
  current_cycle?: number;
  cycle_completion_percentage?: number;
  student_count: number;
  start_date?: string | null;
  curriculum_template_id?: string | null;
  curriculum_template_title?: string | null;
  assignments: GroupAssignmentHeader[];
  students: GroupStudentDetail[];
  created_by?: string | null;
  teacher_id?: string | null;
}

export interface StudentHistoryItem {
  assignment_id: string;
  title: string;
  assignment_type: string;
  assigned_date: string;
  deadline: string;
  completion_percentage: number;
  submission_id: string | null;
  submission_status: string | null;
  submitted_at: string | null;
  score: number | null;
  feedback: string | null;
  stars_earned: number;
  text_answer: string | null;
  file_original_name: string | null;
  vocab_score?: number | null;
  vocab_attempt_count?: number | null;
  is_locked?: boolean;
  is_challenge?: boolean;
  is_mock?: boolean;
  lr_module_type?: "listening" | "reading" | null;
  is_writing_mock?: boolean;
  mock_task_type?: "task1" | "task2" | string | null;
  mock_timed?: boolean | null;
  mock_duration_minutes?: number | null;
  target_student_ids?: string[];
  lock_reason?: string | null;
  is_exempted?: boolean;
  unlocked_by_teacher?: boolean;
  prerequisite_id?: string | null;
  prerequisite_title?: string | null;
  is_suspicious?: boolean;
  similarity_score?: number | null;
  duplicate_of_submission_id?: string | null;
  flag_reason?: string | null;
}

export interface StudentWordlistProgressItem {
  set_id: string;
  title: string;
  group_name?: string | null;
  total_words: number;
  is_mastered: boolean;
  best_score?: number | null;
  best_time_seconds?: number | null;
  attempts_count: number;
  last_attempt_at?: string | null;
}

export interface PeerProfileOut {
  id: string;
  full_name: string;
  username: string;
  avatar_url?: string | null;
  bio?: string | null;
  group_name?: string | null;
  level?: string | null;
  total_stars: number;
  total_lightning: number;
  active_nameplate_sticker?: string | null;
  active_nameplate_label?: string | null;
  total_assignments_completed: number;
  total_vocabulary_completed: number;
  weekly_badge?: string | null;
}

export interface StudentHistoryOut {
  student_id: string;
  full_name: string;
  username: string;
  telegram_username: string | null;
  level: string | null;
  level_title?: string | null;
  group_name: string | null;
  total_stars: number;
  total_lightning: number;
  active_nameplate_sticker?: string | null;
  active_nameplate_label?: string | null;
  total_assignments?: number;
  completed_assignments?: number;
  cycle_completed_tasks?: number;
  cycle_total_tasks?: number;
  cycle_progress_percentage?: number;
  active_assignments?: StudentHistoryItem[];
  past_cycles?: any[];
  history: StudentHistoryItem[];
  submissions?: StudentHistoryItem[];
  vocabulary_sets?: StudentWordlistProgressItem[];
  total_vocabulary_words?: number;
  mastered_vocabulary_words?: number;
  mastered_vocabulary_sets?: number;
  parent_phone?: string | null;
  parent_telegram_chat_id?: string | null;
  parent_telegram_id?: string | null;
  parent_telegram_username?: string | null;
  parent_name?: string | null;
  parent_linked_at?: string | null;
  last_parent_digest_sent_at?: string | null;
  is_parent_linked?: boolean;
}

export interface StudentOut {
  id: string;
  user_id: string;
  email: string;
  username?: string;
  full_name: string;
  phone: string | null;
  bio?: string | null;
  avatar_url?: string | null;
  weekly_badge?: string | null;
  badge_expires_at?: string | null;
  is_active: boolean;
  total_stars: number;
  group: GroupBrief | null;
  created_at: string;
  parent_phone?: string | null;
  parent_telegram_id?: string | null;
  parent_telegram_chat_id?: string | null;
  parent_telegram_username?: string | null;
  parent_name?: string | null;
  parent_linked_at?: string | null;
  last_parent_digest_sent_at?: string | null;
  is_parent_linked?: boolean;
  // Premium & Social fields
  is_premium?: boolean;
  premium_plan?: 'free' | 'standard' | 'pro_vip';
  premium_expires_at?: string | null;
  custom_badge?: string | null;
  profile_bg_theme?: string;
  can_write_notes?: boolean;
  can_private_chat?: boolean;
  can_create_groups?: boolean;
}

export interface StudentStatsOut {
  total_assignments: number;
  completed_assignments: number;
  completion_percentage: number;
  completion_percent?: number;
  progress_percent?: number;
}

export interface ParentLinkInfo {
  student_id: string;
  bot_username: string;
  telegram_link: string;
  is_parent_linked: boolean;
  parent_telegram_username?: string | null;
  parent_name?: string | null;
  parent_linked_at?: string | null;
  last_parent_digest_sent_at?: string | null;
}

export interface StudentLinkInfo {
  student_id: string;
  bot_username: string;
  telegram_link: string;
  is_student_linked: boolean;
  can_link_student: boolean;
  premium_plan: string;
  student_telegram_chat_id?: string | null;
}


export interface SendParentDigestResponse {
  success: boolean;
  message: string;
  recipient_chat_id?: string | null;
  digest_preview?: string | null;
}

export interface UserProfileOut {
  id: string;
  user_id: string;
  role: "teacher" | "student";
  username: string;
  email: string;
  full_name: string;
  first_name: string;
  last_name: string;
  phone: string | null;
  telegram_username: string | null;
  bio: string | null;
  avatar_url: string | null;
  stats: Record<string, any>;
  group_id?: string | null;
  group_name?: string | null;
  english_level?: string | null;
  teacher_id?: string | null;
  teacher_name?: string | null;
  approval_status?: string | null;
}

export interface UserProfileUpdate {
  first_name?: string;
  last_name?: string;
  full_name?: string;
  username?: string;
  telegram_username?: string;
  phone?: string;
  bio?: string;
  group_id?: string | null;
}


export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
  total_pages?: number;
}

export interface PendingStudentItem {
  id: string;
  first_name: string;
  last_name: string;
  username: string;
  telegram_username?: string | null;
  group_id?: string | null;
  group_name?: string | null;
  english_level?: string | null;
  approval_status: string;
  created_at?: string | null;
}

export interface PaginatedPendingStudents {
  items: PendingStudentItem[];
  page: number;
  page_size: number;
  total: number;
  total_pages: number;
}

export interface VocabWordItem {
  id: string;
  english_word: string;
  translation: string;
  example_sentence: string | null;
}

export interface TeacherProfileOut {
  id: string;
  user_id: string;
  email: string;
  username?: string;
  full_name: string;
  phone: string | null;
  bio?: string | null;
  avatar_url?: string | null;
  created_at: string;
}

export interface AssignmentOut {
  id: string;
  group_id: string;
  group_name: string;
  title: string;
  description: string;
  deadline: string;
  is_hard_deadline?: boolean;
  status: "draft" | "published" | "archived";
  file_url: string | null;
  file_original_name: string | null;
  vocab_words: VocabWordItem[];
  images?: AssignmentImageOut[];
  created_at: string;
  submission_count: number;
  comment_count?: number;
  order_index?: number;
  cycle_number?: number;
  prerequisite_id?: string | null;
  is_challenge?: boolean;
  is_mock?: boolean;
  lr_module_type?: "listening" | "reading" | null;
  is_writing_mock?: boolean;
  mock_task_type?: "task1" | "task2" | string | null;
  mock_timed?: boolean | null;
  mock_duration_minutes?: number | null;
  target_student_ids?: string[];
  parent_notification_sent?: boolean;
  parent_notifications_sent_count?: number;
  has_explanation_video?: boolean;
  explanation_video_name?: string | null;
  explanation_video_url?: string | null;
  sequence_track?: "reading" | "listening" | string | null;
  sequence_number?: number | null;
}

export interface AssignmentForStudent {
  id: string;
  title: string;
  description: string;
  deadline: string;
  is_hard_deadline?: boolean;
  status: "draft" | "published" | "archived";
  file_url: string | null;
  file_original_name: string | null;
  vocab_words: VocabWordItem[];
  images?: AssignmentImageOut[];
  is_past_deadline: boolean;
  is_overdue?: boolean;
  is_late?: boolean;
  submission_status: "submitted" | "late" | "graded" | null;
  score: number | null;
  stars?: number | null;
  feedback?: string | null;
  submission_id?: string | null;
  order_index?: number;
  cycle_number?: number;
  prerequisite_id?: string | null;
  unlock_at?: string | null;
  day_offset?: number | null;
  is_locked?: boolean;
  is_challenge?: boolean;
  is_mock?: boolean;
  lr_module_type?: "listening" | "reading" | null;
  is_writing_mock?: boolean;
  mock_task_type?: "task1" | "task2" | string | null;
  mock_timed?: boolean | null;
  mock_duration_minutes?: number | null;
  target_student_ids?: string[];
  lock_reason?: string | null;
  is_exempted?: boolean;
  unlocked_by_teacher?: boolean;
  prerequisite_title?: string | null;
  comment_count?: number;
  detailed_status?: "SUBMITTED_LATE" | "OVERDUE / PENDING_LATE" | "COMPLETED_ON_TIME" | string | null;
  group_id?: string;
  group_name?: string;
  created_at?: string;
  is_suspicious?: boolean;
  similarity_score?: number | null;
  flag_reason?: string | null;
  has_explanation_video?: boolean;
  explanation_video_name?: string | null;
  explanation_video_url?: string | null;
  explanation_video_unlocked?: boolean;
  sequence_track?: "reading" | "listening" | string | null;
  sequence_number?: number | null;
}

export interface AssignmentComment {
  id: string;
  assignment_id: string;
  user_id: string;
  content: string;
  created_at: string;
  updated_at?: string | null;
  likes?: number;
  liked_by_users?: string[];
  is_liked_by_me?: boolean;
  user_name?: string;
  user_full_name?: string;
  user_role: string;
  user_avatar_url?: string | null;
  avatar_url?: string | null;
}


export interface PlatformFeedback {
  id: string;
  user_id: string;
  user_full_name: string;
  user_role: string;
  rating: number;
  what_works_well?: string | null;
  what_to_improve?: string | null;
  category?: string;
  message?: string;
  created_at: string;
}

export interface FeedbackReplyItem {
  id: string;
  feedback_id: string;
  user_id: string;
  author_name: string;
  author_avatar?: string | null;
  author_role: string;
  message: string;
  created_at: string;
  is_mine?: boolean;
}

export interface PublicFeedbackItem {
  id: string;
  rating: number;
  what_works_well?: string | null;
  what_to_improve?: string | null;
  message?: string | null;
  category?: string | null;
  author_name: string;
  author_avatar?: string | null;
  created_at: string | null;
  is_mine?: boolean;
  likes_count: number;
  has_liked: boolean;
  replies: FeedbackReplyItem[];
}


export interface PlatformFeedbackSummary {
  average_rating: number;
  total_reviews: number;
  rating_distribution: Record<string, number>;
  user_has_reviewed: boolean;
  user_review?: PlatformFeedback | null;
}

export interface PlatformFeedbackStats {
  average_rating: number;
  total_reviews: number;
  rating_distribution: Record<string, number>;
}


export interface GradeOut {
  id: string;
  score: number;
  feedback: string | null;
  stars: number;
  graded_at: string;
}

export interface SubmissionCorrectionOut {
  id: string;
  submission_id: string;
  teacher_id: string;
  selected_text: string;
  correction: string;
  comment?: string | null;
  error_type?: string | null;
  created_at: string;
}

export interface SubmissionCommentOut {
  id: string;
  submission_id: string;
  teacher_id: string;
  comment: string;
  created_at: string;
}

export interface SubmissionAIFeedbackOut {
  id: string;
  submission_id: string;
  assignment_type: "writing" | "speaking" | string;
  band_score?: number | null;
  scaled_score_10?: number | null;
  overall_feedback?: string | null;
  criteria_scores?: Record<string, number> | null;
  strengths?: string[] | null;
  areas_for_improvement?: string[] | null;
  detailed_corrections?: Array<{
    original: string;
    correction: string;
    explanation?: string;
  }> | null;
  transcription?: string | null;
  status: "pending" | "completed" | "failed" | string;
  error_message?: string | null;
  created_at: string;
  updated_at: string;
}

export interface VocabAttemptOut {
  percentage: number;
  best_percentage: number;
  attempt_count: number;
  correct_answers: number;
  total_questions: number;
  is_completed: boolean;
  completed_at?: string | null;
}

export interface SubmissionOut {
  id: string;
  assignment_id: string;
  assignment_title: string;
  assignment_type?: string | null;
  student_id: string;
  student_name: string;
  text_answer: string | null;
  proofs_notes?: string | null;
  file_url: string | null;
  file_original_name: string | null;
  file_content_type?: string | null;
  file_size_bytes?: number | null;
  images?: SubmissionImageOut[];
  attachments?: SubmissionImageOut[];
  status: "submitted" | "late" | "graded";
  is_relevant?: boolean;
  submitted_at: string;
  grade: GradeOut | null;
  ai_feedback?: SubmissionAIFeedbackOut | null;
  vocab_attempt?: VocabAttemptOut | null;
  corrections?: SubmissionCorrectionOut[];
  comments?: SubmissionCommentOut[];
  image_hash?: string | null;
  file_sha256?: string | null;
  is_suspicious?: boolean;
  similarity_score?: number | null;
  duplicate_of_submission_id?: string | null;
  flag_reason?: string | null;
  original_student_name?: string | null;
  tab_switch_count?: number;
  ai_evaluation_json?: string | null;
  ai_grade_suggested?: number | null;
  ai_evaluated_at?: string | null;
  audio_transcript?: string | null;
  speaking_metrics_json?: string | null;
  ai_speaking_evaluation_json?: string | null;
  verification_code?: string | null;
  verification_code_matched?: boolean | null;
  tampering_detected?: boolean;
}

export interface AISpeakingGrammarCorrection {
  spoken: string;
  corrected: string;
  explanation: string;
}

export interface SpeakingMetrics {
  words_count: number;
  duration_seconds: number;
  wpm: number;
  fluency_status: string;
  band?: string;
  cefr?: string;
  suggested_score?: number;
}

export interface AISpeakingEvaluation {
  transcript: string;
  words_count: number;
  duration_seconds: number;
  wpm: number;
  fluency_status: string;
  suggested_score: number;
  band: string;
  cefr?: string;
  pronunciation_and_vocab_tips: string[];
  grammar_corrections: AISpeakingGrammarCorrection[];
  summary: string;
  is_fallback?: boolean;
}

export interface AIWritingCorrection {
  original: string;
  corrected: string;
  explanation: string;
}

export interface AIVocabImprovement {
  word: string;
  suggestions: string[];
  reason?: string;
}

export interface AIWritingFeedbackSection {
  overview?: string;
  strengths?: string[];
  improvements?: string[];
  task_achievement?: string;
  coherence_cohesion?: string;
}

export interface AIWritingGrammarSection {
  summary?: string;
  corrections?: AIWritingCorrection[];
}

export interface AIWritingVocabularySection {
  summary?: string;
  improvements?: AIVocabImprovement[];
  register_notes?: string;
}

export interface AIWritingEvaluation {
  no_score_mode?: boolean;
  task_type?: "task1" | "task2" | string;
  word_count?: number;
  min_word_count?: number;
  under_word_limit?: boolean;
  overall_band?: number | null;
  criteria_bands?: {
    task_achievement?: number;
    coherence_cohesion?: number;
    lexical_resource?: number;
    grammatical_range?: number;
  };
  criterion_rationale?: {
    task_achievement?: string;
    coherence_cohesion?: string;
    lexical_resource?: string;
    grammatical_range?: string;
  };
  suggested_score?: number | null;
  band?: string | null;
  summary: string;
  feedback?: AIWritingFeedbackSection;
  grammar?: AIWritingGrammarSection;
  vocabulary?: AIWritingVocabularySection;
  grammar_corrections: AIWritingCorrection[];
  vocabulary_improvements: AIVocabImprovement[];
  coherence_feedback: string;
}

export interface SubmissionCompareItem {
  submission_id: string;
  student_id: string;
  student_name: string;
  assignment_id: string;
  assignment_title: string;
  submitted_at: string;
  image_urls: string[];
  file_url?: string | null;
  file_original_name?: string | null;
  text_answer?: string | null;
  image_hash?: string | null;
  file_sha256?: string | null;
}

export interface DuplicateCompareOut {
  current: SubmissionCompareItem;
  original: SubmissionCompareItem | null;
  similarity_score: number;
  flag_reason?: string | null;
  is_suspicious: boolean;
}

export interface TeacherDashboard {
  total_students: number;
  totalStudents?: number;
  active_students: number;
  activeStudents?: number;
  total_groups: number;
  totalGroups?: number;
  total_assignments: number;
  totalAssignments?: number;
  pending_submissions: number;
  pendingSubmissions?: number;
  completion_rate?: number;
  completionRate?: number;
  late_students?: number;
  lateStudents?: number;
  locked_students?: number;
  lockedStudents?: number;
  inactive_students?: number;
  inactiveStudents?: number;
  total_wordlists?: number;
  totalWordlists?: number;
  recent_submissions: {
    id: string;
    student_name: string;
    studentName?: string;
    student_avatar?: string | null;
    studentAvatar?: string | null;
    assignment_title: string;
    assignmentTitle?: string;
    submitted_at: string;
    submittedAt?: string;
    status: string;
  }[];
  recentSubmissions?: {
    id: string;
    student_name: string;
    studentName?: string;
    student_avatar?: string | null;
    studentAvatar?: string | null;
    assignment_title: string;
    assignmentTitle?: string;
    submitted_at: string;
    submittedAt?: string;
    status: string;
  }[];
}

export interface StudentDashboard {
  full_name: string;
  fullName?: string;
  group_name: string | null;
  groupName?: string | null;
  teacher_name: string | null;
  teacherName?: string | null;
  english_level?: string | null;
  englishLevel?: string | null;
  total_stars: number;
  totalStars?: number;
  streak?: number;
  total_xp?: number;
  totalXp?: number;
  level?: number;
  level_title?: string;
  levelTitle?: string;
  free_pass_available?: boolean;
  freePassAvailable?: boolean;
  average_score: number | null;
  averageScore?: number | null;
  total_assignments: number;
  totalAssignments?: number;
  completed_assignments: number;
  completedAssignments?: number;
  upcoming_deadlines: { id: string; title: string; deadline: string; submitted: boolean; is_locked?: boolean; lock_reason?: string | null; isLocked?: boolean; lockReason?: string | null }[];
  upcomingDeadlines?: { id: string; title: string; deadline: string; submitted: boolean; is_locked?: boolean; lock_reason?: string | null; isLocked?: boolean; lockReason?: string | null }[];
  recent_grades: { assignment_title: string; assignmentTitle?: string; score: number; stars: number; graded_at: string; gradedAt?: string }[];
  recentGrades?: { assignment_title: string; assignmentTitle?: string; score: number; stars: number; graded_at: string; gradedAt?: string }[];
  weekly_badge?: string | null;
  weeklyBadge?: string | null;
}

export interface StarTransactionOut {
  id: string;
  amount: number;
  reason: string;
  description: string | null;
  reference_id: string | null;
  created_at: string;
}

export interface AchievementOut {
  id: string;
  badge_key: string;
  title: string;
  description: string;
  icon: string;
  unlocked_at: string;
}

export interface FreePassStatus {
  month_key: string;
  has_free_pass: boolean;
  is_used: boolean;
  used_at: string | null;
}

export interface StudentGamificationSummary {
  total_stars: number;
  streak: number;
  longest_streak: number;
  last_activity_date: string | null;
  total_xp: number;
  level: number;
  level_title: string;
  next_level_xp: number;
  free_pass: FreePassStatus;
  achievements: AchievementOut[];
  recent_transactions: StarTransactionOut[];
  weekly_badge?: string | null;
}

export interface LeaderboardEntry {
  rank: number;
  student_id: string;
  student_name: string;
  avatar_url?: string | null;
  weekly_xp: number;
  weekly_stars: number;
  streak: number;
  completion_rate: number;
  is_current_user: boolean;
  badge?: string | null;
  weekly_badge?: string | null;
  custom_badge?: string | null;
  premium_plan?: string | null;
}

export interface WeeklyLeaderboardOut {
  group_name: string | null;
  week_key: string;
  current_student_rank: number | null;
  entries: LeaderboardEntry[];
}

export interface TeacherGroupReport {
  group_id: string;
  group_name: string;
  week_key: string;
  total_students: number;
  total_assignments: number;
  completion_rate: number;
  average_score: number | null;
  late_submissions: number;
  perfect_week_students: number;
  top_performer: string | null;
  locked_students: { id: string; name: string }[];
  student_of_the_week: {
    student_id: string;
    student_name: string;
    stars_awarded: number;
    reason: string | null;
  } | null;
}

// --- Wordlists & Flashcards ---
export interface WordlistItem {
  id?: string;
  word: string;
  part_of_speech?: string | null;
  phonetic?: string | null;
  definition?: string | null;
  uzbek_translation?: string | null;
  example?: string | null;
  audio_us_url?: string | null;
  audio_gb_url?: string | null;
  order_index?: number;
}

export function parseWordMeanings(item: {
  definition?: string | null;
  uzbek_translation?: string | null;
  custom_translation?: string | null;
  word?: string | null;
}): { uzbek: string; definition: string } {
  let uzbek = (item.uzbek_translation || item.custom_translation || "").trim();
  let definition = (item.definition || "").trim();

  // Clean split for legacy concatenated strings e.g. "sud jarayoni — The legal process..."
  if (definition.includes(" — ")) {
    const parts = definition.split(" — ");
    if (!uzbek) {
      uzbek = parts[0].trim();
    }
    definition = parts.slice(1).join(" — ").trim();
  } else if (!uzbek && definition.includes(" - ") && definition.split(" - ").length === 2) {
    const parts = definition.split(" - ");
    uzbek = parts[0].trim();
    definition = parts[1].trim();
  }

  // If definition equals uzbek translation, don't duplicate
  if (definition && uzbek && definition.toLowerCase() === uzbek.toLowerCase()) {
    definition = "";
  }

  return { uzbek, definition };
}

export interface QuizAttempt {
  id: string;
  student_id: string;
  student_name?: string;
  mode: string;
  total_questions: number;
  correct_answers: number;
  score_percentage: number;
  time_spent_seconds: number;
  is_mastered: boolean;
  terminated_early: boolean;
  anti_cheat_triggered: boolean;
  created_at: string;
}

export interface WordlistSetBrief {
  id: string;
  title: string;
  group_id: string | null;
  group_name: string | null;
  created_by: string;
  created_at: string;
  word_count: number;
  is_mastered?: boolean;
  best_score?: number | null;
  best_time_seconds?: number | null;
  attempts_count?: number;
}

export interface WordlistSetDetail {
  id: string;
  title: string;
  group_id: string | null;
  group_name: string | null;
  created_by: string;
  created_at: string;
  items: WordlistItem[];
  recent_attempts?: QuizAttempt[];
  student_is_mastered?: boolean;
  student_best_score?: number | null;
}

export interface WordDetailPreview {
  word: string;
  custom_translation?: string;
  uzbek_translation?: string;
  pos?: string;
  part_of_speech: string;
  phonetic: string;
  definition: string;
  english_definition?: string;
  example: string;
  example_sentence?: string;
  audio_us_url?: string | null;
  audio_gb_url?: string | null;
  source?: string;
  ai_generated?: boolean;
  fallback_used?: boolean;
}

export interface AIWordlistParseItem {
  word: string;
  pos: string;
  definition: string;
  english_definition?: string;
  uzbek_translation: string;
  translation?: string | null;
  example_sentence: string;
  phonetic?: string | null;
  audio_us_url?: string | null;
  part_of_speech?: string | null;
  custom_translation?: string | null;
  example?: string | null;
  ai_generated?: boolean;
  fallback_used?: boolean;
}

export interface WeekendArenaQuestion {
  id: string;
  word: string;
  part_of_speech?: string | null;
  prompt: string;
  prompt_uzbek?: string | null;
  prompt_definition?: string | null;
  prompt_type: "en" | "uz";
  correct_answer: string;
  options: string[];
  audio_us_url?: string | null;
}

export interface WeekendArenaLeaderboardEntry {
  rank: number;
  student_id: string;
  student_name: string;
  avatar_url?: string | null;
  score_percentage: number;
  correct_answers: number;
  total_questions: number;
  time_spent_seconds: number;
  badge?: "gold" | "silver" | "bronze" | null;
  created_at: string;
}

export interface WeekendArenaOut {
  week_key: string;
  is_weekend: boolean;
  total_questions: number;
  time_limit_seconds: number;
  questions: WeekendArenaQuestion[];
  items: WordlistItem[];
  top_performers: WeekendArenaLeaderboardEntry[];
  user_attempt?: QuizAttempt | null;
}

export interface WeekendArenaSubmitResponse {
  success: boolean;
  score_percentage: number;
  xp_awarded: number;
  stars_awarded: number;
  badge_awarded?: "gold" | "silver" | "bronze" | null;
  rank?: number | null;
  message: string;
}



export interface CurriculumItem {
  id: string;
  template_id: string;
  title: string;
  description?: string | null;
  day_offset: number;
  order_index: number;
  deadline_offset_days: number;
  created_at: string;
}

export interface CurriculumTemplate {
  id: string;
  title: string;
  description?: string | null;
  english_level?: string | null;
  created_by?: string | null;
  items: CurriculumItem[];
  item_count: number;
  created_at: string;
}

export interface CurriculumTemplateCreate {
  title: string;
  description?: string | null;
  english_level?: string | null;
  items: {
    title: string;
    description?: string | null;
    day_offset: number;
    order_index?: number;
    deadline_offset_days?: number;
  }[];
}


// --- Premium & Social Ecosystem ---------------------------------------------

export interface PremiumStatusOut {
  student_id: string;
  username: string;
  full_name: string;
  is_premium: boolean;
  premium_plan: 'free' | 'standard' | 'pro_vip';
  premium_expires_at: string | null;
  custom_badge: string | null;
  profile_bg_theme: string;
  can_write_notes: boolean;
  can_private_chat: boolean;
  can_create_groups: boolean;
  available_themes: string[];
  available_badges?: string[];
}

export interface SetPremiumPlanRequest {
  student_id: string;
  plan: 'free' | 'standard' | 'pro_vip';
  expires_at?: string | null;
  custom_badge?: string | null;
}

export interface UpdatePremiumPreferencesRequest {
  profile_bg_theme?: string;
  custom_badge?: string | null;
}

export interface PremiumThemeInfo {
  id: string;
  label: string;
  premium: boolean;
  css_class: string;
  min_plan?: string;
  unlocked: boolean;
}

export interface PremiumThemesOut {
  current_plan: string;
  themes: PremiumThemeInfo[];
  available_theme_ids: string[];
}

// ─── Step 3: Public Notes (Zametka) & Study Groups ──────────────────────────

export interface PublicNoteAuthor {
  id: string;
  full_name: string;
  username?: string | null;
  avatar_url?: string | null;
  custom_badge?: string | null;
  premium_plan?: string | null;
}

export interface PublicNoteOut {
  id: string;
  title: string;
  content: string;
  category: string;
  is_pinned: boolean;
  likes_count: number;
  has_liked: boolean;
  created_at: string;
  updated_at: string;
  author: PublicNoteAuthor;
}

export interface PublicNoteCreate {
  title: string;
  content: string;
  category?: string;
}

export interface StudyGroupMemberOut {
  student_id: string;
  full_name: string;
  username?: string | null;
  avatar_url?: string | null;
  custom_badge?: string | null;
  role: string;
  joined_at: string;
}

export interface StudyGroupOut {
  id: string;
  name: string;
  description: string;
  topic: string;
  max_members: number;
  invite_code: string;
  is_active: boolean;
  member_count: number;
  is_member: boolean;
  is_creator: boolean;
  created_at: string;
  creator: PublicNoteAuthor;
  members: StudyGroupMemberOut[];
}

export interface StudyGroupCreate {
  name: string;
  description?: string;
  topic?: string;
  max_members?: number;
}


// ─── Step 4: Private Chat & AI Companion ─────────────────────────────────────

export interface PrivateMessageOut {
  id: string;
  sender_id: string;
  recipient_id: string;
  content: string;
  is_read: boolean;
  created_at: string;
  sender_name: string;
  sender_avatar?: string | null;
  sender_badge?: string | null;
  is_me: boolean;
}

export interface PrivateMessageSend {
  recipient_id: string;
  content: string;
}

export interface PeerChatContactOut {
  student_id: string;
  full_name: string;
  username?: string | null;
  avatar_url?: string | null;
  custom_badge?: string | null;
  premium_plan?: string | null;
  last_message?: string | null;
  last_message_at?: string | null;
  unread_count?: number;
}

export interface AIChatMessageOut {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  created_at: string;
}

export interface AIChatSend {
  message: string;
}


// ─── Real Payment Architecture (Card Transfer) ─────────────────────────────

export interface CreateOrderRequest {
  plan: 'standard' | 'pro_vip';
  provider?: 'card_transfer' | 'click' | 'payme' | 'mock';
}

export interface CreateOrderResponse {
  order_id: string;
  transaction_id: string;
  amount_uzs: number;
  plan: string;
  provider: string;
  token: string;
  checkout_url: string;
}

export interface MockCheckoutRequest {
  order_id: string;
  token: string;
}

export interface PaymentTransactionOut {
  id: string;
  provider: string;
  provider_transaction_id: string;
  plan: string;
  amount_uzs: number;
  currency: string;
  status: string;
  created_at: string;
  completed_at?: string | null;
}

export interface SpinPrompt {
  id: string;
  prompt_type: "speaking" | "writing";
  text: string;
  category?: string | null;
  group_id?: string | null;
  assignment_id?: string | null;
  created_by: string;
  order_index: number;
  is_active: boolean;
  created_at: string;
  updated_at?: string | null;
}

export interface SpinPromptCreate {
  prompt_type: "speaking" | "writing";
  text: string;
  category?: string | null;
  group_id?: string | null;
  assignment_id?: string | null;
  order_index?: number;
  is_active?: boolean;
}

export interface SpinPromptBulkCreate {
  prompt_type: "speaking" | "writing";
  lines: string;
  category?: string | null;
  group_id?: string | null;
  assignment_id?: string | null;
}

export interface SpinPromptUpdate {
  text?: string;
  category?: string | null;
  group_id?: string | null;
  assignment_id?: string | null;
  order_index?: number;
  is_active?: boolean;
}
