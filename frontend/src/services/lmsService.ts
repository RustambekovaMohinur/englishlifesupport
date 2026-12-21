import axios from "axios";
import { api, apiCache } from "./api";
import {
  AssignmentComment,
  AssignmentForStudent,
  AssignmentOut,
  DuplicateCompareOut,
  Group,
  GroupDetailOut,
  Paginated,
  PaginatedPendingStudents,
  PendingStudentItem,
  PeerProfileOut,
  PlatformFeedback,
  PlatformFeedbackStats,
  PlatformFeedbackSummary,
  PublicFeedbackItem,
  FeedbackReplyItem,
  StudentDashboard,
  StudentGamificationSummary,
  StudentHistoryOut,
  StudentListItem,
  StudentOut,
  StudentStatsOut,
  SubmissionCommentOut,
  SubmissionCorrectionOut,
  SubmissionAIFeedbackOut,
  SubmissionOut,
  TeacherDashboard,
  TeacherGroupReport,
  SpinPrompt,
  SpinPromptCreate,
  SpinPromptBulkCreate,
  SpinPromptUpdate,
  TeacherProfileOut,
  UserProfileOut,
  UserProfileUpdate,
  ParentLinkInfo,
  StudentLinkInfo,
  SendParentDigestResponse,
  CurriculumTemplate,
  CurriculumTemplateCreate,
  WeeklyLeaderboardOut,
  PremiumStatusOut,
  SetPremiumPlanRequest,
  UpdatePremiumPreferencesRequest,
  PremiumThemesOut,
  PublicNoteCreate,
  PublicNoteOut,
  StudyGroupCreate,
  StudyGroupOut,
  AIChatMessageOut,
  AIChatSend,
  PeerChatContactOut,
  PrivateMessageOut,
  PrivateMessageSend,
  CreateOrderRequest,
  CreateOrderResponse,
  PaymentTransactionOut,
} from "@/types";

/**
 * Cached GET helper: returns data from memory if valid, otherwise queries backend
 */
export const cachedGet = <T>(
  url: string,
  params?: Record<string, any>,
  ttlMs: number = 90_000
): Promise<T> => {
  const key = apiCache.makeKey(url, params);
  return apiCache.fetch(key, () => api.get<T>(url, { params }).then((r) => r.data), { ttlMs });
};

// --- Dashboard ---
export const getTeacherDashboard = (group_id?: string) => {
  const params: Record<string, any> = {};
  if (group_id && group_id.trim() !== "") {
    params.group_id = group_id.trim();
  }
  return cachedGet<TeacherDashboard>("/dashboard/teacher", params, 60_000);
};
export const getStudentDashboard = () => cachedGet<StudentDashboard>("/dashboard/student", undefined, 60_000);

// --- Students (teacher) ---
export interface StudentQuery {
  search?: string;
  group_id?: string;
  is_active?: boolean;
  approval_status?: string;
  page?: number;
  page_size?: number;
}
export const listStudents = (params: StudentQuery) => {
  const cleanParams: Record<string, any> = {};
  if (params.search) cleanParams.search = params.search;
  if (params.group_id && params.group_id.trim() !== "") cleanParams.group_id = params.group_id.trim();
  if (params.is_active !== undefined) cleanParams.is_active = params.is_active;
  if (params.approval_status) cleanParams.approval_status = params.approval_status;
  if (params.page !== undefined) cleanParams.page = params.page;
  if (params.page_size !== undefined) cleanParams.page_size = params.page_size;
  return api.get<Paginated<StudentListItem>>("/students", { params: cleanParams }).then((r) => r.data);
};
export const listPendingStudents = (params?: { page?: number; page_size?: number }) =>
  cachedGet<PaginatedPendingStudents>("/students/pending", params);
export const approveStudent = (student_id: string) =>
  api.post<{ success: boolean; message: string; student: any }>(`/students/${student_id}/approve`).then((r) => r.data);
export const rejectStudent = (student_id: string) =>
  api.post<{ success: boolean; message: string; student: any }>(`/students/${student_id}/reject`).then((r) => r.data);
export const handleStudentApproval = (student_id: string, action: "approve" | "reject") =>
  action === "approve" ? approveStudent(student_id) : rejectStudent(student_id);
export const getStudent = (id: string) => cachedGet<StudentOut>(`/students/${id}`);
export const getStudentHistory = (student_id: string) =>
  cachedGet<StudentHistoryOut>(`/students/${student_id}/history`);
export const getMyParentReport = () =>
  api.get<StudentHistoryOut>("/students/me/parent-report").then((r) => r.data);
export const getStudentParentReport = (student_id: string) =>
  cachedGet<StudentHistoryOut>(`/students/${student_id}/parent-report`);
export const getPeerProfile = (student_id: string) =>
  cachedGet<PeerProfileOut>(`/students/${student_id}/peer-profile`);
export const getMyStudentProfile = () => cachedGet<StudentOut>("/students/me");
export const getMyStudentStats = () => cachedGet<StudentStatsOut>("/students/me/stats");
export const updateStudent = (id: string, body: Partial<{ full_name: string; phone: string; group_id: string | null; parent_phone?: string; parent_telegram_id?: string; parent_telegram_chat_id?: string; parent_name?: string }>) =>
  api.patch<StudentOut>(`/students/${id}`, body).then((r) => r.data);
export const deleteStudent = (id: string) => api.delete(`/students/${id}`);
export const setStudentStatus = (id: string, is_active: boolean) =>
  api.patch<StudentListItem>(`/students/${id}/status`, { is_active }).then((r) => {
    apiCache.invalidate("/students");
    apiCache.invalidate("/groups");
    return r.data;
  });
export const reactivateAllDeactivatedStudents = () =>
  api.post<{ success: boolean; reactivated_count: number; message: string }>("/students/reactivate-all").then((r) => {
    apiCache.invalidate("/students");
    apiCache.invalidate("/groups");
    return r.data;
  });

export const resetStudentPassword = (student_id: string, new_password: string) =>
  api.post<{ success: boolean; message: string }>(`/students/${student_id}/reset-password`, { new_password }).then((r) => r.data);

