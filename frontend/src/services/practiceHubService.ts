import { api } from "@/services/api";

export type PracticeBucket = "part_1" | "part_2" | "part_3" | "part_4" | "full";

export const PRACTICE_BUCKETS: Array<{ id: PracticeBucket; label: string; short: string }> = [
  { id: "part_1", label: "Part 1", short: "P1" },
  { id: "part_2", label: "Part 2", short: "P2" },
  { id: "part_3", label: "Part 3", short: "P3" },
  { id: "part_4", label: "Part 4", short: "P4" },
  { id: "full", label: "Full", short: "Full" },
];

export type QuestionType = "gap_fill" | "tfng" | "ynng" | "mcq" | "matching";

export interface PracticePassage {
  id: string;
  label: string;
  title: string;
  content: string;
}

export interface PracticeQuestion {
  id: string;
  number: number;
  part: string;
  type: QuestionType;
  prompt: string;
  options: string[];
  group_instruction?: string;
  word_limit?: string;
}

export interface AnswerKeyEntry {
  accepted: string[];
  proof_hint: string;
}

export interface ExtractedTestDraft {
  title: string;
  skill_type?: "reading" | "listening";
  instructions?: string;
  passages: PracticePassage[];
  questions: PracticeQuestion[];
  answer_key: Record<string, AnswerKeyEntry>;
  embedded_audio_detected?: boolean;
  embedded_audio_mime?: string | null;
  embedded_audio_size_bytes?: number;
  embedded_audio_url?: string | null;
  extracted_audio_path?: string | null;
  extracted_audio_name?: string | null;
  ai_used: boolean;
  warnings: string[];
}

export interface GradedQuestionReviewItem {
  question_id: string;
  number: number;
  part: string;
  type: QuestionType | string;
  prompt: string;
  student_answer: string;
  correct_answer: string;
  is_correct: boolean;
  proof_hint: string;
  ai_explanation: string | null;
}

export interface GradedAttemptReview {
  correct_answers: number;
  total_questions: number;
  score_percentage: number;
  items: GradedQuestionReviewItem[];
  proof_bookmarks?: Record<string, string>;
}

export interface AttemptHistoryEntry {
  id: string;
  attempt_number: number;
  correct_answers: number;
  total_questions: number;
  score_percentage: number;
  time_spent_seconds: number;
  completed_at: string;
  has_review: boolean;
}

export interface OptionalTestSummary {
  id: string;
  title: string;
  bucket: PracticeBucket;
  bucket_label: string;
  skill_type: "listening" | "reading";
  group_id: string | null;
  group_name: string;
  instructions: string;
  file_original_name: string | null;
  total_questions: number;
  audio_lock_enabled: boolean;
  has_structured_questions?: boolean;
  has_audio?: boolean;
  has_explanation_video?: boolean;
  unique_students_completed?: number;
  created_at: string;
  completed: boolean;
  attempt_count: number;
  best_score: number | null;
  best_correct: number | null;
  latest_score: number | null;
  latest_correct: number | null;
  first_completed_at: string | null;
  latest_completed_at: string | null;
}

export interface OptionalTestDetail extends OptionalTestSummary {
  html_content?: string;
  passages: PracticePassage[];
  questions: PracticeQuestion[];
  audio_stream_url?: string | null;
  audio_url?: string | null;
  explanation_video_name?: string | null;
  explanation_video_url?: string | null;
  explanation_video_stream_url?: string | null;
  attempt_history?: AttemptHistoryEntry[];
  latest_review?: GradedAttemptReview | null;
  // Strictly teacher-only (never returned to students)
  answer_key?: Record<string, AnswerKeyEntry>;
}

export interface AttemptSubmitResult {
  attempt_id: string;
  attempt_number: number;
  is_redo: boolean;
  idempotent_replay: boolean;
  stars_awarded: number;
  practice_stars_balance: number;
  completed: boolean;
  attempt_count: number;
  best_score: number | null;
  best_correct: number | null;
  latest_score: number | null;
  latest_correct: number | null;
  first_completed_at: string | null;
  latest_completed_at: string | null;
  review?: GradedAttemptReview | null;
  explanation_video_url?: string | null;
  explanation_video_stream_url?: string | null;
  explanation_video_name?: string | null;
}

