import React, { useEffect, useState } from "react";
import {
  Headphones,
  Plus,
  Trash2,
  Trophy,
  Activity,
  FileUp,
  Loader2,
  Lock,
  Filter,
  Sparkles,
  Video,
  Music,
  CheckCircle2,
} from "lucide-react";
import toast from "react-hot-toast";
import {
  PRACTICE_BUCKETS,
  PracticeBucket,
  OptionalTestSummary,
  TeacherActivityItem,
  ListeningLeaderboardItem,
  PracticePassage,
  PracticeQuestion,
  AnswerKeyEntry,
  QuestionType,
  aiImportPracticeTest,
  listOptionalTests,
  createOptionalTest,
  deleteOptionalTest,
  getTeacherPracticeActivity,
  getListeningLeaderboard,
} from "@/services/practiceHubService";
import { listGroups, listStudents } from "@/services/lmsService";
import { Group, StudentListItem } from "@/types";

export default function TeacherOptionalListeningStudioPage() {
  const [tab, setTab] = useState<"tests" | "activity" | "leaderboard">("tests");
  const [tests, setTests] = useState<OptionalTestSummary[]>([]);
  const [loadingTests, setLoadingTests] = useState(true);
  const [groups, setGroups] = useState<Group[]>([]);
  const [students, setStudents] = useState<StudentListItem[]>([]);

  // Create / AI Test Studio form state
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState("");
  const [bucket, setBucket] = useState<PracticeBucket>("part_1");
  const [skillType, setSkillType] = useState<"listening" | "reading">("listening");
  const [totalQuestions, setTotalQuestions] = useState(10);
  const [instructions, setInstructions] = useState("");
  const [audioLockEnabled, setAudioLockEnabled] = useState(true);
  const [htmlFile, setHtmlFile] = useState<File | null>(null);
  const [rawMaterial, setRawMaterial] = useState("");
  const [rawAnswerKey, setRawAnswerKey] = useState("");
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [audioUrl, setAudioUrl] = useState("");
  const [extractedAudioPath, setExtractedAudioPath] = useState<string | null>(null);
  const [extractedAudioName, setExtractedAudioName] = useState<string | null>(null);
  const [embeddedAudioBytes, setEmbeddedAudioBytes] = useState<number>(0);
  const [explanationVideoFile, setExplanationVideoFile] = useState<File | null>(null);
  const [explanationVideoUrl, setExplanationVideoUrl] = useState("");
  const [extracting, setExtracting] = useState(false);
  const [passages, setPassages] = useState<PracticePassage[]>([]);
  const [questions, setQuestions] = useState<PracticeQuestion[]>([]);
  const [answerKey, setAnswerKey] = useState<Record<string, AnswerKeyEntry>>({});
  const [aiWarnings, setAiWarnings] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);

  // Teacher Activity filters
  const [actGroupId, setActGroupId] = useState("");
  const [actBucket, setActBucket] = useState("all");
  const [actStudentId, setActStudentId] = useState("");
  const [actTestId, setActTestId] = useState("");
  const [actAttemptType, setActAttemptType] = useState<"all" | "first_try" | "redo">("all");
  const [activity, setActivity] = useState<TeacherActivityItem[]>([]);
  const [loadingActivity, setLoadingActivity] = useState(false);

  // Leaderboard state
  const [lbGroupId, setLbGroupId] = useState("");
  const [lbBucket, setLbBucket] = useState("all");
  const [leaderboard, setLeaderboard] = useState<ListeningLeaderboardItem[]>([]);
  const [loadingLb, setLoadingLb] = useState(false);

  const loadTests = async () => {
    setLoadingTests(true);
    try {
      const data = await listOptionalTests();
      setTests(data || []);
    } catch {
      toast.error("Failed to load optional practice tests.");
    } finally {
      setLoadingTests(false);
    }
  };

  const loadActivity = async () => {
    setLoadingActivity(true);
    try {
      const res = await getTeacherPracticeActivity({
        group_id: actGroupId || undefined,
        bucket: actBucket !== "all" ? actBucket : undefined,
        student_id: actStudentId || undefined,
        test_id: actTestId || undefined,
        attempt_type: actAttemptType,
      });
      setActivity(res.items || []);
    } catch {
      toast.error("Failed to load practice activity.");
    } finally {
      setLoadingActivity(false);
    }
  };

  const loadLeaderboard = async () => {
    setLoadingLb(true);
    try {
      const res = await getListeningLeaderboard({
        group_id: lbGroupId || undefined,
        bucket: lbBucket !== "all" ? lbBucket : undefined,
      });
      setLeaderboard(res.items || []);
    } catch {
      toast.error("Failed to load leaderboard.");
    } finally {
      setLoadingLb(false);
    }
  };

  useEffect(() => {
    loadTests();
    listGroups(false).then(setGroups).catch(() => {});
    listStudents({ page: 1, page_size: 500 })
      .then((res) => setStudents(res.items || []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (tab === "activity") loadActivity();
  }, [tab, actGroupId, actBucket, actStudentId, actTestId, actAttemptType]);

  useEffect(() => {
    if (tab === "leaderboard") loadLeaderboard();
  }, [tab, lbGroupId, lbBucket]);

  const handleAiExtract = async () => {
    if (!htmlFile && !rawMaterial.trim() && !rawAnswerKey.trim()) {
      toast.error("Upload a worksheet (.html/.txt), paste material, or paste an Answer Key first.");
      return;
    }
    setExtracting(true);
    setAiWarnings([]);
    try {
      const fd = new FormData();
      fd.append("skill_type", skillType);
      fd.append("bucket", bucket);
      if (rawMaterial.trim()) fd.append("raw_material", rawMaterial.trim());
      if (rawAnswerKey.trim()) fd.append("raw_answer_key", rawAnswerKey.trim());
      if (htmlFile) fd.append("file", htmlFile);

      const draft = await aiImportPracticeTest(fd);
      if (draft.title && !title.trim()) setTitle(draft.title);
      if (draft.skill_type === "reading" || draft.skill_type === "listening") {
        setSkillType(draft.skill_type);
      }
      if (draft.instructions && !instructions.trim()) {
        setInstructions(draft.instructions);
      }
      setPassages(draft.passages || []);
      setQuestions(draft.questions || []);
      setAnswerKey(draft.answer_key || {});
      if (draft.questions?.length) setTotalQuestions(draft.questions.length);
      if (draft.embedded_audio_detected) {
        setExtractedAudioPath(draft.extracted_audio_path || null);
        setExtractedAudioName(draft.extracted_audio_name || null);
        setEmbeddedAudioBytes(draft.embedded_audio_size_bytes || 0);
        if (draft.embedded_audio_url && !audioUrl.trim()) {
          setAudioUrl(draft.embedded_audio_url);
        }
      } else {
        setExtractedAudioPath(null);
        setExtractedAudioName(null);
        setEmbeddedAudioBytes(0);
      }
      setAiWarnings(draft.warnings || []);
      const audioNote = draft.embedded_audio_detected ? " + embedded audio preserved!" : "";
      toast.success(
        draft.ai_used
          ? `AI generated ${draft.questions.length} structured questions${audioNote} Review & publish below.`
          : `Parsed ${draft.questions.length} questions${audioNote} Review & edit below before publishing.`
      );
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "AI extraction failed.");
    } finally {
      setExtracting(false);
    }
  };

  const handleAddEmptyQuestion = () => {
    const nextNum = questions.length > 0 ? Math.max(...questions.map((q) => q.number)) + 1 : 1;
    const partLabel = skillType === "reading" ? "Passage 1" : bucket.replace("_", " ").replace(/\b\w/g, (c) => c.toUpperCase());
    setQuestions((prev) => [
      ...prev,
      {
        id: `q_${nextNum}`,
        number: nextNum,
        part: partLabel,
        type: "gap_fill",
        prompt: `Question ${nextNum}: _____`,
        options: [],
        group_instruction: "",
        word_limit: "",
      },
    ]);
    setAnswerKey((prev) => ({
      ...prev,
      [String(nextNum)]: prev[String(nextNum)] || { accepted: [""], proof_hint: "" },
    }));
    setTotalQuestions(questions.length + 1);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      toast.error("Please enter a test title.");
      return;
    }
    if (questions.length === 0 && !htmlFile && !rawMaterial.trim()) {
      toast.error("Extract or add structured questions, or attach worksheet material.");
      return;
    }
    setCreating(true);
    try {
      const fd = new FormData();
      fd.append("title", title.trim());
      fd.append("bucket", bucket);
      fd.append("skill_type", skillType);
      fd.append("total_questions", String(questions.length > 0 ? questions.length : totalQuestions));
      fd.append("instructions", instructions.trim());
      fd.append("audio_lock_enabled", String(audioLockEnabled));
      if (passages.length > 0) fd.append("passages_json", JSON.stringify(passages));
      if (questions.length > 0) fd.append("questions_json", JSON.stringify(questions));
      if (Object.keys(answerKey).length > 0) {
        fd.append("answer_key_json", JSON.stringify(answerKey));
      } else if (rawAnswerKey.trim()) {
        fd.append("raw_answer_key", rawAnswerKey.trim());
      }
      if (htmlFile) fd.append("file", htmlFile);
      else if (rawMaterial.trim() && questions.length === 0) fd.append("html_content", rawMaterial.trim());
      if (audioFile) fd.append("audio_file", audioFile);
      else if (extractedAudioPath) {
        fd.append("extracted_audio_path", extractedAudioPath);
        if (extractedAudioName) fd.append("extracted_audio_name", extractedAudioName);
      }
      if (audioUrl.trim()) fd.append("audio_url", audioUrl.trim());
      if (explanationVideoFile) fd.append("explanation_video_file", explanationVideoFile);
      if (explanationVideoUrl.trim()) fd.append("explanation_video_url", explanationVideoUrl.trim());

      await createOptionalTest(fd);
      toast.success("Interactive test published to ALL students!");
      setTitle("");
      setInstructions("");
      setHtmlFile(null);
      setRawMaterial("");
      setRawAnswerKey("");
      setAudioFile(null);
      setAudioUrl("");
      setExtractedAudioPath(null);
      setExtractedAudioName(null);
      setEmbeddedAudioBytes(0);
      setExplanationVideoFile(null);
      setExplanationVideoUrl("");
      setPassages([]);
      setQuestions([]);
      setAnswerKey({});
      setAiWarnings([]);
      setShowForm(false);
      loadTests();
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Failed to publish test.");
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (t: OptionalTestSummary) => {
    if (!window.confirm(`Remove "${t.title}" from the Optional Practice Hub? Past student attempts stay preserved.`)) {
      return;
    }
    try {
      await deleteOptionalTest(t.id);
      setTests((prev) => prev.filter((x) => x.id !== t.id));
      toast.success("Removed from Optional Practice Hub.");
    } catch {
      toast.error("Failed to remove test.");
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-5 pb-10 overflow-x-hidden">
      {/* Header */}
      <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 sm:p-6 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-[#1F242B]">
            Optional Listening Practice Hub
          </h1>
          <p className="text-xs sm:text-sm text-[#5A626A] mt-0.5">
            Upload interactive .html worksheets into Part 1–4 or Full buckets, track 1st-try vs. Re-do activity, and monitor the Public Leaderboard — completely isolated from mandatory Assignments.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setTab("tests");
            setShowForm((v) => !v);
          }}
          className="min-h-[44px] px-4 py-2 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>{showForm ? "Close Upload Form" : "Upload .html Test"}</span>
        </button>
      </div>

      {/* Mode Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 p-1.5 rounded-2xl bg-[#EFEAE0] border border-[#E5DEC9]">
        {[
          { id: "tests" as const, label: `5-Bucket Library (${tests.length})`, icon: Headphones },
          { id: "activity" as const, label: "Student Activity & Re-dos", icon: Activity },
          { id: "leaderboard" as const, label: "Public Leaderboard", icon: Trophy },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`min-h-[42px] px-4 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition ${
                active ? "bg-[#D97736] text-white shadow-xs" : "text-[#1F242B] hover:bg-[#FFFFFF]/80"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* Teacher AI Test Studio Form */}
      {showForm && (
        <form
          onSubmit={handleCreate}
          className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-5 space-y-5 shadow-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#E5DEC9]">
            <div>
              <h2 className="text-sm sm:text-base font-bold text-[#1F242B] flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[#D97736]" />
                <span>AI Test Studio — Reading &amp; Listening Publisher</span>
              </h2>
              <p className="text-xs text-[#5A626A] mt-0.5">
                Published globally to <strong>All Students</strong>. Raw files &amp; answer keys stay strictly server-side.
              </p>
            </div>
            <span className="px-2.5 py-1 rounded-full bg-[#EEF5F0] border border-[#C5DBCC] text-[11px] font-bold text-[#3F7A5E]">
              Global Catalog (All Levels)
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="sm:col-span-2">
              <label className="label">Test Title *</label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Cambridge 18 Test 2 — Reading Passage 1"
                className="input"
              />
            </div>
            <div>
              <label className="label">Skill Type *</label>
              <select
                value={skillType}
                onChange={(e) => setSkillType(e.target.value as "listening" | "reading")}
                className="input"
              >
                <option value="listening">Listening (Leaderboard Eligible)</option>
                <option value="reading">Reading (Split-Screen Runner)</option>
              </select>
            </div>
            <div>
              <label className="label">Part / Bucket *</label>
              <select
                value={bucket}
                onChange={(e) => {
                  const val = e.target.value as PracticeBucket;
                  setBucket(val);
                  if (questions.length === 0) setTotalQuestions(val === "full" ? 40 : 10);
                }}
                className="input"
              >
                {PRACTICE_BUCKETS.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Step 1: Source Material + Authoritative Answer Key */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 p-4 rounded-xl bg-[#F7F4EE] border border-[#E5DEC9]">
            <div className="space-y-2.5">
              <label className="label">1. Test File / Material (.html, .txt, .md, .pdf upload or paste text)</label>
              <label className="min-h-[42px] px-3.5 py-2 rounded-xl border border-dashed border-[#D97736]/50 bg-[#FFFFFF] hover:bg-[#FDF1E8] flex items-center gap-2 cursor-pointer text-xs font-semibold text-[#1F242B]">
                <FileUp className="w-4 h-4 text-[#D97736]" />
                <span className="truncate">{htmlFile ? htmlFile.name : "Upload .html / .txt / .md / .pdf test file..."}</span>
                <input
                  type="file"
                  accept=".html,.htm,.txt,.md,.pdf,text/html,text/plain,text/markdown,application/pdf"
                  className="hidden"
                  onChange={(e) => setHtmlFile(e.target.files?.[0] || null)}
                />
              </label>
              <textarea
                rows={4}
                value={rawMaterial}
                onChange={(e) => setRawMaterial(e.target.value)}
                placeholder="Or paste reading passage & questions here for Gemini AI extraction..."
                className="w-full p-3 rounded-xl border border-[#E5DEC9] bg-[#FFFFFF] text-xs text-[#1F242B] focus:outline-none focus:ring-2 focus:ring-[#D97736]"
              />
            </div>

            <div className="space-y-2.5">
              <label className="label">2. Authoritative Answer Key + Optional Proof Hints (Server-Only)</label>
              <textarea
                rows={6}
                value={rawAnswerKey}
                onChange={(e) => setRawAnswerKey(e.target.value)}
                placeholder={"1. library / bookshop | Para B, line 3\n2. TRUE | Paragraph A states...\n3. NOT GIVEN | No cost mentioned\n4. B | 01:42 speaker corrects date"}
                className="w-full p-3 rounded-xl border border-[#E5DEC9] bg-[#FFFFFF] text-xs font-mono text-[#1F242B] focus:outline-none focus:ring-2 focus:ring-[#D97736]"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-[#5A626A]">
                  Use <code>/</code> for alternative answers and <code>|</code> for proof hints.
                </span>
                <button
                  type="button"
                  disabled={extracting}
                  onClick={handleAiExtract}
                  className="min-h-[38px] px-4 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs font-bold inline-flex items-center gap-1.5 transition disabled:opacity-50"
                >
                  {extracting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                  <span>{extracting ? "Generating..." : "Generate with AI"}</span>
                </button>
              </div>
            </div>
          </div>

          {/* Optional Audio Track (for Listening) & Explanation Video */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="p-3.5 rounded-xl border border-[#E5DEC9] bg-[#FFFFFF] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#1F242B] inline-flex items-center gap-1.5">
                  <Music className="w-4 h-4 text-[#D97736]" />
                  Listening Audio Track (Optional Override)
                </span>
                <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-[#3F7A5E] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={audioLockEnabled}
                    onChange={(e) => setAudioLockEnabled(e.target.checked)}
                    className="rounded border-[#E5DEC9] text-[#D97736]"
                  />
                  <Lock className="w-3 h-3" />
                  <span>Exam Audio Lock</span>
                </label>
              </div>
              {extractedAudioPath && !audioFile && (
                <div className="px-3 py-2 rounded-lg bg-[#EEF5F0] border border-[#C5DBCC] text-[11px] font-bold text-[#3F7A5E] flex items-center justify-between gap-2">
                  <span className="truncate">
                    ✓ Embedded HTML audio preserved ({(embeddedAudioBytes / (1024 * 1024)).toFixed(2)} MB) — no manual re-upload needed
                  </span>
                </div>
              )}
              <label className="min-h-[38px] px-3 py-2 rounded-xl border border-dashed border-[#E5DEC9] bg-[#F7F4EE] flex items-center gap-2 cursor-pointer text-xs font-semibold text-[#1F242B]">
                <FileUp className="w-3.5 h-3.5 text-[#D97736]" />
                <span className="truncate">{audioFile ? audioFile.name : "Upload audio (.mp3, .m4a, .wav, .ogg)..."}</span>
                <input
                  type="file"
                  accept="audio/*,.mp3,.m4a,.wav,.ogg,.webm"
                  className="hidden"
                  onChange={(e) => setAudioFile(e.target.files?.[0] || null)}
                />
              </label>
              <input
                type="url"
                value={audioUrl}
                onChange={(e) => setAudioUrl(e.target.value)}
                placeholder="Or paste external audio URL (https://...)"
                className="input text-xs"
              />
            </div>

            <div className="p-3.5 rounded-xl border border-[#E5DEC9] bg-[#FFFFFF] space-y-2.5">
              <span className="text-xs font-bold text-[#1F242B] inline-flex items-center gap-1.5">
                <Video className="w-4 h-4 text-[#D97736]" />
                Teacher Explanation Video (Unlocked After Submit)
              </span>
              <label className="min-h-[38px] px-3 py-2 rounded-xl border border-dashed border-[#E5DEC9] bg-[#F7F4EE] flex items-center gap-2 cursor-pointer text-xs font-semibold text-[#1F242B]">
                <FileUp className="w-3.5 h-3.5 text-[#D97736]" />
                <span className="truncate">
                  {explanationVideoFile ? explanationVideoFile.name : "Upload explanation video (.mp4, .mov, .webm)..."}
                </span>
                <input
                  type="file"
                  accept="video/*,.mp4,.mov,.webm,.mkv"
                  className="hidden"
                  onChange={(e) => setExplanationVideoFile(e.target.files?.[0] || null)}
                />
              </label>
              <input
                type="url"
                value={explanationVideoUrl}
                onChange={(e) => setExplanationVideoUrl(e.target.value)}
                placeholder="Or paste YouTube / Loom / Vimeo explanation URL"
                className="input text-xs"
              />
            </div>
          </div>

          {/* Step 2: Human-in-the-Loop Structured Review Editor */}
          <div className="space-y-3 p-4 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE]/60">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-[#3F7A5E]" />
                <span className="text-xs sm:text-sm font-bold text-[#1F242B]">
                  Structured Review ({passages.length} Passage{passages.length === 1 ? "" : "s"} · {questions.length} Question{questions.length === 1 ? "" : "s"})
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setPassages((prev) => [
                      ...prev,
                      {
                        id: `p_${prev.length + 1}`,
                        label: skillType === "reading" ? `Passage ${prev.length + 1}` : `Part ${prev.length + 1}`,
                        title: "",
                        content: "",
                      },
                    ])
                  }
                  className="min-h-[34px] px-3 rounded-lg bg-[#FFFFFF] border border-[#E5DEC9] text-xs font-bold text-[#1F242B] hover:border-[#D97736]"
                >
                  + Add Passage
                </button>
                <button
                  type="button"
                  onClick={handleAddEmptyQuestion}
                  className="min-h-[34px] px-3 rounded-lg bg-[#FFFFFF] border border-[#E5DEC9] text-xs font-bold text-[#1F242B] hover:border-[#D97736]"
                >
                  + Add Question
                </button>
              </div>
            </div>

            {aiWarnings.length > 0 && (
              <div className="p-2.5 rounded-lg bg-[#FDF1E8] border border-[#D97736]/30 text-[11px] text-[#BF6326]">
                {aiWarnings.join(" ")}
              </div>
            )}

            {passages.length > 0 && (
              <div className="space-y-2">
                {passages.map((p, idx) => (
                  <div key={p.id} className="p-3 rounded-xl bg-[#FFFFFF] border border-[#E5DEC9] space-y-2">
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={p.label}
                        onChange={(e) =>
                          setPassages((prev) => prev.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x)))
                        }
                        className="input text-xs w-32"
                        placeholder="Passage 1"
                      />
                      <input
                        type="text"
                        value={p.title}
                        onChange={(e) =>
                          setPassages((prev) => prev.map((x, i) => (i === idx ? { ...x, title: e.target.value } : x)))
                        }
                        className="input text-xs flex-1"
                        placeholder="Passage / Section Title"
                      />
                      <button
                        type="button"
                        onClick={() => setPassages((prev) => prev.filter((_, i) => i !== idx))}
                        className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <textarea
                      rows={3}
                      value={p.content}
                      onChange={(e) =>
                        setPassages((prev) => prev.map((x, i) => (i === idx ? { ...x, content: e.target.value } : x)))
                      }
                      placeholder="Clean passage text (never raw HTML)..."
                      className="w-full p-2.5 rounded-lg border border-[#E5DEC9] bg-[#F7F4EE] text-xs text-[#1F242B]"
                    />
                  </div>
                ))}
              </div>
            )}

            {questions.length > 0 && (
              <div className="space-y-2 max-h-[340px] overflow-y-auto pr-1">
                {questions.map((q, idx) => {
                  const keyStr = String(q.number);
                  const kEntry = answerKey[keyStr] || { accepted: [""], proof_hint: "" };
                  return (
                    <div key={q.id + idx} className="p-3 rounded-xl bg-[#FFFFFF] border border-[#E5DEC9] space-y-2">
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                        <span className="sm:col-span-1 text-xs font-mono font-bold text-[#D97736]">
                          Q{q.number}
                        </span>
                        <select
                          value={q.type}
                          onChange={(e) => {
                            const nextType = e.target.value as QuestionType;
                            setQuestions((prev) =>
                              prev.map((x, i) =>
                                i === idx
                                  ? {
                                      ...x,
                                      type: nextType,
                                      options:
                                        nextType === "tfng"
                                          ? ["TRUE", "FALSE", "NOT GIVEN"]
                                          : nextType === "ynng"
                                            ? ["YES", "NO", "NOT GIVEN"]
                                            : nextType === "mcq" && x.options.length === 0
                                              ? ["A", "B", "C", "D"]
                                              : x.options,
                                    }
                                  : x
                              )
                            );
                          }}
                          className="sm:col-span-2 input text-xs py-1.5"
                        >
                          <option value="gap_fill">Gap Fill</option>
                          <option value="tfng">T/F/NG</option>
                          <option value="ynng">Y/N/NG</option>
                          <option value="mcq">MCQ</option>
                          <option value="matching">Matching</option>
                        </select>
                        <input
                          type="text"
                          value={q.part}
                          onChange={(e) =>
                            setQuestions((prev) => prev.map((x, i) => (i === idx ? { ...x, part: e.target.value } : x)))
                          }
                          className="sm:col-span-2 input text-xs py-1.5"
                          placeholder="Part 1"
                        />
                        <input
                          type="text"
                          value={q.prompt}
                          onChange={(e) =>
                            setQuestions((prev) => prev.map((x, i) => (i === idx ? { ...x, prompt: e.target.value } : x)))
                          }
                          className="sm:col-span-6 input text-xs py-1.5"
                          placeholder="Question prompt..."
                        />
                        <button
                          type="button"
                          onClick={() => setQuestions((prev) => prev.filter((_, i) => i !== idx))}
                          className="sm:col-span-1 p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg justify-self-end"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          type="text"
                          value={(kEntry.accepted || []).join(" / ")}
                          onChange={(e) => {
                            const acc = e.target.value
                              .split("/")
                              .map((s) => s.trim())
                              .filter(Boolean);
                            setAnswerKey((prev) => ({
                              ...prev,
                              [keyStr]: { accepted: acc, proof_hint: kEntry.proof_hint || "" },
                            }));
                          }}
                          className="input text-xs py-1.5 font-mono"
                          placeholder="Answer Key (e.g., library / bookshop)"
                        />
                        <input
                          type="text"
                          value={kEntry.proof_hint || ""}
                          onChange={(e) =>
                            setAnswerKey((prev) => ({
                              ...prev,
                              [keyStr]: { accepted: kEntry.accepted || [], proof_hint: e.target.value },
                            }))
                          }
                          className="input text-xs py-1.5"
                          placeholder="Proof / Passage / Timestamp Hint (for AI Mistake Analysis)"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div>
            <label className="label">Instructions for Students (Optional)</label>
            <input
              type="text"
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="e.g., Write ONE WORD AND/OR A NUMBER for each answer."
              className="input"
            />
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="min-h-[40px] px-4 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] text-xs font-bold text-[#1F242B]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="min-h-[42px] px-5 rounded-xl bg-[#D97736] hover:bg-[#BF6326] text-white text-xs sm:text-sm font-bold inline-flex items-center gap-1.5"
            >
              {creating && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>Publish to All Students</span>
            </button>
          </div>
        </form>
      )}

      {/* TAB 1: 5-BUCKET LIBRARY */}
      {tab === "tests" && (
        <div className="space-y-4">
          {loadingTests ? (
            <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-12 flex items-center justify-center gap-2 text-xs text-[#5A626A]">
              <Loader2 className="w-5 h-5 animate-spin text-[#D97736]" />
              <span>Loading 5-bucket library...</span>
            </div>
          ) : (
            PRACTICE_BUCKETS.map((b) => {
              const bucketItems = tests.filter((t) => t.bucket === b.id);
              return (
                <div
                  key={b.id}
                  className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 sm:p-5 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold text-[#1F242B] flex items-center gap-2">
                      <span className="px-2.5 py-0.5 rounded-full bg-[#FDF1E8] text-[#BF6326] border border-[#E5DEC9] text-xs">
                        {b.label}
                      </span>
                      <span className="text-xs font-normal text-[#5A626A]">
                        {bucketItems.length} {bucketItems.length === 1 ? "test" : "tests"}
                      </span>
                    </h3>
                  </div>

                  {bucketItems.length === 0 ? (
                    <p className="text-xs text-[#5A626A] italic">No tests in {b.label} yet.</p>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      {bucketItems.map((t) => (
                        <div
                          key={t.id}
                          className="rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] p-3.5 flex items-start justify-between gap-2"
                        >
                          <div className="min-w-0 space-y-1.5">
                            <p className="text-xs sm:text-sm font-bold text-[#1F242B] truncate">{t.title}</p>
                            <p className="text-[11px] text-[#5A626A]">
                              {t.group_name} · {t.total_questions} Qs
                            </p>
                            <button
                              type="button"
                              onClick={() => {
                                setActTestId(t.id);
                                setActBucket("all");
                                setTab("activity");
                              }}
                              className="inline-flex items-center gap-1 text-[11px] font-bold text-[#3F7A5E] hover:text-[#D97736] transition"
                            >
                              <span>{t.unique_students_completed || 0} students completed →</span>
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleDelete(t)}
                            className="p-1.5 rounded-lg text-[#5A626A] hover:text-rose-600 hover:bg-rose-50 transition shrink-0"
                            title="Remove test"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* TAB 2: SCOPED TEACHER ACTIVITY */}
      {tab === "activity" && (
        <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Filter className="w-4 h-4 text-[#5A626A]" />
            <select
              value={actGroupId}
              onChange={(e) => setActGroupId(e.target.value)}
              className="min-h-[38px] px-3 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] text-xs font-semibold text-[#1F242B]"
            >
              <option value="">All Groups</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>

            <select
              value={actBucket}
              onChange={(e) => setActBucket(e.target.value)}
              className="min-h-[38px] px-3 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] text-xs font-semibold text-[#1F242B]"
            >
              <option value="all">All Buckets</option>
              {PRACTICE_BUCKETS.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </select>

            <select
              value={actStudentId}
              onChange={(e) => setActStudentId(e.target.value)}
              className="min-h-[38px] px-3 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] text-xs font-semibold text-[#1F242B] max-w-[200px]"
            >
              <option value="">All Students</option>
              {students.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.full_name}
                </option>
              ))}
            </select>

            <select
              value={actAttemptType}
              onChange={(e) => setActAttemptType(e.target.value as "all" | "first_try" | "redo")}
              className="min-h-[38px] px-3 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] text-xs font-semibold text-[#1F242B]"
            >
              <option value="all">All Attempts</option>
              <option value="first_try">1st Try Only</option>
              <option value="redo">Re-do Only</option>
            </select>

            {actTestId && (
              <button
                type="button"
                onClick={() => setActTestId("")}
                className="min-h-[38px] px-3 rounded-xl bg-[#FDF1E8] border border-[#D97736]/40 text-xs font-bold text-[#BF6326] hover:bg-[#EFEAE0] transition"
              >
                Filtered: {tests.find((t) => t.id === actTestId)?.title || "Selected Test"} ✕
              </button>
            )}
          </div>

          {loadingActivity ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-[#5A626A]">
              <Loader2 className="w-4 h-4 animate-spin text-[#D97736]" />
              <span>Loading student practice activity...</span>
            </div>
          ) : activity.length === 0 ? (
            <div className="py-10 text-center text-xs text-[#5A626A] bg-[#F7F4EE] rounded-xl border border-[#E5DEC9]">
              No practice attempts match the selected filters yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs sm:text-sm">
                <thead>
                  <tr className="border-b border-[#E5DEC9] text-left text-[11px] uppercase tracking-wider text-[#5A626A] bg-[#F7F4EE]">
                    <th className="py-2.5 px-3 font-bold">Student</th>
                    <th className="py-2.5 px-3 font-bold">Group</th>
                    <th className="py-2.5 px-3 font-bold">Test &amp; Bucket</th>
                    <th className="py-2.5 px-3 font-bold">Attempt</th>
                    <th className="py-2.5 px-3 font-bold">Score</th>
                    <th className="py-2.5 px-3 font-bold">Stars</th>
                    <th className="py-2.5 px-3 font-bold">Completed</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5DEC9]">
                  {activity.map((row) => (
                    <tr key={row.id} className="hover:bg-[#F7F4EE]/60">
                      <td className="py-2.5 px-3 font-bold text-[#1F242B]">
                        <span className="inline-flex items-center gap-1">
                          {row.active_nameplate_sticker && <span>{row.active_nameplate_sticker}</span>}
                          <span>{row.student_name}</span>
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-[#5A626A]">{row.group_name}</td>
                      <td className="py-2.5 px-3">
                        <span className="font-semibold text-[#1F242B]">{row.test_title}</span>
                        <span className="ml-1.5 px-1.5 py-0.5 rounded bg-[#FDF1E8] text-[#BF6326] text-[10px] font-bold">
                          {row.bucket_label}
                        </span>
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                            row.is_redo
                              ? "bg-[#FDF1E8] text-[#BF6326] border-[#E5DEC9]"
                              : "bg-[#EEF5F0] text-[#3F7A5E] border-[#C5DBCC]"
                          }`}
                        >
                          {row.attempt_label}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-mono font-bold text-[#1F242B]">
                        {row.correct_answers}/{row.total_questions} ({row.score_percentage}%)
                      </td>
                      <td className="py-2.5 px-3 font-mono font-bold text-[#D97736]">
                        {row.stars_awarded > 0 ? `+${row.stars_awarded} ⭐` : "—"}
                      </td>
                      <td className="py-2.5 px-3 text-[#5A626A] whitespace-nowrap">
                        {new Date(row.completed_at).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: PUBLIC LEADERBOARD */}
      {tab === "leaderboard" && (
        <div className="rounded-2xl border border-[#E5DEC9] bg-[#FFFFFF] p-4 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-bold text-[#1F242B] flex items-center gap-2">
              <Trophy className="w-4 h-4 text-[#D97736]" />
              <span>Public Listening Leaderboard</span>
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={lbGroupId}
                onChange={(e) => setLbGroupId(e.target.value)}
                className="min-h-[38px] px-3 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] text-xs font-semibold text-[#1F242B]"
              >
                <option value="">All Groups</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
              <select
                value={lbBucket}
                onChange={(e) => setLbBucket(e.target.value)}
                className="min-h-[38px] px-3 rounded-xl border border-[#E5DEC9] bg-[#F7F4EE] text-xs font-semibold text-[#1F242B]"
              >
                <option value="all">All Buckets</option>
                {PRACTICE_BUCKETS.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {loadingLb ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-[#5A626A]">
              <Loader2 className="w-4 h-4 animate-spin text-[#D97736]" />
              <span>Loading leaderboard...</span>
            </div>
          ) : leaderboard.length === 0 ? (
            <div className="py-10 text-center text-xs text-[#5A626A] bg-[#F7F4EE] rounded-xl border border-[#E5DEC9]">
              No completed listening tests yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-[#E5DEC9] text-left text-[11px] uppercase tracking-wider text-[#5A626A] bg-[#F7F4EE]">
                    <th className="py-2.5 px-3 font-bold">Rank</th>
                    <th className="py-2.5 px-3 font-bold">Student</th>
                    <th className="py-2.5 px-3 font-bold">Group</th>
                    <th className="py-2.5 px-3 font-bold text-center">Tests Completed</th>
                    <th className="py-2.5 px-3 font-bold text-center">Total Correct</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5DEC9]">
                  {leaderboard.map((row) => (
                    <tr key={row.student_id} className="hover:bg-[#F7F4EE]/60">
                      <td className="py-3 px-3 font-mono font-black text-[#1F242B]">#{row.rank}</td>
                      <td className="py-3 px-3 font-bold text-[#1F242B]">
                        <span className="inline-flex items-center gap-1.5">
                          {row.active_nameplate_sticker && (
                            <span title={row.active_nameplate_label || "Nameplate Sticker"}>
                              {row.active_nameplate_sticker}
                            </span>
                          )}
                          <span>{row.full_name}</span>
                        </span>
                      </td>
                      <td className="py-3 px-3 text-xs text-[#5A626A]">{row.group_name}</td>
                      <td className="py-3 px-3 text-center font-mono font-bold text-[#3F7A5E]">
                        {row.tests_completed}
                      </td>
                      <td className="py-3 px-3 text-center font-mono font-bold text-[#D97736]">
                        {row.total_correct_answers}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