export const unlockStudentUpToDate = (student_id: string) =>
  api.post<{ status: string; message: string; exempted_count: number }>(`/students/${student_id}/unlock-up-to-date`).then((r) => r.data);

export const toggleStudentAssignmentLock = (
  student_id: string,
  assignment_id: string,
  body?: { is_unlocked?: boolean; is_exempted?: boolean }
) =>
  api.patch<{ status: string; assignment_id: string; is_unlocked: boolean; is_exempted: boolean }>(
    `/students/${student_id}/assignments/${assignment_id}/toggle-lock`,
    body
  ).then((r) => r.data);

// --- Groups ---
export const listGroups = (
  include_archived: boolean = false,
  params?: { teacher_id?: string; created_by?: string }
) =>
  cachedGet<Group[]>("/groups", { include_archived, ...params });
export const getGroupDetail = (group_id: string) =>
  cachedGet<GroupDetailOut>(`/groups/${group_id}/detail`);
export const getGroupDetailFresh = (group_id: string) => {
  apiCache.invalidate("/groups");
  return api.get<GroupDetailOut>(`/groups/${group_id}/detail`).then((r) => {
    apiCache.set(`/groups/${group_id}/detail`, r.data, 60_000);
    return r.data;
  });
};
export const getMyCohortMatrix = () =>
  cachedGet<GroupDetailOut>("/groups/my/matrix");
export const createGroup = (body: { name: string; english_level: string; schedule?: string; default_homework_time?: string; telegram_group_chat_id?: string; start_date?: string | null; curriculum_template_id?: string | null }) =>
  api.post<Group>("/groups", body).then((r) => r.data);
export const updateGroup = (
  id: string,
  body: Partial<{
    name: string;
    english_level: string;
    schedule: string;
    default_homework_time?: string;
    is_active: boolean;
    telegram_group_chat_id?: string;
    start_date?: string | null;
    curriculum_template_id?: string | null;
    swap_if_exists?: boolean;
  }>
) => api.patch<Group>(`/groups/${id}`, body).then((r) => r.data);

export interface GroupPromoteItemPayload {
  group_id: string;
  name: string;
  english_level?: string;
}

export interface GroupPromoteResult {
  success: boolean;
  updated_count: number;
  groups: Group[];
  message: string;
}

export const promoteGroupLevels = (items: GroupPromoteItemPayload[]) =>
  api.post<GroupPromoteResult>("/groups/promote-levels", { items }).then((r) => r.data);

export const deleteGroup = (id: string) => api.delete(`/groups/${id}`);
export interface PublishCyclePayload {
  assignment_ids?: string[];
  new_deadline?: string;
  cycle_title?: string;
}

export interface PublishCycleResult {
  success: boolean;
  group_id: string;
  new_cycle: number;
  active_tasks_count: number;
  archived_tasks_count: number;
  message: string;
}

export const publishGroupCycle = (group_id: string, body?: PublishCyclePayload) =>
  api.post<PublishCycleResult>(`/groups/${group_id}/publish-cycle`, body || {}).then((r) => r.data);

export const startGroupCycle = (group_id: string) =>
  api.post<Group>(`/groups/${group_id}/start-cycle`).then((r) => r.data);

export const updateStudentPlacement = (student_id: string, group_id: string | null) =>
  api.put<StudentOut>(`/teacher/students/${student_id}/placement`, { group_id }).then((r) => r.data);

// --- Teacher Profile ---
export const getMyTeacherProfile = () => cachedGet<TeacherProfileOut>("/teachers/me");
export const updateTeacherProfile = (body: Partial<{ full_name: string; phone: string; bio: string; email: string; current_password?: string }>) =>
  api.patch("/teachers/me", body).then((r) => r.data);
export const changeTeacherPassword = (body: { current_password: string; new_password: string; confirm_password: string }) =>
  api.post("/teachers/me/password", body).then((r) => r.data);

// --- Unified User Profile (Students & Teachers) ---
export const getMyUnifiedProfile = () => cachedGet<UserProfileOut>("/profile/me");
export const updateMyUnifiedProfile = (body: UserProfileUpdate) => api.patch<UserProfileOut>("/profile/me", body).then((r) => r.data);
export const changeUserPassword = (body: { old_password: string; new_password: string }) =>
  api.put<{ success: boolean; message: string }>("/users/me/password", body).then((r) => r.data);
export const uploadMyAvatar = (file: File) => {
  const formData = new FormData();
  formData.append("file", file);
  return api.post<UserProfileOut>("/profile/me/avatar", formData).then((r) => r.data);
};
export const removeMyAvatar = () => api.delete<UserProfileOut>("/profile/me/avatar").then((r) => r.data);


// --- Assignments ---
export type AssignmentModuleScope = "homework" | "challenges" | "mocks" | "listening_reading";

export const listAssignments = (group_id?: string, scope?: AssignmentModuleScope) => {
  const params: Record<string, string> = {};
  if (group_id) params.group_id = group_id;
  if (scope) params.scope = scope;
  return cachedGet<AssignmentOut[]>("/assignments", Object.keys(params).length > 0 ? params : undefined);
};
export const createAssignment = (formData: FormData) =>
  api.post<AssignmentOut>("/assignments", formData, { timeout: 120000 }).then((r) => {
    apiCache.invalidate("/assignments");
    apiCache.invalidate("/groups");
    apiCache.invalidate("/dashboard");
    return r.data;
  });
export const updateAssignmentInPlace = (id: string, formData: FormData) =>
  api.put<AssignmentOut>(`/assignments/${id}`, formData, { timeout: 120000 }).then((r) => {
    apiCache.invalidate("/assignments");
    apiCache.invalidate("/groups");
    apiCache.invalidate("/dashboard");
    return r.data;
  });
export const updateAssignment = (id: string, body: Partial<{ title: string; description: string; deadline: string; group_id: string; status: string }>) =>
  api.patch<AssignmentOut>(`/assignments/${id}`, body).then((r) => {
    apiCache.invalidate("/assignments");
    apiCache.invalidate("/groups");
    apiCache.invalidate("/dashboard");
    return r.data;
  });
