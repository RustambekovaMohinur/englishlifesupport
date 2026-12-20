import { Suspense, lazy } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { Toaster } from "react-hot-toast";
import { AuthProvider, useAuth } from "@/hooks/useAuth";
import ProtectedRoute from "@/components/ProtectedRoute";
import AdminProtectedRoute from "@/components/AdminProtectedRoute";
import { PageLoadingFallback } from "@/components/common/PageLoadingFallback";
import { ErrorBoundary } from "@/components/common/ErrorBoundary";

// Eager layouts for instant shell rendering
import TeacherLayout from "@/layouts/TeacherLayout";
import StudentLayout from "@/layouts/StudentLayout";

// Lazy-loaded auth pages
const LoginPage = lazy(() => import("@/pages/Login"));
const RegisterPage = lazy(() => import("@/pages/Register"));

// Lazy-loaded teacher pages
const TeacherDashboardPage = lazy(() => import("@/pages/teacher/Dashboard"));
const StudentsPage = lazy(() => import("@/pages/teacher/Students"));
const GroupsPage = lazy(() => import("@/pages/teacher/Groups"));
const GroupDetailPage = lazy(() => import("@/pages/teacher/GroupDetail"));
const AssignmentsPage = lazy(() => import("@/pages/teacher/Assignments"));
const SubmissionsPage = lazy(() => import("@/pages/teacher/Submissions"));
const TeacherProfilePage = lazy(() => import("@/pages/teacher/Profile"));
const TeacherWordlistsPage = lazy(() => import("@/pages/teacher/Wordlists"));
const TeacherCurriculumPage = lazy(() => import("@/pages/teacher/Curriculum"));
const TeacherCompletionHubPage = lazy(() => import("@/pages/teacher/CompletionHub"));
const TeacherFeedbacksPage = lazy(() => import("@/pages/teacher/Feedbacks"));
const AdminLoginPage = lazy(() => import("@/pages/admin/Login"));
const AdminDashboardPage = lazy(() => import("@/pages/admin/Dashboard"));
const AdminTeachersPortalPage = lazy(() => import("@/pages/admin/Teachers"));

// Lazy-loaded student pages
const StudentDashboardPage = lazy(() => import("@/pages/student/Dashboard"));
const StudentAssignmentsPage = lazy(() => import("@/pages/student/Assignments"));
const StudentAssignmentSubmitPage = lazy(() => import("@/pages/student/AssignmentSubmit"));
const StudentWordlistsPage = lazy(() => import("@/pages/student/Wordlists"));
const StudentSubmissionsPage = lazy(() => import("@/pages/student/Submissions"));
const StudentResultsPage = lazy(() => import("@/pages/student/Results"));
const StudentProgressPage = lazy(() => import("@/pages/student/Progress"));
const BillingPage = lazy(() => import("@/pages/student/Billing"));
const ChatHubPage = lazy(() => import("@/pages/student/ChatHub"));
const SocialHubPage = lazy(() => import("@/pages/student/SocialHub"));
const StudentProfilePage = lazy(() => import("@/pages/student/Profile"));
const StudentPastDeadlinesPage = lazy(() => import("@/pages/student/PastDeadlines"));
const StudentMistakeBankPage = lazy(() => import("@/pages/student/MistakeBank"));
const StudentFeedbackPage = lazy(() => import("@/pages/student/Feedback"));
const StudentWritingChallengePage = lazy(() => import("@/pages/student/WritingChallenge"));
const StudentMocksPage = lazy(() => import("@/pages/student/Mocks"));
const StudentOptionalListeningHubPage = lazy(() => import("@/pages/student/OptionalListeningHub"));
const TeacherOptionalListeningStudioPage = lazy(() => import("@/pages/teacher/OptionalListeningStudio"));
const StudentListeningReadingPage = lazy(() => import("@/pages/student/ListeningReading"));
const StudentListeningReadingWorkspacePage = lazy(() => import("@/pages/student/ListeningReadingWorkspace"));
const ParentPortalPage = lazy(() => import("@/pages/student/ParentPortal"));

