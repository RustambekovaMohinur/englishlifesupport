import { FormEvent, useEffect, useState } from "react";
import {
  BookMarked,
  Plus,
  Sparkles,
  CheckCircle2,
  Circle,
  Trash2,
  Loader2,
  ArrowRight,
  RotateCcw,
} from "lucide-react";
import toast from "react-hot-toast";
import {
  listMyMistakes,
  createStudentMistake,
  updateStudentMistake,
  deleteStudentMistake,
  generateMistakeAIPractice,
  completeMistakeAIPractice,
  StudentMistakeItem,
  MistakePracticeQuestion,
} from "@/services/lmsService";

const SKILLS = ["all", "writing", "speaking", "reading", "listening", "grammar", "vocabulary"] as const;

export default function MistakeBankPage() {
  const [mistakes, setMistakes] = useState<StudentMistakeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [skillFilter, setSkillFilter] = useState<string>("all");

  // New mistake form
  const [showAddForm, setShowAddForm] = useState(false);
  const [newSkill, setNewSkill] = useState("grammar");
  const [newTopic, setNewTopic] = useState("");
  const [newMistake, setNewMistake] = useState("");
  const [newCorrection, setNewCorrection] = useState("");
  const [newExplanation, setNewExplanation] = useState("");
  const [saving, setSaving] = useState(false);

  // AI Practice Quiz state
  const [generatingQuiz, setGeneratingQuiz] = useState(false);
  const [quizSource, setQuizSource] = useState<string | null>(null);
  const [questions, setQuestions] = useState<MistakePracticeQuestion[]>([]);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [userAnswer, setUserAnswer] = useState("");
  const [checkedCurrent, setCheckedCurrent] = useState(false);
  const [isCurrentCorrect, setIsCurrentCorrect] = useState(false);
  const [masteredIds, setMasteredIds] = useState<string[]>([]);
  const [practicedIds, setPracticedIds] = useState<string[]>([]);
  const [quizFinished, setQuizFinished] = useState(false);

  const loadMistakes = async () => {
    setLoading(true);
    try {
      const data = await listMyMistakes(skillFilter === "all" ? undefined : { skill: skillFilter });
      setMistakes(data);
    } catch {
      toast.error("Mistake Bank yuklanmadi.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadMistakes();
  }, [skillFilter]);

  const handleAddMistake = async (e: FormEvent) => {
    e.preventDefault();
    if (!newMistake.trim()) {
      toast.error("Xato jumla yoki eslatmani kiriting.");
      return;
    }
    setSaving(true);
    try {
      const created = await createStudentMistake({
        skill: newSkill,
        topic: newTopic.trim() || undefined,
        mistake_text: newMistake.trim(),
        correction_text: newCorrection.trim() || undefined,
        explanation: newExplanation.trim() || undefined,
      });
      setMistakes((prev) => [created, ...prev]);
      setNewMistake("");
      setNewCorrection("");
      setNewExplanation("");
      setNewTopic("");
      setShowAddForm(false);
      toast.success("Mistake Bank ga qo'shildi!");
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "Saqlab bo'lmadi.");
    } finally {
      setSaving(false);
    }
  };

  const handleToggleMastered = async (item: StudentMistakeItem) => {
    try {
      const updated = await updateStudentMistake(item.id, { is_mastered: !item.is_mastered });
      setMistakes((prev) => prev.map((m) => (m.id === item.id ? updated : m)));
    } catch {
      toast.error("Holatni yangilab bo'lmadi.");
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteStudentMistake(id);
      setMistakes((prev) => prev.filter((m) => m.id !== id));
      toast.success("O'chirildi.");
    } catch {
      toast.error("O'chirib bo'lmadi.");
    }
  };

  const handleStartAIPractice = async () => {
    setGeneratingQuiz(true);
    try {
      const res = await generateMistakeAIPractice({ count: 5 });
      setQuizSource(res.source);
      setQuestions(res.questions);
      setCurrentIdx(0);
      setUserAnswer("");
      setCheckedCurrent(false);
      setIsCurrentCorrect(false);
      setMasteredIds([]);
      setPracticedIds([]);
      setQuizFinished(false);
    } catch (err: any) {
      toast.error(err?.response?.data?.detail ?? "AI mashq yaratib bo'lmadi.");
    } finally {
      setGeneratingQuiz(false);
    }
  };

  const handleCheckAnswer = () => {
    const q = questions[currentIdx];
    if (!q || !userAnswer.trim()) return;
    const normUser = userAnswer.trim().toLowerCase().replace(/[.,!?;:"']/g, "");
    const normCorrect = q.correct_answer.trim().toLowerCase().replace(/[.,!?;:"']/g, "");
    const correct = normUser === normCorrect || (q.type !== "multiple_choice" && normUser.includes(normCorrect));
    setIsCurrentCorrect(correct);
    setCheckedCurrent(true);
    if (q.mistake_id) {
      setPracticedIds((prev) => (prev.includes(q.mistake_id!) ? prev : [...prev, q.mistake_id!]));
      if (correct) {
        setMasteredIds((prev) => (prev.includes(q.mistake_id!) ? prev : [...prev, q.mistake_id!]));
      }
    }
  };

  const handleNextQuestion = async () => {
    if (currentIdx + 1 < questions.length) {
      setCurrentIdx((i) => i + 1);
      setUserAnswer("");
      setCheckedCurrent(false);
      setIsCurrentCorrect(false);
      return;
    }
    setQuizFinished(true);
    try {
      await completeMistakeAIPractice({
        mastered_mistake_ids: masteredIds,
        practiced_mistake_ids: practicedIds,
      });
      await loadMistakes();
      toast.success("Mashq yakunlandi! O'zlashtirilgan xatolar yangilandi.");
    } catch {
      // non-fatal
    }
  };

  const unmasteredCount = mistakes.filter((m) => !m.is_mastered).length;
  const masteredCount = mistakes.filter((m) => m.is_mastered).length;

  return (
    <div className="max-w-5xl mx-auto space-y-6 pb-8">
      {/* Header */}
      <div className="rounded-2xl border border-[#E7DEC8] bg-[#FFFFFF] p-5 sm:p-6 shadow-sm flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-[#F5EFE6] text-[#FF8C42] flex items-center justify-center shrink-0">
              <BookMarked className="w-5 h-5" />
            </div>
            <h1 className="text-xl sm:text-2xl font-bold text-[#1F2937] tracking-tight">
              My Mistake Bank
            </h1>
          </div>
          <p className="text-xs sm:text-sm text-[#6B7280]">
            Xatolaringizni jamlang va Gemini AI yordamida shaxsiy mashqlar orqali ularni butunlay o'zlashtiring.
          </p>
          <div className="flex items-center gap-3 pt-1 text-xs font-semibold text-[#1F2937]">
            <span className="px-2.5 py-1 rounded-full bg-[#FAF7F2] border border-[#E7DEC8]">
              Mashq kerak: {unmasteredCount}
            </span>
            <span className="px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700">
              O'zlashtirilgan: {masteredCount}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setShowAddForm((v) => !v)}
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[#F5EFE6] hover:bg-[#ECE2D0] text-[#1F2937] text-xs sm:text-sm font-bold inline-flex items-center gap-2 transition-colors border border-[#E7DEC8]"
          >
            <Plus className="w-4 h-4" />
            Xato qo'shish
          </button>
          <button
            type="button"
            disabled={generatingQuiz || unmasteredCount === 0}
            onClick={handleStartAIPractice}
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[#FF8C42] hover:bg-[#F07828] disabled:opacity-50 text-white text-xs sm:text-sm font-bold inline-flex items-center gap-2 transition-colors shadow-sm"
          >
            {generatingQuiz ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
            Practice My Mistakes with AI
          </button>
        </div>
      </div>

      {/* Interactive AI Practice Card */}
      {questions.length > 0 && (
        <div className="rounded-2xl border border-[#FF8C42]/40 bg-[#FFFFFF] p-5 sm:p-6 shadow-sm space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#FF8C42]" />
              <h2 className="text-sm sm:text-base font-bold text-[#1F2937]">
                AI Shaxsiy Mashq {quizSource === "gemini" ? "(Gemini AI)" : ""}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setQuestions([])}
              className="text-xs font-semibold text-[#6B7280] hover:text-[#1F2937] min-h-[36px] px-2"
            >
              Yopish
            </button>
          </div>

          {quizFinished ? (
            <div className="rounded-xl bg-[#FAF7F2] border border-[#E7DEC8] p-5 text-center space-y-3">
              <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto" />
              <h3 className="text-base font-bold text-[#1F2937]">
                Mashq muvaffaqiyatli yakunlandi!
              </h3>
              <p className="text-xs sm:text-sm text-[#4B5563]">
                {masteredIds.length} ta xato to'g'ri topildi va <strong>O'zlashtirilgan</strong> deb belgilandi.
              </p>
              <button
                type="button"
                onClick={() => setQuestions([])}
                className="min-h-[44px] px-5 rounded-xl bg-[#FF8C42] hover:bg-[#F07828] text-white text-xs sm:text-sm font-bold inline-flex items-center gap-2"
              >
                <RotateCcw className="w-4 h-4" />
                Ro'yxatga qaytish
              </button>
            </div>
          ) : (
            (() => {
              const q = questions[currentIdx];
              return (
                <div className="space-y-4">
                  <div className="flex items-center justify-between text-xs text-[#6B7280] font-semibold">
                    <span>
                      Savol {currentIdx + 1} / {questions.length}
                    </span>
                    <span className="uppercase px-2 py-0.5 rounded bg-[#F5EFE6] text-[#1F2937]">
                      {q.type.replace("_", " ")}
                    </span>
                  </div>

                  <p className="text-sm sm:text-base font-semibold text-[#1F2937] whitespace-pre-wrap leading-relaxed">
                    {q.prompt}
                  </p>

                  {q.options && q.options.length > 0 ? (
                    <div className="space-y-2">
                      {q.options.map((opt, idx) => (
                        <button
                          key={idx}
                          type="button"
                          disabled={checkedCurrent}
                          onClick={() => setUserAnswer(opt)}
                          className={`w-full text-left min-h-[44px] px-4 py-3 rounded-xl border text-xs sm:text-sm font-medium transition ${
                            userAnswer === opt
                              ? "border-[#FF8C42] bg-[#FFF4EB] text-[#1F2937]"
                              : "border-[#E7DEC8] bg-[#FAF7F2] text-[#1F2937] hover:bg-[#F5EFE6]"
                          }`}
                        >
                          {opt}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <input
                      type="text"
                      disabled={checkedCurrent}
                      value={userAnswer}
                      onChange={(e) => setUserAnswer(e.target.value)}
                      placeholder="To'g'ri javobni yozing..."
                      className="w-full min-h-[44px] px-4 rounded-xl border border-[#E7DEC8] bg-[#FAF7F2] text-sm text-[#1F2937] focus:outline-none focus:ring-2 focus:ring-[#FF8C42]"
                    />
                  )}

                  {checkedCurrent && (
                    <div
                      className={`p-4 rounded-xl border text-xs sm:text-sm space-y-1 ${
                        isCurrentCorrect
                          ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                          : "bg-amber-50 border-amber-200 text-amber-900"
                      }`}
                    >
                      <p className="font-bold">
                        {isCurrentCorrect ? "Barakalla! To'g'ri javob." : `To'g'ri javob: ${q.correct_answer}`}
                      </p>
                      <p className="text-xs opacity-90">{q.explanation}</p>
                    </div>
                  )}

                  <div className="flex justify-end">
                    {!checkedCurrent ? (
                      <button
                        type="button"
                        disabled={!userAnswer.trim()}
                        onClick={handleCheckAnswer}
                        className="min-h-[44px] px-5 rounded-xl bg-[#FF8C42] hover:bg-[#F07828] disabled:opacity-50 text-white text-xs sm:text-sm font-bold"
                      >
                        Tekshirish
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={handleNextQuestion}
                        className="min-h-[44px] px-5 rounded-xl bg-[#1F2937] hover:bg-[#111827] text-white text-xs sm:text-sm font-bold inline-flex items-center gap-2"
                      >
                        {currentIdx + 1 < questions.length ? "Keyingi savol" : "Yakunlash"}
                        <ArrowRight className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })()
          )}
        </div>
      )}

      {/* Add New Mistake Form */}
      {showAddForm && (
        <form
          onSubmit={handleAddMistake}
          className="rounded-2xl border border-[#E7DEC8] bg-[#FFFFFF] p-5 shadow-sm space-y-4"
        >
          <h3 className="text-sm sm:text-base font-bold text-[#1F2937]">Yangi xato qo'shish</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#4B5563] mb-1">Bo'lim (Skill)</label>
              <select
                value={newSkill}
                onChange={(e) => setNewSkill(e.target.value)}
                className="w-full min-h-[44px] px-3 rounded-xl border border-[#E7DEC8] bg-[#FAF7F2] text-sm text-[#1F2937]"
              >
                {SKILLS.filter((s) => s !== "all").map((s) => (
                  <option key={s} value={s}>
                    {s.charAt(0).toUpperCase() + s.slice(1)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#4B5563] mb-1">Mavzu (ixtiyoriy)</label>
              <input
                type="text"
                value={newTopic}
                onChange={(e) => setNewTopic(e.target.value)}
                placeholder="Masalan: Articles, Past Simple, Task 1 Overview"
                className="w-full min-h-[44px] px-3 rounded-xl border border-[#E7DEC8] bg-[#FAF7F2] text-sm text-[#1F2937]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#4B5563] mb-1">Xato jumla / Javob *</label>
            <textarea
              required
              rows={2}
              value={newMistake}
              onChange={(e) => setNewMistake(e.target.value)}
              placeholder="Masalan: The number of students were increased sharply."
              className="w-full p-3 rounded-xl border border-[#E7DEC8] bg-[#FAF7F2] text-sm text-[#1F2937]"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#4B5563] mb-1">To'g'ri shakli</label>
            <textarea
              rows={2}
              value={newCorrection}
              onChange={(e) => setNewCorrection(e.target.value)}
              placeholder="Masalan: The number of students increased sharply."
              className="w-full p-3 rounded-xl border border-[#E7DEC8] bg-[#FAF7F2] text-sm text-[#1F2937]"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#4B5563] mb-1">Izoh (ixtiyoriy)</label>
            <input
              type="text"
              value={newExplanation}
              onChange={(e) => setNewExplanation(e.target.value)}
              placeholder="'Increase' intransitive verb — passive ishlatilmaydi."
              className="w-full min-h-[44px] px-3 rounded-xl border border-[#E7DEC8] bg-[#FAF7F2] text-sm text-[#1F2937]"
            />
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="min-h-[44px] px-4 rounded-xl bg-[#F5EFE6] text-[#1F2937] text-xs font-semibold"
            >
              Bekor qilish
            </button>
            <button
              type="submit"
              disabled={saving}
              className="min-h-[44px] px-5 rounded-xl bg-[#FF8C42] hover:bg-[#F07828] text-white text-xs font-bold inline-flex items-center gap-2"
            >
              {saving && <Loader2 className="w-4 h-4 animate-spin" />}
              Saqlash
            </button>
          </div>
        </form>
      )}

      {/* Skill Filter Pills */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        {SKILLS.map((skill) => (
          <button
            key={skill}
            type="button"
            onClick={() => setSkillFilter(skill)}
            className={`min-h-[40px] px-3.5 rounded-xl text-xs font-semibold capitalize shrink-0 transition ${
              skillFilter === skill
                ? "bg-[#FF8C42] text-white"
                : "bg-[#FFFFFF] text-[#1F2937] border border-[#E7DEC8] hover:bg-[#F5EFE6]"
            }`}
          >
            {skill}
          </button>
        ))}
      </div>

      {/* Mistake List */}
      {loading ? (
        <div className="flex items-center justify-center py-12 text-sm text-[#6B7280] gap-2">
          <Loader2 className="w-5 h-5 animate-spin text-[#FF8C42]" />
          <span>Yuklanmoqda...</span>
        </div>
      ) : mistakes.length === 0 ? (
        <div className="rounded-2xl border border-[#E7DEC8] bg-[#FFFFFF] p-8 text-center space-y-2">
          <p className="text-sm font-bold text-[#1F2937]">Hozircha saqlangan xatolar yo'q</p>
          <p className="text-xs text-[#6B7280]">
            Topshiriqlardagi xatolaringizni qo'shing va AI mashqlari bilan mustahkamlang.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {mistakes.map((m) => (
            <div
              key={m.id}
              className={`rounded-2xl border p-4 sm:p-5 bg-[#FFFFFF] transition ${
                m.is_mastered ? "border-emerald-200 bg-emerald-50/30" : "border-[#E7DEC8]"
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-2 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold">
                    <span className="px-2 py-0.5 rounded-md bg-[#F5EFE6] text-[#1F2937] uppercase">
                      {m.skill}
                    </span>
                    {m.topic && (
                      <span className="px-2 py-0.5 rounded-md bg-[#FAF7F2] border border-[#E7DEC8] text-[#4B5563]">
                        {m.topic}
                      </span>
                    )}
                    {m.is_mastered && (
                      <span className="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-700">
                        O'zlashtirilgan
                      </span>
                    )}
                  </div>

                  <p className="text-sm text-rose-700 line-through decoration-rose-400/70">
                    {m.mistake_text}
                  </p>
                  {m.correction_text && (
                    <p className="text-sm font-semibold text-emerald-800">
                      → {m.correction_text}
                    </p>
                  )}
                  {m.explanation && (
                    <p className="text-xs text-[#4B5563] leading-relaxed">{m.explanation}</p>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleToggleMastered(m)}
                    title={m.is_mastered ? "Qayta mashq ro'yxatiga olish" : "O'zlashtirilgan deb belgilash"}
                    className="min-h-[44px] min-w-[44px] rounded-xl border border-[#E7DEC8] bg-[#FAF7F2] hover:bg-[#F5EFE6] flex items-center justify-center text-[#1F2937]"
                  >
                    {m.is_mastered ? (
                      <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                    ) : (
                      <Circle className="w-5 h-5 text-[#6B7280]" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(m.id)}
                    title="O'chirish"
                    className="min-h-[44px] min-w-[44px] rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 flex items-center justify-center text-rose-600"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