export const deleteAssignment = (id: string) =>
  api.delete(`/assignments/${id}`).then((r) => {
    apiCache.invalidate("/assignments");
    apiCache.invalidate("/groups");
    apiCache.invalidate("/dashboard");
    return r.data;
  });
export const getAssignment = (id: string) =>
  cachedGet<AssignmentForStudent>(`/assignments/${id}`);
export const getAssignmentFresh = (id: string) =>
  api.get<AssignmentForStudent>(`/assignments/${id}`).then((r) => r.data);
export const listMyAssignments = (scope?: AssignmentModuleScope) =>
  api
    .get<AssignmentForStudent[]>("/assignments/mine", {
      params: scope ? { scope } : undefined,
    })
    .then((r) => r.data);
export const listPastDeadlineAssignments = (scope?: AssignmentModuleScope) =>
  api
    .get<AssignmentForStudent[]>("/assignments/past-deadlines", {
      params: scope ? { scope } : undefined,
    })
    .then((r) => r.data);

export const uploadAssignmentExplanationVideo = (assignmentId: string, video: File) => {
  const formData = new FormData();
  formData.append("video", video);
  return api
    .post<{
      success: boolean;
      assignment_id: string;
      has_explanation_video: boolean;
      explanation_video_name: string;
      compressed_size_bytes: number;
    }>(`/assignments/${assignmentId}/explanation-video`, formData, {
      headers: { "Content-Type": "multipart/form-data" },
      timeout: 300000,
    })
    .then((r) => {
      apiCache.invalidate("/assignments");
      return r.data;
    });
};

export const setAssignmentExplanationVideoLink = (assignmentId: string, url: string, name?: string) => {
  const formData = new FormData();
  formData.append("url", url.trim());
  if (name && name.trim()) formData.append("name", name.trim());
  return api.post<AssignmentOut>(`/assignments/${assignmentId}/explanation-video-link`, formData).then((r) => {
    apiCache.invalidate("/assignments");
    return r.data;
  });
};


// --- Submissions ---
export interface SubmissionQuery {
  group_id?: string;
  student_id?: string;
  status?: string;
  is_suspicious?: boolean;
  page?: number;
  page_size?: number;
}
export const listSubmissions = (params: SubmissionQuery) =>
  cachedGet<Paginated<SubmissionOut>>("/submissions", params);
export const listMySubmissions = () => cachedGet<SubmissionOut[]>("/submissions/mine");
export const getSubmission = (id: string) => cachedGet<SubmissionOut>(`/submissions/${id}`);
export const getSubmissionFresh = (id: string) => api.get<SubmissionOut>(`/submissions/${id}`).then((r) => r.data);
export const triggerAIEvaluation = (submissionId: string) =>
  api.post<SubmissionAIFeedbackOut>(`/submissions/${submissionId}/evaluate-ai`).then((r) => r.data);

export interface PresignedUploadResult {
  upload_url: string;
  public_url: string;
  object_key: string;
}

export const getPresignedUploadUrl = async (
  fileName: string,
  fileType: string = "application/octet-stream"
): Promise<PresignedUploadResult> => {
  // Use relative path – axios baseURL is already /api/v1
  const r = await api.get<PresignedUploadResult>("/storage/presigned-upload-url", {
    params: { file_name: fileName, file_type: fileType },
  });
  return r.data;
};

export const uploadDirectToB2 = async (
  file: File | Blob,
  fileName: string,
  fileType: string = "application/octet-stream"
): Promise<string> => {
  const { upload_url, public_url } = await getPresignedUploadUrl(fileName, fileType);
  await axios.put(upload_url, file, {
    headers: {
      "Content-Type": fileType || "application/octet-stream",
    },
    timeout: 120000,
  });
  return public_url;
};

export const submitHomework = (
  assignment_id: string,
  text_answer?: string | null,
  file?: File | null,
  images?: File[],
  voice_file?: File | Blob | null,
  doc_file?: File | null,
  storage_url?: string | null,
  file_original_name?: string | null,
  tab_switch_count?: number,
  verification_code?: string | null,
  blur_count?: number,
  copy_paste_count?: number,
  proofs_notes?: string | null
) => {
  const formData = new FormData();
  formData.append("assignment_id", String(assignment_id));

  const textContent = (text_answer || "").trim();
  if (textContent) {
    formData.append("content", textContent);
    formData.append("text_answer", textContent);
  }
  const proofsContent = (proofs_notes || "").trim();
  if (proofsContent) {
    formData.append("proofs_notes", proofsContent);
  }

  if (tab_switch_count !== undefined && tab_switch_count > 0) {
    formData.append("tab_switch_count", String(tab_switch_count));
  }
  if (blur_count !== undefined && blur_count > 0) {
    formData.append("blur_count", String(blur_count));
  }
  if (copy_paste_count !== undefined && copy_paste_count > 0) {
    formData.append("copy_paste_count", String(copy_paste_count));
  }

  if (verification_code && verification_code.trim()) {
    formData.append("verification_code", verification_code.trim().toUpperCase());
  }

  if (storage_url) {
    formData.append("storage_url", storage_url);
    formData.append("file_url", storage_url);
    formData.append("voice_url", storage_url);
    if (file_original_name) {
      formData.append("file_name", file_original_name);
    }
  }

  // Audio: send "audio_file", "voice_file", and "audio"
  const audioBlobOrFile: File | Blob | null = voice_file || (file && (file.type.startsWith("audio/") || /\.(mp3|wav|ogg|webm|m4a|aac)$/i.test(file.name)) ? file : null);
  if (!storage_url && audioBlobOrFile && audioBlobOrFile.size > 0) {
    let audioFileName = (audioBlobOrFile as File).name;
    if (!audioFileName || audioFileName === "blob") {
      const isMp4 = audioBlobOrFile.type.includes("mp4") || audioBlobOrFile.type.includes("aac");
      const isWebm = audioBlobOrFile.type.includes("webm");
      const isWav = audioBlobOrFile.type.includes("wav");
      const ext = isMp4 ? "m4a" : isWebm ? "webm" : isWav ? "wav" : "m4a";
      audioFileName = `voice_recording_${Date.now()}.${ext}`;
    }
    formData.append("audio_file", audioBlobOrFile, audioFileName);
    formData.append("voice_file", audioBlobOrFile, audioFileName);
    formData.append("audio", audioBlobOrFile, audioFileName);
  }

  // Documents: send "document_file" and "doc_file"
  const documentFile = doc_file || (file && !audioBlobOrFile && !(file.type.startsWith("image/") || /\.(png|jpe?g|jfif|webp|gif|heic|heif|avif|bmp|svg)$/i.test(file.name)) ? file : null);
  if (!storage_url && documentFile && documentFile instanceof File && documentFile.size > 0) {
    formData.append("document_file", documentFile);
    formData.append("doc_file", documentFile);
  }

  // Images: append under 'images' cleanly without duplicating the first photo under 'file'
  const attachedPhotos = (images && images.length > 0) ? images : (file && !audioBlobOrFile && !documentFile && (file.type.startsWith("image/") || /\.(png|jpe?g|jfif|webp|gif|heic|heif|avif|bmp|svg)$/i.test(file.name)) ? [file] : []);
  if (attachedPhotos && attachedPhotos.length > 0) {
    attachedPhotos.forEach((photo) => {
      if (photo instanceof File && photo.size > 0) {
        formData.append("images", photo);
      }
    });
  } else if (file && file instanceof File && file.size > 0 && !audioBlobOrFile && !documentFile && !storage_url) {
    formData.append("file", file);
  }

  return api.post<SubmissionOut>("/submissions", formData, {
    timeout: 120000, // 2 full minutes for slow mobile connections
    headers: { "Content-Type": undefined },
  }).then((r) => {
    apiCache.invalidate("/submissions");
    apiCache.invalidate("/assignments");
    apiCache.invalidate("/dashboard");
    apiCache.invalidate("/gamification");
    return r.data;
  });
};