function RootRedirect() {
  const { user, isLoading } = useAuth();
  if (isLoading) return null;
  if (!user) return <Navigate to="/login" replace />;
  if (user.username === "admin2010" || user.role === "admin") {
    return <Navigate to="/admin/dashboard" replace />;
  }
  return <Navigate to={user.role === "teacher" ? "/teacher" : "/student"} replace />;
}

export default function App() {
  return (
    <AuthProvider>
      <div className="w-full max-w-full overflow-x-clip min-h-screen">
        <Toaster position="top-right" toastOptions={{ duration: 3500 }} />
        <ErrorBoundary onReset={() => window.location.reload()}>
          <Suspense fallback={<PageLoadingFallback />}>
            <Routes>
          <Route path="/" element={<RootRedirect />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />

          {/* Dedicated Master Super Admin Portal (admin2010 / admin17) */}
          <Route path="/admin/login" element={<AdminLoginPage />} />
          <Route element={<AdminProtectedRoute />}>
            <Route path="/admin" element={<Navigate to="/admin/dashboard" replace />} />
            <Route path="/admin/dashboard" element={<AdminDashboardPage />} />
            <Route path="/admin/teachers" element={<AdminTeachersPortalPage />} />
          </Route>

          <Route element={<ProtectedRoute allowedRole="teacher" />}>
            <Route path="/teacher" element={<TeacherLayout />}>
              <Route index element={<TeacherDashboardPage />} />
              <Route path="students" element={<StudentsPage />} />
              <Route path="groups" element={<GroupsPage />} />
              <Route path="groups/:groupId" element={<GroupDetailPage />} />
              <Route path="assignments" element={<AssignmentsPage />} />
              <Route path="listening-reading" element={<TeacherCompletionHubPage section="listening-reading" />} />
          <Route path="optional-listening" element={<TeacherOptionalListeningStudioPage />} />
              <Route path="mocks" element={<TeacherCompletionHubPage section="mocks" />} />
              <Route path="challenges" element={<TeacherCompletionHubPage section="challenges" />} />
              <Route path="completion-hub" element={<TeacherCompletionHubPage />} />
              <Route path="feedbacks" element={<TeacherFeedbacksPage />} />
              <Route path="curriculum" element={<TeacherCurriculumPage />} />
              <Route path="wordlists" element={<TeacherWordlistsPage />} />
              <Route path="submissions" element={<SubmissionsPage />} />
              <Route path="profile" element={<TeacherProfilePage />} />
            </Route>
          </Route>

          <Route element={<ProtectedRoute allowedRole="student" />}>
            <Route path="/student" element={<StudentLayout />}>
              <Route index element={<StudentDashboardPage />} />
              <Route path="assignments" element={<StudentAssignmentsPage />} />
              <Route path="listening-reading" element={<StudentListeningReadingPage />} />
          <Route path="optional-listening" element={<StudentOptionalListeningHubPage />} />
              <Route path="listening-reading/:assignmentId" element={<StudentListeningReadingWorkspacePage />} />
              <Route path="mocks" element={<StudentMocksPage />} />
              <Route path="past-deadlines" element={<StudentPastDeadlinesPage />} />
              <Route path="assignments/:assignmentId/submit" element={<StudentAssignmentSubmitPage />} />
              <Route path="vocabulary" element={<StudentWordlistsPage />} />
              <Route path="mistakes" element={<StudentMistakeBankPage />} />
              <Route path="writing-challenge" element={<StudentWritingChallengePage />} />
              <Route path="feedback" element={<StudentFeedbackPage />} />
              <Route path="submissions" element={<StudentSubmissionsPage />} />
              <Route path="results" element={<StudentResultsPage />} />
              <Route path="leaderboard" element={<StudentDashboardPage />} />
              <Route path="progress" element={<StudentProgressPage />} />
              <Route path="billing" element={<Navigate to="/student/profile" replace />} />
            <Route path="chat" element={<ChatHubPage />} />
            <Route path="social" element={<SocialHubPage />} />
            <Route path="profile" element={<StudentProfilePage />} />
              <Route path="parent-portal" element={<ParentPortalPage />} />
            </Route>
          </Route>

          <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </ErrorBoundary>
      </div>
    </AuthProvider>
  );
}
