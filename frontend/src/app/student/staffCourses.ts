// 教師使用學生端時的課程清單（教師不是課程成員，/api/courses/mine 是空的）
// 改用教師端的 GET /api/courses（require_staff），轉成學生端的格式：當成「已加入」、不限次數、不限期
import { apiFetch } from "@/utils/api";

export type StaffCourseAsMine = {
  course_id: string;
  course_name: string | null;
  description: string | null;
  is_archived: boolean;
  status: "active";
  joined_at: string | null;
  plan: null;
  daily_quota: null;
  access_until: null;
  access_expired: false;
};

export async function fetchCoursesForStaff(): Promise<StaffCourseAsMine[]> {
  const res = await apiFetch<{ data: { id: string; title: string | null; description: string | null; is_archived: boolean }[] }>("/api/courses");
  return res.data.map((c) => ({
    course_id: c.id,
    course_name: c.title,
    description: c.description,
    is_archived: c.is_archived,
    status: "active",
    joined_at: null,
    plan: null,
    daily_quota: null,
    access_until: null,
    access_expired: false,
  }));
}