export const evaluateSubmissionAI = async (submissionId: string): Promise<SubmissionOut> => {
  const r = await api.post<SubmissionOut>(`/submissions/${submissionId}/ai-evaluate`);
  return r.data;
};

export const approveAIGrade = async (submissionId: string): Promise<SubmissionOut> => {
  const r = await api.post<SubmissionOut>(`/submissions/${submissionId}/approve-ai-grade`);
  return r.data;
};

export const evaluateSubmissionSpeakingAI = async (submissionId: string): Promise<SubmissionOut> => {
  const r = await api.post<SubmissionOut>(`/submissions/${submissionId}/ai-evaluate-speaking`);
  return r.data;
};

export const approveSpeakingGrade = async (submissionId: string): Promise<SubmissionOut> => {
  const r = await api.post<SubmissionOut>(`/submissions/${submissionId}/approve-speaking-grade`);
  return r.data;
};

export const verifySubmissionCode = async (submissionId: string, code?: string): Promise<SubmissionOut> => {
  const r = await api.post<SubmissionOut>(`/submissions/${submissionId}/verify-code`, null, {
    params: code ? { code } : undefined,
  });
  return r.data;
};

export const gradeSubmission = (id: string, body: { score: number; feedback?: string; stars: number }) =>
  api.post(`/submissions/${id}/grade`, body).then((r) => r.data);

export const addSubmissionCorrection = (
  id: string,
  body: { selected_text: string; correction: string; comment?: string; error_type?: string }
) => api.post<SubmissionCorrectionOut>(`/submissions/${id}/corrections`, body).then((r) => r.data);

export const deleteSubmissionCorrection = (submissionId: string, correctionId: string) =>
  api.delete(`/submissions/${submissionId}/corrections/${correctionId}`).then((r) => r.data);

export const addSubmissionComment = (id: string, body: { comment: string }) =>
  api.post<SubmissionCommentOut>(`/submissions/${id}/comments`, body).then((r) => r.data);

export const deleteSubmissionComment = (submissionId: string, commentId: string) =>
  api.delete(`/submissions/${submissionId}/comments/${commentId}`).then((r) => r.data);

// --- Anti-Cheat Duplicate Inspector ---
export const getDuplicateComparison = (submissionId: string) =>
  api.get<DuplicateCompareOut>(`/submissions/${submissionId}/compare-duplicate`).then((r) => r.data);

export const markSubmissionCheated = (submissionId: string, penaltyStars: number = 15, note?: string) =>
  api.post<SubmissionOut>(`/submissions/${submissionId}/mark-cheated`, { penalty_stars: penaltyStars, note }).then((r) => r.data);

export const dismissSubmissionFlag = (submissionId: string) =>
  api.post<SubmissionOut>(`/submissions/${submissionId}/dismiss-flag`).then((r) => r.data);

// --- Gamification & Sequential Tasks ---
export const getGamificationSummary = () =>
  cachedGet<StudentGamificationSummary>("/gamification/summary");

export const useFreePass = (assignment_id: string) =>
  api.post<{ status: string; message: string }>("/gamification/free-pass/use", null, {
    params: { assignment_id },
  }).then((r) => r.data);

export const getWeeklyLeaderboard = (group_id?: string) =>
  cachedGet<WeeklyLeaderboardOut>("/gamification/leaderboard", { group_id });

export const recordVocabPractice = (body: { assignment_id?: string; total_words: number; correct_words: number }) =>
  api.post<{
    status: string;
    xp_earned: number;
    stars_earned: number;
    accuracy: number;
    percentage?: number;
    best_percentage?: number;
    attempt_count?: number;
    is_completed?: boolean;
  }>("/gamification/vocabulary/practice", body).then((r) => r.data);

export const overrideTaskLock = (body: { student_id: string; assignment_id: string; is_unlocked: boolean }) =>
  api.post<{ status: string; is_unlocked: boolean }>("/gamification/teacher/override-lock", body).then((r) => r.data);

export const nominateStudentOfTheWeek = (group_id: string, body: { student_id: string; stars_awarded: number; reason?: string }) =>
  api.post(`/gamification/teacher/student-of-the-week/${group_id}`, body).then((r) => r.data);

export const getTeacherGroupReport = (group_id: string) =>
  api.get<TeacherGroupReport>(`/gamification/teacher/group-report/${group_id}`).then((r) => r.data);

