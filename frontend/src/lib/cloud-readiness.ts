// Offline operator checklist. Never accept a report from one site as evidence for another.
export type Topology = 'aws' | 'gateway' | 'hybrid';
export const writers = {
  aws: 'AWS وحده يستضيف اللوحة وRADIUS وقاعدة البيانات. لا يعتمد التشغيل اليومي على Dell.',
  gateway: 'Dell وحده يكتب بيانات الحسابات والجلسات. تمرر بوابة AWS حركة النفق فقط.',
  hybrid: 'عيّن خادمًا واحدًا لكل نطاق قبل التشغيل. امنع اشتراك خادمين في كتابة أرصدة الموقع أو جلساته.',
};
export const stages = [
  'حدّد الموقع والراوتر والمسؤول المخوّل بالتجهيز الأولي.',
  'تحقق من HTTPS بشهادة عامة، واقصر الإدارة على قناة موثقة.',
  'افحص تداخل العناوين ومسار العودة وNAT قبل إضافة نظير WireGuard.',
  'تحقق من هوية النظير وحداثة المصافحة بعد إعادة الاتصال.',
  'اختبر قبول الحساب ورفضه من مصدر NAS المصرح فقط.',
  'طابق بدء الجلسة وتحديث الاستهلاك ثم الإغلاق في المحاسبة.',
  'اختبر منفذ الفصل الخاص بالراوتر وتأكد من توقف الجلسة.',
  'راجع اللوحة بعد الانقطاع وسحب المفتاح واختبر رفض النظير الملغى.',
] as const;
export function markStage(completed: number, stage: number) {
  if (!Number.isInteger(stage) || stage < 0 || stage >= stages.length || stage > completed) return completed;
  return stage === completed ? stage + 1 : stage;
}
