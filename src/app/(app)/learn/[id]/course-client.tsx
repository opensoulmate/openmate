"use client";
import { useAppStore } from '@/stores/app-store';
import { PageLayout } from '@/components/page-layout';
import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  Circle,
  BookOpen,
  BrainCircuit,
  GraduationCap,
  Loader2,
  PanelLeft,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import { getApiBaseUrl } from "@/lib/api-client";
import { useIsMobile } from "@/hooks/use-mobile";

interface QuizQuestion {
  question: string;
  options: string[];
  correctIndex: number;
  explanation?: string;
}

interface Chapter {
  id: string;
  title: string;
  content: string;
  order: number;
  completed: boolean;
  completedAt: number | null;
  quiz: QuizQuestion[];
  conceptRefs?: string[]; // 增量①：绑定本体实体（掌握度挂载点）
  sourceChunks?: string[]; // 增量①：讲义溯源知识分片
}

interface CourseDetail {
  id: string;
  title: string;
  description: string;
  tags: string[];
  chapters: Chapter[];
  totalChapters: number;
  completedChapters: number;
  status: string;
}

export function CourseClient({ courseId }: { courseId: string }) {
  const setPageSidebar = useAppStore((s) => s.setPageSidebar);
  const { t } = useTranslation();
  const apiBase = getApiBaseUrl();
  const [course, setCourse] = useState<CourseDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [showQuiz, setShowQuiz] = useState(false);
  const [quizAnswers, setQuizAnswers] = useState<(number | null)[]>([]);
  const [quizSubmitted, setQuizSubmitted] = useState(false);
  // 服务端判分回执（增量③④：掌握度+错题记忆回流）；空=本地判分兜底
  const [serverResult, setServerResult] = useState<null | {
    total: number;
    correctCount: number;
    mastery: { entity_id: string; score: number }[];
    memoryId: string | null;
  }>(null);
  const [noteText, setNoteText] = useState("");
  const isMobile = useIsMobile();
  const [showSidebar, setShowSidebar] = useState(true);

  const fetchCourse = useCallback(async () => {
    try {
      const res = await fetch(`${apiBase}/api/learn/courses/${courseId}`);
      if (res.ok) {
        const data = await res.json();
        setCourse(data);
        if (data.chapters?.length > 0 && quizAnswers.length === 0) {
          setQuizAnswers(new Array(data.chapters[0]?.quiz?.length || 0).fill(null));
        }
      }
    } catch (e) {
      console.error("Failed to fetch course", e);
    } finally {
      setLoading(false);
    }
  }, [apiBase, courseId]);

  useEffect(() => {
    fetchCourse();
  }, [fetchCourse]);

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!course) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 lg:gap-4">
        <p className="text-muted-foreground">{t("learn.courseNotFound") || "Course not found"}</p>
        <Link href="/learn" className="text-xs lg:text-sm text-primary hover:underline">
          ← {t("learn.backToCourses") || "Back to courses"}
        </Link>
      </div>
    );
  }

  const chapters = course.chapters || [];
  const chapter = chapters[currentIndex];
  const completedCount = chapters.filter((c) => c.completed).length;
  const progress = chapters.length > 0 ? Math.round((completedCount / chapters.length) * 100) : 0;
  const currentQuiz = chapter?.quiz || [];

  // Re-init quiz answers when chapter changes
  const handleChapterChange = (index: number) => {
    setCurrentIndex(index);
    setShowQuiz(false);
    setQuizSubmitted(false);
    setServerResult(null);
    setQuizAnswers(new Array(chapters[index]?.quiz?.length || 0).fill(null));
  };

  const toggleComplete = async () => {
    if (!chapter) return;
    try {
      const res = await fetch(
        `${apiBase}/api/learn/courses/${courseId}/chapters/${chapter.id}/mark`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ completed: !chapter.completed }),
        },
      );
      if (res.ok) {
        const updated = await res.json();
        setCourse((prev) => {
          if (!prev) return prev;
          const newChapters = prev.chapters.map((ch) =>
            ch.id === chapter.id ? { ...ch, completed: updated.completed, completedAt: updated.completedAt } : ch,
          );
          return {
            ...prev,
            chapters: newChapters,
            completedChapters: newChapters.filter((c) => c.completed).length,
          };
        });
      }
    } catch (e) {
      console.error("Failed to mark chapter", e);
    }
  };

  const submitQuiz = async () => {
    if (!chapter) return;
    // 服务端判分（增量③④）：掌握度证据+错题 learning_record 记忆回流
    try {
      const res = await fetch(
        `${apiBase}/api/learn/courses/${courseId}/chapters/${chapter.id}/quiz/submit`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ answers: quizAnswers.map((a) => (a === null ? -1 : a)) }),
        },
      );
      if (res.ok) {
        setServerResult(await res.json());
        setQuizSubmitted(true);
        return;
      }
    } catch (e) {
      console.error("Failed to submit quiz", e);
    }
    // 服务端不可达=本地判分兜底（老行为），掌握度/记忆回流如实缺席
    setQuizSubmitted(true);
  };

  /** 学习事件上报（增量④）：笔记/标记 → learning_record 记忆回流（best-effort） */
  const sendEvent = async (type: string, extra: Record<string, unknown>) => {
    try {
      await fetch(`${apiBase}/api/learn/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type,
          course_id: courseId,
          chapter_id: chapter?.id || "",
          concept_ids: chapter?.conceptRefs || [],
          ...extra,
        }),
      });
    } catch (e) {
      console.error("Failed to send learning event", e);
    }
  };

  const quizScore = quizSubmitted
    ? (serverResult?.correctCount ??
      quizAnswers.filter((a, i) => a === currentQuiz[i]?.correctIndex).length)
    : null;

  // ── 左栏章节大纲归位标准侧栏槽（pageSidebar）：内容一处实现，移动/桌面同一份（原双份壳删除）──
  const chapterSidebar = (
    <div className="p-3 lg:p-4">
      {/* Progress */}
      <div className="mb-4">
        <div className="mb-1 flex items-center justify-between text-xs">
          <span className="text-muted-foreground">{t("learn.progress")}</span>
          <span className="font-medium">{progress}%</span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-md bg-muted">
          <div className="h-full rounded-md bg-primary transition-all" style={{ width: `${progress}%` }} />
        </div>
      </div>
      {/* Chapter list */}
      <nav className="space-y-0.5">
        {chapters.map((ch, i) => (
          <button
            key={ch.id}
            onClick={() => handleChapterChange(i)}
            className={`flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-xs transition-colors ${
              i === currentIndex
                ? "bg-accent text-foreground font-medium"
                : "text-muted-foreground hover:bg-accent hover:text-foreground"
            }`}
          >
            {ch.completed ? (
              <CheckCircle2 size={14} className="shrink-0 text-green-500" />
            ) : (
              <Circle size={14} className="shrink-0" />
            )}
            <span className="truncate">{ch.title}</span>
          </button>
        ))}
      </nav>
    </div>
  );

  useEffect(() => {
    setPageSidebar(chapterSidebar);
    return () => setPageSidebar(null);
  }, [chapterSidebar]);

  return (
    <PageLayout
      title={course.title}
      badge={`${completedCount}/${chapters.length}`}
      headerActions={
        <div className="flex items-center gap-2">
          <Link
            href="/learn"
            className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
            title={t("learn.backToCourses") || "Back to courses"}
          >
            <ArrowLeft size={16} />
          </Link>
          {currentQuiz.length > 0 && (
            <button
              onClick={() => setShowQuiz(!showQuiz)}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-xs font-medium hover:bg-accent"
            >
              <BrainCircuit size={14} />
              <span className="hidden lg:inline">{showQuiz ? t("learn.hideQuiz") || "隐藏测验" : t("learn.takeQuiz") || "开始测验"}</span>
            </button>
          )}
        </div>
      }
    >
      {/* 进度副题保留为内容行（自造页头壳归位 MainHeader banner） */}
      <div className="px-4 md:px-3 lg:px-6 pt-3 text-xs text-muted-foreground">
        {t("learn.chaptersCompletedCount", { completed: completedCount, total: chapters.length }) || `${completedCount}/${chapters.length} chapters completed`}
      </div>

      <div className="flex flex-1 overflow-hidden">
        {/* Main content */}
        <div className="flex-1 overflow-y-auto">
          {!chapter ? (
            <div className="flex h-full flex-col items-center justify-center text-muted-foreground">
              <BookOpen size={48} className="mb-4 opacity-30" />
              <p className="text-xs lg:text-sm">{t("learn.noChapters") || "No chapters yet"}</p>
            </div>
          ) : showQuiz && currentQuiz.length > 0 ? (
            <div className="mx-auto max-w-2xl p-8">
              <div className="mb-3 lg:mb-6 flex items-center gap-2">
                <GraduationCap size={20} className="text-primary" />
                <h2 className="text-lg font-semibold">{t("learn.chapterQuiz") || "Chapter Quiz"}</h2>
              </div>

              <div className="space-y-3 lg:space-y-6">
                {currentQuiz.map((q, qi) => (
                  <div
                    key={qi}
                    className="rounded-lg border border-border bg-card p-3 lg:p-4"
                  >
                    <p className="mb-3 text-xs lg:text-sm font-medium">
                      {qi + 1}. {q.question}
                    </p>
                    <div className="space-y-2">
                      {q.options.map((opt, oi) => {
                        const isSelected = quizAnswers[qi] === oi;
                        const isCorrect = quizSubmitted && oi === q.correctIndex;
                        const isWrong =
                          quizSubmitted && isSelected && oi !== q.correctIndex;

                        return (
                          <button
                            key={oi}
                            disabled={quizSubmitted}
                            onClick={() =>
                              setQuizAnswers((prev) => {
                                const next = [...prev];
                                next[qi] = oi;
                                return next;
                              })
                            }
                            className={`flex w-full items-center gap-2 rounded-md border px-3 py-2 text-left text-xs lg:text-sm transition-colors ${
                              isCorrect
                                ? "border-green-500 bg-green-500/10 text-green-700"
                                : isWrong
                                  ? "border-red-500 bg-red-500/10 text-red-700"
                                  : isSelected
                                    ? "border-primary bg-primary/10"
                                    : "border-border hover:bg-accent"
                            }`}
                          >
                            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-border text-[10px]">
                              {String.fromCharCode(65 + oi)}
                            </span>
                            {opt}
                          </button>
                        );
                      })}
                    </div>
                    {quizSubmitted && q.explanation && (
                      <p className="mt-3 text-xs text-muted-foreground">
                        💡 {q.explanation}
                      </p>
                    )}
                  </div>
                ))}
              </div>

              <div className="mt-6 flex items-center justify-between">
                {quizSubmitted ? (
                  <div>
                    <p className="text-xs lg:text-sm font-medium">
                      {t("learn.score") || "Score"}: {quizScore}/{currentQuiz.length} (
                      {Math.round(((quizScore ?? 0) / currentQuiz.length) * 100)}%)
                    </p>
                    {serverResult && (
                      <div className="mt-2 space-y-1">
                        {serverResult.mastery.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[10px] text-muted-foreground">
                              {t("learn.mastery") || "掌握度"}:
                            </span>
                            {serverResult.mastery.map((m) => (
                              <span
                                key={m.entity_id}
                                className={`rounded-full px-2 py-0.5 text-[10px] ${
                                  m.score >= 0.6
                                    ? "bg-green-500/10 text-green-600"
                                    : m.score >= 0.4
                                      ? "bg-yellow-500/10 text-yellow-600"
                                      : "bg-red-500/10 text-red-600"
                                }`}
                                title={m.entity_id}
                              >
                                {m.entity_id.slice(0, 8)} · {Math.round(m.score * 100)}%
                              </span>
                            ))}
                          </div>
                        )}
                        {serverResult.memoryId ? (
                          <p className="text-[10px] text-muted-foreground">
                            ✓ {t("learn.wrongBooked") || "错题已汇总入学习记忆"}
                          </p>
                        ) : null}
                      </div>
                    )}
                  </div>
                ) : (
                  <div />
                )}
                <button
                  onClick={submitQuiz}
                  disabled={quizSubmitted || quizAnswers.some((a) => a === null)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-4 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                >
                  {quizSubmitted ? t("learn.submitted") || "Submitted" : t("learn.submitAnswers") || "Submit Answers"}
                </button>
              </div>
            </div>
          ) : (
            <div className="mx-auto max-w-3xl p-8">
              <div className="mb-3 lg:mb-6">
                <h2 className="mb-2 text-xl font-semibold">{chapter.title}</h2>
                <div className="flex flex-wrap gap-1.5">
                  {course.tags.map((tag) => (
                    <span
                      key={tag}
                      className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              </div>

              <article className="prose prose-sm dark:prose-invert max-w-none">
                <ReactMarkdown>{chapter.content}</ReactMarkdown>
              </article>

              {/* 概念绑定 + 讲义溯源（增量①）：概念卡片挂本体实体、每段讲义可回溯 */}
              {(chapter.conceptRefs?.length || 0) > 0 && (
                <div className="mt-4 flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] text-muted-foreground">
                    {t("learn.concepts") || "概念"}:
                  </span>
                  {(chapter.conceptRefs || []).map((cid) => (
                    <span
                      key={cid}
                      className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] text-primary"
                      title={cid}
                    >
                      {cid.slice(0, 10)}
                    </span>
                  ))}
                </div>
              )}
              {(chapter.sourceChunks?.length || 0) > 0 && (
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] text-muted-foreground">
                    {t("learn.sources") || "溯源"}:
                  </span>
                  {(chapter.sourceChunks || []).map((sid) => (
                    <span
                      key={sid}
                      className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground"
                      title={sid}
                    >
                      分片 {sid.slice(0, 8)}
                    </span>
                  ))}
                </div>
              )}

              {/* 学习笔记 + 标记（增量④）：上报学习事件 → learning_record 记忆回流 */}
              <div className="mt-6 rounded-lg border border-border bg-card p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-medium">
                    {t("learn.notes") || "学习笔记"}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => sendEvent("lesson_mark", { detail: "doubtful" })}
                      className="rounded-md border border-border px-2 py-1 text-[10px] text-muted-foreground hover:bg-accent"
                    >
                      {t("learn.doubtful") || "存疑"}
                    </button>
                    <button
                      onClick={() => sendEvent("lesson_mark", { detail: "bookmarked" })}
                      className="rounded-md border border-border px-2 py-1 text-[10px] text-muted-foreground hover:bg-accent"
                    >
                      {t("learn.bookmark") || "收藏本课"}
                    </button>
                  </div>
                </div>
                <textarea
                  value={noteText}
                  onChange={(e) => setNoteText(e.target.value)}
                  rows={2}
                  placeholder={t("learn.notePlaceholder") || "记下你的理解、疑问……（自动入学习记忆）"}
                  className="w-full rounded-md bg-muted px-2.5 py-1.5 text-xs outline-none border border-border focus:border-primary resize-y"
                />
                <div className="mt-1.5 flex justify-end">
                  <button
                    onClick={async () => {
                      if (!noteText.trim()) return;
                      await sendEvent("note", { note: noteText.trim() });
                      setNoteText("");
                    }}
                    className="rounded-md bg-primary px-3 py-1.5 text-[11px] font-medium text-primary-foreground hover:bg-primary/90"
                  >
                    {t("learn.saveNote") || "保存笔记"}
                  </button>
                </div>
              </div>

              {/* Bottom actions */}
              <div className="mt-8 flex items-center justify-between border-t border-border pt-4">
                <button
                  onClick={() => handleChapterChange(Math.max(0, currentIndex - 1))}
                  disabled={currentIndex === 0}
                  className="inline-flex h-8 items-center gap-1 rounded-md border border-border px-3 text-xs font-medium hover:bg-accent disabled:opacity-40"
                >
                  <ChevronLeft size={14} />
                  {t("learn.previous") || "Previous"}
                </button>

                <button
                  onClick={toggleComplete}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-md px-4 text-xs font-medium transition-colors ${
                    chapter.completed
                      ? "bg-green-500/10 text-green-600 hover:bg-green-500/20"
                      : "bg-primary text-primary-foreground hover:bg-primary/90"
                  }`}
                >
                  {chapter.completed ? (
                    <>
                      <CheckCircle2 size={14} />
                      {t("learn.learned") || "Learned"}
                    </>
                  ) : (
                    <>
                      <BookOpen size={14} />
                      {t("learn.markAsLearned") || "Mark as Learned"}
                    </>
                  )}
                </button>

                <button
                  onClick={() =>
                    handleChapterChange(Math.min(chapters.length - 1, currentIndex + 1))
                  }
                  disabled={currentIndex === chapters.length - 1}
                  className="inline-flex h-8 items-center gap-1 rounded-md border border-border px-3 text-xs font-medium hover:bg-accent disabled:opacity-40"
                >
                  {t("learn.next") || "Next"}
                  <ChevronRight size={14} />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </PageLayout>
  );
}