// --- Assignment Q&A Discussion Thread ---
export const getAssignmentComments = (assignmentId: string) =>
  api.get<AssignmentComment[]>(`/assignments/${assignmentId}/comments`).then((r) => r.data);

export const addAssignmentComment = (assignmentId: string, content: string) =>
  api.post<AssignmentComment>(`/assignments/${assignmentId}/comments`, { content }).then((r) => r.data);

export const updateAssignmentComment = (assignmentId: string, commentId: string, content: string) =>
  api.put<AssignmentComment>(`/assignments/${assignmentId}/comments/${commentId}`, { content }).then((r) => r.data);

export const deleteAssignmentComment = (assignmentId: string, commentId: string) =>
  api.delete<{ success: boolean; message: string }>(`/assignments/${assignmentId}/comments/${commentId}`).then((r) => r.data);

export const toggleLikeAssignmentComment = (assignmentId: string, commentId: string) =>
  api.post<AssignmentComment>(`/assignments/${assignmentId}/comments/${commentId}/like`).then((r) => r.data);

// --- Platform Feedback & Reviews ---
export const submitPlatformFeedback = (data: {
  rating: number;
  what_works_well?: string;
  what_to_improve?: string;
  category?: string;
  message?: string;
}) => api.post<PlatformFeedback>("/feedback", data).then((r) => r.data);

export const getPlatformFeedbackSummary = () =>
  cachedGet<PlatformFeedbackSummary>("/feedback/summary");

export const getAllPlatformFeedback = () =>
  cachedGet<PlatformFeedback[]>("/feedback/all");

export const getTeacherPlatformFeedback = (params?: { rating?: number; limit?: number; offset?: number }) =>
  cachedGet<PlatformFeedback[]>("/feedback", params);

export const getTeacherPlatformFeedbackStats = () =>
  cachedGet<PlatformFeedbackStats>("/feedback/stats");

export const getPublicFeedbacks = () =>
  cachedGet<PublicFeedbackItem[]>("/feedback/public");

export const toggleFeedbackLike = (feedbackId: string) =>
  api.post<{ liked: boolean; likes_count: number }>(`/feedback/${feedbackId}/like`).then((r) => r.data);

export const addFeedbackReply = (feedbackId: string, message: string) =>
  api.post<FeedbackReplyItem>(`/feedback/${feedbackId}/replies`, { message }).then((r) => r.data);

// --- Wordlists & Flashcards ---
// Wordlist API paths – relative to axios baseURL (/api/v1)
const WORDLISTS_URL = "/wordlists";

export const aiExtractCompanion = async (data: {
  text?: string;
  file?: File | Blob;
  fileName?: string;
}) => {
  const candidateUrls = [
    `${WORDLISTS_URL}/ai-extract-companion`,
    `${WORDLISTS_URL}/generate`,
    `${WORDLISTS_URL}/ai-parse`,
  ];

  let lastError: any = null;

  for (const url of candidateUrls) {
    let body: any;
    let headers: Record<string, string> = {};

    if (data.file) {
      const formData = new FormData();
      formData.append(
        "file",
        data.file,
        data.fileName || (data.file as File).name || "vocabulary_document"
      );
      if (data.text) {
        formData.append("text", data.text);
      }
      body = formData;
      headers["Content-Type"] = "multipart/form-data";
    } else {
      body = { text: data.text || "" };
    }

    try {
      const r = await api.post<import("@/types").AIWordlistParseItem[]>(url, body, { headers });
      return r.data;
    } catch (err: any) {
      lastError = err;
      const status = err?.response?.status;
      // If 405 (Method Not Allowed) or 404 (Not Found) or 501/502, seamlessly fallback to next candidate
      if (status === 405 || status === 404 || status === 501 || status === 502) {
        console.warn(`[WORDLISTS EXTRACTION] Endpoint ${url} returned HTTP ${status}; trying next candidate URL...`);
        continue;
      }
      // For validation errors or rate limits (400, 429), stop and throw immediately
      throw err;
    }
  }

  throw lastError || new Error("All vocabulary extraction endpoints failed.");
};

export const aiParseWordlist = async (data: {
  text?: string;
  file?: File | Blob;
  fileName?: string;
}) => {
  return aiExtractCompanion(data);
};

export const previewBulkWords = async (words: string[]) => {
  const r = await api.post<import("@/types").WordDetailPreview[]>(`${WORDLISTS_URL}/preview-bulk`, { words });
  return r.data;
};

export const createWordlistSet = async (data: {
  title: string;
  group_id?: string | null;
  storage_url?: string | null;
  total_words?: number;
  items: Array<{
    word: string;
    part_of_speech?: string | null;
    phonetic?: string | null;
    definition?: string | null;
    example?: string | null;
    audio_us_url?: string | null;
    audio_gb_url?: string | null;
    order_index?: number;
  }>;
}) => {
  apiCache.invalidate(WORDLISTS_URL);
  const r = await api.post<import("@/types").WordlistSetDetail>(WORDLISTS_URL, data);
  apiCache.invalidate(WORDLISTS_URL);
  return r.data;
};

export const listWordlistSets = async (params?: { group_id?: string }) => {
  const key = apiCache.makeKey(WORDLISTS_URL, params);
  return apiCache.fetch(key, async () => {
    const r = await api.get<import("@/types").WordlistSetBrief[]>(WORDLISTS_URL, { params });
    return r.data;
  }, { ttlMs: 120_000 });
};

export const getWordlistSet = async (setId: string, forceRefresh = false) => {
  const key = `${WORDLISTS_URL}/${setId}`;
  return apiCache.fetch(key, async () => {
    const r = await api.get<import("@/types").WordlistSetDetail>(`${WORDLISTS_URL}/${setId}`);
    return r.data;
  }, {
    ttlMs: 60_000,
    forceRefresh,
    cachePredicate: (data) => Boolean(data && Array.isArray(data.items) && data.items.length > 0),
  });
};

export const getWeekendArena = async () => {
  const r = await api.get<import("@/types").WeekendArenaOut>(`${WORDLISTS_URL}/weekend-arena`);
  return r.data;
};