export interface TeacherActivityItem {
  id: string;
  test_id: string;
  test_title: string;
  bucket: PracticeBucket;
  bucket_label: string;
  skill_type: "listening" | "reading";
  student_id: string;
  student_name: string;
  active_nameplate_sticker: string | null;
  active_nameplate_label: string | null;
  group_id: string | null;
  group_name: string;
  attempt_number: number;
  attempt_label: string;
  is_redo: boolean;
  correct_answers: number;
  total_questions: number;
  score_percentage: number;
  time_spent_seconds: number;
  audio_lock_mode: string;
  stars_awarded: number;
  completed_at: string;
}

export interface ListeningLeaderboardItem {
  rank: number;
  student_id: string;
  full_name: string;
  group_id: string | null;
  group_name: string;
  active_nameplate_sticker: string | null;
  active_nameplate_label: string | null;
  tests_completed: number;
  total_correct_answers: number;
  latest_completed_at: string;
}

export interface StickerCatalogItem {
  code: string;
  emoji: string;
  label: string;
  cost: number;
  duration_days: number;
}

export interface PracticeEconomyOut {
  practice_stars: number;
  sticker_cost: number;
  sticker_duration_days: number;
  active_nameplate_sticker: string | null;
  active_nameplate_label: string | null;
  nameplate_sticker_expires_at: string | null;
  seconds_remaining: number;
  catalog: StickerCatalogItem[];
  recent_ledger: Array<{
    id: string;
    source_type: string;
    delta: number;
    reason: string;
    created_at: string;
  }>;
}

export const aiImportPracticeTest = (formData: FormData) =>
  api
    .post<ExtractedTestDraft>("/practice-hub/ai-import", formData, {
      headers: { "Content-Type": "multipart/form-data" },
      timeout: 120000,
    })
    .then((r) => r.data);

export const listOptionalTests = (params?: {
  bucket?: string;
  group_id?: string;
  skill_type?: string;
  search?: string;
  status?: "all" | "done" | "not_done";
}) => api.get<OptionalTestSummary[]>("/practice-hub/tests", { params }).then((r) => r.data);

export const getOptionalTestDetail = (testId: string) =>
  api.get<OptionalTestDetail>(`/practice-hub/tests/${testId}`).then((r) => r.data);

export const createOptionalTest = (formData: FormData) =>
  api
    .post<OptionalTestSummary>("/practice-hub/tests", formData, {
      headers: { "Content-Type": "multipart/form-data" },
      timeout: 120000,
    })
    .then((r) => r.data);

export const deleteOptionalTest = (testId: string) =>
  api.delete<{ success: boolean; id: string }>(`/practice-hub/tests/${testId}`).then((r) => r.data);

export const submitOptionalAttempt = (
  testId: string,
  body: {
    correct_answers?: number;
    total_questions?: number;
    time_spent_seconds: number;
    audio_lock_mode: string;
    idempotency_key: string;
    answers_json?: string;
    student_answers?: Record<string, string>;
    proof_bookmarks?: Record<string, string>;
  }
) =>
  api
    .post<AttemptSubmitResult>(`/practice-hub/tests/${testId}/attempts`, body, { timeout: 60000 })
    .then((r) => r.data);

export const getTeacherPracticeActivity = (params?: {
  group_id?: string;
  bucket?: string;
  student_id?: string;
  test_id?: string;
  attempt_type?: "all" | "first_try" | "redo";
}) =>
  api
    .get<{ items: TeacherActivityItem[]; total: number }>("/practice-hub/teacher/activity", { params })
    .then((r) => r.data);

export const getListeningLeaderboard = (params?: { group_id?: string; bucket?: string }) =>
  api
    .get<{ items: ListeningLeaderboardItem[]; total: number }>("/practice-hub/leaderboard", { params })
    .then((r) => r.data);

export const getMyPracticeEconomy = () =>
  api.get<PracticeEconomyOut>("/practice-hub/economy/me").then((r) => r.data);

export const redeemNameplateSticker = (sticker_code: string, idempotency_key: string) =>
  api
    .post<{
      success: boolean;
      idempotent_replay: boolean;
      practice_stars: number;
      active_nameplate_sticker: string;
      active_nameplate_label: string;
      nameplate_sticker_expires_at: string;
      message: string;
    }>("/practice-hub/economy/redeem-sticker", { sticker_code, idempotency_key })
    .then((r) => r.data);