export const submitWeekendArena = async (data: {
  total_questions: number;
  correct_answers: number;
  time_spent_seconds: number;
}) => {
  const r = await api.post<import("@/types").WeekendArenaSubmitResponse>(`${WORDLISTS_URL}/weekend-arena/submit`, data);
  apiCache.invalidate("/leaderboard");
  apiCache.invalidate("/gamification");
  return r.data;
};

export const deleteWordlistSet = async (setId: string) => {
  apiCache.invalidate(WORDLISTS_URL);
  const r = await api.delete(`${WORDLISTS_URL}/${setId}`);
  apiCache.invalidate(WORDLISTS_URL);
  return r.data;
};

export const submitWordlistQuiz = async (
  setId: string,
  data: {
    mode: string;
    total_questions: number;
    correct_answers: number;
    time_spent_seconds: number;
    terminated_early?: boolean;
    anti_cheat_triggered?: boolean;
    incorrect_word_ids?: string[];
  }
) => {
  const r = await api.post<import("@/types").QuizAttempt>(`${WORDLISTS_URL}/${setId}/submit-quiz`, data);
  return r.data;
};

// ==========================================
// TELEGRAM BOT & PARENT NOTIFICATION SERVICE
// ==========================================

export const getParentLinkInfo = async (): Promise<ParentLinkInfo> => {
  const res = await api.get<ParentLinkInfo>("/telegram/parent-link-info");
  return res.data;
};

export const unlinkParent = async (): Promise<{ success: boolean; message: string }> => {
  const res = await api.post<{ success: boolean; message: string }>("/telegram/unlink-parent");
  return res.data;
};

export const getStudentLinkInfo = async (): Promise<StudentLinkInfo> => {
  const res = await api.get<StudentLinkInfo>("/telegram/student-link-info");
  return res.data;
};

export const unlinkStudent = async (): Promise<{ success: boolean; message: string }> => {
  const res = await api.post<{ success: boolean; message: string }>("/telegram/unlink-student");
  return res.data;
};


export const sendParentDigest = async (studentId: string): Promise<SendParentDigestResponse> => {
  const res = await api.post<SendParentDigestResponse>(`/students/${studentId}/send-parent-digest`);
  return res.data;
};

export const notifyParentsMissingHomework = async (assignmentId: string): Promise<{ success: boolean; message: string; notified_count: number }> => {
  const res = await api.post<{ success: boolean; message: string; notified_count: number }>(`/assignments/${assignmentId}/notify-parents-missing`);
  return res.data;
};

export const testMockLinkParent = async (
  studentId: string,
  chatId = "12345678",
  parentName = "Ota-ona (Test)"
): Promise<{ success: boolean; message: string }> => {
  const res = await api.post<{ success: boolean; message: string }>(
    `/telegram/test-mock-link?student_id=${studentId}&chat_id=${chatId}&parent_name=${encodeURIComponent(parentName)}`
  );
  return res.data;
};


// Curriculum Template Release Engine
export const listCurriculumTemplates = () =>
  api.get<CurriculumTemplate[]>("/curriculum/templates").then((r) => r.data);

export const getCurriculumTemplate = (id: string) =>
  api.get<CurriculumTemplate>(`/curriculum/templates/${id}`).then((r) => r.data);

export const createCurriculumTemplate = (body: CurriculumTemplateCreate) =>
  api.post<CurriculumTemplate>("/curriculum/templates", body).then((r) => r.data);

export const updateCurriculumTemplate = (id: string, body: Partial<CurriculumTemplateCreate>) =>
  api.put<CurriculumTemplate>(`/curriculum/templates/${id}`, body).then((r) => r.data);

export const deleteCurriculumTemplate = (id: string) =>
  api.delete(`/curriculum/templates/${id}`);

export const applyCurriculumTemplate = (templateId: string, groupId: string, startDate?: string | null) =>
  api.post<{ success: boolean; message: string; assignments_created: number; assignments_updated: number; group_id: string; start_date?: string | null }>(
    `/curriculum/templates/${templateId}/apply/${groupId}`,
    startDate ? { start_date: startDate } : {}
  ).then((r) => r.data);


// --- Premium & Social Ecosystem ---------------------------------------------

/** Get own premium status (student must be logged in) */
export const getMyPremiumStatus = (): Promise<PremiumStatusOut> =>
  api.get<PremiumStatusOut>('/premium/me').then((r) => r.data);

/** Update own theme / badge preferences */
export const updatePremiumPreferences = (
  body: UpdatePremiumPreferencesRequest
): Promise<PremiumStatusOut> =>
  api.patch<PremiumStatusOut>('/premium/me/preferences', body).then((r) => r.data);

/** Teacher/admin sets a student's premium plan */
export const adminSetPremiumPlan = (
  body: SetPremiumPlanRequest
): Promise<PremiumStatusOut> =>
  api.post<PremiumStatusOut>('/premium/admin/set-plan', body).then((r) => r.data);

/** Get available themes for current user's plan */
export const getPremiumThemes = (): Promise<PremiumThemesOut> =>
  api.get<PremiumThemesOut>('/premium/themes').then((r) => r.data);


// ─── Step 3: Public Notes (Zametka) & Study Groups ──────────────────────────

export const listPublicNotes = (params?: { category?: string; limit?: number; offset?: number }): Promise<PublicNoteOut[]> =>
  api.get<PublicNoteOut[]>('/social/notes', { params }).then((r) => r.data);

export const createPublicNote = (body: PublicNoteCreate): Promise<PublicNoteOut> =>
  api.post<PublicNoteOut>('/social/notes', body).then((r) => r.data);

export const toggleNoteLike = (noteId: string): Promise<{ liked: boolean; likes_count: number }> =>
  api.post<{ liked: boolean; likes_count: number }>(`/social/notes/${noteId}/like`).then((r) => r.data);

export const deletePublicNote = (noteId: string): Promise<void> =>
  api.delete(`/social/notes/${noteId}`).then(() => undefined);

export const listStudyGroups = (): Promise<StudyGroupOut[]> =>
  api.get<StudyGroupOut[]>('/social/study-groups').then((r) => r.data);

export const createStudyGroup = (body: StudyGroupCreate): Promise<StudyGroupOut> =>
  api.post<StudyGroupOut>('/social/study-groups', body).then((r) => r.data);

export const joinStudyGroup = (body: { group_id?: string; invite_code?: string }): Promise<{ status: string; message: string }> =>
  api.post<{ status: string; message: string }>('/social/study-groups/join', body).then((r) => r.data);

export const leaveStudyGroup = (groupId: string): Promise<{ status: string; message: string }> =>
  api.post<{ status: string; message: string }>(`/social/study-groups/${groupId}/leave`).then((r) => r.data);


// ─── Step 4: Private Chat & AI Companion ─────────────────────────────────────

export const listChatContacts = (): Promise<PeerChatContactOut[]> =>
  api.get<PeerChatContactOut[]>('/chat/contacts').then((r) => r.data);

export const getPeerMessages = (peerId: string): Promise<PrivateMessageOut[]> =>
  api.get<PrivateMessageOut[]>(`/chat/messages/${peerId}`).then((r) => r.data);

export const sendPrivateMessage = (body: PrivateMessageSend): Promise<PrivateMessageOut> =>
  api.post<PrivateMessageOut>('/chat/messages', body).then((r) => r.data);

export const getAIChatHistory = (): Promise<AIChatMessageOut[]> =>
  api.get<AIChatMessageOut[]>('/chat/ai/history').then((r) => r.data);

export const chatWithAI = (body: AIChatSend): Promise<AIChatMessageOut> =>
  api.post<AIChatMessageOut>('/chat/ai', body).then((r) => r.data);


// ─── Step 5: Real Payment Architecture (Card Transfer) ────────────────────────

export const createPaymentOrder = (body: CreateOrderRequest): Promise<CreateOrderResponse> =>
  api.post<CreateOrderResponse>('/payments/create-order', body).then((r) => r.data);

export const completePaymentCheckout = (body: { order_id: string; token: string }): Promise<any> =>
  api.post('/payments/mock-checkout', body).then((r) => r.data);

export const getPaymentHistory = (): Promise<PaymentTransactionOut[]> =>
  api.get<PaymentTransactionOut[]>('/payments/history').then((r) => r.data);

// ─── Super Admin: Teacher Management ──────────────────────────────────────────

export interface CreateTeacherPayload {
  first_name: string;
  last_name: string;
  email: string;
  username: string;
  password: string;
  phone?: string;
  bio?: string;
}

export interface TeacherItemOut {
  id: string;
  user_id: string;
  email: string;
  username: string;
  full_name: string;
  phone?: string | null;
  bio?: string | null;
  avatar_url?: string | null;
  created_at: string;
  is_active?: boolean;
  group_count?: number;
  student_count?: number;
}

export interface PlatformStatsOut {
  total_teachers: number;
  total_students: number;
  active_students: number;
  pending_approvals: number;
  total_groups: number;
  total_assignments: number;
  total_submissions: number;
  teachers_breakdown: Array<{
    id: string;
    user_id: string;
    full_name: string;
    username: string;
    email: string;
    is_active: boolean;
    group_count: number;
    student_count: number;
  }>;
}

export interface PendingApprovalItem {
  id: string;
  user_id: string;
  role: string;
  full_name: string;
  username: string;
  email: string;
  phone?: string | null;
  group_name?: string | null;
  teacher_name?: string | null;
  created_at: string;
}

export const listAllTeachers = (): Promise<TeacherItemOut[]> =>
  api.get<TeacherItemOut[]>('/teachers').then((r) => r.data);

export const createTeacherAccount = (body: CreateTeacherPayload): Promise<TeacherItemOut> =>
  api.post<TeacherItemOut>('/teachers', body).then((r) => r.data);

export const getPlatformStats = (): Promise<PlatformStatsOut> =>
  api.get<PlatformStatsOut>('/teachers/platform-stats').then((r) => r.data);

export const getPendingApprovals = (): Promise<PendingApprovalItem[]> =>
  api.get<PendingApprovalItem[]>('/teachers/pending-approvals').then((r) => r.data);

export const approveUserRequest = (userId: string): Promise<{ success: boolean; message: string }> =>
  api.post(`/teachers/approvals/${userId}/approve`).then((r) => r.data);

export const rejectUserRequest = (userId: string): Promise<{ success: boolean; message: string }> =>
  api.post(`/teachers/approvals/${userId}/reject`).then((r) => r.data);

export const resetTeacherPassword = (teacherId: string, newPassword: string): Promise<{ message: string }> =>
  api.post(`/teachers/${teacherId}/reset-password`, { new_password: newPassword }).then((r) => r.data);

export const toggleTeacherStatus = (teacherId: string, isActive: boolean): Promise<{ message: string }> =>
  api.patch(`/teachers/${teacherId}/status`, { is_active: isActive }).then((r) => r.data);

// --- Spin Prompts API ---
export const listSpinPrompts = (params?: {
  prompt_type?: "speaking" | "writing";
  group_id?: string;
  assignment_id?: string;
  active_only?: boolean;
  fallback?: boolean;
}): Promise<SpinPrompt[]> =>
  api.get<SpinPrompt[]>("/spin-prompts", { params }).then((r) => r.data);

export const createSpinPrompt = (body: SpinPromptCreate): Promise<SpinPrompt> =>
  api.post<SpinPrompt>("/spin-prompts", body).then((r) => r.data);

export const bulkCreateSpinPrompts = (body: SpinPromptBulkCreate): Promise<SpinPrompt[]> =>
  api.post<SpinPrompt[]>("/spin-prompts/bulk", body).then((r) => r.data);

export const updateSpinPrompt = (id: string, body: SpinPromptUpdate): Promise<SpinPrompt> =>
  api.patch<SpinPrompt>(`/spin-prompts/${id}`, body).then((r) => r.data);

export const deleteSpinPrompt = (id: string): Promise<void> =>
  api.delete(`/spin-prompts/${id}`).then((r) => r.data);

export const seedDefaultSpinPrompts = (params?: { group_id?: string }): Promise<{ success: boolean; message: string }> =>
  api.post<{ success: boolean; message: string }>("/spin-prompts/seed-defaults", null, { params }).then((r) => r.data);


// --- Mistake Bank & AI Practice Generator ---
export interface StudentMistakeItem {
  id: string;
  student_id: string;
  assignment_id?: string | null;
  skill: string;
  topic?: string | null;
  mistake_text: string;
  correction_text?: string | null;
  explanation?: string | null;
  is_mastered: boolean;
  practice_count: number;
  created_at: string;
}

export interface MistakePracticeQuestion {
  id: string;
  mistake_id?: string | null;
  type: "multiple_choice" | "gap_fill" | "short_fix" | string;
  prompt: string;
  options: string[];
  correct_answer: string;
  explanation: string;
}

export const listMyMistakes = (params?: { skill?: string; is_mastered?: boolean }) =>
  api.get<StudentMistakeItem[]>("/mistake-bank", { params }).then((r) => r.data);

export const createStudentMistake = (body: {
  skill: string;
  topic?: string;
  mistake_text: string;
  correction_text?: string;
  explanation?: string;
  assignment_id?: string;
}) => api.post<StudentMistakeItem>("/mistake-bank", body).then((r) => r.data);

export const updateStudentMistake = (
  id: string,
  body: Partial<{
    skill: string;
    topic: string;
    mistake_text: string;
    correction_text: string;
    explanation: string;
    is_mastered: boolean;
  }>
) => api.patch<StudentMistakeItem>(`/mistake-bank/${id}`, body).then((r) => r.data);

export const deleteStudentMistake = (id: string) => api.delete(`/mistake-bank/${id}`);

export const generateMistakeAIPractice = (body?: { mistake_ids?: string[]; count?: number }) =>
  api
    .post<{ source: string; questions: MistakePracticeQuestion[] }>("/mistake-bank/practice-ai", body || { count: 5 })
    .then((r) => r.data);

export const completeMistakeAIPractice = (body: {
  mastered_mistake_ids: string[];
  practiced_mistake_ids: string[];
}) =>
  api
    .post<{ updated_count: number; mastered_count: number }>("/mistake-bank/complete-practice", body)
    .then((r) => r.data);


// --- Phase 4: 4-Stage Vocabulary Trainer AI Gap-Fill Story ---
export interface GapFillStoryBlank {
  index: number;
  answer: string;
  hint: string;
}

export interface GapFillStoryResponse {
  source: "gemini" | "fallback" | string;
  story_title: string;
  passage: string;
  blanks: GapFillStoryBlank[];
}

export const generateVocabGapFillStory = (body: {
  title?: string;
  words: {
    word: string;
    definition?: string | null;
    uzbek_translation?: string | null;
    example?: string | null;
  }[];
}) => api.post<GapFillStoryResponse>("/wordlists/gap-fill-story", body).then((r) => r.data);

export interface PronunciationCheckResponse {
  is_accurate: boolean;
  score: number;
  heard_text: string;
  feedback: string;
  tip: string;
  syllable_guide: string;
}

export const checkVocabPronunciation = (body: {
  target_word: string;
  spoken_text: string;
  phonetic?: string | null;
  attempt_number?: number;
}) => api.post<PronunciationCheckResponse>("/wordlists/ai-pronunciation-check", body).then((r) => r.data);

export interface SentenceIssueItem {
  wrong: string;
  fix: string;
  reason: string;
}

export interface SentenceCheckResponse {
  is_correct: boolean;
  used_target_word: boolean;
  score: number;
  error_type: "none" | "grammar" | "word" | "both" | string;
  feedback: string;
  grammar_notes: string;
  spelling_notes: string;
  grammar_issues: SentenceIssueItem[];
  word_issues: SentenceIssueItem[];
  improved_sentence: string;
  mistake_summary?: string | null;
}

export const checkVocabSentence = (body: {
  target_word: string;
  uzbek_meaning?: string | null;
  definition?: string | null;
  sentence: string;
}) => api.post<SentenceCheckResponse>("/wordlists/ai-sentence-check", body).then((r) => r.data);


// --- 500-Star Checkmark Shop (7-Day Duration) ---
export interface CheckmarkStatusOut {
  total_stars: number;
  cost: number;
  duration_days: number;
  is_active: boolean;
  expires_at?: string | null;
  days_remaining: number;
  stars_needed: number;
  progress_percent: number;
  can_redeem: boolean;
}

export const getCheckmarkStatus = () =>
  cachedGet<CheckmarkStatusOut>("/gamification/checkmark-status", undefined, 30_000);

export const redeemCheckmark = () =>
  api.post<CheckmarkStatusOut>("/gamification/redeem-checkmark").then((r) => {
    apiCache.invalidate("/gamification");
    apiCache.invalidate("/dashboard");
    return r.data;
  });

// --- Assignment Auto-Grade & Competitive Leaderboard ---
export interface AssignmentLeaderboardEntry {
  rank: number;
  student_name: string;
  score: number | null;
  correct_count: number | null;
  total_questions: number;
  accuracy_percent: number | null;
  submitted_at: string | null;
  is_current_user: boolean;
}

export interface AssignmentAutoGradeItem {
  number: number;
  question_id: string;
  prompt: string;
  student_answer: string;
  expected_answer: string | null;
  is_correct: boolean | null;
}

export interface AssignmentAutoGradeResult {
  has_answer_key: boolean;
  correct_count: number;
  incorrect_count: number;
  total_questions: number;
  graded_questions: number;
  score_percent: number | null;
  items: AssignmentAutoGradeItem[];
  teacher_score?: number | null;
  teacher_feedback?: string | null;
  pending_grading?: boolean;
}

export interface AssignmentLeaderboardOut {
  assignment_id: string;
  assignment_title: string;
  has_answer_key: boolean;
  total_participants: number;
  entries: AssignmentLeaderboardEntry[];
  my_result: AssignmentAutoGradeResult | null;
}

export const getAssignmentLeaderboard = (assignmentId: string) =>
  api
    .get<AssignmentLeaderboardOut>(`/assignments/${assignmentId}/leaderboard`)
    .then((r) => r.data);
